/* Finds what an app's code already records for one customer action (LEA-3004):
   where it starts, what can stop it, how it fails and where it finishes.
   Everything runs on this computer. Code that can't be followed is reported as
   unknown, never as missing, and finding a call never proves it was received. */
import ts from "typescript";

import { readRepositorySources } from "./discovery-coverage.js";
import {
  actionSlug,
  sharedEventSteps,
  stepForEventName,
  stepSuffixes,
  stepWords,
  type MeasurementStep,
} from "./runtime-contracts.js";
import { enclosingSymbol, isProductNode, literalText, namedFeatureEvidence, parseApplicationSource } from "./source-analysis.js";

export const MEASUREMENT_SCAN_VERSION = "measurement-scan-2026-12-24.1";
export const scannedSteps = ["attempted", "blocked", "failed", "completed"] as const;
export type ScannedStep = (typeof scannedSteps)[number];
export type SentFrom = "browser" | "server" | "unknown";
export type Place = { file: string; line: number; symbol: string };

export type FoundEvent = Place & {
  event_name: string;
  /** How it was tied to the action. */
  matched: "action_property" | "event_name" | "other_name";
  /** Whether the call carries an attempt_id; retries can't be tied without one. */
  attempt_id: boolean;
  sent_from: SentFrom;
  step: ScannedStep;
};
export type Unknown = {
  code: "dynamic_event_name" | "handler_not_found" | "server_code_not_found" | "unsupported_language" | "untraced_call";
  detail: string;
  files: string[];
  /** Null when it could hide any step. */
  step: ScannedStep | null;
};
export type StepState = "browser_only" | "missing" | "no_gate_found" | "present" | "unknown";
export type ProposedChange = {
  event_id: string;
  event_kind: string | null;
  event_name: string;
  kind: "add_event";
  location: Place;
  properties: string[];
  requires_approval: true;
  semantic_type: string | null;
  /** The function the app already sends events with. */
  send_with: { file: string; symbol: string } | null;
  step: ScannedStep;
  trigger: string;
};
export type MeasurementScan = {
  action: string;
  change: ProposedChange | null;
  events: FoundEvent[];
  kind: "measurement_discovery";
  next_check: string;
  ok: boolean;
  paths: {
    entry: Array<Place & { runs_on: SentFrom }>;
    failure: Array<Place & { event_name: string | null }>;
    gate: Place[];
    success: Place[];
  };
  schema_version: string;
  steps: Record<ScannedStep, StepState>;
  unknown: Unknown[];
  verdict: "covered" | "missing" | "unknown";
};

export const actionPattern = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/;
const senderName = /^(?:track|capture|trackEvent|captureEvent|logEvent|sendEvent|recordEvent|emitEvent|trackServerEvent)$/;
const lookupName = /^(?:has|includes|indexOf|literal|enum|eq|neq|in|get|set|add|startsWith|endsWith|test|describe|it|expect|toBe|toEqual)$/;
const helperName = /^(?:get|list|format|parse|map|render|is|has|can|should|use)(?=[A-Z_]|$)/;
const gateName = /^(?:has|can|is|check|require|assert|enforce|plan|within|over|exceeds)\w*(?:Allow|Access|Plan|Limit|Quota|Feature|Entitle|Upgrade)|^(?:can)[A-Z]/;
const httpHandler = /^(?:GET|POST|PUT|PATCH|DELETE|default|handler|action)$/;
export const MAX_SCANNED_EVENTS = 40;
const cap = MAX_SCANNED_EVENTS;

/* ---------- Words ---------- */

const stem = (word: string) => (word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word);
const words = (value: string) =>
  value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
const hasAll = (value: string, wanted: string[]) => {
  const found = new Set(words(value));
  return wanted.every((word) => found.has(word));
};

