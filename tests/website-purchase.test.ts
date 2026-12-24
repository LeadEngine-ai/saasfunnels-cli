import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { getSaaSFunnelsMcpPrompt } from "../src/mcp.ts";

const launch = (args: Record<string, string>) => getSaaSFunnelsMcpPrompt("launch_funnel", args).messages[0]!.content.text;
const snippet = 'trafficEntries: [{ kind: "route", eventKey: "website.route" }]';

describe("selling from an existing page (LEA-3013)", () => {
  it("keeps the page and registers the placement once", () => {
    const text = launch({ goal: "Keep /audit and sell it", template: "one_time_purchase" });
    for (const part of ["Goal: Keep /audit and sell it", snippet, "unmount();", "Never add a second copy or your own payment form",
      "Keep the page usable when no Funnel shows", "A sample never gives anyone access", "exact studio_url"]) expect(text).toContain(part);
  });

  it("separates a snippet site from an app that already loaded the SDK", () => {
    const [snippetSite, loadedApp] = launch({ template: "one_time_purchase" }).split("- The app has already loaded the SDK") as [string, string];
    expect(snippetSite).toContain("add website_connection.host.inline_if_missing");
    expect(snippetSite).toContain("Do not call registerPlacement as well");
    expect(snippetSite).not.toContain("unmount");
    expect(loadedApp).toContain("never use this with the snippet");
    expect(loadedApp).toContain("unmount();");
  });

  it("leaves other starters and unusable links alone", () => {
    for (const template of ["cancellation_save", "self_liquidating"]) expect(launch({ template })).not.toContain("registerPlacement");
    expect(launch({})).not.toContain("registerPlacement");
    const invalid = launch({ studio_url: "https://example.com/other", template: "one_time_purchase" });
    expect(invalid).toMatch(/^Stop/);
    expect(invalid).not.toContain("registerPlacement");
  });

  it("is in a clean install and survives a second one", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "saasfunnels-purchase-"));
    try {
      const install = () => runSaaSFunnelsCli(["agent", "install", "--target", "codex", "--no-mcp"], { cwd });
      const path = join(cwd, ".agents/skills/saasfunnels-funnels/SKILL.md");
      await install();
      const first = await readFile(path, "utf8");
      expect(first.split(snippet)).toHaveLength(2);
      expect(first).toContain("website_connection.host.inline_if_missing");
      await install();
      expect(await readFile(path, "utf8")).toBe(first);
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  });
});
