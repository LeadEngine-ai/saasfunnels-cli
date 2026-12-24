import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});
async function app(files: Record<string, string>) {
  const cwd = await mkdtemp(join(tmpdir(), "measurement-scan-"));
  directories.push(cwd);
  execFileSync("git", ["init", "-q"], { cwd });
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), contents);
  }
  return cwd;
}
const workspaceId = "11111111-1111-4111-8111-111111111111";
async function discover(files: Record<string, string>, action = "report.export") {
  const fetch = vi.fn();
  const result = await runSaaSFunnelsCli(["events", "discover", "--action", action, "--json"], { cwd: await app(files), env: {}, fetch: fetch as never });
  expect(fetch).not.toHaveBeenCalled();
  return { code: result.exitCode, scan: JSON.parse(result.stdout) as Record<string, any> };
}

const analytics = `
export async function track(name: string, account: string, details: Record<string, string>) {
  await send({ event_name: name, account_id: account, properties: { action: "report.export", attempt_id: details.attemptId } });
}
function send(event: object) {
  return fetch("https://app.saasfunnels.com/api/events/ingest", { method: "POST", body: JSON.stringify(event) });
}`;
const route = (body: { failed?: string; success?: string; attempted?: string; blocked?: string }) => `
import { track } from "@/server/analytics";
export async function exportReport(account: string, attemptId: string) {
  ${body.attempted ?? ""}
  if (!planAllowsExport(account)) { ${body.blocked ?? ""} return { status: "upgrade" }; }
  try {
    const file = await build(account);
    ${body.success ?? ""}
    return { file };
  } catch (error) {
    ${body.failed ?? ""}
    throw error;
  }
}`;
const call = (step: string) => `await track("report_export_${step}", account, { attemptId });`;
const full = { attempted: call("attempted"), blocked: call("blocked"), failed: call("failed"), success: call("succeeded") };

