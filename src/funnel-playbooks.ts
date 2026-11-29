/* Step-by-step jobs a connected agent does with the SaaSFunnels MCP tools
   (LEA-2263). Served as MCP prompts and written by `agent install` as skill
   or rules files, so every client follows the same steps. */

export type SaaSFunnelsPlaybook = {
  arguments: Array<{ description: string; name: string; required: boolean }>;
  description: string;
  name: string;
  render: (args: Record<string, string | undefined>) => string;
  title: string;
};

const rules = `Rules:
- You edit drafts only. Never try to publish or delete; hand the merchant the Studio link (studio_url) to publish.
- To change anything in a draft, read it with get_funnel_definition, edit the JSON, and send it back with update_funnel_draft (the whole definition or a JSON Patch) and the draft_revision you read. On a revision conflict, read again and retry. Nothing saves if any part is refused.
- After a design change, look at it with render_funnel_step (or render_funnel for the whole journey) before you say it's done.
- get_funnel_design_reference lists every element kind, layout option, surface and built-in image with a working example; ask for a topic to get its full schema.
- To change who sees a Funnel, when it opens, on which pages and how often, use get_funnel_targeting and set_funnel_targeting, with real keys from get_targeting_catalog.
- get_brand_kit has the merchant's colors and fonts. To change the brand, use propose_brand_kit and give the merchant its approve_url. list_funnel_images lists their uploaded images, and import_funnel_image adds one from a public https address.
- To send answers, Leads or Opportunity stages to the merchant's tools, read get_funnel_integrations, then use save_funnel_routes, set_answer_delivery or set_funnel_alerts, and confirm with send_route_test. For a nurture after someone sees a Funnel (a feature gate, say), route the viewed or viewed_no_action stage with how_often, plus converted so the tool can stop its emails. Connecting a new tool stays in Settings.
- To sell something, build the Offer with compose_offer (prices, Plan tables, order bumps) or a Payment step with set_up_payment, using keys from get_offer_catalog. A brand-new discount goes on the Offer as a discountIntent through update_funnel_draft, and the merchant creates it in Studio.
- To change the workspace's colors, fonts, logo or style, use update_brand_kit (owners and admins), or propose_brand_kit to send the merchant a link.
- To make Funnels look like the merchant's app, read its theme (Tailwind config, CSS variables or theme file) and set the brand kit from it in one update_brand_kit call: colors, fonts, corner_style, and style (button and field size, button weight, outline or filled second button, field border, card shadow and border, spacing, heading and body size). Studio then shows the real look. Use custom CSS only for one-offs, and set_drawn_by_app only when a Funnel needs the app's own components or live data.
- After adding or changing an Offer, check what customers will see with review_offer_terms. Approving terms needs the merchant signed in as an owner or admin; otherwise they approve them in Studio's Offer tab. New discounts are created by the merchant in Studio.
- For a custom-designed Funnel the merchant's app draws itself: build its steps through the MCP, then mark it with apply_funnel_changes command set_drawn_by_app (drawnByApp true). In the app, run \`saasfunnels funnels types <funnel_id> --out <path>\` for typed steps, answers and buttons, listen for onAppDrawnFunnel, and draw each step from getResponseStep (or useFunnelResponseStep in React): its content, fields and navigation. Send answers with submitResponseStep, and Offers only with the exact safeTerms shown; the server confirms them and Results count them. Test with run_funnel_test.
- Agents never publish. When the draft is ready, call request_publish with a short note of what changed; the merchant approves by publishing in Studio. Check the answer with get_publish_request.
- If you made a draft only to try something, archive it with archive_funnel_draft when you're done.
- For a single small edit you can also use apply_funnel_changes with commands from get_funnel_command_schema.
- Set agent_name to your name (for example "Claude Code") so the merchant sees who changed what in Studio.
- Never put secrets, source code or customer data into a tool call.`;

const launchSteps = (goal: string, template?: string) => `Goal: ${goal}

1. Call list_funnel_templates.${template ? ` Use the ${template} template if it's available.` : " Pick the template that matches the goal."} If it needs a Feature, choose one from the returned features list (one with a usage limit when needs_feature_with_limit is true).
2. Call create_funnel_draft with a new random UUID v4 as request_key, the template_key and any feature_key. Keep the funnel_id and studio_url.
3. Call get_install_status. If the snippet hasn't been seen, install the SaaSFunnels Web SDK in this app (the snippet is on the Install code page at settings_url). If the site isn't allowed yet, call propose_allowed_site and give the merchant the approve_url.
4. Call get_launch_checklist. For the entry, call propose_funnel_entry_installation, add the binding in this app's code exactly as planned, then apply_funnel_entry and submit_funnel_entry_evidence.
5. If the entry uses an event this app now sends, call confirm_event_mapping so it's read correctly.
6. Call run_funnel_binding_test and trigger the entry in the app with the returned test token. Call get_launch_checklist again until the entry is detected in Test.
7. Call get_funnel_outline and validate_funnel_draft, then run_funnel_test. Fix anything that blocks publishing with update_funnel_draft and test again.
8. Finish by telling the merchant what you set up, what's left on the checklist, and the studio_url to review and publish.

