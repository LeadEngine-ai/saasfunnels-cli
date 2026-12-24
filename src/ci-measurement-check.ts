/* `saasfunnels ci measurement-check` (LEA-3005): warns when a code change may
   stop SaaSFunnels from receiving events a team relies on. It compares the
   code with a list the team approved earlier. Local and read-only: no key, no
   network, and it only reads source, never runs it. In a pull request the
   list comes from the base branch, so a change can't approve itself. */
import { dirname, join } from "node:path";
import { z } from "zod";

import type { AgentCommandRunner } from "./agent-mcp.js";
import { actionPattern, discoverMeasurement, MAX_SCANNED_EVENTS, scannedSteps, type MeasurementScan, type ScannedStep } from "./measurement-scan.js";

export const MEASUREMENT_LIST_PATH = ".saasfunnels/measurement.json";
export const MEASUREMENT_LIST_VERSION = "measurement-list-2026-12-24.1";
const maxActions = 20;

const line = (max: number) => z.string().trim().min(1).max(max);
const stepSchema = z.enum(scannedSteps);
const actionSchema = z.object({
  action: z.string().max(80).regex(actionPattern),
  events: z.array(z.object({
    attempt_id: z.boolean(),
    event_name: line(160),
    places: z.array(z.object({ file: line(400), symbol: line(200) })).min(1).max(50),
    sent_from: z.enum(["browser", "server", "unknown"]),
    step: stepSchema,
  })).min(1).max(100),
  /** What the check couldn't follow when the list was approved. */
  unknown: z.array(z.object({ code: line(80), files: z.array(line(400)).max(12), step: stepSchema.nullable() })).max(50),
  /** Goals and Funnels that rely on these events, as the team names them. */
  used_by: z.array(line(160)).max(20),
});
const listSchema = z.object({
  actions: z.array(actionSchema).max(maxActions),
  schema_version: z.literal(MEASUREMENT_LIST_VERSION),
});
export type MeasurementList = z.infer<typeof listSchema>;
type ApprovedAction = MeasurementList["actions"][number];

export class MeasurementListError extends Error {}

export type MeasurementChange = {
  action: string;
  detail: string;
  event_name: string;
  files: string[];
  kind: "attempt_id_not_found" | "moved" | "moved_to_browser" | "not_found" | "renamed" | "unclear";
  step: ScannedStep;
  used_by: string[];
  /** moved is harmless and unclear isn't a finding; the rest need a look. */
  warning: boolean;
};

function readList(text: string, where: string): MeasurementList {
  try {
    return listSchema.parse(JSON.parse(text));
  } catch {
    throw new MeasurementListError(`${where} isn't a list this version can read. Restore it from Git, or update saasfunnels.`);
  }
}

/** What the code sends now, without line numbers, which change all the time. */
export function approvedAction(scan: MeasurementScan, usedBy: string[]): ApprovedAction {
  const events = new Map<string, ApprovedAction["events"][number]>();
  for (const event of scan.events) {
    const key = `${event.step}:${event.event_name}`;
    const saved = events.get(key);
    const place = { file: event.file, symbol: event.symbol };
    if (!saved) {
      events.set(key, { attempt_id: event.attempt_id, event_name: event.event_name, places: [place], sent_from: event.sent_from, step: event.step });
      continue;
    }
    if (!saved.places.some((item) => item.file === place.file && item.symbol === place.symbol)) saved.places.push(place);
    saved.attempt_id ||= event.attempt_id;
    if (event.sent_from === "server") saved.sent_from = "server";
  }
  return {
    action: scan.action,
    events: [...events.values()],
    unknown: scan.unknown.map(({ code, files, step }) => ({ code, files, step })),
    used_by: [...new Set(usedBy)],
  };
}

