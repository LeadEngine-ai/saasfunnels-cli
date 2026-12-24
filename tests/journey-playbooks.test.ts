import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { funnelPlaybookFile, saasFunnelsPlaybooks } from "../src/funnel-playbooks.ts";
import { failureReview, journeyPlaybooks, journeyWorkflow } from "../src/runtime-contracts.js";

const targets = ["claude-code", "codex", "cursor", "markdown"] as const;
const folders: string[] = [];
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