/** The step a name suggests by its ending alone, for an action that was renamed. */
function stepByEnding(name: string): ScannedStep | null {
  const key = name.toLowerCase();
  for (const [step, suffixes] of stepSuffixes)
    if (step !== "recovered" && suffixes.some((suffix) => key.endsWith(`_${suffix}`))) return step as ScannedStep;
  return null;
}
const scanned = (step: MeasurementStep | null | undefined) =>
  step && (scannedSteps as readonly string[]).includes(step) ? (step as ScannedStep) : null;

/* ---------- Syntax helpers ---------- */

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;
const isFn = (node: ts.Node): node is Fn =>
  ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node);

function fnName(node: Fn): string | null {
  if (node.name) return node.name.getText();
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.name.getText().replace(/["']/g, "");
  /* export const POST = withAuth(async () => …) */
  if (ts.isCallExpression(parent) && ts.isVariableDeclaration(parent.parent)) return parent.parent.name.getText();
  if (ts.isExportAssignment(parent)) return "default";
  return null;
}
const isExportedDefault = (node: Fn) =>
  ts.canHaveModifiers(node) && Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword));

function enclosingFns(node: ts.Node): Fn[] {
  const found: Fn[] = [];
  for (let current = node.parent; current; current = current.parent) if (isFn(current)) found.push(current);
  return found;
}
function unwrap(node: ts.Expression): ts.Expression {
  while (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) node = node.expression;
  return node;
}
function property(node: ts.Expression | undefined, names: string[]): ts.Expression | null {
  const object = node && unwrap(node);
  if (!object || !ts.isObjectLiteralExpression(object)) return null;
  for (const item of object.properties) {
    const name = item.name?.getText().replace(/["']/g, "");
    if (!name || !names.includes(name)) continue;
    if (ts.isPropertyAssignment(item)) return item.initializer;
    if (ts.isShorthandPropertyAssignment(item)) return item.name;
  }
  return null;
}
function callee(call: ts.CallExpression) {
  const target = call.expression;
  if (ts.isIdentifier(target)) return { method: false, name: target.text };
  return ts.isPropertyAccessExpression(target) ? { method: true, name: target.name.text } : null;
}

type Source = {
  /** Collected once, so following names never walks the whole file again. */
  calls: Array<{ method: boolean; name: string; node: ts.CallExpression }>;
  file: ts.SourceFile;
  fns: Fn[];
  imports: Map<string, string>;
  named: Array<{ event: ts.Expression; node: ts.ObjectLiteralExpression }>;
  path: string;
  runsOn: SentFrom;
};
function readSource(file: ts.SourceFile): Source {
  const imports = new Map<string, string>();
  const modules: string[] = [];
  const directives = new Set<string>();
  let markup = false;
  for (const statement of file.statements) {
    if (ts.isExpressionStatement(statement)) directives.add(literalText(statement.expression) ?? "");
    if (!ts.isImportDeclaration(statement)) continue;
    modules.push(literalText(statement.moduleSpecifier) ?? "");
    const clause = statement.importClause;
    if (clause?.name) imports.set(clause.name.text, "default");
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings))
      for (const item of clause.namedBindings.elements) imports.set(item.name.text, (item.propertyName ?? item.name).text);
  }
  const calls: Source["calls"] = [];
  const fns: Fn[] = [];
  const named: Source["named"] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) markup = true;
    else if (isFn(node)) fns.push(node);
    else if (ts.isCallExpression(node)) {
      const target = callee(node);
      if (target) calls.push({ ...target, node });
    } else if (ts.isObjectLiteralExpression(node)) {
      const event = property(node, ["event_name"]) ?? (property(node, ["properties", "distinctId", "userId", "anonymousId", "account_id"]) ? property(node, ["event"]) : null);
      if (event && enclosingFns(node).length) named.push({ event, node });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const server =
    directives.has("use server") ||
    /(?:^|\/)(?:route|\+server|middleware)\.[cm]?[jt]s$|(?:^|\/)(?:api|server|workers?|jobs?|functions|lambdas?|inngest)\//.test(file.fileName) ||
    modules.some((name) => /^(?:node:|server-only$|next\/server$|express$|fastify$|hono(?:\/|$)|koa$|@nestjs\/|inngest$|bullmq$|posthog-node$|@segment\/analytics-node$)/.test(name));
  const browser =
    directives.has("use client") || modules.some((name) => /^(?:posthog-js|@segment\/analytics-next|mixpanel-browser)(?:\/|$)/.test(name)) || (markup && !server);
  return { calls, file, fns, imports, named, path: file.fileName, runsOn: browser ? "browser" : server ? "server" : "unknown" };
}

