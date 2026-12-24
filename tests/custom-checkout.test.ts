import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { funnelTypesSource } from "../src/funnel-types.ts";
import { getSaaSFunnelsMcpPrompt } from "../src/mcp.ts";

const id = "22222222-2222-4222-8222-222222222222";
const payment = { actionRef: { bindingKey: "buy" }, guestCheckout: true, key: "payment", kind: "payment", purpose: "pay_once" };
const buy = (bindingKey: string, stepKey: string) => ({ destination: { actionRef: { bindingKey }, kind: "action", onFailure: { kind: "step", stepKey: "receipt" }, onSuccess: { kind: "step", stepKey } }, key: bindingKey });
const no = { destination: { kind: "step", stepKey: "receipt" }, intent: "decline_offer", key: "no_thanks" };
const addOn = { actionRef: { bindingKey: "add" }, key: "add_on_payment", kind: "payment", oneClick: true, purpose: "pay_once" };
const control = { kind: "terminal", outcome: "control" };
/* As in the starter: a failed first payment ends there. */
const firstBuy = (stepKey: string, onFailure: object = control) => ({ ...buy("buy", stepKey), destination: { ...buy("buy", stepKey).destination, onFailure } });
const offer = { content: [], key: "offer", navigation: [firstBuy("add_on")], purpose: "offer" };
const checkout = { content: [payment], key: "checkout", navigation: [], purpose: "offer" };
const followUp = { content: [addOn], key: "add_on", navigation: [buy("add", "receipt"), no], purpose: "offer" };
const see = { destination: { kind: "step", stepKey: "offer" }, intent: "continue", key: "see_offer" };
const intro = { content: [{ kind: "heading" }, { kind: "metric" }, { kind: "guarantee" }], key: "value", navigation: [see], purpose: "education" };
const receipt = { content: [], key: "receipt", navigation: [], purpose: "confirmation" };
const purchase = (block: object = {}, definition: object = {}) => ({
  entryStepKey: "offer",
  schemaVersion: 2,
  steps: [offer, { ...checkout, content: [{ ...payment, orderBump: { label: "Add it" }, ...block }] }, followUp, receipt],
  surface: "inline",
  trigger: { placementKey: "one_time_purchase" },
  ...definition,
});

/** Type errors in two pages that use the generated file. One program, no browser library, so it stays quick. */
function pageErrors(pages: Record<string, string>) {
  const files: Record<string, string> = { "/funnel-types.ts": funnelTypesSource(purchase(), id), "/dom.d.ts": "interface HTMLElement { id: string }", ...pages };
  const options: ts.CompilerOptions = {
    lib: ["lib.es2015.d.ts"], module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true, skipLibCheck: true, strict: true, target: ts.ScriptTarget.ES2022, types: [],
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, getSourceFile, readFile: read } = host;
  host.fileExists = (path) => path in files || fileExists(path);
  host.readFile = (path) => files[path] ?? read(path);
  host.getSourceFile = (path, version) => path in files
    ? ts.createSourceFile(path, files[path]!, version, true) : getSourceFile(path, version);
  const program = ts.createProgram(Object.keys(files), options, host);
  return Object.fromEntries(Object.keys(files).map((path) => {
    const file = program.getSourceFile(path)!;
    return [path, [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
      .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, " "))];
  }));
}

