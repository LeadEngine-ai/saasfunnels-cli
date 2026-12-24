import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});
const listPath = ".saasfunnels/measurement.json";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" });
async function write(cwd: string, files: Record<string, string>) {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), contents);
  }
}
const fetchSpy = vi.fn();
async function run(cwd: string, flags: string[] = [], env: Record<string, string> = {}) {
  const result = await runSaaSFunnelsCli(["ci", "measurement-check", ...flags, "--json"], { cwd, env, fetch: fetchSpy as never });
  expect(fetchSpy).not.toHaveBeenCalled();
  return { code: result.exitCode, data: JSON.parse(result.stdout || "{}") as Record<string, any> };
}
const text = (cwd: string, flags: string[] = []) => runSaaSFunnelsCli(["ci", "measurement-check", ...flags], { cwd, env: {}, fetch: fetchSpy as never });

const analytics = `
export async function track(name: string, account: string, details: Record<string, string>) {
  await send({ event_name: name, account_id: account, properties: { action: "report.export", attempt_id: details.attemptId } });
}
function send(event: object) {
  return fetch("https://app.saasfunnels.com/api/events/ingest", { method: "POST", body: JSON.stringify(event) });
}`;
const succeeded = `await track("report_export_succeeded", account, { attemptId });`;
const route = (success = succeeded, imports = "") => `
import { track } from "@/server/analytics";
${imports}
export async function exportReport(account: string, attemptId: string) {
  await track("report_export_attempted", account, { attemptId });
  try {
    const file = await build(account);
    ${success}
    return { file };
  } catch (error) {
    await track("report_export_failed", account, { attemptId });
    throw error;
  }
}`;

/** main holds the app and its approved list; a feature branch is checked out. */
async function app() {
  const cwd = await mkdtemp(join(tmpdir(), "measurement-check-"));
  directories.push(cwd);
  git(cwd, "init", "-q", "-b", "main");
  await write(cwd, { "server/analytics.ts": analytics, "server/reports.ts": route() });
  const approved = await run(cwd, ["--approve", "--action", "report.export", "--used-by", "Export upgrade Funnel, Weekly export goal"]);
  expect(approved.code).toBe(0);
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "app");
  git(cwd, "checkout", "-qb", "feature");
  return cwd;
}
const base = ["--base", "main"];

