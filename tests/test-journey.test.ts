import { describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";

const workspace = "11111111-1111-4111-8111-111111111111";
const funnel = "22222222-2222-4222-8222-222222222222";
const version = "33333333-3333-4333-8333-333333333333";
type Json = Record<string, any>;

const action = (state: string, requests: number) => ({ action_key: "start_trial", kind: "action", label: "Start trial", requests, state });
const evidence = (input: Json = {}) => ({
  actions: [], answers_submitted: 0, displays: 0, journeys: 0, outcomes: { reversed: 0, verified: 0 }, problems: 0,
  steps: [{ completed: 0, reached: 0, step_key: "offer", title: "Offer" }], ...input,
});
const release = { funnel_version_id: version, published_at: "2026-12-20T10:00:00Z", version_number: 2 };
const journey = (input: Json = {}, data: Json = {}) => ({
  data: { environment: "test", evidence: evidence(input), funnel: { funnel_id: funnel, name: "Report limit" }, latest_release: release, release, workspace_id: workspace, ...data },
  ok: true,
});

async function verify(body: Json, { args = [], files = {}, status = 200 }: { args?: string[]; files?: Json; status?: number } = {}) {
  const requests: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    expect(init?.method).toBe("GET");
    requests.push(String(url).replace("https://app.saasfunnels.com", ""));
    return String(url).endsWith("/workspace")
      ? Response.json({ data: { workspace_id: workspace }, ok: true })
      : Response.json(body, { status });
  });
  const fs = {
    mkdir: vi.fn(),
    readFile: async (path: string) => { const name = path.split("/").at(-1)!; if (!(name in files)) throw new Error("missing"); return JSON.stringify(files[name]); },
    writeFile: vi.fn(),
  };
  const result = await runSaaSFunnelsCli(["funnels", "verify", funnel, "--environment", "test", "--json", ...args], {
    cwd: "/app", env: { SAASFUNNELS_API_KEY: "pv_live_example_key" }, fetch: fetch as never, fs,
  });
  expect(fs.writeFile).not.toHaveBeenCalled();
  return { code: result.exitCode, report: JSON.parse(result.stdout) as Json, requests };
}

