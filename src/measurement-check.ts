/* Compares what the code sends for one action with what the workspace has
   received (LEA-3004). Only the action and event names are sent. */
import type { InstallationCheck } from "./measurement-installation.js";
import type { FoundEvent, MeasurementScan, ProposedChange, ScannedStep, StepState } from "./measurement-scan.js";
import { scannedSteps } from "./measurement-scan.js";
import { MEASUREMENT_COVERAGE_VERSION } from "./runtime-contracts.js";

export const MEASUREMENT_CHECK_VERSION = "measurement-check-2026-12-24.1";

/** The answer can't be trusted, so nothing is reported from it. */
export class MeasurementCheckError extends Error {}

export type StepFinding =
  | "code_present"
  | "event_observed"
  | "mapping_incomplete"
  | "missing"
  | "no_gate_found"
  | "not_applicable"
  | "unknown";
export type MeasurementCheck = {
  action: string;
  change: ProposedChange | { detail: string; event_name: string | null; kind: string; requires_approval: true; step: string | null } | null;
  code: MeasurementScan;
  /** Only with a Funnel ID. It never changes the verdict (LEA-2997). */
  installation?: InstallationCheck;
  kind: "measurement_check";
  limitations: string[];
  next_check: string;
  ok: boolean;
  schema_version: string;
  steps: Record<ScannedStep, { code: StepState; detail: string; finding: StepFinding; workspace: string }>;
  verdict: "covered" | "missing" | "unknown";
  workspace: { reason?: string; retries: string; state: "checked" | "not_checked"; workspace_id: string | null };
};

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);

/** What the workspace is asked. File names, lines and symbols stay here. */
export function coverageRequest(scan: MeasurementScan, options: { featureKey?: string; funnelId?: string; label?: string } = {}) {
  const events = new Map<string, FoundEvent>();
  for (const event of scan.events) {
    const known = events.get(event.event_name);
    if (!known || (known.sent_from === "browser" && event.sent_from !== "browser")) events.set(event.event_name, event);
  }
  return {
    ...(options.funnelId ? { funnel_id: options.funnelId } : {}),
    goal: {
      action: scan.action,
      ...(options.label ? { label: options.label } : {}),
      ...(options.featureKey ? { feature_key: options.featureKey } : {}),
      events: [...events.values()].slice(0, 12).map((event) => ({
        key: event.event_name,
        origin: "code",
        ...(event.sent_from === "unknown" ? {} : { sent_from: event.sent_from }),
        step: event.step,
      })),
      ...(scan.paths.gate.length ? { gated: true } : {}),
    },
  };
}

const details: Record<StepFinding, string> = {
  code_present: "The code sends it, but it hasn't arrived in the last 30 days. That can be low use.",
  event_observed: "It arrived in the last 30 days.",
  mapping_incomplete: "It arrives, but its meaning hasn't been confirmed in SaaSFunnels.",
  missing: "The code doesn't send it and it has never arrived.",
  no_gate_found: "No plan or limit check was found, so this may not apply.",
  not_applicable: "This can't happen for this action.",
  unknown: "This couldn't be worked out.",
};

