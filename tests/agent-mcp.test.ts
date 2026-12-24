import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { saasFunnelsPlaybooks, funnelPlaybookFile } from "../src/funnel-playbooks.ts";
import { hostedSaaSFunnelsMcpToolDefinitions } from "../src/mcp.ts";
import type { AgentCommandRunner } from "../src/agent-mcp.ts";

/* `agent install` connects the hosted MCP server (LEA-2320). */

const tempDirectories: string[] = [];
const url = "https://app.saasfunnels.com/mcp";

async function workspace() {
  const path = await mkdtemp(join(tmpdir(), "saasfunnels-agent-mcp-"));
  tempDirectories.push(path);
  return path;
}

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((path) => rm(path, { force: true, recursive: true })));
});

function claude(options: { installed?: boolean; alreadyAdded?: boolean; addFails?: boolean }) {
  const calls: string[][] = [];
  const run = vi.fn<AgentCommandRunner>(async (command, args) => {
    calls.push([command, ...args]);
    if (options.installed === false) return null;
    if (args[1] === "get") return { exitCode: options.alreadyAdded ? 0 : 1, stderr: "", stdout: "" };
    return { exitCode: options.addFails ? 1 : 0, stderr: "", stdout: "" };
  });
  return { calls, run };
}

describe("agent install connects the hosted MCP server", () => {
  it("adds the server to Claude Code when it isn't there yet", async () => {
    const cwd = await workspace();
    const { calls, run } = claude({});
    const result = await runSaaSFunnelsCli(["agent", "install", "--target", "claude-code"], { cwd, runCommand: run });
    expect(result.exitCode).toBe(0);
    expect(calls).toEqual([
      ["claude", "mcp", "get", "saasfunnels"],
      ["claude", "mcp", "add", "--transport", "http", "saasfunnels", url],
    ]);
    expect(run.mock.calls[1]![2]).toEqual({ cwd });
    expect(result.stdout).toContain("Connected the SaaSFunnels MCP server to Claude Code");
    expect(result.stdout).toContain("/mcp");
  });

  it("leaves Claude Code alone when the server is already added", async () => {
    const cwd = await workspace();
    const { calls, run } = claude({ alreadyAdded: true });
    const result = await runSaaSFunnelsCli(["agent", "install", "--target", "claude-code", "--json"], { cwd, runCommand: run });
    expect(calls).toEqual([["claude", "mcp", "get", "saasfunnels"]]);
    expect(JSON.parse(result.stdout).mcp).toMatchObject({ status: "already_connected" });
  });

  it("prints the command when Claude Code isn't installed or the add fails", async () => {
    for (const options of [{ installed: false }, { addFails: true }]) {
      const cwd = await workspace();
      const { run } = claude(options);
      const result = await runSaaSFunnelsCli(["agent", "install", "--target", "claude-code"], { cwd, runCommand: run });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(`claude mcp add --transport http saasfunnels ${url}`);
    }
  });

  it("writes .cursor/mcp.json, keeps other servers and is safe to run again", async () => {
    const cwd = await workspace();
    await mkdir(join(cwd, ".cursor"), { recursive: true });
    const other = { command: "npx", args: ["other-server"] };
    await writeFile(join(cwd, ".cursor/mcp.json"), JSON.stringify({ mcpServers: { other } }), "utf8");
    const run = vi.fn<AgentCommandRunner>();

    const first = await runSaaSFunnelsCli(["agent", "install", "--target", "cursor", "--json"], { cwd, runCommand: run });
    expect(JSON.parse(first.stdout).mcp).toMatchObject({ path: ".cursor/mcp.json", status: "added" });
    const written = await readFile(join(cwd, ".cursor/mcp.json"), "utf8");
    expect(JSON.parse(written)).toEqual({
      mcpServers: {
        other,
        saasfunnels: {
          auth: { CLIENT_ID: "mLHgDxD0qfh3ppa0", scopes: ["openid", "profile", "user:org:read", "offline_access"] },
          url,
        },
      },
    });
    expect(written).not.toMatch(/secret|token|api_key/i);

    const second = await runSaaSFunnelsCli(["agent", "install", "--target", "cursor", "--json"], { cwd, runCommand: run });
    expect(JSON.parse(second.stdout).mcp).toMatchObject({ status: "already_connected" });
    expect(await readFile(join(cwd, ".cursor/mcp.json"), "utf8")).toBe(written);
    expect(run).not.toHaveBeenCalled();
  });

  it("creates .cursor/mcp.json and never overwrites one it can't read", async () => {
    const cwd = await workspace();
    const created = await runSaaSFunnelsCli(["agent", "install", "--target", "cursor", "--json"], { cwd });
    expect(JSON.parse(created.stdout).mcp).toMatchObject({ status: "created" });
    expect(JSON.parse(await readFile(join(cwd, ".cursor/mcp.json"), "utf8")).mcpServers.saasfunnels.url).toBe(url);

    const broken = await workspace();
    await mkdir(join(broken, ".cursor"), { recursive: true });
    await writeFile(join(broken, ".cursor/mcp.json"), "{ not json", "utf8");
    const result = await runSaaSFunnelsCli(["agent", "install", "--target", "cursor"], { cwd: broken });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("isn't valid JSON");
    expect(await readFile(join(broken, ".cursor/mcp.json"), "utf8")).toBe("{ not json");
  });

  it("prints the Codex steps without running anything", async () => {
    const cwd = await workspace();
    const run = vi.fn<AgentCommandRunner>();
    const result = await runSaaSFunnelsCli(["agent", "install", "--target", "codex"], { cwd, runCommand: run });
    expect(run).not.toHaveBeenCalled();
    expect(result.stdout).toContain("Plugins → MCPs → Connect to a custom MCP");
    expect(result.stdout).toContain("Streamable HTTP");
    expect(result.stdout).toContain(url);
  });

  it("skips the connection with --no-mcp", async () => {
    const cwd = await workspace();
    const run = vi.fn<AgentCommandRunner>();
    const result = await runSaaSFunnelsCli(["agent", "install", "--no-mcp", "--target", "claude-code", "--json"], { cwd, runCommand: run });
    expect(run).not.toHaveBeenCalled();
    expect(JSON.parse(result.stdout)).toMatchObject({ mcp: null, ok: true });
    const cursor = await runSaaSFunnelsCli(["agent", "install", "--target", "cursor", "--no-mcp"], { cwd });
    expect(cursor.exitCode).toBe(0);
    await expect(readFile(join(cwd, ".cursor/mcp.json"), "utf8")).rejects.toThrow();
  });
});