/* ---------- Following event names ---------- */

/** A function that sends an event under a name its caller passes in. */
type Wrapper = { file: string; fn: Fn; index: number; name: string; prop: string | null; source: Source };
type Send = { action: string | null; attempt: boolean; name: string; node: ts.Node; source: Source; wrapper: Wrapper | null };
type Loose = { literal: string | null; node: ts.Node; source: Source };

function constants(sources: Source[]) {
  const values = new Map<string, string | null>();
  const add = (key: string, value: string) => values.set(key, values.has(key) && values.get(key) !== value ? null : value);
  for (const { file, path } of sources)
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const item of statement.declarationList.declarations) {
        if (!item.initializer || !ts.isIdentifier(item.name)) continue;
        const value = unwrap(item.initializer);
        const text = literalText(value);
        const entries: Array<[string, string]> = text !== null
          ? [[item.name.text, text]]
          : ts.isObjectLiteralExpression(value)
            ? value.properties.flatMap((entry): Array<[string, string]> => {
                const inner = ts.isPropertyAssignment(entry) ? literalText(unwrap(entry.initializer)) : null;
                return inner === null ? [] : [[`${(item.name as ts.Identifier).text}.${entry.name!.getText().replace(/["']/g, "")}`, inner]];
              })
            : [];
        for (const [key, inner] of entries) {
          add(key, inner);
          values.set(`${path}#${key}`, inner);
        }
      }
    }
  return (source: Source, node: ts.Expression) => {
    const key = node.getText();
    const own = values.get(`${source.path}#${key}`);
    if (own) return own;
    const [root, ...rest] = key.split(".");
    const imported = source.imports.get(root!);
    return (imported && values.get([imported, ...rest].join("."))) || null;
  };
}

type Resolved = { names: string[]; param: { fn: Fn; index: number; prop: string | null } | null };
function resolver(sources: Source[]) {
  const constant = constants(sources);
  const resolve = (source: Source, raw: ts.Expression): Resolved => {
    const node = unwrap(raw);
    const text = literalText(node);
    if (text !== null) return { names: [text], param: null };
    if (ts.isConditionalExpression(node)) {
      const both = [resolve(source, node.whenTrue), resolve(source, node.whenFalse)];
      return both.every((item) => item.names.length) ? { names: both.flatMap((item) => item.names), param: null } : { names: [], param: null };
    }
    const root = ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) ? node.expression.text : null;
    if (root)
      for (const fn of enclosingFns(node))
        for (const [index, item] of fn.parameters.entries()) {
          if (ts.isIdentifier(item.name) && item.name.text === root)
            return { names: [], param: { fn, index, prop: ts.isPropertyAccessExpression(node) ? node.name.text : null } };
          if (ts.isObjectBindingPattern(item.name) && ts.isIdentifier(node))
            for (const element of item.name.elements)
              if (ts.isIdentifier(element.name) && element.name.text === root)
                return { names: [], param: { fn, index, prop: (element.propertyName ?? element.name).getText() } };
        }
    const value = ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) ? constant(source, node) : null;
    return { names: value ? [value] : [], param: null };
  };
  return resolve;
}

