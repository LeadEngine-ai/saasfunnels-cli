import { describe, expect, it } from "vitest";
import { funnelBriefInstructions } from "../src/funnel-brief.ts";
import { funnelPlaybookFile, saasFunnelsPlaybooks } from "../src/funnel-playbooks.ts";

describe("editable Funnel handoff", () => {
  it("keeps the decision, exact target and both observations in a copyable Markdown block", () => {
    const block = funnelBriefInstructions.match(/~~~markdown\n([\s\S]+?)\n~~~/)?.[1];
    expect(block).toBeDefined();
    for (const field of [
      "Goal", "Dated evidence", "Selected idea", "founder edits", "Audience", "exclusions",
      "Entry moment", "Comparison", "Primary outcome", "event", "Guardrail", "Review window",
      "date", "Remaining setup", "Workspace", "environment", "approved host", "Rendering mode",
      "compatible edits", "Studio link", "saved revision", "First publication time", "observation",
      "One approved change", "Second publication time", "follow-up date", "result",
    ]) expect(block).toContain(field);
  });

  it.each(["launch_funnel", "edit_funnel", "build_custom_designed_funnel"])(
    "offers the same optional handoff in %s without requiring a brief argument",
    (name) => {
      const playbook = saasFunnelsPlaybooks.find((entry) => entry.name === name)!;
      expect(playbook.arguments.some((arg) => arg.required && arg.name.includes("brief"))).toBe(false);
      const rendered = playbook.render({ goal: "Collect feedback", change: "Shorten the question" });
      expect(rendered).toContain(funnelBriefInstructions);
    },
  );

  it("carries the handoff and its safeguards across installed clients", () => {
    for (const target of ["claude-code", "codex", "cursor", "markdown"] as const) {
      const { contents } = funnelPlaybookFile(target);
      expect(contents).toContain(funnelBriefInstructions);
      expect(contents).toContain("context only");
      expect(contents).toContain("never creates a draft or starts a trial");
      expect(contents).toContain("Stop on mismatch or uncertainty");
      expect(contents).toContain("preserve human edits");
      expect(contents).toContain("wait for explicit approval before substituting");
      expect(contents).toContain("Never clone a disabled starter");
      expect(contents).toContain("Never substitute a different purchase");
      expect(contents).toContain("Never send feature_trial, quantity_change or add_on as an explicit objective");
      expect(contents).toContain("Never guess a payment mode or substitute fixed_price");
      expect(contents).toContain("leave the Offer unchanged");
    }
  });
});
