/* `saasfunnels funnels types <funnel_id>` (LEA-2328): TypeScript types for
   a Funnel the merchant's app draws itself, from its draft definition. The
   types name each step, its answers and its buttons, so the app's own
   components can't drift from what the Funnel sends. */

import { z } from "zod";

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const literal = (value: string) => JSON.stringify(value);

const union = (values: string[]) =>
  values.length ? [...new Set(values)].map(literal).join(" | ") : "never";

function pascal(key: string) {
  const name = key
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");
  return /^[0-9]/.test(name) ? `Step${name}` : name || "Step";
}

function answerType(field: JsonObject) {
  const optionKeys = Array.isArray(field.options)
    ? field.options.flatMap((option) => (isObject(option) && typeof option.key === "string" ? [option.key] : []))
    : [];
  switch (field.kind) {
    case "single_select":
      return union(optionKeys);
    case "multi_select":
      return `Array<${union(optionKeys)}>`;
    case "yes_no":
    case "consent":
      return "boolean";
    case "rating":
    case "integer":
      return "number";
    default:
      return "string";
  }
}

// Only the structural facts the host binds to. Exclude draft text, targeting,
// billing terms and route destinations, which remain with SaaSFunnels.
const marker = "// saasfunnels-binding-v1 ";
const key = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/);
const row = z.object({
  kind: z.enum(["placement", "component", "field", "action"]),
  path: z.array(key).max(4),
  value: z.array(z.unknown()).min(1),
});
type Row = z.infer<typeof row>;

function bindingRows(definition: JsonObject): Row[] | undefined {
  if (definition.drawnByApp !== true || !isObject(definition.trigger) ||
      !Array.isArray(definition.steps) || !definition.steps.length) return;
  const rows: Row[] = [];
  function add(kind: Row["kind"], path: unknown[], ...details: unknown[]) {
    rows.push({ kind, path: path.map((part) => key.parse(part)), value: details });
  }

  try {
    add("placement", [], key.parse(definition.trigger.placementKey));
    for (const step of definition.steps) {
      if (!isObject(step) || !Array.isArray(step.content) || !Array.isArray(step.navigation)) return;
      add("component", [step.key], "step");
      for (const block of step.content) {
        if (!isObject(block)) return;
        const path = [step.key, block.key];
        add("component", path, key.parse(block.kind));
        if (isObject(block.actionRef)) add("action", path, key.parse(block.actionRef.bindingKey));
        if (block.kind === "checklist" && Array.isArray(block.items)) {
          for (const item of block.items) {
            if (!isObject(item)) return;
            if (isObject(item.action) && item.action.kind === "host")
              add("action", [...path, item.key, "host"], key.parse(item.action.actionKey));
            if (isObject(item.completion) && item.completion.kind === "host_callback")
              add("action", [...path, item.key, "callback"], key.parse(item.completion.callbackKey));
          }
        }
        if (block.kind !== "capture") continue;
        if (!Array.isArray(block.fields)) return;
        for (const field of block.fields) {
          if (!isObject(field) || typeof field.required !== "boolean") return;
          add("field", [...path, field.key], key.parse(field.kind), field.required === true,
            answerType(field), field.min, field.max, field.minLength, field.maxLength,
            field.minSelections, field.maxSelections, field.catalogBindingKeys,
            field.permissionKey, field.legalVersion, field.visibleWhen);
        }
      }
      for (const button of step.navigation) {
        if (!isObject(button) || !isObject(button.destination)) return;
        const destination = button.destination;
        add("action", [step.key, button.key], key.parse(destination.kind),
          destination.kind === "action" ? key.parse(isObject(destination.actionRef) && destination.actionRef.bindingKey) : null);
      }
    }
    return rows;
  } catch {
    // A partial draft can still supply TypeScript types, never a baseline.
    return;
  }
}