export function compareAction(approved: ApprovedAction, scan: MeasurementScan): MeasurementChange[] {
  const now = { ...approvedAction(scan, []), truncated: scan.events.length >= MAX_SCANNED_EVENTS };
  const known = new Set(approved.events.map((event) => event.event_name));
  return approved.events.flatMap((event): MeasurementChange[] => {
    const files = [...new Set(event.places.map((place) => place.file))];
    const change = (kind: MeasurementChange["kind"], detail: string, at = files): MeasurementChange => ({
      action: approved.action,
      detail,
      event_name: event.event_name,
      files: at,
      kind,
      step: event.step,
      used_by: approved.used_by,
      warning: kind !== "moved" && kind !== "unclear",
    });
    const found = now.events.find((item) => item.event_name === event.event_name && item.step === event.step);
    if (found) {
      const at = [...new Set(found.places.map((place) => place.file))];
      if (event.sent_from === "server" && found.sent_from === "browser")
        return [change("moved_to_browser", "It is now sent from the browser only, which can't prove a result and misses people who block tracking.", at)];
      if (event.attempt_id && !found.attempt_id)
        return [change("attempt_id_not_found", "It no longer carries an attempt_id, so a retry can't be tied to the first try.", at)];
      const moved = !found.places.some((place) => event.places.some((old) => old.file === place.file && old.symbol === place.symbol));
      return moved ? [change("moved", "It is still sent, from a different place.", at)] : [];
    }
    /* Code the check can't follow might still send it, so that isn't a loss.
       Gaps that were there when the list was approved don't count, unless
       they are in the very file that sent this event. */
    const hidden = scan.unknown.filter((item) => (item.step === null || item.step === event.step) &&
      (item.files.some((file) => files.includes(file)) || !approved.unknown.some((old) =>
        old.code === item.code && old.step === item.step && item.files.every((file) => old.files.includes(file)))));
    if (now.truncated)
      return [change("unclear", "It might still be sent. This action has more events than the check can list.")];
    if (hidden.length)
      return [change("unclear", `It might still be sent. ${hidden[0]!.detail}`, hidden[0]!.files.length ? hidden[0]!.files : files)];
    const renamed = now.events.filter((item) => item.step === event.step && !known.has(item.event_name));
    if (renamed.length)
      return [change("renamed", `The code now sends ${renamed.map((item) => item.event_name).join(", ")} instead. Anything waiting for the old name stops seeing it.`,
        [...new Set(renamed.flatMap((item) => item.places.map((place) => place.file)))])];
    return [change("not_found", "It was sent from here before, and this check can't find it any more.")];
  });
}

type FileSystem = {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, contents: string, encoding: "utf8"): Promise<void>;
};
type Input = { cwd: string; fs: FileSystem; run: AgentCommandRunner };

