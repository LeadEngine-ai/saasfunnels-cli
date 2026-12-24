import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const funnelId = "33333333-3333-4333-8333-333333333333";
const other = "22222222-2222-4222-8222-222222222222";
const app = "https://app.saasfunnels.com";
const open = (next: string, { origin = app, workspace = workspaceId } = {}) => `${origin}/api/workspaces/open?${new URLSearchParams({ next, workspace })}`;
const studio = open(`/app/funnels/${funnelId}?tab=build`);
const settings = open("/app/settings/integrations/web-sdk");
const site = "https://app.example.com";
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const secret = "pv_web_abcdefgh_0123456789abcdef";

type Json = Record<string, any>;
const route = (environment: string, change: Json = {}) => ({ answerObserved: false, displayObserved: false, environment, installationId: `app-${environment}`, routing: "automatic", ...change });
const funnel = (change: Json = {}) => ({
  detail: "report_ready is set to open this Funnel.", draftRevision: 3, entry: { eventKey: "report_ready", kind: "event", placementKey: "report" }, funnelId, funnelName: "Report offer",
  remoteEdits: [], repair: null, routes: [route("test")], state: "ready", studioUrl: studio, ...change,
});
/* A Funnel on a website: no app is connected through its own server. */
const website = funnel({ detail: "This Funnel opens from who sees it and where, not from an event in the app.", routes: [], state: "unknown" });
/* A Funnel that opens on a page. The app never lists routes for it, and says
   this for any draft without a Test of its own, even one that already sells. */
const page = funnel({
  detail: "The app doesn't send website.route yet.", entry: { eventKey: "website.route", kind: "event", placementKey: "guest-purchase" },
  repair: { href: null, label: "Get the code for website.route with propose_funnel_entry_installation, then run it once in Test." }, routes: [], state: "needs_repair",
});
const shown = funnel({ routes: [route("test", { displayObserved: true })] });
const broken = (environment = "test") => funnel({ repair: { href: open("/app/setup?repair=report_ready"), label: `Turn on report_ready for the ${environment === "test" ? "Test" : "Live"} app in Setup.` }, routes: [route(environment, { routing: "app_managed" })], state: "needs_repair" });
const code = (change: Json = {}) => ({ allowed_sites: [site], client_key: secret, installation_id: other, last_failure_at: null, last_seen_at: null, last_seen_site: null, snippet: `<script data-key="${secret}"></script>`, status: "connected", ...change });
const status = (codes: Json[] = [code()], change: Json = {}) => ({ install_codes: codes, installed: true, last_seen_at: null, last_seen_page: "/private/page", settings_url: settings, site: "app.example.com", workspace_id: workspaceId, ...change });

let cwd: string;
beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "measurement-installation-"));
  execFileSync("git", ["init", "-q"], { cwd });
  await writeFile(join(cwd, "reports.ts"), "export async function exportReport() { return build(); }");
});
afterAll(() => rm(cwd, { force: true, recursive: true }));

