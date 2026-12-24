import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { validateDeveloperToolEventPayload } from "../src/runtime-contracts.js";

const shared = resolve(import.meta.dirname, "../src/runtime-contracts.js");
const sync = (...args: string[]) => spawnSync(process.execPath, [resolve(import.meta.dirname, "../scripts/sync-runtime-contracts.mjs"), ...args], { encoding: "utf8" });

describe("the code shared with the app", () => {
  /* This repository can't read the app. `npm run sync:contracts -- <app> --check`
     compares the two, so it has to fail on a difference and change nothing. */
  it("reports an app that says something else, and changes nothing", async () => {
    const app = await mkdtemp(join(tmpdir(), "saasfunnels-app-"));
    try {
      await mkdir(join(app, "lib/developer-tools"), { recursive: true });
      await writeFile(join(app, "lib/developer-tools/cli-runtime.ts"), 'export const journeyWorkflow: string = "Something else";\n');
      const before = await readFile(shared, "utf8");
      const checked = sync(app, "--check");
      expect(checked.stdout).toContain("doesn't match the app");
      expect(checked.status).toBe(1);
      expect(await readFile(shared, "utf8")).toBe(before);
    } finally {
      await rm(app, { force: true, recursive: true });
    }
    expect(sync("--check").stderr).toContain("Pass the app checkout");
  });

  it("keeps a release label and blanks anything else sent as one", () => {
    const build = (app_build: string) => JSON.stringify(validateDeveloperToolEventPayload({
      payload: { account_id: "acct_1", event_id: "e1", event_name: "report_export_failed", properties: { action: "report.export", app_build }, timestamp: "2026-12-20T15:00:00.000Z" },
      source: "direct",
    }).normalized_event);
    expect(build("2026.12.24-3")).toContain("2026.12.24-3");
    expect(build("jane@example.com")).not.toContain("jane");
  });
});