${rules}`;

export const saasFunnelsPlaybooks: SaaSFunnelsPlaybook[] = [
  {
    arguments: [
      { description: "What the Funnel should do, in the merchant's words.", name: "goal", required: false },
      { description: "A template_key from list_funnel_templates.", name: "template", required: false },
    ],
    description: "Create a Funnel from a template, wire it into this app and get it to Test.",
    name: "launch_funnel",
    render: (args) =>
      launchSteps(args.goal?.trim() || "Launch a Funnel in this app and get it to Test.", args.template?.trim() || undefined),
    title: "Launch a Funnel",
  },
  {
    arguments: [],
    description: "Add a cancellation save Funnel on this app's Cancel button.",
    name: "add_cancellation_flow",
    render: () =>
      launchSteps(
        "Show a cancellation save Funnel when a customer clicks Cancel subscription in this app. If the customer still cancels, the app's own cancellation continues.",
        "cancellation_save",
      ),
    title: "Add a cancellation save flow",
  },
  {
    arguments: [],
    description: "Recover failed payments with a Funnel that asks the customer to update their card.",
    name: "recover_failed_payments",
    render: () =>
      launchSteps(
        "Show a Funnel to customers whose payment failed so they can update their card and keep their plan.",
        "failed_payment_recovery",
      ),
    title: "Recover failed payments",
  },
  {
    arguments: [
      { description: "The Funnel's ID from list_funnels.", name: "funnel_id", required: true },
      { description: "What to change, in the merchant's words.", name: "change", required: true },
    ],
    description: "Edit a Funnel draft and check the result.",
    name: "edit_funnel",
    render: (args) => `Goal: ${args.change?.trim() || "Improve this Funnel."}

1. Call get_funnel_definition for funnel ${args.funnel_id ?? "<funnel_id>"} to read the draft, and get_funnel_outline to see it as customers do.
2. If you need an element, layout or style you haven't seen, call get_funnel_design_reference (with a topic for its full schema).
3. If the change involves an Offer, call get_offer_catalog and use its plans, prices and plan_map. New discounts are prepared in the draft and created by the merchant in Studio.
4. Make every edit in the JSON and send it with update_funnel_draft. If it returns not_applied paths, make those with apply_funnel_changes or tell the merchant.
5. Call render_funnel_step for each step you changed (device both) and look at it. Fix anything that looks wrong: clipped or crowded text, weak contrast, a layout that breaks on mobile. Repeat until it looks right.
6. Call validate_funnel_draft, then run_funnel_test; fix anything that blocks publishing and test again.
7. Tell the merchant what changed and give them the studio_url to review, undo or publish.

${rules}`,
    title: "Edit a Funnel",
  },
  {
    arguments: [
      { description: "The Funnel's ID from list_funnels.", name: "funnel_id", required: true },
    ],
    description: "Read a live Funnel's results and set up an A/B test on its draft.",
    name: "improve_funnel",
    render: (args) => `Goal: find where funnel ${args.funnel_id ?? "<funnel_id>"} loses people and test a fix.

1. Call get_funnel_results (window 30d). Find the step with the highest drop_off and look at the answers and actions.
2. Call get_funnel_outline to read that step as customers see it.
3. Propose one change to the merchant and why. When they agree, set up an A/B test on the draft: add the variant to the step and turn on the experiment with update_funnel_draft (see get_funnel_design_reference topic step for variants, and get_funnel_command_schema type set_experiment).
4. Call validate_funnel_draft, then give the merchant the studio_url to review and publish the test.

${rules}`,
    title: "Improve a Funnel",
  },
];

/** One skill or rules file for a coding agent, with every playbook in it. */
export function funnelPlaybookFile(target: "claude-code" | "codex" | "cursor" | "markdown") {
  const body = saasFunnelsPlaybooks
    .map((playbook) => `## ${playbook.title}\n\n${playbook.description}\n\n${playbook.render({})}`)
    .join("\n\n");
  const intro =
    "Use the SaaSFunnels MCP tools to build, wire up and test Funnels in this app. Connect the SaaSFunnels MCP server first (hosted at https://app.saasfunnels.com/mcp, or `npx saasfunnels mcp serve --enable-funnel-writes --enable-funnel-tests` with SAASFUNNELS_API_KEY).";
  if (target === "claude-code")
    return {
      contents: `---\nname: saasfunnels-funnels\ndescription: Build, wire up and test SaaSFunnels Funnels in this app with the SaaSFunnels MCP tools. Use when asked to add a Funnel, cancellation flow, upgrade prompt, failed-payment recovery, or to change or improve one.\n---\n\n# SaaSFunnels Funnels\n\n${intro}\n\n${body}\n`,
      path: ".claude/skills/saasfunnels-funnels/SKILL.md",
    };
  if (target === "codex")
    return {
      contents: `---\nname: saasfunnels-funnels\ndescription: Build, wire up and test SaaSFunnels Funnels in this app with the SaaSFunnels MCP tools.\n---\n\n# SaaSFunnels Funnels\n\n${intro}\n\n${body}\n`,
      path: ".agents/skills/saasfunnels-funnels/SKILL.md",
    };
  if (target === "cursor")
    return {
      contents: `---\ndescription: Build, wire up and test SaaSFunnels Funnels with the SaaSFunnels MCP tools.\nalwaysApply: false\n---\n\n# SaaSFunnels Funnels\n\n${intro}\n\n${body}\n`,
      path: ".cursor/rules/saasfunnels-funnels.mdc",
    };
  return {
    contents: `# SaaSFunnels Funnels\n\n${intro}\n\n${body}\n`,
    path: "SAASFUNNELS-FUNNELS.md",
  };
}
