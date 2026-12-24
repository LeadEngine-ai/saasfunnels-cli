/* Checks a file of events for one customer action (LEA-2999): what was tried,
   whether it was blocked, failed or worked, and whether a retry is tied to the
   first try. It runs on this computer. It sends nothing and proves nothing
   about what SaaSFunnels received. */
import {
  countAttempts,
  funnelReferences,
  sharedEventSteps,
  stepForEventName,
  validateDeveloperToolEventPayload,
  type AttemptCounts,
  type MeasurementStep,
} from "./runtime-contracts.js";

export const EVENT_SEQUENCE_VERSION = "event-sequence-2026-12-24.1";
const MAX_EVENTS = 200;

export type CheckResult = { detail: string; state: string };
export type SequenceIssue = {
  code: string;
  event_index?: number;
  message: string;
  severity: "error" | "info" | "warning";
};
export type SequenceReport = {
  action: string | null;
  attempts: AttemptCounts | null;
  events: Array<{ duplicate_of: number | null; event_name: string; index: number; step: MeasurementStep | null }>;
  expected: { differences: string[]; matched: boolean } | null;
  issues: SequenceIssue[];
  kind: "event_sequence";
  next_check: string;
  ok: boolean;
  results: Record<"confirmed_outcome" | "linkage" | "local_validity" | "observed_receipt" | "successful_retry", CheckResult>;
  schema_version: string;
};

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
/** The marks that make an event Test in the app's lib/growth/live-events.ts. */
function isTest(properties: Json) {
  const mark = (key: string) => String(properties[key] ?? "").trim().toLowerCase();
  return mark("environment") === "test" || mark("livemode") === "false" || ["is_test", "test_mode"].some((key) => ["1", "true", "yes"].includes(mark(key)));
}
const steps = new Set(["attempted", "blocked", "failed", "completed"]);
const countKeys = ["ambiguous", "blocked", "completed", "failed", "recovered", "total", "unresolved"] as const;