function followSends(sources: Source[], relevant: (literal: string) => boolean) {
  const resolve = resolver(sources);
  const wrappers: Wrapper[] = [];
  const wrapperFor = (source: Source, name: string, method: boolean): Wrapper | null => {
    if (!wrappers.length) return null;
    const own = wrappers.filter((item) => item.name === name && item.file === source.path);
    if (own.length) return own.length === 1 ? own[0]! : null;
    const imported = method ? name : source.imports.get(name);
    if (!imported) return null;
    const found = wrappers.filter((item) => item.name === imported || (imported === "default" && (item.name === name || isExportedDefault(item.fn))));
    return found.length === 1 ? found[0]! : null;
  };
  const remember = (source: Source, param: NonNullable<Resolved["param"]>) => {
    const name = fnName(param.fn);
    if (!name || wrappers.some((item) => item.fn === param.fn)) return false;
    wrappers.push({ file: source.path, fn: param.fn, index: param.index, name, prop: param.prop, source });
    return true;
  };
  const pass = (collect: { loose: Loose[]; sends: Send[] } | null) => {
    let grew = false;
    for (const source of sources) {
      const report = (node: ts.Node, nameNode: ts.Expression, wrapper: Wrapper | null, details: ts.Node) => {
        const { names, param } = resolve(source, nameNode);
        if (!names.length && !param && !collect) return;
        if (!isProductNode(node)) return;
        if (param) grew = remember(source, param) || grew;
        if (!collect) return;
        const text = details.getText() + (wrapper ? wrapper.fn.getText() : "");
        const actionNode = findAction(details) ?? null;
        const action = actionNode ? resolve(source, actionNode).names[0] ?? null : null;
        for (const name of names) collect.sends.push({ action, attempt: /\battempt_?id\b/i.test(text), name, node, source, wrapper });
        if (!names.length && !param) collect.loose.push({ literal: null, node, source });
      };
      for (const { event, node } of source.named) report(node, event, null, node);
      for (const { method, name, node } of source.calls) {
        const wrapper = wrapperFor(source, name, method);
        if (wrapper) {
          const argument = node.arguments[wrapper.index];
          const nameNode = wrapper.prop ? property(argument, [wrapper.prop]) : argument;
          if (nameNode) report(node, nameNode, wrapper, node);
          else if (collect && isProductNode(node)) collect.loose.push({ literal: null, node, source });
        } else if (senderName.test(name) && node.arguments[0] && !ts.isObjectLiteralExpression(unwrap(node.arguments[0]))) {
          const first = resolve(source, node.arguments[0]);
          /* sendEvent(event) passes a whole event on; its name is read where it's built. */
          const whole = first.param && !first.param.prop && !/^(?:name|event_?name|key|type)$/i.test(node.arguments[0].getText()) && node.arguments.length === 1;
          if (!whole && (first.names.length || first.param || node.arguments.length > 1)) report(node, node.arguments[0], null, node);
        } else if (collect && !lookupName.test(name))
          for (const argument of node.arguments) {
            const literal = literalText(argument);
            if (literal && relevant(literal) && isProductNode(node)) collect.loose.push({ literal, node, source });
          }
      }
    }
    return grew;
  };
  for (let round = 0; round < 6 && pass(null); round += 1);
  const found = { loose: [] as Loose[], sends: [] as Send[] };
  pass(found);
  return { ...found, wrappers };
}

