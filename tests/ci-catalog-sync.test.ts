import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import type { AgentCommandRunner } from "../src/agent-mcp.js";
import { CATALOG_SYNC_WORKFLOW_PATH, parseGitHubRemote, renderCatalogSyncWorkflow } from "../src/ci-catalog-sync.js";
import { runSaaSFunnelsCli } from "../src/cli.js";
import { SAASFUNNELS_CLI_VERSION } from "../src/identity.js";
import { credentialsPath } from "../src/login.js";

/* LEA-2401: `ci catalog-sync` turns on automatic catalog sync in one go. */

const base = "https://app.example.test";
const key = "pv_live_CaTaLoGs_" + "k".repeat(43);

function api(tokenReplies: Array<{ status?: number; body: Record<string, unknown> }> = []) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fetch = vi.fn(async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ body: init?.body ? JSON.parse(String(init.body)) : {}, path: url.pathname });
    const reply =
      url.pathname === "/api/cli/auth/device"
        ? { body: { device_code: "d".repeat(43), expires_in: 600, interval: 5, user_code: "BCDF-GHJK", verification_uri: `${base}/cli/connect`, verification_uri_complete: `${base}/cli/connect?code=BCDF-GHJK` } }
        : url.pathname === "/api/cli/auth/token"
          ? tokenReplies.shift() ?? { status: 400, body: { error: "authorization_pending" } }
          : { status: 404, body: {} };
    return new Response(JSON.stringify(reply.body), { status: (reply as { status?: number }).status ?? 200 });
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

function commands(input: { cwd: () => string; remote?: string | null; gh?: "missing" | "signed_out" | "ok"; secretFails?: boolean }) {
  const calls: Array<{ args: string[]; input?: string }> = [];
  const run = vi.fn<AgentCommandRunner>(async (command, args, options) => {
    calls.push({ args: [command, ...args], input: options.input });
    const ok = (stdout = "") => ({ exitCode: 0, stderr: "", stdout });
    if (command === "git" && args[0] === "remote")
      return input.remote === null ? { exitCode: 2, stderr: "error: No such remote 'origin'", stdout: "" } : ok(`${input.remote ?? "git@github.com:acme/app.git"}\n`);
    if (command === "git" && args[0] === "rev-parse") return ok(`${input.cwd()}\n`);
    if (command === "gh") {
      if (input.gh === "missing") return null;
      if (args[0] === "--version") return ok("gh version 2.80.0\n");
      if (args[0] === "auth") return input.gh === "signed_out" ? { exitCode: 1, stderr: "You are not logged into any GitHub hosts.", stdout: "" } : ok();
      if (args[0] === "repo") return ok("trunk\n");
      if (args[0] === "secret") return input.secretFails ? { exitCode: 1, stderr: "HTTP 403", stdout: "" } : ok();
    }
    return { exitCode: 1, stderr: "unexpected", stdout: "" };
  });
  return { calls, run };
}

