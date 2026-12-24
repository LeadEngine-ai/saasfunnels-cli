/* Compares what a Funnel's Test release recorded with what you expected
   (LEA-2999). It reads counts for one published version in Test. It never
   reads Live, sends an event or completes a step for you. */
export const TEST_JOURNEY_VERSION = "test-journey-2026-12-24.1";

type Json = Record<string, unknown>;
type Check = { detail: string; state: string };
type Evidence = {
  actions: Array<{ action_key: string; kind: string; label?: string; requests: number; state: string }> | null;
  answers_submitted: number | null;
  displays: number | null;
  journeys: number | null;
  outcomes: { reversed: number | null; verified: number | null };
  problems: number | null;
  steps: Array<{ completed: number; reached: number; step_key: string; title?: string }>;
};
type Release = { funnel_version_id: string; published_at: string; version_number: number };
export type JourneyExpectation = { answer?: boolean; outcome?: boolean; steps?: string[] };
export type JourneyReport = {
  environment: "test";
  evidence: Evidence | null;
  expected: { differences: string[]; matched: boolean } | null;
  funnel: { funnel_id: string; name: string | null };
  kind: "test_journey";
  newer_release: number | null;
  next_check: string;
  ok: boolean;
  release: Release | null;
  results: Record<"confirmed_outcome" | "displayed" | "linkage" | "observed_receipt" | "successful_retry", Check>;
  schema_version: string;
  since: string | null;
  checked_at: string;
  workspace_id: string;
};

/** The answer can't be trusted, so nothing is reported from it. */
export class TestJourneyError extends Error {}

const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});

export function readExpectation(value: unknown): JourneyExpectation {
  const input = object(value);
  const allowed = ["answer", "outcome", "steps"];
  const bad = Object.keys(input).filter((key) => !allowed.includes(key));
  if (bad.length || !Object.keys(input).length) throw new TestJourneyError(`The expected file takes ${allowed.join(", ")}.`);
  if (input.steps !== undefined && (!Array.isArray(input.steps) || !input.steps.every((step) => typeof step === "string")))
    throw new TestJourneyError('"steps" is a list of step keys.');
  for (const key of ["answer", "outcome"])
    if (input[key] !== undefined && typeof input[key] !== "boolean") throw new TestJourneyError(`"${key}" is true or false.`);
  return input as JourneyExpectation;
}