describe("types for a checkout the page draws (LEA-3015)", () => {
  it("types the placement, terms and states, and makes the page handle an older SDK and a failed load", () => {
    const start = `import type { FunnelCheckoutRuntime } from "./funnel-types";
declare const funnels: FunnelCheckoutRuntime; declare const card: HTMLElement;
`;
    const errors = pageErrors({ "/page.ts": `${start}
export async function pay(email: string) {
  if (!funnels.getCheckout) return "built-in";
  const checkout = await funnels.getCheckout("one_time_purchase");
  if (!checkout) return "unavailable";
  const unmount = checkout.mountPayment(card);
  const { paymentReady, receipt, status, terms } = checkout.getSnapshot();
  const total: string = terms ? checkout.formatMoney(terms.totalMinor, terms.currency) : "";
  if (status === "ready" && paymentReady && terms) await checkout.confirm({ email, terms, saveCard: terms.saveCardForFollowUp });
  unmount();
  return receipt?.items[0]?.name ?? total;
}`, "/wrong.ts": `${start}
export async function pay() {
  const checkout = await funnels.getCheckout("another_place");
  checkout.confirm({ email: "buyer@example.com", terms: { totalMinor: 1 } });
  return checkout.getSnapshot().status === "paid";
}` });
    expect(errors["/funnel-types.ts"]).toEqual([]);
    expect(errors["/page.ts"]).toEqual([]);
    const wrong = errors["/wrong.ts"]!.join("\n");
    for (const part of ["Cannot invoke an object which is possibly 'undefined'", "possibly 'null'", "\"another_place\"", "\"paid\""])
      expect(wrong).toContain(part);
  });

  it("points to the built-in checkout when the page can't draw this one", () => {
    const reasons: Array<[object, string]> = [
      [purchase({ orderBump: undefined, orderBumps: [{}, {}] }), "it offers more than one extra at checkout"],
      [purchase({}, { surface: "modal" }), "it doesn't open inside the page"],
      [purchase({}, { hostedSlug: "audit" }), "it doesn't open inside the page"],
      [purchase({}, { drawnByApp: true }), "its steps are drawn by the app"],
      [purchase({}, { trigger: {} }), "its placement couldn't be read"],
      [purchase({}, { steps: [{ content: [payment, payment], key: "checkout", navigation: [] }] }), "it takes more than one first payment"],
      ...[
        ...[
          { navigation: [see, { ...see, key: "other" }] }, { navigation: [{ ...see, responseRoutes: [{}] }] }, { navigation: [{ ...see, labelsByChoice: {} }] },
          { navigation: [{ ...see, intent: "finish" }] }, { navigation: [{ ...see, destination: { kind: "step", stepKey: "receipt" } }] }, { showBack: true },
          { dismissalFollowUp: {} }, { design: { page: {} } }, { content: [{ kind: "capture" }] }, { purpose: "offer" },
        ].map((change) => purchase({}, { entryStepKey: "value", steps: [{ ...intro, ...change }, offer, checkout, followUp, receipt] })),
        purchase({}, { steps: [{ ...offer, content: [{ kind: "capture" }] }, checkout, followUp, receipt] }),
        purchase({}, { steps: [{ ...offer, navigation: [...offer.navigation, buy("buy", "receipt")] }, checkout, followUp, receipt] }),
        purchase({}, { steps: [{ ...offer, navigation: [{ ...offer.navigation[0], responseRoutes: [{}] }] }, checkout, followUp, receipt] }),
      ].map((definition): [object, string] => [definition, "its first step isn't the offer, or a plain introduction that leads straight to it"]),
      [purchase({}, { steps: [offer, { ...checkout, content: [payment, { kind: "capture" }] }, followUp, receipt] }), "the payment step asks a question"],
      ...[
        { ...followUp, content: [{ ...addOn, purpose: "start_subscription" }] }, { ...followUp, navigation: [buy("add", "receipt")] }, { ...followUp, navigation: [...followUp.navigation, buy("other", "receipt")] },
        { ...followUp, navigation: [buy("add", "receipt"), { ...no, destination: { kind: "step", stepKey: "question" } }] }, { ...followUp, content: [] },
        { ...followUp, navigation: [{ ...buy("add", "receipt"), destination: { ...buy("add", "receipt").destination, onFailure: { kind: "step", stepKey: "question" } } }, no] },
        { ...followUp, navigation: [{ ...buy("add", "receipt"), destination: { ...buy("add", "receipt").destination, onFailure: undefined } }, no] },
      ].map((step): [object, string] => [
        purchase({}, { steps: [offer, checkout, step, { content: [], key: "question", navigation: [] }, receipt] }),
        "a step after the payment isn't a one-click, one-time offer or the receipt",
      ]),
      ...[
        [{ ...offer, navigation: [{ ...firstBuy("add_on"), destination: { ...firstBuy("add_on").destination, onSuccess: control } }] }, followUp],
        ...["onSuccess", "onFailure"].map((route) => [offer, { ...followUp, navigation: [{ ...buy("add", "receipt"), destination: { ...buy("add", "receipt").destination, [route]: control } }, no] }]),
        [offer, { ...followUp, navigation: [buy("add", "receipt"), { ...no, destination: control }] }],
      ].map(([first, second]): [object, string] => [purchase({}, { steps: [first, checkout, second, receipt] }), "it can end after the payment without showing the receipt"]),
      ...["offer", "receipt"].map((stepKey): [object, string] => [
        purchase({}, { steps: [{ ...offer, navigation: [firstBuy("add_on", { kind: "step", stepKey })] }, checkout, followUp, receipt] }), "a failed first payment leads to another step",
      ]),
      ...[
        purchase({}, { hostedReoffers: { enabled: true, maxOffers: 2 } }),
        purchase({}, { steps: [offer, checkout, followUp, { ...receipt, content: [{ ...addOn, key: "reoffer_add_on_payment" }], navigation: [{ ...buy("add", "receipt"), key: "reoffer_add_on" }] }] }),
        purchase({}, { steps: [offer, checkout, followUp, { ...receipt, navigation: [buy("add", "receipt")] }] }),
      ].map((definition): [object, string] => [definition, "it offers something on the receipt"]),
    ];
    for (const [definition, reason] of reasons) {
      const source = funnelTypesSource(definition, id);
      expect(source).toContain(`// Use the built-in checkout for this Funnel: ${reason}.`);
      expect(source).not.toContain("FunnelCheckout");
    }
  });

  it("accepts a purchase with no follow-up, and one that offers something else after a no or a failure", () => {
    const downsell = { ...followUp, content: [{ ...addOn, actionRef: { bindingKey: "less" } }], key: "downsell", navigation: [buy("less", "receipt"), no] };
    for (const steps of [
      [{ ...offer, navigation: [firstBuy("receipt")] }, checkout, receipt],
      /* The starter's receipt: a link and a way back, and nothing to buy. */
      [offer, checkout, followUp, { ...receipt, navigation: [{ destination: { kind: "link", url: "https://example.com" }, intent: "continue", key: "open" }, { destination: { kind: "terminal", outcome: "completed" }, intent: "finish", key: "back" }] }],
      [offer, checkout, { ...followUp, navigation: [{ ...buy("add", "receipt"), destination: { ...buy("add", "receipt").destination, onFailure: { kind: "step", stepKey: "downsell" } } }, no] }, downsell, receipt],
      [offer, checkout, { ...followUp, navigation: [buy("add", "receipt"), { ...no, destination: { kind: "step", stepKey: "downsell" } }] }, downsell, receipt],
    ]) expect(funnelTypesSource(purchase({}, { hostedReoffers: { enabled: false, maxOffers: 2 }, steps }), id)).toContain('FunnelCheckoutPlacementKey = "one_time_purchase"');
  });

  it("accepts the starter's plain introduction and says what the site and Studio need", () => {
    const source = funnelTypesSource(purchase({}, { entryStepKey: "value", steps: [intro, offer, checkout, followUp, receipt] }), id);
    for (const part of ['FunnelCheckoutPlacementKey = "one_time_purchase"', "only if this site's SaaSFunnels has getCheckout", "Opens when must be A page"])
      expect(source).toContain(part);
  });

  it("adds nothing for a Funnel that takes no guest payment", () => {
    for (const block of [{ guestCheckout: false }, { purpose: "update_card" }]) expect(funnelTypesSource(purchase(block), id)).not.toMatch(/checkout for|FunnelCheckout/);
  });
});