describe("ci catalog-sync workflow and remotes", () => {
  it("carries explicit free plan mappings to both workflow modes", () => {
    const text = renderCatalogSyncWorkflow({
      cliVersion: SAASFUNNELS_CLI_VERSION, defaultBranch: "main", sources: ["pricing.ts"],
      freePlans: ["reader=pro:stripe.price.pro", "reader=pro:stripe.price.annual"],
    });
    expect(parse(text).jobs["catalog-sync"].steps[2].run)
      .toContain('--free-plan reader=pro:stripe.price.pro,reader=pro:stripe.price.annual "${MODE}"');
  });

  it("renders the paths, the default branch, the pinned version and keep-prices", () => {
    const text = renderCatalogSyncWorkflow({
      cliVersion: "0.20.0",
      defaultBranch: "trunk",
      keepPrices: ["launch", "grow"],
      sources: ["lib/pricing.ts", "config/plans.json"],
    });
    const workflow = parse(text);
    expect(workflow.on.pull_request.paths).toEqual(["lib/pricing.ts", "config/plans.json"]);
    expect(workflow.on.push).toEqual({ branches: ["trunk"], paths: ["lib/pricing.ts", "config/plans.json"] });
    expect(workflow.on).toHaveProperty("workflow_dispatch");
    expect(workflow.permissions).toEqual({ contents: "read" });
    const step = workflow.jobs["catalog-sync"].steps[2];
    expect(step.env.SAASFUNNELS_API_KEY).toBe("${{ secrets.SAASFUNNELS_CATALOG_SYNC_KEY }}");
    expect(step.run).toContain(
      'npx --yes saasfunnels@0.20.0 catalog sync --source lib/pricing.ts,config/plans.json --keep-prices launch,grow "${MODE}"',
    );
    expect(step.run).toContain("exit 1");
    expect(text).not.toContain("--api-base-url");
    expect(renderCatalogSyncWorkflow({ cliVersion: "0.20.0", defaultBranch: "main", sources: ["my plans.ts"] })).toContain(
      "--source 'my plans.ts'",
    );
  });

  it("reads owner/name from https and ssh GitHub remotes only", () => {
    expect(parseGitHubRemote("https://github.com/acme/app.git")).toBe("acme/app");
    expect(parseGitHubRemote("https://github.com/acme/app")).toBe("acme/app");
    expect(parseGitHubRemote("git@github.com:acme/app.git")).toBe("acme/app");
    expect(parseGitHubRemote("ssh://git@github.com/acme/my.app.git")).toBe("acme/my.app");
    expect(parseGitHubRemote("https://gitlab.com/acme/app.git")).toBeNull();
    expect(parseGitHubRemote("git@bitbucket.org:acme/app.git")).toBeNull();
    expect(parseGitHubRemote("https://github.com.evil.test/acme/app")).toBeNull();
  });
});

