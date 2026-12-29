import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { buildCatalogSyncPlan, type CatalogDrift } from "../src/catalog-sync.js";
import { runSaaSFunnelsCli } from "../src/cli.js";

/* LEA-2383: pricing in code → a catalog draft. */
const price = (key: string, lookup: string, interval: "month" | "year", amount: string) => ({
  amount,
  interval,
  interval_count: 1,
  lookup_key: lookup,
  price_key: key,
});

const drift = (): CatalogDrift => ({
  catalog: {
    app_managed_plans: [],
    features: [
      { archived: false, feature_key: "discounts", kind: "on_off", name: "Discounts", unit: null },
      { archived: false, feature_key: "team_members", kind: "limit", name: "Team members", unit: "members" },
    ],
    plans: [
      {
        features: { discounts: false, team_members: 2 },
        lifecycle: "current",
        name: "Launch",
        plan_key: "launch",
        prices: {
          month_1: price("stripe.price.l_m", "launch_monthly", "month", "$97"),
          year_1: price("stripe.price.l_y", "launch_annual", "year", "$970"),
        },
        selling: true,
      },
      {
        features: { discounts: true, team_members: 5 },
        lifecycle: "current",
        name: "Traction",
        plan_key: "grow",
        prices: {
          month_1: price("stripe.price.g_m", "grow_monthly", "month", "$197"),
          year_1: price("stripe.price.g_y", "grow_annual", "year", "$1,970"),
        },
        selling: true,
      },
      {
        features: {},
        lifecycle: "current",
        name: "Scale 2.5K",
        plan_key: "scale_2500",
        prices: { month_1: price("stripe.price.s_m", "scale_2500_monthly", "month", "$7") },
        selling: true,
      },
    ],
  },
  catalog_url: "https://app.saasfunnels.test/app/catalog/plans",
  unmapped_prices: [{ ...price("stripe.price.g_f", "grow_founding_monthly", "month", "$97"), product_key: "stripe.product.grow" }],
});

const pricing = (growMonthly: string) => `
export const plans = [
  { id: "launch", name: "Launch",
    features: { discounts: false },
    quotas: { team_members: 2 },
    prices: { month: { lookupKey: "launch_monthly" }, year: { lookupKey: "launch_annual" } } },
  { id: "grow", name: "Traction",
    features: { discounts: true },
    quotas: { team_members: 5 },
    prices: { month: { lookupKey: "${growMonthly}" }, year: { lookupKey: "grow_annual" } } },
];
`;

let dir: string | null = null;
afterEach(async () => {
  if (dir) await rm(dir, { force: true, recursive: true });
  dir = null;
});

async function run(growMonthly: string, args: string[], source = pricing(growMonthly)) {
  dir = await mkdtemp(join(tmpdir(), "saasfunnels-catalog-sync-"));
  await mkdir(join(dir, "lib"));
  await writeFile(join(dir, "lib/pricing.ts"), source);
  const calls: Array<{ body?: unknown; method: string; url: string }> = [];
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({ body: init?.body ? JSON.parse(String(init.body)) : undefined, method: init?.method ?? "GET", url: String(url) });
    const data = String(url).endsWith("/catalog/drift")
      ? drift()
      : { catalog_url: drift().catalog_url, changes: ["Traction: monthly $197 → $97"], ok: true };
    return Response.json({ data, ok: true });
  }) as unknown as typeof fetch;
  const result = await runSaaSFunnelsCli(["catalog", "sync", "--source", "lib/pricing.ts", ...args], {
    cwd: dir,
    env: { SAASFUNNELS_API_BASE_URL: "https://app.saasfunnels.test", SAASFUNNELS_API_KEY: "sf_test_key" },
    fetch: fetchImpl,
  });
  return { calls, result };
}