type Asked = { args?: string[]; env?: Json; events?: string; installation?: unknown; source?: string; status?: unknown };
async function run({ args = ["--funnel-id", funnelId, "--site", site, "--environment", "test"], env = {}, events = "observed", installation = website, source = "ok", status: reply = status() }: Asked = {}, json = true) {
  const sent: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method} ${url.replace(app, "")} ${String(init?.body ?? "")}`);
    if (url.endsWith("/workspace")) return Response.json({ data: { workspace_id: workspaceId } });
    if (url.endsWith("/install-status")) return reply ? Response.json({ data: reply }) : Response.json({ error: "No access." }, { status: 403 });
    return Response.json({ data: { coverage: {
      contractVersion: "coverage-2026-12-24.1", goal: { action: "report.export" }, installation, kind: "measurement_coverage", limitations: [], linkage: { state: "linked" }, measurementTask: null,
      sources: [{ source: "installation", state: source }], workspaceId,
      steps: ["attempted", "blocked", "failed", "recovered", "completed", "billing"].map((step) => ({ events: [], state: events, step })),
    } } });
  });
  const result = await runSaaSFunnelsCli(["doctor", "--coverage", "--action", "report.export", ...(json ? ["--json"] : []), ...args], {
    cwd, env: { HOME: "/nonexistent", SAASFUNNELS_API_KEY: "pv_live_example_key", XDG_CONFIG_HOME: "/nonexistent", ...env }, fetch: fetch as never,
  });
  return { check: (json ? JSON.parse(result.stdout) : {}) as Json, exit: result.exitCode, sent, text: result.stdout };
}

describe("doctor --coverage --funnel-id (LEA-2997)", () => {
  it("keeps events, the site and the Funnel's showings apart, and the exit code about events", async () => {
    const { check, exit, sent } = await run();
    expect(exit).toBe(0);
    expect(check).toMatchObject({ verdict: "covered", installation: { environment: "test", site: { address: site, last_seen_at: null, state: "not_seen" }, shown: [{ environment: "test", finished: null, state: "unknown" }], funnel: { name: "Report offer", state: "unknown" } } });
    expect(sent.map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual(["GET /api/developer-tools/workspace", "POST /api/developer-tools/measurement/coverage", "GET /api/developer-tools/setup/install-status"]);
    expect(sent[1]).toContain(`"funnel_id":"${funnelId}"`);
    expect(sent.join()).not.toContain("app.example.com");
    const seen = await run({ events: "missing", installation: shown, status: status([code({ last_seen_at: daysAgo(2), last_seen_site: "https://www.app.example.com" })]) });
    expect(seen).toMatchObject({ check: { verdict: "missing", installation: { fix: null, shown: [{ finished: false, state: "shown" }], site: { state: "installed" } } }, exit: 1 });
  });

  it.each<[string, Asked]>([
    ["no site was named", { args: ["--funnel-id", funnelId, "--environment", "test"] }],
    ["no environment was named", { args: ["--funnel-id", funnelId, "--site", site] }],
    ["the install status couldn't be read", { status: null }],
    ["the install status is for another workspace", { status: status([code()], { workspace_id: other }) }],
    ["the code last ran on another site", { status: status([code({ last_seen_at: daysAgo(1), last_seen_site: "https://example.com" })], { last_seen_at: daysAgo(1) }) }],
    ["something was seen in the workspace, such as an app with its own server", { status: status([], { last_seen_at: daysAgo(1) }) }],
    ["a signed-in app runs through its own server and the only install code is for another site", { status: status([code({ allowed_sites: ["https://example.com"] })], { last_seen_at: daysAgo(1) }) }],
    ["an app is connected through its own server but nobody has opened it yet", { installation: funnel(), status: status([]) }],
    ["someone saw this Funnel, so SaaSFunnels ran somewhere", { installation: shown }],
    ["an install code was refused on a site", { status: status([code({ allowed_sites: [], last_failure_at: daysAgo(1) })]) }],
    ["the list of install codes may be cut", { status: status(Array.from({ length: 20 }, () => code({ allowed_sites: [] }))) }],
    ["the list of sites may be cut", { status: status([code({ allowed_sites: Array.from({ length: 50 }, (_, index) => `https://${index}.example.com`) })]) }],
    ["the reply leaves out when it was seen", { status: status([code()], { last_seen_at: undefined }) }],
    ["it last ran there long ago", { status: status([code({ last_seen_at: daysAgo(45), last_seen_site: site })]) }],
  ])("says unknown and suggests no install when %s", async (_name, asked) => {
    const { check, exit } = await run(asked);
    expect(exit).toBe(0);
    expect(check.installation).toMatchObject({ fix: null, site: { state: "unknown" } });
  });

  it("suggests an install only on the named site and environment, for a Funnel it confirmed", async () => {
    expect((await run()).check.installation.fix).toEqual({ detail: "Check whether this site is already connected through your own server. If it is, don't add anything. If it isn't, add the SaaSFunnels install code to this Test site, then open the site once.", kind: "site", link: settings });
    const live = ["--funnel-id", funnelId, "--site", site, "--environment", "production"];
    for (const codes of [[], [code({ status: "disabled" })], [code({ allowed_sites: ["https://example.com", "https://app.example.com:8443"] })]])
      expect((await run({ args: live, status: status(codes) })).check.installation.fix.detail).toBe("Check whether this site is already connected through your own server. If it is, don't add anything. If it isn't, add this Live site to a SaaSFunnels install code, then put that code on the site.");
    for (const installation of [null, funnel({ funnelId: other })])
      expect((await run({ installation })).check.installation).toMatchObject({ fix: null, funnel: { name: null, state: "unknown" }, shown: [{ state: "unknown" }], studio_url: null });
  });

  it("offers one fix at a time: the site, then the Funnel, then the event", async () => {
    const missing = await run({ events: "missing" });
    expect(missing).toMatchObject({ check: { change: null, code: { change: null }, installation: { fix: { kind: "site" } }, verdict: "missing" }, exit: 1 });
    const installed = status([code({ last_seen_at: daysAgo(1), last_seen_site: site })]);
    const next = await run({ events: "missing", installation: broken(), status: installed });
    expect(next).toMatchObject({ check: { change: null, installation: { fix: { kind: "funnel", link: open("/app/setup?repair=report_ready") } }, steps: missing.check.steps, verdict: "missing" }, exit: 1 });
    /* A connected app may be this site, so nobody is told to install first. */
    expect((await run({ events: "missing", installation: broken() })).check.installation).toMatchObject({ fix: { kind: "funnel" }, site: { state: "unknown" } });
    const last = await run({ events: "missing", status: installed });
    expect(last).toMatchObject({ check: { change: { kind: "add_event" }, installation: { fix: null } }, exit: 1 });
  });

  it("doesn't offer a repair for the other environment, or one SaaSFunnels isn't sure of", async () => {
    const args = ["--funnel-id", funnelId, "--environment", "production"];
    expect((await run({ args, installation: broken("test") })).check.installation).toMatchObject({ fix: null, shown: [{ environment: "production", finished: null, state: "unknown" }] });
    expect((await run({ args, installation: broken("production") })).check.installation.fix).toMatchObject({ kind: "funnel" });
    expect((await run({ args, installation: { ...broken("production"), state: "unknown" } })).check.installation.fix).toBeNull();
  });

  it.each([["test"], ["production"], [undefined]])("never calls a Funnel that opens on a page broken, or holds back the event's fix for it: %s", async (environment) => {
    const args = ["--funnel-id", funnelId, ...(environment ? ["--environment", environment] : [])];
    const { check, text } = await run({ args, events: "missing", installation: page });
    expect(check.installation).toMatchObject({ fix: null, funnel: { name: "Report offer", state: "unknown" }, studio_url: studio });
    expect(check.installation.funnel.detail).toContain("Open its Results");
    for (const item of check.installation.shown) expect(item).toMatchObject({ finished: null, state: "unknown", detail: expect.stringContaining("open its Results") });
    expect(check.change).toMatchObject({ kind: "add_event" });
    expect(text).not.toMatch(/website\.route|propose_funnel_entry_installation/);
    const ready = await run({ args, installation: { ...page, detail: "website.route was seen opening this Funnel in Test.", repair: null, state: "ready" } });
    expect(ready.check.installation).toMatchObject({ fix: null, funnel: { detail: "website.route was seen opening this Funnel in Test.", state: "ready" } });
  });

  it("never reads a missing showing as a failure, and keeps Test and Live apart", async () => {
    const { check } = await run({ args: ["--funnel-id", funnelId], installation: funnel({ routes: [route("test"), route("production", { answerObserved: true, displayObserved: true })] }) });
    expect(check.installation.shown).toMatchObject([{ environment: "test", finished: null, state: "unknown" }, { environment: "production", finished: true, state: "shown" }]);
    expect(check.installation.shown[0].detail).toContain("It doesn't mean SaaSFunnels isn't installed");
    expect(check.limitations.join(" ")).toContain("One doesn't prove another");
  });

  it("links to Studio only for the confirmed workspace and Funnel, and never in CI", async () => {
    expect((await run()).check.installation.studio_url).toBe(studio);
    for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }])
      expect((await run({ env })).check.installation).toMatchObject({ fix: { link: null }, studio_url: null });
    for (const studioUrl of [open(`/app/funnels/${funnelId}`, { origin: "https://example.com" }), open(`/app/funnels/${funnelId}`, { workspace: other }), open(`/app/funnels/${other}`), `${studio}&more=1`, "not a link", null])
      expect((await run({ installation: funnel({ studioUrl }) })).check.installation.studio_url).toBeNull();
    const gone = (await run({ installation: null, source: "unavailable" })).check.installation;
    expect(gone).toMatchObject({ funnel: { detail: "This workspace has no Funnel you can edit with this ID." }, studio_url: null });
  });

  it("says the same in plain text, keeps the address whole and repeats no install code or page", async () => {
    const preview = "https://example-git-a-long-branch-name-0123456789-team.vercel.app";
    const asked = { args: ["--funnel-id", funnelId, "--site", `${preview}/pricing?x=1`, "--environment", "test"], status: status([code({ allowed_sites: [preview] })]) };
    const { text } = await run(asked, false);
    for (const part of ["report.export: every step arrives", `Site: ${preview}\n`, "- Installed on the site: not seen.", '- Funnel "Report offer": unknown.', "- Shown in Test: unknown.", "Fix first: Check whether this site is already connected through your own server.", `\n${settings}\n`, `Studio, for workspace members: ${studio}\n`, "Next: Show the person this one fix"])
      expect(text).toContain(part);
    const { check, text: json } = await run(asked);
    expect(check.installation.site.address).toBe(preview);
    for (const output of [text, json]) expect(output).not.toMatch(/pv_web|<script|private\/page|pricing/);
  });

  it("asks for what it needs before reading anything", async () => {
    for (const [args, message] of [
      [["--funnel-id"], "needs a Funnel ID"], [["--funnel-id", "report"], "needs a Funnel ID"], [["--site", site], "Add --funnel-id"], [["--environment", "test"], "Add --funnel-id"],
      [["--funnel-id", funnelId, "--site", "app.example.com"], "full address"], [["--funnel-id", funnelId, "--site", "http://app.example.com"], "full address"],
      [["--funnel-id", funnelId, "--environment", "live"], "test or production"],
    ] as Array<[string[], string]>) {
      const { check, exit, sent } = await run({ args });
      expect(exit).toBe(2);
      expect(check.error).toContain(message);
      expect(sent).toEqual([]);
    }
    const { check, sent } = await run({ args: [] });
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toContain("funnel_id");
    expect(check).not.toHaveProperty("installation");
  });

  it("says not checked without a key", async () => {
    const { check, exit, sent } = await run({ env: { SAASFUNNELS_API_KEY: "" } });
    expect(exit).toBe(2);
    expect(sent).toEqual([]);
    expect(check.installation).toMatchObject({ fix: null, funnel: { state: "not_checked" }, shown: [{ state: "not_checked" }], site: { state: "not_checked" }, studio_url: null });
  });
});