describe("events discover", () => {
  it("follows the app's own wrapper and finds every path", async () => {
    const { code, scan } = await discover({ "server/analytics.ts": analytics, "server/reports.ts": route(full) });
    expect(code).toBe(0);
    expect(scan).toMatchObject({ change: null, steps: { attempted: "present", blocked: "present", completed: "present", failed: "present" }, unknown: [], verdict: "covered" });
    expect(scan.events).toHaveLength(4);
    expect(scan.events.every((event: any) => event.attempt_id && event.sent_from === "server" && event.symbol === "exportReport")).toBe(true);
    expect(scan.paths).toMatchObject({ entry: [{ file: "server/reports.ts", line: 3 }], failure: [{ event_name: "report_export_failed" }], gate: [{ line: 5 }], success: [{ line: 9 }] });
    expect(scan.next_check).toContain("doesn't prove events arrive");
  });

  it("points at the failure path nobody measures, and proposes one change", async () => {
    const { code, scan } = await discover({ "server/analytics.ts": analytics, "server/reports.ts": route({ ...full, failed: "" }) });
    expect(code).toBe(1);
    expect(scan.steps.failed).toBe("missing");
    expect(scan.change).toMatchObject({
      event_id: "report.export:<attempt_id>:<try>:failed", event_name: "report_export_failed", location: { file: "server/reports.ts", line: 10 },
      requires_approval: true, send_with: { file: "server/analytics.ts", symbol: "track" }, step: "failed",
    });
  });

  it("reads constants, conditions, PostHog and nested wrappers", async () => {
    const { scan } = await discover({
      "lib/names.ts": `export const EVENTS = { started: "report_export_started" } as const;`,
      "server/analytics.ts": `import { PostHog } from "posthog-node";
        const client = new PostHog("x");
        const emit = ({ name, user }: { name: string; user: string }) => client.capture({ distinctId: user, event: name });
        export function record(user: string, name: string) { return emit({ name, user }); }`,
      "server/reports.ts": `import { record as log } from "./analytics"; import { EVENTS } from "../lib/names";
        export async function exportReport(user: string) {
          log(user, EVENTS.started);
          const done = await build();
          log(user, done ? "report_export_completed" : "report_export_failed");
          return done;
        }`,
    });
    expect(scan.steps).toEqual({ attempted: "present", blocked: "no_gate_found", completed: "present", failed: "present" });
    expect(scan.verdict).toBe("covered");
  });

  it("keeps browser clicks apart from results", async () => {
    const { scan } = await discover({
      "app/api/reports/export/route.ts": `export async function POST() { const file = await build(); return Response.json({ file }); }`,
      "components/export-button.tsx": `"use client"; import posthog from "posthog-js";
        export function ExportReportButton() { return <button onClick={() => posthog.capture("report_export_clicked")}>Export</button>; }`,
    });
    expect(scan.steps).toMatchObject({ attempted: "browser_only", completed: "missing" });
    expect(scan.change).toMatchObject({ event_name: "report_export_succeeded", location: { file: "app/api/reports/export/route.ts" } });
  });

  it("uses the closest named code on each side", async () => {
    const { scan } = await discover({
      "components/export.tsx": `"use client"; export function exportReport() { return fetch("/x"); }`,
      "server/reports.ts": `export async function createReportExport() { return build(); }
        export async function declineReportExportRequest() { return refuse(); }`,
    });
    expect(scan.paths.entry.map((item: any) => item.symbol).sort()).toEqual(["createReportExport", "exportReport"]);
    expect(scan.change.location.symbol).toBe("createReportExport");
  });

  it("recognizes a renamed action instead of adding a second set of events", async () => {
    const { code, scan } = await discover({
      "server/analytics.ts": analytics,
      "server/reports.ts": route(full).replace("exportReport", "downloadReport").replaceAll("planAllowsExport", "planAllowsDownload"),
    }, "report.download");
    expect(code).toBe(0);
    expect(scan.change).toBeNull();
    expect(new Set(scan.events.map((event: any) => event.matched))).toEqual(new Set(["other_name"]));
  });

  it.each([
    ["an unsupported language", { "worker/export_report.py": "def export_report():\n  track('report_export_failed')", "server/reports.ts": route({ success: call("succeeded") }), "server/analytics.ts": analytics }, "unsupported_language"],
    ["an event name made at run time", { "server/reports.ts": `export async function exportReport(kind) { analytics.track("report_" + kind, {}); return 1; }` }, "dynamic_event_name"],
    ["no matching code", { "server/other.ts": "export function sendInvite() { return 1; }" }, "handler_not_found"],
    ["browser code only", { "components/export.tsx": `"use client"; export function ExportReport() { return <p />; }` }, "server_code_not_found"],
  ])("says unknown, never missing, for %s", async (_name, files, reason) => {
    const { code, scan } = await discover(files as Record<string, string>);
    expect(code).toBe(2);
    expect(scan.verdict).toBe("unknown");
    expect(scan.change).toBeNull();
    expect(Object.values(scan.steps)).not.toContain("missing");
    expect(scan.unknown.map((item: any) => item.code)).toContain(reason);
  });

  it("says unknown for the one step a function it can't follow might send", async () => {
    const { scan } = await discover({ "server/analytics.ts": analytics, "server/reports.ts": route({ ...full, failed: `metrics.push("report_export_failed");` }) });
    expect(scan.steps).toMatchObject({ completed: "present", failed: "unknown" });
    expect(scan.unknown).toMatchObject([{ code: "untraced_call", step: "failed" }]);
    expect(scan.change).toBeNull();
  });

  it("ignores tests, demos and sample data", async () => {
    const { scan } = await discover({
      "lib/sample.ts": `export const sample = { event_name: "report_export_failed", account_id: "a", properties: {} };`,
      "server/reports.test.ts": `track("report_export_failed", {});`,
      "server/reports.ts": `export async function exportReport() { return build(); }`,
    });
    expect(scan.events).toEqual([]);
  });

  it("needs an action and a repository", async () => {
    const outside = await mkdtemp(join(tmpdir(), "measurement-none-"));
    directories.push(outside);
    for (const args of [["events", "discover"], ["events", "discover", "--action", "Export Report"], ["events", "discover", "--action", "report.export"]])
      expect((await runSaaSFunnelsCli(args, { cwd: outside, env: {} })).exitCode).toBe(2);
  });
});