export function buildTestJourney(input: {
  body: unknown;
  expect?: JourneyExpectation;
  funnelId: string;
  now: Date;
  since?: unknown;
  versionId?: string;
  workspaceId: string;
}): JourneyReport {
  const data = object(object(input.body).data ?? input.body);
  /* An older or misrouted answer must never pass as Test. */
  if (data.environment !== "test") throw new TestJourneyError("SaaSFunnels didn't confirm this is Test, so nothing was reported.");
  if (data.workspace_id !== input.workspaceId) throw new TestJourneyError("The answer is for another workspace, so nothing was reported.");
  const funnel = object(data.funnel);
  if (String(funnel.funnel_id).toLowerCase() !== input.funnelId.toLowerCase()) throw new TestJourneyError("The answer is for another Funnel, so nothing was reported.");
  const release = (data.release as Release | null) ?? null;
  if (input.versionId && release?.funnel_version_id.toLowerCase() !== input.versionId.toLowerCase())
    throw new TestJourneyError("The answer is for another version, so nothing was reported.");
  const total = (data.evidence as Evidence | null) ?? null;
  const latest = (data.latest_release as Release | null) ?? null;

  const base = {
    checked_at: input.now.toISOString(),
    environment: "test" as const,
    funnel: { funnel_id: input.funnelId, name: typeof funnel.name === "string" ? funnel.name : null },
    kind: "test_journey" as const,
    newer_release: release && latest && latest.version_number > release.version_number ? latest.version_number : null,
    release,
    schema_version: TEST_JOURNEY_VERSION,
    workspace_id: input.workspaceId,
  };
  if (!release || !total) {
    const none = { detail: "This Funnel has no published version to test.", state: "not_observed" };
    return {
      ...base,
      evidence: null,
      expected: null,
      next_check: "Publish the Funnel, then open it from your app in Test. A preview or a draft check doesn't record a journey.",
      ok: false,
      results: { confirmed_outcome: none, displayed: none, linkage: none, observed_receipt: none, successful_retry: none },
      since: null,
    };
  }

  const before = input.since === undefined ? null : savedReport(input.since, base);
  const evidence = before ? subtract(total, before.evidence!) : total;
  const scope = before ? "since the saved check" : "in the last 30 days";
  const journeys = evidence.journeys ?? 0;
  const reached = evidence.steps.filter((step) => step.reached > 0);
  const displayed: Check = reached.length || (evidence.displays ?? 0) > 0
    ? { detail: `${evidence.displays ?? reached.length} display${evidence.displays === 1 ? "" : "s"} recorded ${scope}. Seeing a step doesn't prove it was finished.`, state: "observed" }
    : { detail: `Nothing was displayed ${scope}.`, state: "not_observed" };
  const recorded = journeys > 0 || reached.length > 0 || (evidence.answers_submitted ?? 0) > 0;
  const receipt: Check = evidence.journeys === null && !recorded
    ? { detail: "Visits couldn't be read.", state: "unknown" }
    : recorded
      ? { detail: `${journeys} Test visit${journeys === 1 ? "" : "s"} arrived ${scope}.`, state: "observed" }
      : { detail: `No Test visit arrived ${scope}.`, state: "not_observed" };
  /* The server moves a reversed outcome out of verified, so never subtract it
     again. */
  const { reversed, verified } = evidence.outcomes;
  const undone = reversed ? `${reversed} outcome${reversed === 1 ? " was" : "s were"} reversed ${scope}.` : "";
  const outcome: Check = verified === null
    ? { detail: undone && total.outcomes.verified !== null && before?.evidence?.outcomes.verified !== null
        ? `${undone} Another may have been confirmed, but totals can't show that. Save a new check, then test again.`
        : "Outcomes couldn't be read.", state: "unknown" }
    : verified > 0
      ? { detail: [`${verified} confirmed outcome${verified === 1 ? "" : "s"} ${scope}.`, undone].filter(Boolean).join(" "), state: "confirmed" }
      : undone
        ? { detail: `${undone} ${before ? "No new one was confirmed" : "None is still confirmed"}.`, state: "reversed" }
        : { detail: `No outcome was confirmed ${scope}. A click or an answer isn't an outcome.`, state: "not_confirmed" };
  const retry = retryCheck(evidence);
  /* An earlier visit can still move on after the saved check, so even one new
     visit doesn't own these counts. */
  const linkage: Check = recorded
    ? { detail: "These are totals. They can't say which visit had which result.", state: "ambiguous" }
    : { detail: "There's no visit to link.", state: "missing" };

  const expected = input.expect ? compare(input.expect, evidence, { outcome, receipt }) : null;
  const ok = expected ? expected.matched : receipt.state === "observed";
  return {
    ...base,
    evidence,
    expected,
    next_check: nextCheck({ before: Boolean(before), expected, journeys, outcome, receipt, retry }),
    ok,
    results: { confirmed_outcome: outcome, displayed, linkage, observed_receipt: receipt, successful_retry: retry },
    since: before?.checked_at ?? null,
  };
}

function savedReport(value: unknown, base: { funnel: { funnel_id: string }; release: Release | null; workspace_id: string }) {
  const saved = value as JourneyReport;
  if (object(value).kind !== "test_journey" || saved.environment !== "test" || saved.schema_version !== TEST_JOURNEY_VERSION || saved.since || !saved.evidence)
    throw new TestJourneyError("--since needs the JSON from an earlier funnels verify, run without --since.");
  if (saved.workspace_id !== base.workspace_id || saved.funnel.funnel_id !== base.funnel.funnel_id || saved.release?.funnel_version_id !== base.release?.funnel_version_id)
    throw new TestJourneyError("The saved check is for another workspace, Funnel or version. Save a new one first.");
  /* A hidden key matches nothing, so its old visits would look new. */
  if ([...saved.evidence.steps.map((step) => step.step_key), ...(saved.evidence.actions ?? []).map((action) => action.action_key)].some((key) => key.includes("[redacted")))
    throw new TestJourneyError("The saved check hides a step or action key, so it can't be compared. Shorten that key, then save a new one.");
  return saved;
}

const add = ({ reversed, verified }: Evidence["outcomes"]) => (verified === null || reversed === null ? null : verified + reversed);