/** Same content in any key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export class SequenceFileError extends Error {}

export function checkEventSequence(input: unknown): SequenceReport {
  const file = Array.isArray(input) ? {} : object(input);
  const events = Array.isArray(input) ? input : file.events;
  if (!Array.isArray(events) || !events.length)
    throw new SequenceFileError('The file needs a list of events: [ … ] or { "action": "report.export", "events": [ … ] }.');
  if (events.length > MAX_EVENTS) throw new SequenceFileError(`Check up to ${MAX_EVENTS} events at a time.`);

  const issues: SequenceIssue[] = [];
  const add = (severity: SequenceIssue["severity"], code: string, message: string, index?: number) =>
    issues.push({ code, ...(index === undefined ? {} : { event_index: index }), message, severity });

  const named = new Set(events.map((event) => text(object(object(event).properties).action)).filter((action) => action !== null));
  const action = text(file.action) ?? (named.size === 1 ? [...named][0]! : null);
  if (!action)
    add("error", named.size ? "more_than_one_action" : "action_missing", named.size
      ? 'These events belong to more than one action. Check one at a time, or set "action" in the file.'
      : 'Put the action, such as report.export, in properties.action on every event.');
  const stepNames = object(file.steps);

  const seenIds = new Map<string, { content: string; index: number }>();
  const rows = events.map((raw, index) => {
    const event = object(raw);
    const properties = object(event.properties);
    const name = text(event.event_name) ?? text(event.event) ?? "";
    const validation = validateDeveloperToolEventPayload({ payload: event, source: "direct" });
    for (const issue of validation.errors) add("error", issue.code, issue.message, index);
    /* An event is answered with 200 even when it isn't kept. */
    if (validation.ok && (validation as { revenue_relevant?: boolean }).revenue_relevant === false)
      add("error", "not_kept", 'SaaSFunnels would accept this event but not keep it. Add "event_kind": "product_action".', index);

    const chosen = text(stepNames[name]);
    const step = (chosen && steps.has(chosen) ? chosen : null) as MeasurementStep | null ?? (action ? stepForEventName(name, action) : null) ?? sharedEventSteps[name] ?? null;
    if (action && name && !step)
      add("warning", "step_unknown", `Can't tell which step this is. Add it to "steps", such as { "${name}": "failed" }.`, index);

    const id = text(event.event_id);
    let duplicateOf: number | null = null;
    if (!id) add("error", "event_id_missing", "Add an event_id, or a resend is counted twice.", index);
    else {
      const content = canonical(event);
      const earlier = seenIds.get(id);
      if (!earlier) seenIds.set(id, { content, index });
      else {
        duplicateOf = earlier.index;
        if (earlier.content === content) add("info", "duplicate_delivery", `Same event as number ${earlier.index + 1}. SaaSFunnels keeps one.`, index);
        else add("error", "event_id_reused", `Event ${earlier.index + 1} has this event_id with different details, so this one would be dropped.`, index);
      }
    }

    if (action && text(properties.action) !== action)
      add("error", "action_missing", `Set properties.action to ${action}. A property named action_key is blanked.`, index);
    const attempt = text(properties.attempt_id);
    if (step && !attempt) add("error", "attempt_id_missing", "Add properties.attempt_id so a retry can be tied to the first try.", index);
    if (attempt && /[A-Za-z0-9_-]{32,}/.test(attempt))
      add("error", "attempt_id_too_long", "Keep attempt_id under 32 characters. Longer values are blanked, so nothing would be tied together.", index);
    for (const field of ["reason_code", "denial_reason"]) {
      if (properties[field] !== undefined && !/^[a-z][a-z0-9_]{0,39}$/.test(String(properties[field])))
        add("error", "reason_not_bounded", `Use a short fixed code for ${field}, such as timeout. Never send an error message.`, index);
    }
    if (step === "failed" && properties.reason_code === undefined) add("warning", "reason_missing", "Add reason_code so failures can be told apart.", index);
    for (const [field, value] of Object.entries(properties)) {
      if ((typeof value === "string" && value.length > 200) || (value && typeof value === "object" && field !== "traits"))
        add("error", "field_not_bounded", "Keep properties flat, with values of 200 characters or fewer.", index);
    }
    const semantic = text(event.semantic_type);
    if (step === "attempted" && semantic && ["usage", "activation", "login"].includes(semantic))
      add("error", "attempt_counted_as_success", `An attempt sent as "${semantic}" is counted as a finished action. Leave out semantic_type.`, index);

    const time = text(event.timestamp);
    const occurred = time ? Date.parse(time) : Number.NaN;
    if (Number.isNaN(occurred)) add("error", "timestamp_missing", "Add an ISO timestamp so the order can be checked.", index);
    return {
      account: text(event.account_id),
      attemptId: attempt,
      duplicateOf,
      index,
      name,
      occurred,
      /* A version sent without its journey is blanked, so it names nothing. */
      release: funnelReferences(properties)?.funnel_version_id ?? null,
      retryOf: text(properties.retry_of),
      step,
      test: isTest(properties),
    };
  });

  const usable = rows.filter((row) => row.step && row.attemptId && row.duplicateOf === null && !Number.isNaN(row.occurred));
  /* A Test attempt and a Live one are never the same attempt, even with the
     same id. */
  const attemptKey = (test: boolean, id: string) => `${id}:${test ? "test" : "live"}`;
  const byAttempt = new Map<string, typeof usable>();
  for (const row of usable) {
    const key = attemptKey(row.test, row.attemptId!);
    byAttempt.set(key, [...(byAttempt.get(key) ?? []), row]);
  }

  let ambiguous = false;
  for (const group of byAttempt.values()) {
    const last = group.at(-1)!;
    if (last.test && byAttempt.has(attemptKey(false, last.attemptId!))) {
      ambiguous = true;
      add("error", "attempt_crosses_environments", "Test and Live events share this attempt_id. Mark every event of a Test attempt as Test, and use a new attempt_id in Live.", last.index);
    }
    if (new Set(group.map((row) => row.account)).size > 1) {
      ambiguous = true;
      add("error", "attempt_crosses_accounts", "Two accounts share this attempt_id, so it can't be counted. Make one per attempt.", last.index);
      continue;
    }
    if (new Set(group.flatMap((row) => row.release ?? [])).size > 1) {
      ambiguous = true;
      add("error", "attempt_crosses_releases", "One attempt names two Funnel versions. Keep the version from the same decision.", last.index);
    }
    const ordered = [...group].sort((a, b) => a.occurred - b.occurred || a.index - b.index);
    const at = (step: MeasurementStep) => ordered.filter((row) => row.step === step);
    const started = at("attempted")[0];
    const success = at("completed")[0];
    if (!started) add("error", "attempt_not_recorded", "This attempt has a result but no attempted event.", ordered[0]!.index);
    else if (ordered.some((row) => row.occurred < started.occurred))
      add("error", "result_before_attempt", "A result has an earlier time than its attempt.", ordered[0]!.index);
    if (at("attempted").length > 1) add("warning", "attempt_sent_twice", "Send attempted once per attempt_id. Reuse its event_id when you retry.", at("attempted")[1]!.index);
    if (at("completed").length > 1) add("error", "finished_twice", "This attempt finished twice under different event_ids, so it's counted twice.", at("completed")[1]!.index);
    const late = success && ordered.find((row) => (row.step === "failed" || row.step === "blocked") && row.occurred > success.occurred);
    if (late) add("error", "failed_after_success", "This attempt fails after it already worked. Start a new attempt_id.", late.index);
  }
  for (const row of usable) {
    if (!row.retryOf) continue;
    const parent = byAttempt.get(attemptKey(row.test, row.retryOf));
    if (row.retryOf === row.attemptId) add("error", "retry_of_itself", "retry_of must name an earlier attempt, not this one.", row.index);
    else if (!parent && byAttempt.has(attemptKey(!row.test, row.retryOf))) {
      ambiguous = true;
      add("error", "retry_crosses_environments", `retry_of names a ${row.test ? "Live" : "Test"} attempt, but this one is ${row.test ? "Test" : "Live"}.`, row.index);
    } else if (!parent) add("warning", "retry_not_found", "The attempt named in retry_of isn't in this file.", row.index);
    else {
      if (parent.some((item) => item.account !== row.account)) {
        ambiguous = true;
        add("error", "retry_crosses_accounts", "retry_of names another account's attempt.", row.index);
      }
      if (parent.some((item) => item.release && row.release && item.release !== row.release))
        add("warning", "retry_crosses_releases", "The retry ran on a different Funnel version than the first try.", row.index);
    }
  }

  const attempts = usable.length
    ? countAttempts(usable.map((row) => ({
        account: row.account,
        attemptId: row.attemptId,
        occurredAt: new Date(row.occurred).toISOString(),
        release: row.release,
        retryOf: row.retryOf,
        step: row.step!,
        test: row.test,
      })))
    : null;
  /* The counter follows whole retry chains, so it can find a mix-up that no
     single event shows. */
  if (attempts?.ambiguous) ambiguous = true;
  const expected = compareExpected(file.expect, attempts);
  for (const difference of expected?.differences ?? []) add("error", "expectation_not_met", difference);

  const ok = !issues.some((issue) => issue.severity === "error");
  const linked = usable.length > 0 && rows.every((row) => !row.step || row.attemptId);
  const recovered = attempts?.recovered ?? 0;
  const finished = attempts?.completed ?? 0;
  return {
    action,
    attempts,
    events: rows.map((row) => ({ duplicate_of: row.duplicateOf, event_name: row.name, index: row.index, step: row.step })),
    expected,
    issues,
    kind: "event_sequence",
    next_check: ok
      ? "Send these events from a Test copy of your app, then ask your agent for get_measurement_coverage to see which ones arrived."
      : "Fix the errors above and check the file again before you change your app.",
    ok,
    results: {
      confirmed_outcome: finished
        ? { detail: "The file has a finished action. Only an event SaaSFunnels received can confirm one.", state: "simulated" }
        : { detail: "The file has no finished action.", state: "not_in_file" },
      linkage: ambiguous
        ? { detail: "Some attempts can't be told apart.", state: "ambiguous" }
        : linked
          ? { detail: "Every step carries an attempt_id.", state: "linked" }
          : { detail: "At least one step has no attempt_id.", state: "missing" },
      local_validity: ok
        ? { detail: "Every event is valid and in order.", state: "passed" }
        : { detail: "At least one event needs fixing.", state: "failed" },
      observed_receipt: { detail: "Nothing was sent or read. This checks the file only.", state: "not_checked" },
      successful_retry: recovered
        ? { detail: `${recovered} attempt${recovered === 1 ? "" : "s"} failed, then worked, in this file.`, state: "simulated" }
        : { detail: "The file has no failure followed by a success.", state: "not_in_file" },
    },
    schema_version: EVENT_SEQUENCE_VERSION,
  };
}

function compareExpected(value: unknown, attempts: AttemptCounts | null): SequenceReport["expected"] {
  if (value === undefined) return null;
  const wanted = object(value);
  const unknown = Object.keys(wanted).filter((key) => !(countKeys as readonly string[]).includes(key));
  if (unknown.length || !Object.keys(wanted).length)
    throw new SequenceFileError(`"expect" takes counts named ${countKeys.join(", ")}.`);
  const differences = countKeys.flatMap((key) =>
    wanted[key] !== undefined && wanted[key] !== (attempts?.[key] ?? 0)
      ? [`Expected ${key} ${JSON.stringify(wanted[key])}, found ${attempts?.[key] ?? 0}.`]
      : [],
  );
  return { differences, matched: !differences.length };
}