describe("doctor --coverage", () => {
  type Step = { mapping?: string; state: string };
  const coverage = (steps: Record<string, Step>, extra: Record<string, unknown> = {}) => ({
    contractVersion: "coverage-2026-12-24.1", goal: { action: "report.export" }, kind: "measurement_coverage",
    limitations: ["Counts include Test and Live together."], linkage: { state: "linked" }, measurementTask: null, workspaceId,
    steps: ["attempted", "blocked", "failed", "recovered", "completed", "billing"].map((step) => ({ events: steps[step]?.mapping ? [{ mapping: steps[step]!.mapping }] : [], state: steps[step]?.state ?? "missing", step })),
    ...extra,
  });
  async function doctor(files: Record<string, string>, body: unknown, { args = [], env = { SAASFUNNELS_API_KEY: "pv_live_example_key" }, status = 200 }: { args?: string[]; env?: Record<string, string>; status?: number } = {}) {
    const sent: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      sent.push(`${url} ${String(init?.body ?? "")}`);
      return String(url).endsWith("/workspace") ? Response.json({ data: { workspace_id: workspaceId } }) : Response.json(status === 200 ? { data: { coverage: body } } : { error: "No access." }, { status });
    });
    const result = await runSaaSFunnelsCli(["doctor", "--coverage", "--action", "report.export", "--json", ...args], { cwd: await app(files), env: { HOME: "/nonexistent", XDG_CONFIG_HOME: "/nonexistent", ...env }, fetch: fetch as never });
    return { check: JSON.parse(result.stdout) as Record<string, any>, code: result.exitCode, sent };
  }
  const observed = { state: "observed" };
  const code = { "server/analytics.ts": analytics, "server/reports.ts": route(full) };

  it("confirms only what arrived, and sends names but no code or paths", async () => {
    const { check, code: exit, sent } = await doctor(code, coverage({ attempted: observed, blocked: observed, completed: observed, failed: observed }));
    expect(exit).toBe(0);
    expect(check).toMatchObject({ change: null, verdict: "covered", workspace: { state: "checked", workspace_id: workspaceId } });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('"key":"report_export_failed"');
    expect(sent.join()).not.toMatch(/reports\.ts|analytics\.ts|exportReport|planAllows|line|server\//);
  });

  it("separates code present, observed, mapping incomplete and unknown", async () => {
    const { check, code: exit } = await doctor(
      { ...code, "server/reports.ts": route({ ...full, blocked: `metrics.push("report_export_blocked");` }) },
      coverage({ attempted: observed, blocked: { state: "missing" }, completed: { mapping: "needs_review", state: "observed" }, failed: { state: "declared" } }),
    );
    expect(exit).toBe(1);
    expect(Object.fromEntries(Object.entries(check.steps).map(([step, item]: any) => [step, item.finding]))).toEqual({ attempted: "event_observed", blocked: "unknown", completed: "mapping_incomplete", failed: "code_present" });
  });

  it("never proposes an event that already arrives from somewhere else", async () => {
    const { check } = await doctor({ ...code, "server/reports.ts": route({ ...full, failed: "" }) }, coverage({ attempted: observed, blocked: observed, completed: observed, failed: observed }));
    expect(check).toMatchObject({ change: null, verdict: "covered" });
    expect(check.steps.failed.detail).toContain("wasn't found here");
    const missing = await doctor({ ...code, "server/reports.ts": route({ ...full, failed: "" }) }, coverage({ attempted: observed, blocked: observed, completed: observed }));
    expect(missing).toMatchObject({ check: { change: { event_name: "report_export_failed" }, verdict: "missing" }, code: 1 });
  });

  it("treats no recent traffic as unknown, not lost", async () => {
    const { check, code: exit } = await doctor(code, coverage({ attempted: observed, blocked: observed, completed: { state: "stale" }, failed: { state: "declared" } }));
    expect(exit).toBe(2);
    expect(check).toMatchObject({ change: null, verdict: "unknown" });
  });

  it("still shows the code without a key, and calls nothing confirmed", async () => {
    const { check, code: exit, sent } = await doctor(code, null, { env: {} });
    expect(exit).toBe(2);
    expect(sent).toEqual([]);
    expect(check).toMatchObject({ steps: { completed: { finding: "code_present", workspace: "not_checked" } }, workspace: { state: "not_checked", workspace_id: null } });
    expect((await doctor(code, null, { status: 403 })).check.workspace.reason).toBe("No access.");
  });

  it("reports nothing from another workspace, action or version", async () => {
    expect((await doctor(code, coverage({}), { args: ["--workspace-id", "22222222-2222-4222-8222-222222222222"] })).sent).toHaveLength(1);
    for (const extra of [{ workspaceId: "22222222-2222-4222-8222-222222222222" }, { goal: { action: "csv.import" } }, { contractVersion: "coverage-2027-01-01.1" }]) {
      const { check, code: exit } = await doctor(code, coverage({ completed: observed }, extra));
      expect(exit).toBe(2);
      expect(Object.keys(check)).toEqual(["error", "ok"]);
    }
  });
});