async function localList({ cwd, fs }: Input) {
  try {
    return await fs.readFile(join(cwd, MEASUREMENT_LIST_PATH), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function baseList({ cwd, run }: Input, ref: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(ref) || ref.includes("..") || ref.length > 200)
    throw new MeasurementListError("--base needs a branch, such as origin/main.");
  const commit = await run("git", ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd });
  if (commit?.exitCode !== 0) throw new MeasurementListError(`Couldn't find ${ref} here. Fetch it first, such as with fetch-depth: 0 in actions/checkout.`);
  /* Listed first, so a missing file isn't confused with a failed read. */
  const listed = await run("git", ["ls-tree", "--name-only", commit.stdout.trim(), "--", MEASUREMENT_LIST_PATH], { cwd });
  if (listed?.exitCode !== 0) throw new MeasurementListError(`Couldn't read ${ref}.`);
  if (!listed.stdout.trim()) return null;
  const file = await run("git", ["show", `${commit.stdout.trim()}:./${MEASUREMENT_LIST_PATH}`], { cwd });
  if (file?.exitCode !== 0) throw new MeasurementListError(`Couldn't read ${MEASUREMENT_LIST_PATH} on ${ref}.`);
  return file.stdout;
}

export async function checkMeasurement(input: Input & { base?: string }) {
  const [local, approved] = await Promise.all([localList(input), input.base ? baseList(input, input.base) : null]);
  const text = input.base ? approved : local;
  const shared = {
    base: input.base ?? null,
    kind: "measurement_check" as const,
    /** The change also edits the list. Merging it is what accepts the edit. */
    list_edited: Boolean(input.base) && local !== approved,
    ok: true as const,
    schema_version: MEASUREMENT_LIST_VERSION,
  };
  if (text === null) return { ...shared, changes: [] as MeasurementChange[], checked: [] as string[], verdict: "nothing_approved" as const };
  const list = readList(text, input.base ? `${MEASUREMENT_LIST_PATH} on ${input.base}` : MEASUREMENT_LIST_PATH);
  const changes: MeasurementChange[] = [];
  for (const action of list.actions) changes.push(...compareAction(action, await discoverMeasurement({ action: action.action, cwd: input.cwd })));
  const verdict = changes.some((item) => item.warning) ? "needs_a_look" as const
    : changes.some((item) => item.kind === "unclear") ? "unclear" as const : "unchanged" as const;
  return { ...shared, changes, checked: list.actions.map((item) => item.action), verdict };
}

/** Saves what the code sends today as the list later changes are compared with. */
export async function approveMeasurement(input: Input & { action: string; remove: boolean; usedBy: string[] }) {
  const text = await localList(input);
  const list: MeasurementList = text === null ? { actions: [], schema_version: MEASUREMENT_LIST_VERSION } : readList(text, MEASUREMENT_LIST_PATH);
  const before = list.actions.find((item) => item.action === input.action);
  const rest = list.actions.filter((item) => item.action !== input.action);
  let saved: ApprovedAction | null = null;
  if (input.remove) {
    if (!before) throw new MeasurementListError(`${input.action} isn't on the list.`);
  } else {
    if (rest.length >= maxActions) throw new MeasurementListError(`The list holds up to ${maxActions} actions. Remove one first.`);
    const scan = await discoverMeasurement({ action: input.action, cwd: input.cwd });
    if (!scan.events.length)
      throw new MeasurementListError(`No events for ${input.action} were found in this code, so there's nothing to keep. Run events discover --action ${input.action} to see what's missing.`);
    saved = approvedAction(scan, input.usedBy.length ? input.usedBy : (before?.used_by ?? []));
  }
  const next = listSchema.safeParse({
    actions: [...rest, ...(saved ? [saved] : [])].sort((a, b) => a.action.localeCompare(b.action)),
    schema_version: MEASUREMENT_LIST_VERSION,
  });
  if (!next.success) throw new MeasurementListError("That list would be too long to save. Shorten the names in --used-by.");
  const path = join(input.cwd, MEASUREMENT_LIST_PATH);
  await input.fs.mkdir(dirname(path), { recursive: true });
  await input.fs.writeFile(path, `${JSON.stringify(next.data, null, 2)}\n`, "utf8");
  return { action: input.action, events: saved?.events ?? [], kind: "measurement_list_saved" as const, ok: true as const, path: MEASUREMENT_LIST_PATH, removed: input.remove };
}

/** Printed for the team to add themselves. Needs no secrets, so it is safe on forks. */
export function measurementCheckWorkflow(cliVersion: string) {
  return `name: SaaSFunnels measurement check
# Warns when a pull request may stop events your Funnels and goals rely on.
# It never blocks a merge, needs no secrets and sends nothing off this runner.
on:
  pull_request:
permissions:
  contents: read
jobs:
  measurement-check:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
        with: { fetch-depth: 0, persist-credentials: false }
      - uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
        with: { node-version: 22, package-manager-cache: false }
      - name: Compare with the approved events
        env:
          BASE_REF: \${{ github.base_ref }}
        run: |
          set -euo pipefail
          npx --yes saasfunnels@${cliVersion} ci measurement-check --base "origin/\${BASE_REF}" | tee "\${RUNNER_TEMP}/measurement-check.txt"
          { echo "### SaaSFunnels measurement"; echo '\`\`\`'; cat "\${RUNNER_TEMP}/measurement-check.txt"; echo '\`\`\`'; } >> "\${GITHUB_STEP_SUMMARY}"
`;
}
