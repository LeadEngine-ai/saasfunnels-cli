import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { getDeveloperToolSourceContract } from "../src/runtime-contracts.js";

const tempDirectories: string[] = [];

async function temporaryWorkspace() {
  const path = await mkdtemp(join(tmpdir(), "saasfunnels-cli-test-"));
  tempDirectories.push(path);
  return path;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

describe("SaaSFunnels CLI", () => {
  it.each([
    { args: [], env: {}, expected: "https://app.saasfunnels.com" },
    { args: [], env: { PREVENUE_API_BASE_URL: "https://app.saasfunnels.ai" }, expected: "https://app.saasfunnels.ai" },
    { args: [], env: { SAASFUNNELS_API_BASE_URL: "http://localhost:3002/", PREVENUE_API_BASE_URL: "https://app.saasfunnels.ai" }, expected: "http://localhost:3002" },
    { args: ["--api-base-url", "https://preview.example.com/"], env: { SAASFUNNELS_API_BASE_URL: "https://app.saasfunnels.ai" }, expected: "https://preview.example.com" },
  ])("initializes the expected canonical or explicitly overridden host: $expected", async ({ args, env, expected }) => {
    const cwd = await temporaryWorkspace();
    const result = await runSaaSFunnelsCli(["init", ...args], { cwd, env });
    expect(result.exitCode).toBe(0);
    const config = JSON.parse(await readFile(join(cwd, ".saasfunnels", "config.json"), "utf8"));
    expect(config.api_base_url).toBe(expected);
  });

  it("writes TypeScript types for a Funnel the app draws itself (LEA-2328)", async () => {
    const cwd = await temporaryWorkspace();
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const definition = {
      steps: [
        {
          content: [
            { key: "intro", kind: "text", text: "Before you go" },
            {
              fields: [
                { key: "reason", kind: "single_select", options: [{ key: "price", label: "Price" }, { key: "missing", label: "Missing a feature" }], required: true },
                { key: "details", kind: "long_text", required: false },
              ],
              key: "capture",
              kind: "capture",
            },
          ],
          key: "reason",
          navigation: [{ key: "continue_reason" }],
          title: "Why are you leaving?",
        },
        { content: [], key: "save_offer", navigation: [{ key: "accept" }, { key: "decline" }] },
      ],
    };
    const fetcher = vi.fn(async () => Response.json({ data: { definition }, ok: true }));
    const result = await runSaaSFunnelsCli(["funnels", "types", funnelId, "--out", "src/funnel-types.ts"], {
      cwd, env: { SAASFUNNELS_API_KEY: "fixture" }, fetch: fetcher,
    });
    expect(result.exitCode).toBe(0);
    expect(String((fetcher.mock.calls[0] as unknown as [string])[0])).toContain(`/api/developer-tools/funnels/${funnelId}/definition`);
    const source = await readFile(join(cwd, "src/funnel-types.ts"), "utf8");
    expect(source).toContain('export type FunnelStepKey = "reason" | "save_offer";');
    expect(source).toContain('  "reason": "price" | "missing";');
    expect(source).toContain('  "details"?: string;');
    expect(source).toContain('export type SaveOfferNavigationKey = "accept" | "decline";');
    expect((await runSaaSFunnelsCli(["funnels", "types", "nope"], { cwd })).exitCode).toBe(1);
  });

  it("checks the deployed app binding without writing or sending it (LEA-2927)", async () => {
    const cwd = await temporaryWorkspace();
    const id = "22222222-2222-4222-8222-222222222222";
    const args = ["funnels", "types", id];
    const path = "app.ts";
    const definition = {
      drawnByApp: true,
      trigger: { placementKey: "home", conditions: ["free"] },
      steps: [{
        key: "survey",
        title: "Feedback",
        content: [
          { kind: "text", key: "intro", text: "Hello" },
          { kind: "capture", key: "answers", fields: [{ kind: "long_text", key: "note", required: true }] },
        ],
        navigation: [{ key: "send", destination: { kind: "action", actionRef: { bindingKey: "save" } } }],
      }],
    };
    const fetch = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ data: { definition } }));
    const options = { cwd, env: { SAASFUNNELS_API_KEY: "fixture" }, fetch };
    const check = () => runSaaSFunnelsCli([...args, "--check", path, "--json"], options);
    expect((await check()).exitCode).toBe(2);
    expect((await runSaaSFunnelsCli([...args, "--out", path], options)).exitCode).toBe(0);
    const initial = await readFile(join(cwd, path), "utf8");
    definition.trigger.conditions = ["trial"];
    const step = definition.steps[0];
    step.title = "Your opinion";
    step.content[0].text = "Welcome";
    expect((await check()).exitCode).toBe(0);
    definition.trigger.placementKey = "settings";
    step.content[0].kind = "image";
    step.content[1].fields!.push({ kind: "integer", key: "count", required: true });
    step.navigation[0].destination.actionRef.bindingKey = "upgrade";
    const changed = await check();
    expect(changed.exitCode).toBe(1);
    expect(JSON.parse(changed.stdout).changes).toEqual([
      { binding: "placement", patch: "update", expected: "settings" },
      { binding: "component/survey/intro", patch: "update", expected: "image" },
      { binding: "field/survey/answers/count", patch: "add", expected: "integer" },
      { binding: "action/survey/send", patch: "update", expected: "upgrade" },
    ]);
    expect((await runSaaSFunnelsCli([...args, "--check", path, "--out", path], options)).exitCode).toBe(1);
    expect(await readFile(join(cwd, path), "utf8")).toBe(initial);
    for (const source of ["export type FunnelStepKey = 'survey';", initial.replaceAll(id, "other"), "// header\n// saasfunnels-binding-v1 {"]) {
      await writeFile(join(cwd, path), source);
      expect((await check()).exitCode).toBe(2);
    }
    for (const [, init] of fetch.mock.calls) {
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
    }
  });

  it.each([true, false])("reuses scoped workspace evidence without sending another catalog (current=%s)", async (currentRevision) => {
    const cwd = await temporaryWorkspace();
    const fetcher = vi.fn(async () => Response.json({ reused: true, currentRevision }));
    const result = await runSaaSFunnelsCli(["features", "handoff", "--repository-key", "example/app", "--repository-revision", "a".repeat(40), "--environment", "test", "--send"], {
      cwd, env: { SAASFUNNELS_API_KEY: "fixture" }, fetch: fetcher,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("No catalog was uploaded.");
    expect(result.stdout.includes("previous scan")).toBe(!currentRevision);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).searchParams.get("environment")).toBe("test");
    expect(new URL(url).searchParams.get("repositoryKey")).toBe("example/app");
    expect(init.body).toBeUndefined();
    expect(init.method).toBeUndefined();
  });

  it("distinguishes an unavailable evidence check from a missing catalog without exposing the response", async () => {
    const cwd = await temporaryWorkspace();
    const result = await runSaaSFunnelsCli(["features", "handoff", "--repository-key", "example/app", "--repository-revision", "a".repeat(40)], {
      cwd, env: { SAASFUNNELS_API_KEY: "fixture" }, fetch: async () => new Response("private provider payload", { status: 503 }),
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("could not be checked");
    expect(result.stderr).not.toContain("private provider payload");
  });

  it("does not silently replace an explicit missing file with historical evidence", async () => {
    const cwd = await temporaryWorkspace();
    const fetcher = vi.fn();
    const result = await runSaaSFunnelsCli(["features", "handoff", "--file", "missing.yaml", "--repository-key", "example/app", "--repository-revision", "a".repeat(40)], {
      cwd, env: { SAASFUNNELS_API_KEY: "fixture" }, fetch: fetcher,
    });
    expect(result.exitCode).toBe(2);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("exposes canonical help and a stable local verify contract", async () => {
    const help = await runSaaSFunnelsCli(["--help"]);
    const verified = await runSaaSFunnelsCli(["verify", "--json"]);
    const payload = JSON.parse(verified.stdout);

    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("SaaSFunnels CLI");
    expect(help.stdout).toContain("saasfunnels verify");
    expect(help.stdout).not.toContain("ENABLE_FUNNEL_WRITES");
    expect(help.stdout).not.toContain("--enable-funnel-writes");
    expect(help.stdout).not.toContain("PREVENUE_");
    expect(verified.exitCode).toBe(0);
    expect(payload).toMatchObject({
      checks: { source_contracts: { ok: true } },
      errors: [],
      ok: true,
    });
  });

  it("validates local events and redacts unsafe values", async () => {
    const cwd = await temporaryWorkspace();
    const validPath = join(cwd, "event.json");
    const unsafePath = join(cwd, "unsafe.json");
    await writeFile(
      validPath,
      `${JSON.stringify(getDeveloperToolSourceContract("direct").sample_payload)}\n`,
      "utf8",
    );
    await writeFile(
      unsafePath,
      `${JSON.stringify({
        event_name: "usage_limit_hit",
        properties: { api_token: "sk_test_123456789012345678901234" },
        timestamp: "2026-06-20T15:00:00.000Z",
      })}\n`,
      "utf8",
    );

    const valid = await runSaaSFunnelsCli(
      ["events", "validate", validPath, "--source", "direct", "--json"],
      { cwd },
    );
    const unsafe = await runSaaSFunnelsCli(
      ["events", "validate", unsafePath, "--json"],
      { cwd },
    );

    expect(valid.exitCode).toBe(0);
    expect(JSON.parse(valid.stdout)).toMatchObject({
      normalized_event: { account_id: "acct_123", event_name: "usage_limit_hit" },
      ok: true,
    });
    expect(unsafe.exitCode).toBe(1);
    expect(JSON.parse(unsafe.stdout).errors.map((issue: { code: string }) => issue.code)).toEqual(
      expect.arrayContaining(["missing_account_identity", "unsafe_field"]),
    );
    expect(`${unsafe.stdout}${unsafe.stderr}`).not.toContain(
      "sk_test_123456789012345678901234",
    );
  });

  it("generates only canonical handoff paths and content", async () => {
    const cwd = await temporaryWorkspace();
    const result = await runSaaSFunnelsCli(
      ["agent", "install", "--target", "codex"],
      { cwd },
    );
    const artifact = await readFile(
      join(cwd, ".agents/skills/saasfunnels-event-discovery/SKILL.md"),
      "utf8",
    );

    expect(result.exitCode).toBe(0);
    expect(artifact).toContain("<SAASFUNNELS_INGEST_KEY>");
    expect(artifact).toContain("SaaSFunnels Event Discovery");
    expect(artifact).not.toContain("PREVENUE_");
    /* The Funnel playbooks sit beside it as their own skill (LEA-2263). */
    const playbook = await readFile(
      join(cwd, ".agents/skills/saasfunnels-funnels/SKILL.md"),
      "utf8",
    );
    expect(playbook).toContain("name: saasfunnels-funnels");
    expect(playbook).toContain("## Add a cancellation save flow");
    expect(playbook).toContain("apply_funnel_changes");
  });

  it("accepts the documented legacy environment aliases without emitting them", async () => {
    const legacyKey = "pv_test_legacy_alias_secret_should_not_print";
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).authorization).toBe(
        `Bearer ${legacyKey}`,
      );
      return new Response(
        JSON.stringify({ data: { persisted: true, workflow_enqueued: true }, ok: true }),
        { headers: { "content-type": "application/json" }, status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await runSaaSFunnelsCli(["events", "send-test"], {
      env: {
        PREVENUE_API_BASE_URL: "https://legacy-host.invalid",
        PREVENUE_INGEST_API_KEY: legacyKey,
      },
      fetch: fetchImpl,
    });

    expect(result.exitCode).toBe(0);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(`${result.stdout}${result.stderr}`).not.toContain(legacyKey);
    expect(`${result.stdout}${result.stderr}`).not.toContain("PREVENUE_");
  });

  it("discovers Feature candidates locally without writing during a dry run", async () => {
    const cwd = await temporaryWorkspace();
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ dependencies: { next: "16.2.9" } }),
      "utf8",
    );
    await writeFile(
      join(cwd, "feature.ts"),
      'export const canExport = checkFeature("exports");\n',
      "utf8",
    );

    const result = await runSaaSFunnelsCli(
      ["features", "setup", "--root", "feature.ts", "--accept", "all", "--json"],
      { cwd },
    );
    const payload = JSON.parse(result.stdout);

    expect(result.exitCode).toBe(0);
    expect(payload.candidates).toContainEqual(expect.objectContaining({ suggestedKey: "exports" }));
    expect(payload.applied).toBe(false);
    await expect(readFile(join(cwd, ".saasfunnels/catalog.yaml"), "utf8")).rejects.toThrow();
  });
});