export function checkFunnelBinding(definition: unknown, funnelId: string, source: string) {
  const current = isObject(definition) && bindingRows(definition);
  const unknown = {
    status: "unknown",
    message: "Check the app-drawn draft and the types saved with this app release. Verify the binding in Test before replacing the file.",
    changes: [],
  };
  const line = source.split(/\r?\n/, 2)[1];
  if (!current || !line?.startsWith(marker)) return unknown;
  let saved: Row[];
  try {
    const snapshot = JSON.parse(line.slice(marker.length));
    if (snapshot?.funnelId !== funnelId.toLowerCase()) return unknown;
    saved = z.array(row).parse(snapshot.rows);
  } catch {
    return unknown;
  }
  const index = (rows: Row[]) => new Map(rows.map((item) => [[item.kind, ...item.path].join("/"), item]));
  const before = index(saved);
  const after = index(current);
  if (!before.has("placement") || !saved.some((item) => item.kind === "component") ||
      before.size !== saved.length || after.size !== current.length) return unknown;
  const changes: { binding: string; patch: string; expected?: unknown }[] = [];
  for (const [name, item] of after) {
    if (JSON.stringify(before.get(name)?.value) === JSON.stringify(item.value)) continue;
    const expected = item.kind === "action" ? item.value[1] ?? item.value[0] : item.value[0];
    changes.push({ binding: name, patch: before.has(name) ? "update" : "add", expected });
  }
  for (const name of before.keys()) {
    if (!after.has(name)) changes.push({ binding: name, patch: "review removal" });
  }
  return changes.length
    ? { status: "changed", message: "Review these bindings in the app and test the affected paths before replacing the file.", changes }
    : { status: "unchanged", message: "The saved bindings match. Confirm the running app in Test.", changes };
}

/* A checkout the merchant's own page draws (LEA-3015). The Browser SDK isn't
   on npm, so a site has nowhere else to get these. Keep them the same as
   packages/funnels-browser/src/checkout-types.ts in the app. */
const checkoutTypes = `/** Show all of it, then pass this same object back when the buyer pays. Amounts are in the currency's smallest unit. */
export type FunnelCheckoutTerms = Readonly<{
  label: string;
  confirmation: string;
  amountMinor: number;
  currency: string;
  totalMinor: number;
  saveCardForFollowUp: boolean;
  bump: Readonly<{ label: string; amountMinor: number; selected: boolean }> | null;
}>;

/** The first order is paid whenever receipt is set, also while a follow-up is offered or declined. "pending" and "unavailable" are never a success. */
export type FunnelCheckoutState = Readonly<{
  status: "loading" | "unavailable" | "ready" | "pending" | "follow_up" | "confirmed" | "declined";
  /** Show it in every status. It says why Pay did nothing. */
  message: string | null;
  terms: FunnelCheckoutTerms | null;
  /** Keep Pay off while this is false, including after the total changes. */
  paymentReady: boolean;
  /** What was paid for. It never shows that the buyer has access: ask your own server. */
  receipt: {
    items: Array<{
      amountMinor: number;
      currency: string;
      link: string | null;
      name: string;
      renewal?: { price: string; trialDays: number };
    }>;
    totals: Array<{ amountMinor: number; currency: string }>;
  } | null;
}>;

export type FunnelCheckout = {
  /** For any amount here, such as formatMoney(terms.totalMinor, terms.currency). */
  formatMoney(amountMinor: number, currency: string, locale?: string): string;
  getSnapshot(): FunnelCheckoutState;
  subscribe(listener: () => void): () => void;
  selectBump(selected: boolean): void;
  /** Returns its cleanup. Keep the element on the page while the buyer pays or retries. */
  mountPayment(element: HTMLElement): () => void;
  /** Finishing is not a payment result. Read the state. When terms.saveCardForFollowUp is true, it only runs with saveCard: true. */
  confirm(input: { email: string; terms: FunnelCheckoutTerms; saveCard?: boolean }): Promise<void>;
  acceptOffer(terms: FunnelCheckoutTerms): Promise<void>;
  declineOffer(): Promise<void>;
  /** Checks the original order. Never charges again. */
  resume(): Promise<void>;
  destroy(): void;
};

/** The part of window.saasfunnels.funnels this checkout uses. An older SDK has no getCheckout, and null means it couldn't load. */
export type FunnelCheckoutRuntime = {
  /** Still there while the SDK loads. Wait until it's gone and read window.saasfunnels.funnels again before registering. */
  q?: unknown[];
  registerPlacement(placement: FunnelCheckoutPlacementKey): unknown;
  getCheckout?(placement: FunnelCheckoutPlacementKey): Promise<FunnelCheckout | null>;
};`;