describe("saasfunnels catalog sync", () => {
  const freeCode = 'export const plans = [{ id: "builder", name: "Builder", features: { discounts: false }, quotas: { team_members: 1 } }];';
  const monthly = "builder=launch:stripe.price.l_m";
  const route = { target_plan_key: "launch", price_key: "stripe.price.l_m" };

  it("adds an explicit free source and its limits in one draft, leaving billed plans alone", async () => {
    const { calls, result } = await run("", ["--send", "--free-plan", monthly], freeCode);
    expect(result.exitCode).toBe(0);
    expect(calls[1]?.body).toEqual({ changes: [
      { type: "set_app_managed_plan", name: "Builder", plan_key: "builder", destinations: [route] },
      { type: "set_features", plan_key: "builder", features: { discounts: false, team_members: 1 } },
    ] });
  });

  it("does not infer a free tier or retire paid plans from an unpriced source", async () => {
    const { calls, result } = await run("", ["--send"], freeCode);
    expect(result.stdout).toContain("--free-plan");
    expect(calls).toHaveLength(1);
  });

  it.each(["builder=grow:stripe.price.l_m", "builder", "missing=launch:stripe.price.l_m", ""])(
    "does not write on a malformed or mismatched mapping %s", async mapping => {
      const { calls, result } = await run("", ["--free-plan", mapping, "--send"], freeCode);
      expect(result.exitCode).toBe(2);
      expect(calls).toHaveLength(1);
    },
  );

  it("rejects treating a billed plan as free", async () => {
    const { calls, result } = await run("grow_monthly", ["--send", "--free-plan=launch=grow:stripe.price.g_m"]);
    expect(result.stderr).toContain("separate from billed plans");
    expect(calls).toHaveLength(1);
  });

  it("keeps existing free destinations on repeat sync and adds only the requested price", () => {
    const current = drift();
    const source = { key: "reader", name: "Reader", features: { discounts: false }, prices: [] };
    current.catalog.app_managed_plans = [
      { plan_key: source.key, name: source.name, features: source.features, destinations: [route] },
      { plan_key: "visitor", name: "Visitor", features: {}, destinations: [] },
    ];
    expect(buildCatalogSyncPlan([source], current).changes).toEqual([]);
    const more = buildCatalogSyncPlan([source], current, {
      freePlans: ["reader=launch:stripe.price.l_m", "reader=launch:stripe.price.l_y"],
    });
    expect(more.changes).toEqual([{
      type: "set_app_managed_plan", name: "Reader", plan_key: "reader",
      destinations: [route, { target_plan_key: "launch", price_key: "stripe.price.l_y" }],
    }]);
  });

  it("drafts exactly the price changed in code, and retires a plan code no longer has", async () => {
    const { calls, result } = await run("grow_founding_monthly", ["--send"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Traction: monthly $197 → $97");
    expect(result.stdout).toContain("Scale 2.5K: move to Legacy");
    expect(result.stdout).toContain("Catalog draft waiting");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET https://app.saasfunnels.test/api/developer-tools/catalog/drift",
      "POST https://app.saasfunnels.test/api/developer-tools/catalog/changes",
    ]);
    expect(calls[1]!.body).toEqual({
      changes: [
        { type: "set_prices", plan_key: "grow", prices: { month: "stripe.price.g_f" } },
        { type: "move_to_legacy", plan_key: "scale_2500", replacement_plan_key: null },
      ],
    });
  });

  it("only prints with --dry-run, and says so when nothing changed", async () => {
    const dry = await run("grow_founding_monthly", ["--dry-run"]);
    expect(dry.result.stdout).toContain("Dry run: nothing was saved.");
    expect(dry.calls).toHaveLength(1);
    const same = buildCatalogSyncPlan(
      [
        { features: { discounts: false, team_members: 2 }, key: "launch", name: "Launch", prices: [{ key: "stripe.price.l_m" }, { key: "stripe.price.l_y" }] },
        { features: { discounts: true, team_members: 5 }, key: "grow", name: "Traction", prices: [{ key: "stripe.price.g_m" }, { key: "stripe.price.g_y" }] },
        { features: {}, key: "scale_2500", name: "Scale 2.5K", prices: [{ key: "stripe.price.s_m" }] },
      ],
      drift(),
    );
    expect(same).toEqual({ changes: [], lines: [], notes: [] });
  });

  it("asks for --send without a prompt, and keeps prices a plan is told to keep", async () => {
    const { calls, result } = await run("grow_founding_monthly", ["--json"]);
    expect(JSON.parse(result.stdout)).toMatchObject({ saved: false });
    expect(calls).toHaveLength(1);
    const kept = buildCatalogSyncPlan(
      [{ features: { discounts: true, team_members: 5 }, key: "grow", name: "Traction", prices: [{ key: "stripe.price.g_f" }] }],
      drift(),
      { keepPrices: ["grow"] },
    );
    expect(kept.changes.some((change) => change.type === "set_prices")).toBe(false);
  });

  it("renames a plan whose name changed in code", () => {
    const plan = buildCatalogSyncPlan(
      [{ features: { discounts: true, team_members: 5 }, key: "grow", name: "Grow", prices: [] }],
      drift(),
    );
    expect(plan.changes[0]).toEqual({ type: "rename_plan", plan_key: "grow", name: "Grow" });
    expect(plan.lines[0]).toBe("Traction: rename to Grow");
  });

  it("adds Features the catalog doesn't have before setting them on plans", () => {
    const plan = buildCatalogSyncPlan(
      [{ features: { discounts: true, people_reached: 25000, team_members: 5 }, key: "grow", name: "Traction", prices: [] }],
      drift(),
    );
    expect(plan.changes[0]).toEqual({
      type: "define_feature",
      feature_key: "people_reached",
      name: "People reached",
      limit: { period: "billing_period", unit: "people reached" },
    });
    expect(plan.lines).toContain("Traction: People reached not set → 25000");
  });

  it("leaves a Feature alone when code and Catalog disagree on its type", () => {
    const plan = buildCatalogSyncPlan(
      [{ features: { discounts: "unlimited", team_members: 5 }, key: "grow", name: "Traction", prices: [] }],
      drift(),
    );
    expect(plan.changes.filter((change) => change.type === "set_features")).toEqual([]);
    expect(plan.notes[0]).toContain("Discounts: code uses it as a limit, Catalog as on/off");
  });
});