/** `action` or `feature_key` in the event's properties. */
function findAction(node: ts.Node): ts.Expression | undefined {
  return ts.forEachChild(node, (child): ts.Expression | undefined => {
    if (isFn(child)) return undefined;
    if (ts.isPropertyAssignment(child) && child.name.getText().replace(/["']/g, "") === "action") return child.initializer;
    return findAction(child);
  });
}

/* ---------- The action's own code ---------- */

type Handler = { fn: Fn; name: string; source: Source };
/* Words that say where a function sits, not that it does something else. */
const roleWords = new Set(["action", "handle", "handler", "on", "process", "run", "start", "do", "async", "server", "job", "task", "submit", "with", "context", "from", "for", "to"].map(stem));
/** The closest matches only: publishFunnelAction, not declineFunnelPublishRequest. */
function findHandlers(sources: Source[], wanted: string[], wrappers: Wrapper[]): Handler[] {
  const found: Array<Handler & { distance: number }> = [];
  const extra = (value: string) => words(value).filter((word) => !wanted.includes(word) && !roleWords.has(word)).length;
  for (const source of sources) {
    const route = source.runsOn === "server" && hasAll(source.path, wanted);
    const writes = route && source.fns.some((fn) => /^(?:POST|PUT|PATCH|DELETE)$/.test(fnName(fn) ?? ""));
    for (const fn of source.fns) {
      if (!fn.body || wrappers.some((item) => item.fn === fn)) continue;
      const name = isExportedDefault(fn) ? "default" : fnName(fn);
      if (!name || !/^[\w$]+$/.test(name)) continue;
      const byName = hasAll(name, wanted) && !helperName.test(name);
      const byRoute = route && httpHandler.test(name) && !(writes && name === "GET");
      if ((!byName && !byRoute) || !isProductNode(fn)) continue;
      if (found.some((item) => item.source === source && within(fn, item.fn))) continue;
      const folder = source.path.replace(/\/route\.\w+$/, "").split("/").slice(-2).join("/");
      found.push({ distance: byName ? extra(name) : extra(folder), fn, name: name === "default" ? fn.name?.getText() ?? "default" : name, source });
    }
  }
  /* A closely named button never hides the server code behind it. */
  const side = (item: Handler) => item.source.runsOn === "browser";
  return found.filter((item) => found.every((other) => side(other) !== side(item) || other.distance >= item.distance));
}

const within = (node: ts.Node, outer: ts.Node) => node.getSourceFile() === outer.getSourceFile() && node.pos >= outer.pos && node.end <= outer.end;
const place = (source: Source, node: ts.Node, symbol?: string): Place => ({
  file: source.path,
  line: source.file.getLineAndCharacterOfPosition(node.getStart(source.file)).line + 1,
  symbol: symbol ?? enclosingSymbol(node),
});

function readHandler({ fn, name, source }: Handler) {
  const gates: Place[] = [];
  const failures: ts.Node[] = [];
  const successes: ts.Node[] = [];
  const named = namedFeatureEvidence(source.path, source.file.text).filter((item) => item.kind !== "funnel_trigger");
  const visit = (node: ts.Node, failing: boolean): void => {
    let inFailure = failing;
    if (ts.isCatchClause(node)) {
      failures.push(node);
      inFailure = true;
    }
    if (ts.isCallExpression(node)) {
      const target = callee(node);
      const at = place(source, node, name);
      if (target && (gateName.test(target.name) || named.some((item) => item.line === at.line))) gates.push(at);
      /* .catch(() => …) and .then(ok, failed) */
      if (target?.name === "catch" && node.arguments[0] && !/=>\s*(?:undefined|null|\{\s*\})\s*$/.test(node.arguments[0].getText())) failures.push(node.arguments[0]);
    }
    if (ts.isReturnStatement(node) && !inFailure && node.expression && !/\b(?:ok|success)\s*:\s*false\b|\b(?:status|statusCode)\s*[:(]\s*[45]\d\d|\berror\s*:/.test(node.expression.getText())) successes.push(node);
    ts.forEachChild(node, (child) => visit(child, inFailure));
  };
  visit(fn.body!, false);
  return { failures, gates, success: successes.at(-1) ?? null };
}

/* ---------- The result ---------- */

export async function discoverMeasurement(input: { action: string; cwd: string }): Promise<MeasurementScan> {
  const { action } = input;
  const slug = actionSlug(action);
  const wanted = [...new Set(words(slug))];
  const all: Source[] = [];
  const foreign: string[] = [];
  const mentions = (text: string) => hasAll(text, wanted) && wanted.length > 0;
  const mentionPattern = new RegExp(`${slug}|${wanted.join("\\w{0,3}[_ .-]?")}|${[...wanted].reverse().join("\\w{0,3}[_ .-]?")}`, "i");
  let unsupported = 0;
  await readRepositorySources(
    input.cwd,
    (path, source) => void all.push(readSource(parseApplicationSource(path, source))),
    (path, contents) => {
      unsupported += 1;
      if (mentions(path) || mentionPattern.test(contents.toString("utf8"))) foreign.push(path);
    },
  );
  const { loose, sends, wrappers } = followSends(all, (literal) => stepForEventName(literal, action) !== null);
  const handlers = findHandlers(all, wanted, wrappers).slice(0, cap);
  const inHandler = (node: ts.Node) => handlers.find((handler) => within(node, handler.fn)) ?? null;

  const events: FoundEvent[] = [];
  for (const send of sends) {
    const own = scanned(stepForEventName(send.name, action));
    const byAction = send.action === action ? scanned(sharedEventSteps[send.name]) ?? stepByEnding(send.name) : null;
    /* Renamed feature, same events: the handler still sends the old names. */
    const other = !own && !byAction && inHandler(send.node) && words(send.name).some((word) => wanted.includes(word)) ? stepByEnding(send.name) : null;
    const step = own ?? byAction ?? other;
    if (!step) continue;
    const at = place(send.source, send.node);
    if (events.some((event) => event.event_name === send.name && event.file === at.file && event.line === at.line)) continue;
    events.push({
      ...at,
      attempt_id: send.attempt,
      event_name: send.name,
      matched: own ? "event_name" : byAction ? "action_property" : "other_name",
      sent_from: send.source.runsOn,
      step,
    });
  }
  events.sort((a, b) => scannedSteps.indexOf(a.step) - scannedSteps.indexOf(b.step) || a.file.localeCompare(b.file) || a.line - b.line);

  const server = handlers.filter((handler) => handler.source.runsOn !== "browser");
  const reads = server.map((handler) => ({ handler, ...readHandler(handler) }));
  const gates = reads.flatMap((read) => read.gates);
  const failures = reads.flatMap(({ failures: found, handler }) =>
    found.map((node) => ({
      ...place(handler.source, node, handler.name),
      event_name: sends.find((send) => within(send.node, node) && events.some((event) => event.step === "failed" && event.event_name === send.name))?.name ?? null,
    })),
  );
  const successes = reads.flatMap(({ handler, success }) => (success ? [place(handler.source, success, handler.name)] : []));

  const unknown: Unknown[] = [];
  const note = (code: Unknown["code"], detail: string, nodes: Array<string>, step: ScannedStep | null = null) =>
    unknown.push({ code, detail, files: [...new Set(nodes)].sort().slice(0, 12), step });
  if (foreign.length) note("unsupported_language", "These files mention the action in a language this check can't read.", foreign);
  if (!handlers.length && !events.length)
    note("handler_not_found", unsupported && !foreign.length ? "No code for this action was found. Part of this app is in a language this check can't read." : "No code for this action was found. Try the name your code uses, such as report.export.", []);
  else if (!server.length && !events.some((event) => event.sent_from !== "browser"))
    note("server_code_not_found", "Only browser code was found. The server part may be in another repository.", handlers.map((handler) => handler.source.path));
  const dynamic = loose.filter((item) => item.literal === null && (inHandler(item.node) || mentions(item.source.path)));
  if (dynamic.length) note("dynamic_event_name", "An event name here is worked out while the app runs.", dynamic.map((item) => item.source.path));
  for (const step of scannedSteps) {
    const untraced = loose.filter((item) => item.literal !== null && scanned(stepForEventName(item.literal, action)) === step);
    if (untraced.length && !events.some((event) => event.step === step))
      note("untraced_call", "An event name for this step is passed to a function this check couldn't follow.", untraced.map((item) => item.source.path), step);
  }

  const steps = Object.fromEntries(scannedSteps.map((step): [ScannedStep, StepState] => {
    const found = events.filter((event) => event.step === step);
    if (found.some((event) => event.sent_from !== "browser")) return [step, "present"];
    if (unknown.some((item) => item.step === null || item.step === step) || !server.length) return [step, found.length ? "browser_only" : "unknown"];
    if (found.length) return [step, "browser_only"];
    return [step, step === "blocked" && !gates.length ? "no_gate_found" : "missing"];
  })) as Record<ScannedStep, StepState>;

  const change = proposeChange({ action, events, failures, gates, server, slug, steps, successes, wrappers, sends });
  const states = Object.values(steps);
  const verdict = states.includes("missing") || (change && states.includes("browser_only")) ? "missing" : states.includes("unknown") || states.includes("browser_only") ? "unknown" : "covered";
  return {
    action,
    change,
    events: events.slice(0, cap),
    kind: "measurement_discovery",
    next_check:
      verdict === "missing"
        ? "Show the person this one change and wait for a yes before editing. Then run this again."
        : verdict === "unknown"
          ? "Open the files listed under unknown and check them by hand. Don't add events on a guess."
          : `Finding the code doesn't prove events arrive. Run doctor --coverage --action ${action} to compare with your workspace.`,
    ok: verdict === "covered",
    paths: {
      entry: handlers.map((handler) => ({ ...place(handler.source, handler.fn, handler.name), runs_on: handler.source.runsOn })),
      failure: failures.slice(0, cap),
      gate: gates.slice(0, cap),
      success: successes.slice(0, cap),
    },
    schema_version: MEASUREMENT_SCAN_VERSION,
    steps,
    unknown,
    verdict,
  };
}

/** One change at a time, most useful first: a finished attempt, then failures. */
function proposeChange(input: {
  action: string;
  events: FoundEvent[];
  failures: Array<Place & { event_name: string | null }>;
  gates: Place[];
  sends: Send[];
  server: Handler[];
  slug: string;
  steps: Record<ScannedStep, StepState>;
  successes: Place[];
  wrappers: Wrapper[];
}): ProposedChange | null {
  const handler = input.server[0];
  if (!handler) return null;
  const step = (["completed", "failed", "attempted", "blocked"] as const).find((item) => input.steps[item] === "missing" || (input.steps[item] === "browser_only" && input.steps.attempted !== "unknown"));
  if (!step) return null;
  const strip = ({ file, line, symbol }: Place): Place => ({ file, line, symbol });
  const entry = place(handler.source, handler.fn, handler.name);
  const location = step === "completed" ? input.successes[0] : step === "failed" ? input.failures.find((item) => !item.event_name) : step === "blocked" ? input.gates[0] : undefined;
  const taken = new Set(input.events.map((event) => event.event_name));
  const suffixes = [stepWords[step].suffix, ...(stepSuffixes.find(([item]) => item === step)?.[1] ?? [])];
  const suffix = suffixes.find((item) => !taken.has(`${input.slug}_${item}`)) ?? stepWords[step].suffix;
  const used = input.sends.map((send) => send.wrapper).find((item) => item && item.source.runsOn !== "browser") ?? input.wrappers.find((item) => item.source.runsOn === "server");
  return {
    event_id: `${input.action}:<attempt_id>:${step === "failed" ? "<try>:" : ""}${suffix}`,
    event_kind: stepWords[step].eventKind,
    event_name: `${input.slug}_${suffix}`,
    kind: "add_event",
    location: strip(location ?? entry),
    properties: stepWords[step].properties,
    requires_approval: true,
    semantic_type: stepWords[step].semanticType,
    send_with: used ? { file: used.file, symbol: used.name } : null,
    step,
    trigger: stepWords[step].trigger,
  };
}