const stepBlocks = (step: JsonObject) => (Array.isArray(step.content) ? step.content.filter(isObject) : []);
const stepButtons = (step: JsonObject) => (Array.isArray(step.navigation) ? step.navigation.filter(isObject) : []);
const bindingKey = (value: JsonObject) => (isObject(value.actionRef) ? value.actionRef.bindingKey : undefined);

/* A button whose label or next step depends on an answer. */
const routed = (button: JsonObject) => (Array.isArray(button.responseRoutes) && button.responseRoutes.length > 0) || button.labelsByChoice !== undefined;
const asks = (step: JsonObject) => stepBlocks(step).some((block) => block.kind === "capture");

/** The one button on this step that runs the payment, as the SDK looks for it. A follow-up can have no other action beside it. */
function buyButton(step: JsonObject | undefined, payment: JsonObject) {
  if (step?.purpose !== "offer" || asks(step)) return undefined;
  const runs = (item: JsonObject) => isObject(item.destination) && bindingKey(item.destination) === bindingKey(payment);
  const buttons = stepButtons(step).filter((item) =>
    isObject(item.destination) && item.destination.kind === "action" && (payment.oneClick === true || runs(item)));
  const [button] = buttons;
  if (!button || buttons.length > 1 || routed(button) || bindingKey(payment) === undefined || !runs(button)) return undefined;
  return button.destination as JsonObject;
}

/** The step a plain introduction leads to. The page gives that introduction
    itself, so it can only show things and have one button that never branches. */
const showsOnly = new Set(["image", "eyebrow", "heading", "text", "metric", "proof", "guarantee", "reassurance"]);
function introduces(step: JsonObject) {
  const [next, another] = stepButtons(step);
  return step.purpose === "education" && next && !another && next.intent === "continue" && !routed(next) &&
    isObject(next.destination) && next.destination.kind === "step" && !step.showBack && !step.dismissalFollowUp &&
    !(isObject(step.design) && step.design.page) && stepBlocks(step).every((block) => showsOnly.has(String(block.kind)))
    ? next.destination.stepKey : undefined;
}

/* Skipped extras offered again on the receipt. getCheckout shows only what was
   paid for, so the buyer would never see them. */
const sellsOnReceipt = (definition: JsonObject, step: JsonObject) =>
  (isObject(definition.hostedReoffers) && definition.hostedReoffers.enabled === true) ||
  stepBlocks(step).some((block) => block.kind === "payment") ||
  stepButtons(step).some((item) => isObject(item.destination) && item.destination.kind === "action");

/* getCheckout sells only from the step the buyer is on, and after the first
   payment it can show a one-click, one-time offer or the receipt. Any other
   step, or a route that ends early, would leave a buyer who has paid on
   "checking your payment" or without their receipt. So every yes, no and
   failed follow-up has to lead to one of those two. */
function stepReason(definition: JsonObject, steps: JsonObject[], payment: JsonObject) {
  const find = (stepKey: unknown) => steps.find((step) => step.key === stepKey);
  const entry = find(definition.entryStepKey);
  const first = buyButton(entry && introduces(entry) ? find(introduces(entry)) : entry, payment);
  if (!first) return "its first step isn't the offer, or a plain introduction that leads straight to it";
  if (steps.some((step) => stepBlocks(step).includes(payment) && asks(step))) return "the payment step asks a question";
  /* Nothing is paid yet, so there's no receipt to show on another step. A
     first payment that fails and ends there, as in the starter, is fine. */
  if (isObject(first.onFailure) && first.onFailure.kind === "step") return "a failed first payment leads to another step";
  const unsupported = "a step after the payment isn't a one-click, one-time offer or the receipt";
  const next: unknown[] = [first.onSuccess];
  const seen = new Set<JsonObject>();
  for (const destination of next) {
    if (!isObject(destination)) return unsupported;
    if (destination.kind !== "step") return "it can end after the payment without showing the receipt";
    const step = find(destination.stepKey);
    if (!step) return unsupported;
    if (seen.has(step)) continue;
    seen.add(step);
    if (step.purpose === "confirmation") {
      if (sellsOnReceipt(definition, step)) return "it offers something on the receipt";
      continue;
    }
    const offer = stepBlocks(step)
      .filter((block) => block.kind === "payment" && block.purpose === "pay_once" && block.oneClick === true)
      .map((block) => buyButton(step, block)).find(Boolean);
    const [decline, another] = stepButtons(step).filter((item) => item.intent === "decline_offer");
    if (!offer || !decline || another || routed(decline)) return unsupported;
    next.push(offer.onSuccess, decline.destination, offer.onFailure);
  }
  return undefined;
}