describe("guidance for a checkout the page draws (LEA-3015)", () => {
  const text = getSaaSFunnelsMcpPrompt("launch_funnel", { template: "one_time_purchase" }).messages[0]!.content.text;

  it("checks the site has it before offering it or changing the draft", () => {
    const order = ["Before you offer a custom checkout or change the draft for one", "or you can't check, use the built-in checkout", "A custom checkout needs one inline placement", "Draw it"].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("starts from the built-in checkout and says when to choose the other", () => {
    for (const part of ["Use the built-in checkout unless the founder asks to draw their own", "at most one extra at checkout",
      'typeof window.saasfunnels.funnels.getCheckout must be "function"', "Keep the Funnel inline: don't set renderer app", "Opens when → A page", "use the draft's placement key on that page", "checkout.formatMoney(",
      "never both on one placement", "Yes, No thanks and a failed follow-up must each lead to one of those", "skipped extras offered again on the receipt, use the built-in checkout", "https://app.saasfunnels.com/examples/custom-checkout.zip", 'useFunnelCheckoutRuntime(runtime, "one_time_purchase") with runtime null until the queue is gone', "don't install it again or add a package"]) expect(text).toContain(part);
  });

  it("keeps paid, access and uncertain apart", () => {
    for (const part of ["The first order is paid whenever state.receipt is there", "Never ask for that payment again", "In every status show state.message",
      "confirm refuses without saveCard true", "a plain introduction whose only button always goes to that offer", "only when the founder's own server says this buyer has access",
      "pending means nobody knows yet", "it isn't proof that nothing was charged", "It checks the same order and never charges again",
      "with the same terms object the buyer just saw", "give access, charge or refund"]) expect(text).toContain(part);
  });

  describe("the sample, run as written", () => {
    afterEach(() => { vi.useRealTimers(); });
    const sample = text.split("Draw it")[1]!.match(/~~~js\n([\s\S]*?)~~~/)![1]!;
    /** The page around the sample. Its site starts with the loader, which queues every call and has getCheckout too. */
    function page() {
      vi.useFakeTimers();
      const calls: string[] = [];
      const loader: Record<string, unknown> = { q: [], getCheckout: () => { calls.push("queued getCheckout"); return new Promise(() => {}); }, registerPlacement: () => { calls.push("queued registerPlacement"); return loader; } };
      const site: { saasfunnels?: { funnels: object } } = { saasfunnels: { funnels: loader } };
      const checkout = {
        destroy: () => calls.push("destroy"), getSnapshot: () => "state", mountPayment: () => { calls.push("mount"); return () => calls.push("unmount"); },
        subscribe: () => { calls.push("subscribe"); return () => calls.push("unsubscribe"); },
      };
      let load: (value: unknown) => void = () => {};
      const sdk = { getCheckout: (key: string) => { calls.push(`getCheckout ${key}`); return new Promise((resolve) => { load = resolve; }); }, registerPlacement: (key: string) => { calls.push(`register ${key}`); return () => calls.push("unregister"); } };
      const { leave, open } = new Function("window", "drawOrder", "showUnavailable", "cardElement", `let leavePage;\n${sample}\nreturn { leave: () => leavePage(), open: openCheckout };`)(
        site, (state: string) => calls.push(`draw ${state}`), () => calls.push("unavailable"), {}) as { leave(): void; open(key: string): Promise<void> };
      return { calls, checkout, finish: (value: unknown) => load(value), leave, open, ready: () => { site.saasfunnels = { funnels: sdk }; }, site };
    }

    it("registers nothing until the loader's queue is gone, and cleans up once", async () => {
      const { calls, checkout, finish, leave, open, ready } = page();
      const opened = open("one_time_purchase");
      await vi.advanceTimersByTimeAsync(500);
      expect(calls).toEqual([]);
      ready();
      await vi.advanceTimersByTimeAsync(100);
      expect(calls).toEqual(["register one_time_purchase", "getCheckout one_time_purchase"]);
      finish(checkout);
      await opened;
      expect(calls.slice(2)).toEqual(["subscribe", "draw state", "mount"]);
      leave();
      leave();
      expect(calls.slice(5)).toEqual(["unsubscribe", "unmount", "destroy", "unregister"]);
    });

    it("leaves nothing behind when the customer leaves while it loads", async () => {
      const waiting = page();
      const never = waiting.open("one_time_purchase");
      waiting.leave();
      waiting.ready();
      await vi.advanceTimersByTimeAsync(200);
      await never;
      expect(waiting.calls).toEqual([]);
      const late = page();
      late.ready();
      const opened = late.open("one_time_purchase");
      late.leave();
      late.finish(late.checkout);
      await opened;
      expect(late.calls).toEqual(["register one_time_purchase", "getCheckout one_time_purchase", "unregister", "destroy"]);
    });

    it("shows no Pay button when the SDK never loads, is too old or can't open the checkout", async () => {
      const stuck = page();
      const opened = stuck.open("one_time_purchase");
      await vi.advanceTimersByTimeAsync(10_100);
      await opened;
      expect(stuck.calls).toEqual(["unavailable"]);
      const old = page();
      old.site.saasfunnels = { funnels: { registerPlacement: () => old.calls.push("register") } };
      await old.open("one_time_purchase");
      expect(old.calls).toEqual(["unavailable"]);
      const failed = page();
      failed.ready();
      const none = failed.open("one_time_purchase");
      failed.finish(null);
      await none;
      failed.leave();
      expect(failed.calls.slice(2)).toEqual(["unavailable", "unregister"]);
    });
  });

  it("stays out of other starters and appears once in an installed playbook", async () => {
    for (const template of ["cancellation_save", "self_liquidating"])
      expect(getSaaSFunnelsMcpPrompt("launch_funnel", { template }).messages[0]!.content.text).not.toContain("getCheckout");
    const cwd = await mkdtemp(join(tmpdir(), "saasfunnels-checkout-"));
    try {
      for (const [target, path] of [["codex", ".agents/skills/saasfunnels-funnels/SKILL.md"], ["claude-code", ".claude/skills/saasfunnels-funnels/SKILL.md"]] as const) {
        await runSaaSFunnelsCli(["agent", "install", "--target", target, "--no-mcp"], { cwd });
        expect((await readFile(join(cwd, path), "utf8")).split("Never call an uncertain result a success")).toHaveLength(2);
      }
    } finally {
      await rm(cwd, { force: true, recursive: true });
    }
  });
});
