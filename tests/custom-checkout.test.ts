import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { runSaaSFunnelsCli } from "../src/cli.ts";
import { funnelTypesSource } from "../src/funnel-types.ts";
import { getSaaSFunnelsMcpPrompt } from "../src/mcp.ts";

const id = "22222222-2222-4222-8222-222222222222";
const payment = { guestCheckout: true, key: "payment", kind: "payment", purpose: "pay_once" };
const purchase = (block: object = {}, definition: object = {}) => ({
  schemaVersion: 2,
  steps: [
    { content: [{ ...payment, orderBump: { label: "Add it" }, ...block }], key: "checkout", navigation: [{ key: "pay" }] },
    { content: [{ key: "add_on_payment", kind: "payment", oneClick: true, purpose: "pay_once" }], key: "add_on", navigation: [] },
  ],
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
  if (status === "ready" && paymentReady && terms) await checkout.confirm({ email, terms, saveCard: terms.saveCardForFollowUp });
  unmount();
  return receipt?.items[0]?.name;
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
    ];
    for (const [definition, reason] of reasons) {
      const source = funnelTypesSource(definition, id);
      expect(source).toContain(`// Use the built-in checkout for this Funnel: ${reason}.`);
      expect(source).not.toContain("FunnelCheckout");
    }
  });

  it("adds nothing for a Funnel that takes no guest payment", () => {
    for (const block of [{ guestCheckout: false }, { purpose: "update_card" }]) expect(funnelTypesSource(purchase(block), id)).not.toMatch(/checkout for|FunnelCheckout/);
  });
});

describe("guidance for a checkout the page draws (LEA-3015)", () => {
  const text = getSaaSFunnelsMcpPrompt("launch_funnel", { template: "one_time_purchase" }).messages[0]!.content.text;

  it("starts from the built-in checkout and says when to choose the other", () => {
    for (const part of ["Use the built-in checkout unless the founder asks to draw their own", "at most one extra at checkout",
      'typeof window.saasfunnels.funnels.getCheckout must be "function"', "Keep the Funnel inline: don't set renderer app",
      "never both on one placement", 'if (typeof unregister === "function") unregister();', "That package isn't on npm"]) expect(text).toContain(part);
  });

  it("keeps paid, access and uncertain apart", () => {
    for (const part of ["confirmed means the order is paid", "only when the founder's own server says this buyer has access",
      "pending means nobody knows yet", "it isn't proof that nothing was charged", "It checks the same order and never charges again",
      "with the same terms object the buyer just saw", "give access, charge or refund"]) expect(text).toContain(part);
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