function checkoutLines(definition: JsonObject): string[] {
  const steps = Array.isArray(definition.steps) ? definition.steps.filter(isObject) : [];
  const guestPayments = steps
    .flatMap(stepBlocks)
    .filter((block) => block.kind === "payment" && block.purpose === "pay_once" && block.guestCheckout === true);
  const [payment] = guestPayments;
  if (!payment) return [];
  const placement = isObject(definition.trigger) ? key.safeParse(definition.trigger.placementKey) : undefined;
  const extras = Array.isArray(payment.orderBumps) ? payment.orderBumps.length : payment.orderBump ? 1 : 0;
  const reason = guestPayments.length > 1 ? "it takes more than one first payment"
    : extras > 1 ? "it offers more than one extra at checkout"
      : definition.surface !== "inline" || definition.hostedSlug ? "it doesn't open inside the page"
        : definition.drawnByApp === true ? "its steps are drawn by the app"
          : !placement?.success ? "its placement couldn't be read"
            : stepReason(definition, steps, payment);
  if (reason) return [`// Use the built-in checkout for this Funnel: ${reason}.`, ""];
  return [
    "/** The checkout, for a page that draws its own layout. Use it only if this site's SaaSFunnels has getCheckout.",
    "    In Studio, Opens when must be A page, with this page's path. */",
    `export type FunnelCheckoutPlacementKey = ${literal(placement!.data!)};`,
    "",
    checkoutTypes,
    "",
  ];
}

export function funnelTypesSource(definition: unknown, funnelId: string) {
  if (!isObject(definition) || !Array.isArray(definition.steps))
    throw new Error("That Funnel has no steps to describe.");
  const steps = definition.steps.filter(isObject).filter((step) => typeof step.key === "string");
  const rows = bindingRows(definition);
  const lines = [
    `// Generated by saasfunnels funnels types ${funnelId}. Don't edit; run it again after the Funnel changes.`,
    ...(rows ? [marker + JSON.stringify({ funnelId: funnelId.toLowerCase(), rows })] : []),
    "",
    `export type FunnelStepKey = ${union(steps.map((step) => String(step.key)))};`,
    "",
  ];
  const map: string[] = [];
  for (const step of steps) {
    const name = pascal(String(step.key));
    const content = Array.isArray(step.content) ? step.content.filter(isObject) : [];
    const fields = content
      .filter((block) => block.kind === "capture" && Array.isArray(block.fields))
      .flatMap((block) => (block.fields as unknown[]).filter(isObject))
      .filter((field) => typeof field.key === "string");
    const navigation = Array.isArray(step.navigation)
      ? step.navigation.filter(isObject).flatMap((item) => (typeof item.key === "string" ? [item.key] : []))
      : [];
    lines.push(`/** Step "${String(step.key)}"${typeof step.title === "string" ? `: ${step.title.replace(/\*\//g, "")}` : ""}. */`);
    lines.push(`export type ${name}Answers = {`);
    for (const field of fields)
      lines.push(`  ${literal(String(field.key))}${field.required === true ? "" : "?"}: ${answerType(field)};`);
    lines.push("};");
    lines.push(`export type ${name}NavigationKey = ${union(navigation)};`);
    lines.push(`export type ${name}BlockKey = ${union(content.flatMap((block) => (typeof block.key === "string" ? [block.key] : [])))};`);
    lines.push("");
    map.push(`  ${literal(String(step.key))}: { answers: ${name}Answers; blockKey: ${name}BlockKey; navigationKey: ${name}NavigationKey };`);
  }
  lines.push("export type FunnelSteps = {", ...map, "};", "", ...checkoutLines(definition));
  return lines.join("\n");
}