describe("funnels verify", () => {
  it("never treats a display as a finished journey", async () => {
    const { code, report, requests } = await verify(journey({ displays: 1, journeys: 1, steps: [{ completed: 0, reached: 1, step_key: "offer" }] }), {
      args: ["--expect", "expected.json"], files: { "expected.json": { outcome: true, steps: ["offer", "done"] } },
    });
    expect(code).toBe(1);
    expect(report.results).toMatchObject({ confirmed_outcome: { state: "not_confirmed" }, displayed: { state: "observed" }, observed_receipt: { state: "observed" } });
    expect(report.expected.differences).toEqual(["Step done wasn't reached.", expect.stringContaining("No outcome was confirmed")]);
    expect(requests).toEqual(["/api/developer-tools/workspace", `/api/developer-tools/funnels/${funnel}/test-journey?environment=test`]);
  });

  it("confirms a recovered action only when one new visit can explain it", async () => {
    const before = evidence({ actions: [action("failed", 4), action("succeeded", 9)], displays: 12, journeys: 12, outcomes: { reversed: 0, verified: 9 }, steps: [{ completed: 9, reached: 12, step_key: "offer" }] });
    const saved = await verify(journey(before));
    expect(saved.report.results).toMatchObject({ linkage: { state: "ambiguous" }, successful_retry: { state: "ambiguous" } });
    expect(saved.report.release.funnel_version_id).toBe(version);

    const run = (visits: number) => journey({
      ...before, actions: [action("failed", 5), action("succeeded", 10)], displays: 12 + visits, journeys: 12 + visits,
      outcomes: { reversed: 0, verified: 10 }, steps: [{ completed: 10, reached: 12 + visits, step_key: "offer" }],
    });
    const options = { args: ["--since", "before.json", "--expect", "expected.json"], files: { "before.json": saved.report, "expected.json": { outcome: true, retry: "start_trial", steps: ["offer"] } } };
    const second = await verify(run(1), options);
    expect(second.code).toBe(0);
    expect(second.report).toMatchObject({
      evidence: { journeys: 1, outcomes: { verified: 1 } }, expected: { matched: true },
      results: { confirmed_outcome: { state: "confirmed" }, linkage: { state: "linked" }, successful_retry: { state: "confirmed" } },
    });
    const crowded = await verify(run(2), options);
    expect(crowded.code).toBe(1);
    expect(crowded.report.results.successful_retry.state).toBe("ambiguous");
  });

  it("shows nothing new when the same check runs twice", async () => {
    const seen = { displays: 3, journeys: 3, outcomes: { reversed: 0, verified: 3 }, steps: [{ completed: 3, reached: 3, step_key: "offer" }] };
    const saved = await verify(journey(seen));
    const again = await verify(journey(seen), { args: ["--since", "before.json"], files: { "before.json": saved.report } });
    expect(again.code).toBe(1);
    expect(again.report.results).toMatchObject({ confirmed_outcome: { state: "not_confirmed" }, observed_receipt: { state: "not_observed" } });
    const older = await verify(journey({ ...seen, journeys: 1 }), { args: ["--since", "before.json"], files: { "before.json": saved.report } });
    expect(older).toMatchObject({ code: 2, report: { error: expect.stringContaining("too old") } });
  });

  it.each(["step_1b2c3d4e-5f60-4711-8222-933344445555", workspace])("matches a long key such as %s with the saved check", async (key) => {
    const seen = { actions: [{ ...action("failed", 3), action_key: key }], displays: 5, journeys: 5, steps: [{ completed: 2, reached: 5, step_key: key }] };
    const saved = await verify(journey(seen));
    const again = await verify(journey(seen), { args: ["--since", "before.json"], files: { "before.json": saved.report } });
    expect(again.report.evidence).toMatchObject({ actions: [], steps: [{ completed: 0, reached: 0, step_key: key }] });
  });

  it("still hides a key that looks like a secret, and won't compare without it", async () => {
    const seen = { journeys: 1, steps: [{ completed: 0, reached: 1, step_key: "sk_live_example12345" }] };
    const saved = await verify(journey(seen));
    expect(JSON.stringify(saved.report)).not.toContain("sk_live_example12345");
    const again = await verify(journey(seen), { args: ["--since", "before.json"], files: { "before.json": saved.report } });
    expect(again).toMatchObject({ code: 2, report: { error: expect.stringContaining("hides a step or action key") } });
  });

  it("keeps unread evidence unknown and reversed outcomes unconfirmed", async () => {
    expect((await verify(journey({ actions: null, journeys: 1, outcomes: { reversed: null, verified: null } }))).report.results)
      .toMatchObject({ confirmed_outcome: { state: "unknown" }, successful_retry: { state: "unknown" } });
    expect((await verify(journey({ journeys: 1, outcomes: { reversed: 1, verified: 1 } }))).report.results.confirmed_outcome.state).toBe("reversed");
  });

  it("says when nothing is published or a newer version exists", async () => {
    const none = await verify(journey({}, { evidence: null, latest_release: null, release: null }));
    expect(none).toMatchObject({ code: 1, report: { release: null } });
    expect(none.report.next_check).toContain("Publish the Funnel");
    expect((await verify(journey({ journeys: 1 }, { latest_release: { ...release, version_number: 3 } }), { args: ["--version-id", version] })).report.newer_release).toBe(3);
  });

  it.each([
    ["Live", { environment: "production" }],
    ["an unstated environment", { environment: undefined }],
    ["another workspace", { workspace_id: funnel }],
    ["another Funnel", { funnel: { funnel_id: workspace, name: "Other" } }],
  ])("reports nothing from %s", async (_name, data) => {
    const { code, report } = await verify(journey({ journeys: 5 }, data));
    expect(code).toBe(2);
    expect(report).toEqual({ error: expect.any(String), ok: false });
  });

  it("refuses another version, workspace or environment", async () => {
    expect((await verify(journey({ journeys: 1 }), { args: ["--version-id", workspace] })).code).toBe(2);
    expect((await verify(journey({ journeys: 1 }), { args: ["--workspace-id", funnel] })).code).toBe(2);
    const live = await runSaaSFunnelsCli(["funnels", "verify", funnel, "--environment", "production", "--json"], { env: {}, fetch: (() => { throw new Error("called"); }) as never });
    expect(JSON.parse(live.stdout).error).toContain("--environment test");
    expect((await verify({ error: "That Funnel wasn't found.", ok: false }, { status: 404 })).report.error).toBe("That Funnel wasn't found.");
  });
});