describe("Funnel playbooks name only hosted tools (LEA-2322)", () => {
  it("mentions no tool the hosted server doesn't have", () => {
    const hosted = new Set(hostedSaaSFunnelsMcpToolDefinitions().map((tool) => tool.name));
    const text = funnelPlaybookFile("claude-code").contents;
    const named = new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []);
    /* Words with underscores that aren't tool names: fields, commands, values. */
    const notTools = new Set([
      "expected_draft_revision", "agent_name", "approve_url", "custom_html", "draft_revision", "expected_revision", "corner_style",
      "feature_trial", "quantity_change", "add_on", "action_mode", "fixed_price",
      "how_often", "needs_feature_with_limit", "not_applied", "plan_map", "ready_to_publish", "request_key",
      "compose_steps", "set_trigger", "set_v2_semantics", "set_custom_css", "set_drawn_by_app", "studio_url", "template_key", "feature_key", "variant_key",
      "viewed_no_action", "workspace_id", "funnel_id", "cancellation_save", "failed_payment_recovery",
      "settings_url", "set_experiment", "drop_off", "build_custom_designed_funnel", "pause_days",
      /* The catalog playbook's fields from get_catalog_drift (LEA-2401). */
      "catalog_url", "draft_waiting", "draft_changes", "plans_changed_in_stripe", "funnels_losing_offer", "automatic_sync",
      /* The set_up playbook's parts and fields (LEA-2410). */
      "setup_url", "waiting_for", "allowed_sites", "app_users", "sign_in_route", "confirm_events", "link_customers",
      "customers_url", "read_plans",
      /* LEA-2424: the setup code from the merchant's prompt. */
      "setup_code", "plan_key", "opportunity_key",
      /* The one-time purchase starter (LEA-3013). */
      "one_time_purchase", "website_connection", "inline_if_missing", "order_bump",
      /* A checkout state from the SDK (LEA-3015). */
      "follow_up",
      /* The customer journey playbooks (LEA-3000): their names, and Results fields. */
      "diagnose_conversion_friction", "instrument_customer_journey", "verify_customer_journey",
      "funnel_version_id", "step_key", "action_retries", "blocked_forms", "attempt_id",
    ]);
    // Growth evidence is owned and registered by the authenticated app.
    // These tools are not exposed by the CLI's local stdio registry.
    const appGrowthTools = [
      "get_growth_plan", "get_business_brief", "prepare_growth_experiment", "review_growth_results", "get_measurement_coverage", "get_action_failures",
    ];
    for (const name of appGrowthTools) {
      expect(named.has(name)).toBe(true);
      hosted.add(name);
    }
    const unknown = [...named].filter((word) => !hosted.has(word) && !notTools.has(word));
    expect(unknown).toEqual([]);
    for (const tool of ["compose_offer", "set_up_payment", "update_brand_kit", "propose_brand_kit", "run_funnel_test",
      "archive_funnel_draft", "request_publish", "render_funnel_step", "render_funnel", "get_setup_status",
      "report_setup_progress", "add_allowed_site", "create_funnel_server_key", "create_setup_access_key",
      "link_stripe_customers"])
      expect(named.has(tool)).toBe(true);
    expect(text).not.toContain("enable-funnel-writes");
  });

  it.each([
    { goal: "Use project activity to ask the owner who to invite", renderer: undefined },
    { goal: "Let an admin choose a delivery time from calendar availability", renderer: "app" },
  ])("starts native work blank for $goal", ({ goal, renderer }) => {
    const custom = saasFunnelsPlaybooks.find((item) => item.name === "build_custom_designed_funnel")!;
    const text = custom.render({ goal, renderer });
    expect(text).toContain(goal);
    expect(text).not.toMatch(/list_funnel_templates|render_funnel/);
    for (const step of ["create_funnel_draft", "omit template_key", "same request_key", "compose_steps",
      "set_trigger", "get_funnel_definition", "run_funnel_binding_test", "running host", "studio_url"])
      expect(text).toContain(step);
  });

  it("keeps page and SDK rendering separate from native steps", () => {
    const custom = saasFunnelsPlaybooks.find((item) => item.name === "build_custom_designed_funnel")!;
    expect(custom.arguments).toContainEqual(expect.objectContaining({ name: "renderer", required: false }));
    expect(custom.render({ renderer: "page" })).toContain("hosted page design");
    expect(custom.render({ renderer: "sdk" })).toContain("list_funnel_templates");
    for (const renderer of ["sdk", "page"])
      expect(custom.render({ renderer })).not.toContain("set_drawn_by_app");
  });

  it("has a custom-designed Funnel playbook with the real hook names", () => {
    const playbook = saasFunnelsPlaybooks.find((candidate) => candidate.name === "build_custom_designed_funnel")!;
    const text = playbook.render({});
    expect(playbook.title).toBe("Build a custom-designed Funnel");
    for (const part of ["set_drawn_by_app", "@saasfunnels/funnels-react", "useFunnelResponseStep", "useFunnelActionChoices", "saasfunnels funnels types", "--check <shipped-types-path> --json", "get_brand_kit"])
      expect(text).toContain(part);
  });
});