describe("saasfunnels ci catalog-sync", () => {
  let cwd: string;
  let configDir: string;
  let env: Record<string, string>;
  let clock: number;
  const sleep = async (ms: number) => { clock += ms; };
  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "sf-ci-sync-"));
    configDir = await mkdtemp(join(tmpdir(), "sf-ci-config-"));
    env = { DISPLAY: ":0", SAASFUNNELS_API_BASE_URL: base, SAASFUNNELS_CONFIG_DIR: configDir };
    await mkdir(join(cwd, "lib"), { recursive: true });
    await writeFile(join(cwd, "lib", "pricing.ts"), 'export const plans = [{ name: "Launch", price: "price_1AbCdEfGhIjKlMnOp" }];\n');
    clock = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(cwd, { force: true, recursive: true });
    await rm(configDir, { force: true, recursive: true });
  });

  it("writes the workflow, gets a catalog sync key, and saves it as a secret through stdin", async () => {
    const server = api([{ body: { api_key: key, scopes: ["developer:read", "funnels:author"], workspace: { name: "Acme" } } }]);
    const gh = commands({ cwd: () => cwd });
    const openBrowser = vi.fn(async () => undefined);
    const prompt = vi.fn(async (_message: string) => "");
    const result = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--keep-prices", "launch"], {
      cwd, env, fetch: server.fetch, openBrowser, prompt, runCommand: gh.run, sleep,
    });
    expect(result.exitCode).toBe(0);
    expect(prompt.mock.calls[0]![0]).toContain("Save it as the GitHub secret SAASFUNNELS_CATALOG_SYNC_KEY in acme/app? [Y/n]");
    expect(server.calls[0]).toMatchObject({
      path: "/api/cli/auth/device",
      body: { client_version: SAASFUNNELS_CLI_VERSION, purpose: "catalog_sync", repository: "acme/app" },
    });
    expect(server.calls.find((call) => call.path === "/api/cli/auth/token")?.body).toEqual({ device_code: "d".repeat(43) });
    expect(openBrowser).toHaveBeenCalledWith(`${base}/cli/connect?code=BCDF-GHJK`);
    const secret = gh.calls.find((call) => call.args[1] === "secret")!;
    expect(secret.args).toEqual(["gh", "secret", "set", "SAASFUNNELS_CATALOG_SYNC_KEY", "--repo", "acme/app"]);
    expect(secret.input).toBe(key);
    expect(gh.calls.flatMap((call) => call.args).join(" ")).not.toContain(key);
    expect(result.stdout + result.stderr).not.toContain(key);
    await expect(stat(credentialsPath(env))).rejects.toThrow();

    const workflow = await readFile(join(cwd, CATALOG_SYNC_WORKFLOW_PATH), "utf8");
    expect(workflow).toContain(`saasfunnels@${SAASFUNNELS_CLI_VERSION} catalog sync --source lib/pricing.ts --keep-prices launch`);
    expect(workflow).toContain(`--api-base-url ${base}`);
    expect(parse(workflow).on.push.branches).toEqual(["trunk"]);
    expect(result.stdout).toContain("Saved the GitHub secret SAASFUNNELS_CATALOG_SYNC_KEY in acme/app.");
    expect(result.stdout).toContain(`Commit and push ${CATALOG_SYNC_WORKFLOW_PATH} to turn it on.`);
    expect(result.stdout).toContain("Nothing is published");
  });

  it("stops before any network call when GitHub CLI is missing or signed out", async () => {
    for (const state of ["missing", "signed_out"] as const) {
      const server = api();
      const result = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--yes"], {
        cwd, env, fetch: server.fetch, runCommand: commands({ cwd: () => cwd, gh: state }).run, sleep,
      });
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("Install GitHub CLI (https://cli.github.com) and run gh auth login, then run this again.");
      expect(server.fetch).not.toHaveBeenCalled();
      await expect(stat(join(cwd, CATALOG_SYNC_WORKFLOW_PATH))).rejects.toThrow();
    }
  });

  it("refuses a remote that isn't on GitHub, and says which files it looked for when there are none", async () => {
    const gitlab = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts"], {
      cwd, env, runCommand: commands({ cwd: () => cwd, remote: "git@gitlab.com:acme/app.git" }).run,
    });
    expect(gitlab.exitCode).toBe(2);
    expect(gitlab.stderr).toContain("isn't on github.com");

    await rm(join(cwd, "lib"), { force: true, recursive: true });
    const none = await runSaaSFunnelsCli(["ci", "catalog-sync"], { cwd, env, runCommand: commands({ cwd: () => cwd }).run });
    expect(none.exitCode).toBe(2);
    expect(none.stderr).toContain(".saasfunnels/plan-sources.json");
    expect(none.stderr).toContain("--source");
  });

  it("finds the pricing file the way plans discover does", async () => {
    const result = await runSaaSFunnelsCli(["ci", "catalog-sync", "--dry-run"], { cwd, env, runCommand: commands({ cwd: () => cwd }).run });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Pricing files: lib/pricing.ts");
  });

  it("without --yes and without a terminal, writes the workflow and stops before asking for a key", async () => {
    const server = api();
    const gh = commands({ cwd: () => cwd });
    const result = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts"], { cwd, env, fetch: server.fetch, runCommand: gh.run, sleep });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("ci catalog-sync --yes");
    expect(server.fetch).not.toHaveBeenCalled();
    expect(await readFile(join(cwd, CATALOG_SYNC_WORKFLOW_PATH), "utf8")).toContain("name: SaaSFunnels catalog sync");

    /* --yes runs on: the same workflow is already set up, and the run waits
       for the approval and finishes on its own, with no rerun (LEA-2430). */
    const resumed = api([
      { status: 400, body: { error: "authorization_pending" } },
      { status: 400, body: { error: "authorization_pending" } },
      { body: { api_key: key, workspace: { name: "Acme" } } },
    ]);
    const done = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--yes", "--json"], {
      cwd, env, fetch: resumed.fetch, runCommand: gh.run, sleep,
    });
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain("BCDF-GHJK");
    expect(resumed.calls.filter((call) => call.path === "/api/cli/auth/device")).toHaveLength(1);
    await expect(stat(join(cwd, ".saasfunnels", "catalog-sync-pending.json"))).rejects.toThrow();
    const last = JSON.parse(done.stdout.trim().split("\n").pop()!);
    expect(last).toMatchObject({ event: "catalog_sync_ready", ok: true, repository: "acme/app", secret: { saved: true } });
    expect(done.stdout).not.toContain(key);
  });


  it("gives an expired approval code one fresh code and keeps waiting (LEA-2430)", async () => {
    const server = api([
      { status: 400, body: { error: "expired_token" } },
      { status: 400, body: { error: "authorization_pending" } },
      { body: { api_key: key, workspace: { name: "Acme" } } },
    ]);
    const gh = commands({ cwd: () => cwd });
    const done = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--yes"], {
      cwd, env, fetch: server.fetch, runCommand: gh.run, sleep,
    });
    expect(done.exitCode).toBe(0);
    expect(done.stdout).toContain("That code expired, so here's a new one.");
    expect(server.calls.filter((call) => call.path === "/api/cli/auth/device")).toHaveLength(2);
    expect(gh.calls.some((call) => call.args.slice(0, 3).join(" ") === "gh secret set")).toBe(true);

    const again = api([
      { status: 400, body: { error: "expired_token" } },
      { status: 400, body: { error: "expired_token" } },
    ]);
    const expired = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--yes"], {
      cwd, env, fetch: again.fetch, runCommand: gh.run, sleep,
    });
    expect(expired.exitCode).toBe(1);
    expect(expired.stderr).toContain("The approval code expired.");
    expect(again.calls.filter((call) => call.path === "/api/cli/auth/device")).toHaveLength(2);
  });
  it("stops when the merchant says no, and never overwrites a different workflow without --force", async () => {
    const server = api();
    const declined = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts"], {
      cwd, env, fetch: server.fetch, prompt: async () => "n", runCommand: commands({ cwd: () => cwd }).run,
    });
    expect(declined.exitCode).toBe(2);
    expect(declined.stderr).toContain("Nothing was saved to GitHub");
    expect(server.fetch).not.toHaveBeenCalled();

    await writeFile(join(cwd, CATALOG_SYNC_WORKFLOW_PATH), "name: mine\n");
    const kept = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--yes"], {
      cwd, env, fetch: server.fetch, runCommand: commands({ cwd: () => cwd }).run,
    });
    expect(kept.exitCode).toBe(2);
    expect(kept.stderr).toContain("Add --force to replace it");
    expect(await readFile(join(cwd, CATALOG_SYNC_WORKFLOW_PATH), "utf8")).toBe("name: mine\n");
  });

  it("--dry-run prints the workflow and changes nothing", async () => {
    const gh = commands({ cwd: () => cwd });
    const server = api();
    const result = await runSaaSFunnelsCli(["ci", "catalog-sync", "--source", "lib/pricing.ts", "--dry-run"], {
      cwd, env, fetch: server.fetch, runCommand: gh.run,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd");
    expect(result.stdout).toContain(`saasfunnels@${SAASFUNNELS_CLI_VERSION} catalog sync --source lib/pricing.ts`);
    expect(server.fetch).not.toHaveBeenCalled();
    expect(gh.calls.some((call) => call.args[1] === "secret" || call.args[1] === "auth")).toBe(false);
    await expect(stat(join(cwd, CATALOG_SYNC_WORKFLOW_PATH))).rejects.toThrow();
  });

  it("is listed in --help", async () => {
    expect((await runSaaSFunnelsCli(["--help"], { env })).stdout).toContain("ci catalog-sync");
  });
});
