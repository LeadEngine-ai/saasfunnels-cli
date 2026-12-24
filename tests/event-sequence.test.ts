import { describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { checkEventSequence } from "../src/event-sequence.ts";
import { exampleExportEvents } from "../src/runtime-contracts.js";

type Event = Record<string, any>;
const at = (minute: number) => `2026-12-20T15:${String(minute).padStart(2, "0")}:00.000Z`;
const kinds: Record<string, Event> = {
  attempted: { event_kind: "product_action" },
  blocked: { semantic_type: "limit_friction" },
  failed: { semantic_type: "support_friction" },
  succeeded: { semantic_type: "usage" },
};
function event(step: string, minute: number, properties: Event = {}, rest: Event = {}): Event {
  const attempt = properties.attempt_id ?? "att_1";
  return {
    account_id: "acct_1",
    event_id: `report.export:${attempt}:${step}:${minute}`,
    event_name: `report_export_${step}`,
    ...kinds[step],
    properties: { action: "report.export", attempt_id: attempt, ...(step === "failed" ? { reason_code: "timeout" } : {}), ...properties },
    timestamp: at(minute),
    ...rest,
  };
}
const codes = (events: Event[], file: Event = {}) => checkEventSequence({ ...file, events }).issues.map((issue) => `${issue.severity}:${issue.code}`);

async function cli(args: string[], contents: unknown) {
  const fetch = vi.fn();
  const fs = { mkdir: vi.fn(), readFile: async () => (typeof contents === "string" ? contents : JSON.stringify(contents)), writeFile: vi.fn() };
  const result = await runSaaSFunnelsCli(args, { cwd: "/app", env: {}, fetch: fetch as never, fs });
  expect(fetch).not.toHaveBeenCalled();
  expect(fs.writeFile).not.toHaveBeenCalled();
  return result;
}

const decision = () => ({ funnel_journey_id: crypto.randomUUID(), funnel_version_id: crypto.randomUUID() });

describe("event sequences", () => {
  it("checks the example: a timeout, then a success on one attempt", () => {
    const report = checkEventSequence({ events: exampleExportEvents(), expect: { recovered: 1, total: 1 } });
    expect(report).toMatchObject({
      action: "report.export",
      attempts: { failed: 0, recovered: 1, total: 1 },
      expected: { differences: [], matched: true },
      issues: [],
      ok: true,
      results: {
        confirmed_outcome: { state: "simulated" },
        linkage: { state: "linked" },
        local_validity: { state: "passed" },
        observed_receipt: { state: "not_checked" },
        successful_retry: { state: "simulated" },
      },
    });
  });

  it("counts a resend once and refuses a reused id with new details", () => {
    const events = [event("attempted", 0), event("succeeded", 2)];
    const resent = checkEventSequence([...events, structuredClone(events[1])]);
    expect(resent).toMatchObject({ attempts: { completed: 1, total: 1 }, ok: true });
    expect(resent.issues).toMatchObject([{ code: "duplicate_delivery", event_index: 2, severity: "info" }]);
    expect(codes([...events, { ...events[1], timestamp: at(3) }])).toContain("error:event_id_reused");
  });

  it("ties a new attempt to the one it retries", () => {
    const events = [
      event("attempted", 0), event("failed", 1),
      event("attempted", 5, { attempt_id: "att_2", retry_of: "att_1" }),
      event("succeeded", 6, { attempt_id: "att_2", retry_of: "att_1" }),
    ];
    expect(checkEventSequence(events)).toMatchObject({ attempts: { recovered: 1, total: 1 }, ok: true });
    expect(checkEventSequence(events.map((item) => ({ ...item, properties: { ...item.properties, retry_of: undefined } }))))
      .toMatchObject({ attempts: { completed: 1, failed: 1, recovered: 0, total: 2 }, results: { successful_retry: { state: "not_in_file" } } });
    expect(codes([event("attempted", 0, { retry_of: "att_9" })])).toContain("warning:retry_not_found");
    expect(codes([event("attempted", 0, { retry_of: "att_1" })])).toContain("error:retry_of_itself");
  });

  it("refuses joins across accounts and releases", () => {
    const crossed = checkEventSequence([event("attempted", 0), event("succeeded", 1, {}, { account_id: "acct_2" })]);
    expect(crossed).toMatchObject({ attempts: { ambiguous: 2, completed: 0 }, ok: false, results: { linkage: { state: "ambiguous" } } });
    const retried = [event("attempted", 0), event("failed", 1), event("attempted", 2, { attempt_id: "att_2", retry_of: "att_1" }, { account_id: "acct_2" })];
    expect(codes(retried)).toContain("error:retry_crosses_accounts");
    expect(codes([event("attempted", 0, decision()), event("succeeded", 1, decision())])).toContain("error:attempt_crosses_releases");
  });

  it("keeps Test and Live attempts apart, even with the same id", () => {
    const test = { environment: "test" };
    const shared = checkEventSequence([event("attempted", 0, test), event("failed", 1, test), event("attempted", 2), event("succeeded", 3)]);
    expect(shared).toMatchObject({
      attempts: { completed: 1, failed: 1, recovered: 0, total: 2 }, ok: false,
      results: { linkage: { state: "ambiguous" }, successful_retry: { state: "not_in_file" } },
    });
    expect(shared.issues.map((issue) => issue.code)).toEqual(["attempt_crosses_environments"]);
    // An unmarked event is Live, so a half-marked attempt can't pass.
    expect(codes([event("attempted", 0, test), event("succeeded", 1)])).toContain("error:attempt_crosses_environments");
    const whole = [event("attempted", 0, test), event("failed", 1, test), event("succeeded", 2, test)];
    expect(checkEventSequence(whole)).toMatchObject({ attempts: { recovered: 1, total: 1 }, issues: [], ok: true });
  });

  it.each([{ environment: "test" }, { is_test: true }, { test_mode: "true" }, { livemode: false }])("never ties a retry marked %j to a Live attempt", (mark) => {
    const retry = (first: Event, second: Event) => checkEventSequence([
      event("attempted", 0, first), event("failed", 1, first),
      event("attempted", 5, { attempt_id: "att_2", retry_of: "att_1", ...second }),
      event("succeeded", 6, { attempt_id: "att_2", retry_of: "att_1", ...second }),
    ]);
    for (const report of [retry({}, mark), retry(mark, {})]) {
      expect(report).toMatchObject({ attempts: { completed: 1, failed: 1, recovered: 0, total: 2 }, ok: false, results: { linkage: { state: "ambiguous" } } });
      expect(new Set(report.issues.map((issue) => issue.code))).toEqual(new Set(["retry_crosses_environments"]));
    }
    expect(retry(mark, mark)).toMatchObject({ attempts: { recovered: 1, total: 1 }, ok: true });
  });

  it("counts versions the way SaaSFunnels does", () => {
    const [first, second] = [decision(), decision()];
    const retried = (failure: object, success: object) => checkEventSequence([
      event("attempted", 0, failure), event("failed", 1, failure),
      event("attempted", 5, { attempt_id: "att_2", retry_of: "att_1", ...success }),
      event("succeeded", 6, { attempt_id: "att_2", retry_of: "att_1", ...success }),
    ]);
    // Only the success has to name the version.
    expect(retried({}, first)).toMatchObject({ attempts: { recovered: 1, total: 1 }, issues: [], ok: true });
    expect(retried(first, first)).toMatchObject({ attempts: { recovered: 1, total: 1 }, issues: [], ok: true });
    expect(retried(first, second)).toMatchObject({ attempts: { failed: 1, completed: 1, recovered: 0, total: 2 }, results: { successful_retry: { state: "not_in_file" } } });
    // A version without its journey is blanked, so it can't split the attempt.
    const { funnel_version_id } = second;
    expect(retried({ funnel_version_id }, first)).toMatchObject({ attempts: { recovered: 1, total: 1 }, issues: [{ code: "unsafe_field", message: expect.stringContaining("together") }, { code: "unsafe_field" }], ok: false });
    const split = checkEventSequence([event("attempted", 0), event("failed", 1, first), event("succeeded", 2, second)]);
    expect(split).toMatchObject({ attempts: { recovered: 0 }, ok: false, results: { linkage: { state: "ambiguous" } } });
  });

  it("can't link a failure to retries on two versions", () => {
    const failed = [event("attempted", 0), event("failed", 1)];
    const worked = (id: string, second: number) => {
      const properties = { attempt_id: id, retry_of: "att_1", ...decision() };
      return [event("attempted", second, properties), event("succeeded", second + 1, properties)];
    };
    expect(checkEventSequence([...failed, ...worked("att_2", 2), ...worked("att_3", 4)]))
      .toMatchObject({ attempts: { ambiguous: 1, recovered: 0 }, results: { linkage: { state: "ambiguous" } } });
    expect(checkEventSequence([...failed, ...worked("att_2", 2)]))
      .toMatchObject({ attempts: { ambiguous: 0, recovered: 1 }, ok: true, results: { linkage: { state: "linked" } } });
  });

  it("needs a success after the failure, not at the same moment", () => {
    expect(checkEventSequence([event("attempted", 0), event("failed", 1), event("succeeded", 1)]).attempts).toMatchObject({ completed: 1, recovered: 0 });
  });

  it("doesn't join attempts through a hidden id", () => {
    const hidden = { retry_of: "[redacted]" };
    expect(checkEventSequence([event("attempted", 0, hidden), event("failed", 1, hidden), event("attempted", 2, { attempt_id: "att_2", ...hidden }), event("succeeded", 3, { attempt_id: "att_2", ...hidden })]).attempts)
      .toMatchObject({ recovered: 0, total: 2 });
  });

  it("checks the order things can happen in", () => {
    expect(codes([event("attempted", 5), event("succeeded", 1)])).toContain("error:result_before_attempt");
    expect(codes([event("succeeded", 1)])).toContain("error:attempt_not_recorded");
    expect(codes([event("attempted", 0), event("succeeded", 1), event("failed", 2)])).toContain("error:failed_after_success");
    expect(codes([event("attempted", 0), event("succeeded", 1), event("succeeded", 2)])).toContain("error:finished_twice");
    // Late delivery is fine: the times decide, not the order in the file.
    expect(codes([event("succeeded", 3), event("failed", 1), event("attempted", 0)])).toEqual([]);
    // Blocked, then upgraded and finished, is a normal path.
    expect(codes([event("attempted", 0), event("blocked", 1, { denial_reason: "plan_excluded" }), event("succeeded", 9)])).toEqual([]);
  });

  it("catches events that would be blanked, dropped or miscounted", () => {
    expect(codes([event("attempted", 0, { attempt_id: crypto.randomUUID() })])).toContain("error:attempt_id_too_long");
    expect(codes([event("attempted", 0, { action: undefined, action_key: "report.export" })], { action: "report.export" })).toContain("error:action_missing");
    expect(codes([event("attempted", 0, {}, { semantic_type: "usage" })])).toContain("error:attempt_counted_as_success");
    expect(codes([event("attempted", 0, {}, { event_id: undefined })])).toContain("error:event_id_missing");
    const dropped = { ...event("succeeded", 1), event_name: "dashboard_publish_succeeded", semantic_type: undefined };
    expect(codes([dropped], { steps: { dashboard_publish_succeeded: "completed" } })).toContain("error:not_kept");
  });

  it("refuses unsafe details without repeating them", () => {
    const report = checkEventSequence([
      event("attempted", 0),
      event("failed", 1, { customer_email: "buyer@example.com", reason_code: "Timeout for buyer@example.com" }),
      event("failed", 2, { note: "x".repeat(201) }),
    ]);
    expect(report.issues.map((issue) => issue.code)).toEqual(expect.arrayContaining(["unsafe_field", "reason_not_bounded", "field_not_bounded"]));
    expect(JSON.stringify(report)).not.toContain("buyer@example.com");
  });

  it("says when the result isn't what was expected", () => {
    expect(checkEventSequence({ events: [event("attempted", 0)], expect: { recovered: 1 } }))
      .toMatchObject({ expected: { differences: ["Expected recovered 1, found 0."], matched: false }, ok: false });
  });

  it("runs from the command line with documented exit codes", async () => {
    const sample = await cli(["events", "sample", "--sequence", "--json"], "");
    const good = await cli(["events", "validate", "--sequence", "export.json", "--json"], sample.stdout);
    expect(good.exitCode).toBe(0);
    expect(JSON.parse(good.stdout)).toMatchObject({ kind: "event_sequence", ok: true });
    expect((await cli(["events", "validate", "--sequence", "export.json"], sample.stdout)).stdout).toContain("observed receipt: not checked");
    expect((await cli(["events", "validate", "--sequence", "x.json", "--json"], [event("succeeded", 1)])).exitCode).toBe(1);
    for (const bad of ["{", {}, { events: [] }, { events: [event("attempted", 0)], expect: { wins: 1 } }])
      expect((await cli(["events", "validate", "--sequence", "x.json", "--json"], bad)).exitCode).toBe(2);
    // One event keeps its own check.
    expect(JSON.parse((await cli(["events", "validate", "one.json", "--json"], event("attempted", 0))).stdout)).toMatchObject({ errors: [], source: "direct" });
  });
});
