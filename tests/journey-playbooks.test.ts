import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { funnelPlaybookFile, saasFunnelsPlaybooks } from "../src/funnel-playbooks.ts";
import { failureReview, journeyPlaybooks, journeyWorkflow } from "../src/runtime-contracts.js";

const targets = ["claude-code", "codex", "cursor", "markdown"] as const;
const folders: string[] = [];
const funnelId = "3f0c9a52-6d1b-4e7a-9c34-8b5d2e7f1a60";
const playbook = (name: string) => journeyPlaybooks.find((item) => item.name === name)!;
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { force: true, recursive: true })));
});

describe("customer journey playbooks (LEA-3000)", () => {
  it.each(targets)("installs the same steps for %s, and installing again changes nothing", async (target) => {
    const cwd = await mkdtemp(join(tmpdir(), "saasfunnels-journeys-"));
    folders.push(cwd);
    const install = () => runSaaSFunnelsCli(["agent", "install", "--target", target, "--no-mcp", "--json"], { cwd });
    const first = await install();
    expect(first.exitCode).toBe(0);
    const path = join(cwd, JSON.parse(first.stdout).playbook_path);
    const contents = await readFile(path, "utf8");
    expect(contents).toContain(journeyWorkflow);
    for (const playbook of journeyPlaybooks) expect(contents).toContain(playbook.render({}).trim());
    await install();
    expect(await readFile(path, "utf8")).toBe(contents);
  });

  it("reads the code first, and asks before comparing it with the workspace", () => {
    const text = playbook("instrument_customer_journey").render({ action: "report.export" });
    const order = ["events discover --action report.export", "Without access, report the local findings and stop", "With permission to compare and an existing CLI login", "doctor --coverage --action report.export --workspace-id", "wait for a yes", "Add only those events"];
    const found = order.map((part) => text.indexOf(part));
    expect(found).not.toContain(-1);
    expect(found).toEqual([...found].sort((a, b) => a - b));
    expect(text).toContain("Never create a key for this check");
  });

  it("never confirms a retry from totals that can mix Test and Live", () => {
    const text = playbook("verify_customer_journey").render({ action: "report.export", funnel_id: funnelId });
    for (const part of ["Setup counts can include both Test and Live", "Neither totals nor a local file prove that this retry arrived", "links the failure and later success to the same attempt", "report that part as not checked", "Stop on a scope mismatch"])
      expect(text).toContain(part);
    expect(playbook("diagnose_conversion_friction").render({ action: "report.export" })).toContain("Only a linked failure identifies a Funnel step and version");
  });

  it("names only commands and options this version has", async () => {
    const help = (await runSaaSFunnelsCli(["--help"], { cwd: tmpdir() })).stdout.split("\n");
    const commands = journeyPlaybooks.flatMap(({ render }) =>
      [...render({ action: "report.export", funnel_id: funnelId }).matchAll(/`npx --yes saasfunnels@latest ([^`]+)`/g)].map(([, command]) => command!));
    expect(commands.length).toBeGreaterThan(3);
    for (const command of commands) {
      const options = command.match(/--[a-z-]+/g) ?? [];
      const name = command.split(/ --| [0-9a-f]{8}-/)[0]!;
      expect(help.some((line) => line.includes(` ${name} `) && options.every((option) => line.includes(option))), command).toBe(true);
    }
  });

  it("tells agents when to use them without the founder naming one", () => {
    for (const target of targets) {
      const { contents } = funnelPlaybookFile(target);
      if (target !== "markdown") expect(contents.split("---")[1]).toContain("customers can't finish something");
      for (const moment of ["Right after SaaSFunnels is set up", "You build or change something", "You review a change"])
        expect(contents).toContain(moment);
    }
    const setUp = saasFunnelsPlaybooks.find((playbook) => playbook.name === "set_up")!.render({});
    expect(setUp).toContain("instrument_customer_journey. Wait for a yes.");
  });

  it.each(["production", "test"])("checks failures before suggesting a change in %s", (environment) => {
    const text = saasFunnelsPlaybooks.find((playbook) => playbook.name === "improve_funnel")!.render({ environment, funnel_id: "id" });
    expect(text.split(failureReview)).toHaveLength(2);
    expect(text.indexOf(failureReview)).toBeLessThan(text.indexOf(environment === "test" ? "update_funnel_draft" : "Propose one change"));
  });
});