describe("ci measurement-check (LEA-3005)", () => {
  it("passes unchanged code, and running it again leaves the list alone", async () => {
    const cwd = await app();
    const before = await readFile(join(cwd, listPath), "utf8");
    expect(before).not.toMatch(/"line"/);
    for (let index = 0; index < 2; index += 1)
      expect(await run(cwd, base)).toMatchObject({ code: 0, data: { changes: [], checked: ["report.export"], list_edited: false, verdict: "unchanged" } });
    expect(await readFile(join(cwd, listPath), "utf8")).toBe(before);
    expect(git(cwd, "status", "--short")).toBe("");
  });

  it("names a removed event and what relies on it, without blocking, and clears once it's back", async () => {
    const cwd = await app();
    await write(cwd, { "server/reports.ts": route("") });
    const { code, data } = await run(cwd, base);
    expect(code).toBe(0);
    expect(data.verdict).toBe("needs_a_look");
    expect(data.changes).toEqual([expect.objectContaining({
      event_name: "report_export_succeeded", files: ["server/reports.ts"], kind: "not_found", step: "completed",
      used_by: ["Export upgrade Funnel", "Weekly export goal"], warning: true,
    })]);
    const { stdout } = await text(cwd, base);
    expect(stdout).toContain("This change may stop an event you rely on.");
    expect(stdout).toContain("Used by: Export upgrade Funnel, Weekly export goal");
    expect(stdout).toContain("--approve --action report.export");
    await write(cwd, { "server/reports.ts": route() });
    expect((await run(cwd, base)).data).toMatchObject({ changes: [], verdict: "unchanged" });
  });

  it("recognizes a moved handler as harmless", async () => {
    const cwd = await app();
    await rm(join(cwd, "server/reports.ts"));
    await write(cwd, { "server/exports/report.ts": route() });
    const { data } = await run(cwd, base);
    expect(data.verdict).toBe("unchanged");
    expect(data.changes).toHaveLength(3);
    expect(data.changes.every((item: any) => item.kind === "moved" && !item.warning && item.files[0] === "server/exports/report.ts")).toBe(true);
  });

  it("doesn't call it lost when the event goes through code it can't follow", async () => {
    const cwd = await app();
    await write(cwd, { "server/reports.ts": route(`telemetry.push("report_export_succeeded", account);`, `import { telemetry } from "@acme/telemetry";`) });
    const { data } = await run(cwd, base);
    expect(data.verdict).toBe("unclear");
    expect(data.changes).toEqual([expect.objectContaining({ event_name: "report_export_succeeded", kind: "unclear", warning: false })]);
    expect((await text(cwd, base)).stdout).toContain("Check by hand:");
  });

  it("doesn't call it lost when the action's code isn't here any more", async () => {
    const cwd = await app();
    await rm(join(cwd, "server/reports.ts"));
    const { data } = await run(cwd, base);
    expect(data.verdict).toBe("unclear");
    expect(data.changes.every((item: any) => item.kind === "unclear")).toBe(true);
  });

  it("doesn't call it lost when there are more events than it can list", async () => {
    const cwd = await app();
    const many = Array.from({ length: 45 }, (_, index) => `
export async function start${index}(account: string, attemptId: string) {
  await track("report_export_attempted", account, { attemptId });
}`).join("\n");
    await write(cwd, { "server/more.ts": `import { track } from "@/server/analytics";\n${many}` });
    const { data } = await run(cwd, base);
    expect(data.verdict).toBe("unclear");
    expect(data.changes.filter((item: any) => item.warning)).toEqual([]);
  });

  it("tells a renamed event from a missing one", async () => {
    const cwd = await app();
    await write(cwd, { "server/reports.ts": route(`await track("report_export_completed", account, { attemptId });`) });
    const { data } = await run(cwd, base);
    expect(data.changes).toEqual([expect.objectContaining({ event_name: "report_export_succeeded", kind: "renamed" })]);
    expect(data.changes[0].detail).toContain("report_export_completed");
  });

  it("uses the list on the base branch, so a change can't approve itself", async () => {
    const cwd = await app();
    await write(cwd, { "server/reports.ts": route("") });
    expect((await run(cwd, ["--approve", "--action", "report.export"])).code).toBe(0);
    expect((await run(cwd)).data.verdict).toBe("unchanged");
    expect((await run(cwd, base)).data).toMatchObject({ list_edited: true, verdict: "needs_a_look" });
    expect((await text(cwd, base)).stdout).toContain("merging it approves it");
    /* The names it's used by carry over when the list is approved again. */
    expect(JSON.parse(await readFile(join(cwd, listPath), "utf8")).actions[0].used_by).toEqual(["Export upgrade Funnel", "Weekly export goal"]);
  });

  it("needs no key on a fork, and never changes the list in an automated run", async () => {
    const cwd = await app();
    const env = { CI: "true", GITHUB_ACTIONS: "true" };
    expect((await run(cwd, base, env)).code).toBe(0);
    const before = await readFile(join(cwd, listPath), "utf8");
    for (const flag of ["--approve", "--remove"]) expect((await run(cwd, [flag, "--action", "report.export"], env)).code).toBe(2);
    expect(await readFile(join(cwd, listPath), "utf8")).toBe(before);
  });

  it("removes an action customers no longer have", async () => {
    const cwd = await app();
    expect((await run(cwd, ["--remove", "--action", "report.export"])).data).toMatchObject({ removed: true });
    expect((await run(cwd)).data).toMatchObject({ checked: [], verdict: "unchanged" });
    expect((await run(cwd, ["--remove", "--action", "report.export"])).code).toBe(2);
  });

  it("explains a check that couldn't run, and passes a base with no list yet", async () => {
    const cwd = await app();
    expect((await run(cwd, ["--base", "origin/main"])).data.error).toContain("fetch-depth: 0");
    for (const ref of ["--upload-pack=x", "main..feature", "main;ls"]) expect((await run(cwd, [`--base=${ref}`])).code).toBe(2);
    git(cwd, "checkout", "-q", "--orphan", "empty");
    git(cwd, "rm", "-rq", "--cached", ".");
    git(cwd, "commit", "-q", "--allow-empty", "-m", "empty");
    expect(await run(cwd, ["--base", "empty"])).toMatchObject({ code: 0, data: { verdict: "nothing_approved" } });
    await write(cwd, { [listPath]: "{}" });
    expect((await run(cwd)).data.error).toContain("Restore it from Git");
    await rm(join(cwd, listPath));
    expect((await run(cwd)).code).toBe(2);
    expect((await run(cwd, ["--approve", "--action", "invoice.pay"])).data.error).toContain("nothing to keep");
  });

  it("prints a workflow that needs no secrets, and writes nothing", async () => {
    const cwd = await app();
    const { exitCode, stdout } = await text(cwd, ["--print-workflow"]);
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/actions\/checkout@[0-9a-f]{40}/);
    expect(stdout).toContain('--base "origin/${BASE_REF}"');
    expect(stdout).not.toMatch(/secrets\.|pull_request_target|contents: write/);
    expect(git(cwd, "status", "--short")).toBe("");
  });
});