export function compareMeasurement(scan: MeasurementScan, response: { coverage: unknown; workspaceId: string } | { reason: string }): MeasurementCheck {
  if ("reason" in response) {
    return {
      action: scan.action,
      change: scan.change,
      code: scan,
      kind: "measurement_check",
      limitations: ["Only the code was checked. Nothing here shows whether an event arrived."],
      next_check: "Run saasfunnels login, then run this again.",
      ok: false,
      schema_version: MEASUREMENT_CHECK_VERSION,
      steps: Object.fromEntries(scannedSteps.map((step) => {
        const finding: StepFinding = scan.steps[step] === "missing" ? "unknown" : scan.steps[step] === "present" ? "code_present" : scan.steps[step] === "no_gate_found" ? "no_gate_found" : "unknown";
        return [step, { code: scan.steps[step], detail: finding === "code_present" ? "The code sends it. Whether it arrives wasn't checked." : details[finding], finding, workspace: "not_checked" }];
      })) as MeasurementCheck["steps"],
      verdict: "unknown",
      workspace: { reason: response.reason, retries: "not_checked", state: "not_checked", workspace_id: null },
    };
  }
  const coverage = object(response.coverage);
  const goal = object(coverage.goal);
  if (coverage.kind !== "measurement_coverage" || coverage.contractVersion !== MEASUREMENT_COVERAGE_VERSION)
    throw new MeasurementCheckError("SaaSFunnels answered in a form this version can't read. Update saasfunnels and retry.");
  if (coverage.workspaceId !== response.workspaceId || goal.action !== scan.action)
    throw new MeasurementCheckError("The answer is for another workspace or action, so nothing was reported.");

  const remote = new Map(list(coverage.steps).map((step) => [step.step, step]));
  const steps = Object.fromEntries(scannedSteps.map((step) => {
    const code = scan.steps[step];
    const received = remote.get(step);
    const state = typeof received?.state === "string" ? received.state : "unknown";
    const mapping = list(received?.events).some((event) => event.mapping === "needs_review");
    const finding: StepFinding =
      state === "inapplicable" ? "not_applicable"
      : state === "observed" ? (mapping ? "mapping_incomplete" : "event_observed")
      : code === "present" ? "code_present"
      : code === "no_gate_found" ? "no_gate_found"
      : state === "unknown" || code === "unknown" ? "unknown"
      : state === "stale" || state === "mapped" ? "unknown"
      : "missing";
    const detail = finding === "event_observed" && code !== "present" ? "It arrives, though the code that sends it wasn't found here." : details[finding];
    return [step, { code, detail, finding, workspace: state }];
  })) as MeasurementCheck["steps"];

  const findings = scannedSteps.map((step) => steps[step].finding);
  const missing = scannedSteps.filter((step) => steps[step].finding === "missing");
  /* One change. Never a second copy of an event that already arrives. */
  const task = object(coverage.measurementTask);
  const first = list(task.changes).find((change) => change.kind !== "add_event");
  const change: MeasurementCheck["change"] =
    scan.change && missing.includes(scan.change.step)
      ? scan.change
      : first && !missing.length
        ? {
            detail: String(first.trigger ?? task.reason ?? ""),
            event_name: typeof first.eventName === "string" ? first.eventName : null,
            kind: String(first.kind),
            requires_approval: true,
            step: typeof first.step === "string" ? first.step : null,
          }
        : null;
  const verdict = missing.length || findings.includes("mapping_incomplete") ? "missing" : findings.some((finding) => finding === "unknown" || finding === "code_present") ? "unknown" : "covered";
  const linkage = object(coverage.linkage);
  return {
    action: scan.action,
    change,
    code: scan,
    kind: "measurement_check",
    limitations: (Array.isArray(coverage.limitations) ? coverage.limitations : []).filter((item): item is string => typeof item === "string"),
    next_check:
      verdict === "covered"
        ? "Every step arrives. Don't add events."
        : missing.length
          ? "Show the person this one change and wait for a yes before editing. Then run this again."
          : findings.includes("mapping_incomplete")
            ? "Confirm the event's meaning in SaaSFunnels, then run this again."
            : findings.includes("code_present")
              ? "Run the action once in Test, then run this again. Don't add another event."
              : "Open the files listed under unknown and check them by hand. Don't add events on a guess.",
    ok: verdict === "covered",
    schema_version: MEASUREMENT_CHECK_VERSION,
    steps,
    verdict,
    workspace: { retries: typeof linkage.state === "string" ? linkage.state : "unknown", state: "checked", workspace_id: response.workspaceId },
  };
}

/** 0 covered, 1 something to fix, 2 couldn't tell. Shared by every command. */
export const measurementExitCode = (verdict: "covered" | "missing" | "unknown") => (verdict === "covered" ? 0 : verdict === "missing" ? 1 : 2);