/** Only what's new. A count that went down means the 30 days moved on. */
function subtract(now: Evidence, before: Evidence): Evidence {
  const less = (a: number | null, b: number | null) => {
    if (a === null || b === null) return null;
    if (a < b) throw new TestJourneyError("The saved check is too old to compare with. Save a new one, then test again.");
    return a - b;
  };
  const step = (key: string) => before.steps.find((item) => item.step_key === key);
  /* A reversal moves an earlier outcome from verified to reversed. That isn't
     an old saved check, and it isn't a new success either. When a new outcome
     arrived too, one that still stands may be the new one or an old one. */
  const reversed = less(now.outcomes.reversed, before.outcomes.reversed);
  const arrived = less(add(now.outcomes), add(before.outcomes));
  const gained = arrived === null ? null : now.outcomes.verified! - before.outcomes.verified!;
  const unclear = arrived !== null && arrived > 0 && gained! <= 0 && now.outcomes.verified! > 0;
  const verified = gained === null || unclear ? null : Math.max(0, gained);
  const actions = now.actions && before.actions
    ? now.actions.map((action) => {
        const old = before.actions!.find((item) => item.action_key === action.action_key && item.state === action.state && item.kind === action.kind);
        /* A request can move from pending to a result, so a state can shrink. */
        return { ...action, requests: Math.max(0, action.requests - (old?.requests ?? 0)) };
      }).filter((action) => action.requests > 0)
    : null;
  return {
    actions,
    answers_submitted: less(now.answers_submitted, before.answers_submitted),
    displays: less(now.displays, before.displays),
    journeys: less(now.journeys, before.journeys),
    outcomes: { reversed, verified },
    problems: less(now.problems, before.problems),
    steps: now.steps.map((item) => ({
      ...item,
      completed: less(item.completed, step(item.step_key)?.completed ?? 0)!,
      reached: less(item.reached, step(item.step_key)?.reached ?? 0)!,
    })),
  };
}

/** Counts have no visit and no order, so they never confirm a retry. */
function retryCheck(evidence: Evidence): Check {
  if (!evidence.actions) return { detail: "Actions couldn't be read.", state: "unknown" };
  const keys = [...new Set(evidence.actions.map((action) => action.action_key))];
  const has = (key: string, states: string[]) => evidence.actions!.some((action) => action.action_key === key && states.includes(action.state) && action.requests > 0);
  const both = keys.find((key) => has(key, ["failed", "expired"]) && has(key, ["succeeded"]));
  if (!both) {
    return keys.some((key) => has(key, ["failed", "expired"]))
      ? { detail: "An action failed and hasn't worked since.", state: "not_observed" }
      : { detail: "No action failed, so there was nothing to retry.", state: "not_observed" };
  }
  return { detail: `${both} has a failure and a success. Counts can't show that they were the same visit, or which came first.`, state: "ambiguous" };
}

function compare(expect: JourneyExpectation, evidence: Evidence, checks: { outcome: Check; receipt: Check }) {
  const differences: string[] = [];
  if (checks.receipt.state !== "observed") differences.push(checks.receipt.detail);
  for (const key of expect.steps ?? []) {
    if (!evidence.steps.some((step) => step.step_key === key && step.reached > 0)) differences.push(`Step ${key} wasn't reached.`);
  }
  if (expect.answer !== undefined) {
    if (evidence.answers_submitted === null) differences.push("Answers couldn't be read.");
    else if (expect.answer !== evidence.answers_submitted > 0) differences.push(expect.answer ? "No answer was submitted." : "An answer was submitted.");
  }
  if (expect.outcome !== undefined) {
    if (checks.outcome.state === "unknown") differences.push(checks.outcome.detail);
    else if (expect.outcome !== (checks.outcome.state === "confirmed")) differences.push(expect.outcome ? checks.outcome.detail : "An outcome was confirmed.");
  }
  return { differences, matched: !differences.length };
}

function nextCheck(input: { before: boolean; expected: { matched: boolean } | null; journeys: number; outcome: Check; receipt: Check; retry: Check }) {
  if (input.receipt.state !== "observed") return "Open the Funnel from your app in Test and finish it, then run this again.";
  if (input.before && input.journeys > 1) return "More than one visit arrived. Save a new result, then finish just one Test visit.";
  if (input.expected?.matched) return "This matches what you expected in Test. It says nothing about Live.";
  if (input.retry.state === "ambiguous")
    return 'To check the retry, ask your agent for get_funnel_results with environment "test". Its recoveries follow each visit.';
  if (["not_confirmed", "reversed"].includes(input.outcome.state)) return "Finish the action in Test and check that your server or Stripe reports the result.";
  return "Compare the differences with your Test visit, fix one thing, then test again.";
}
