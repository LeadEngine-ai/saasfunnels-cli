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

/* Shared by every playbook: how to connect, who you are, and keys. */
const connectRule = `- Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp). The merchant signs in; never ask for an API key. If they have more than one workspace, call list_workspaces and pass workspace_id to every tool.`;
const agentNameRule = `- Set agent_name to your name (for example "Claude Code") so the merchant sees who changed what in Studio.`;
const secretsRule = `- Never put secrets, source code or customer data into a tool call, and never print or commit a key.`;

const rules = `Rules:
${connectRule}
- You edit drafts only, and only when the merchant is a workspace owner or admin. Never publish or delete. When a draft is ready, call request_publish with a short note of what changed; the merchant publishes in Studio or from the email. Check the answer with get_publish_request. Give the merchant the Studio link (studio_url) in every reply that changes a draft.
${agentNameRule}
- Make small edits with apply_funnel_changes (up to 16 commands from get_funnel_command_schema, saved all or nothing). For a bigger rewrite, read the draft with get_funnel_definition and send it back with update_funnel_draft (the whole definition or a JSON Patch) and the draft_revision you read. On a revision conflict, read again and retry.
- get_funnel_design_reference lists every element, layout, surface and built-in image with a working example; ask for a topic to get its full schema. get_targeting_catalog, get_offer_catalog and get_funnel_integrations list the merchant's real events, pages, plans, prices and tools. Never invent links, prices, discounts or customer names; ask the merchant.
- Set the page a link button opens (destination { kind: "link", url }) and a checklist item's link (action { kind: "link", label, url }) yourself, with https addresses the merchant gave you or their own app's pages. Don't leave them for Studio: Publish waits until every "Add your … link" is set.
- After every design change, look at it with render_funnel_step (device both) or render_funnel (up to 8 steps at once), and fix clipped or crowded text, weak contrast or a layout that breaks on mobile.
- After your last edit, call validate_funnel_draft and run_funnel_test. Request publish only when run_funnel_test returns ready_to_publish true; otherwise tell the merchant what still blocks it. Any edit after the test makes it out of date.
- To change who sees a Funnel, when it opens, on which pages and how often, use get_funnel_targeting and set_funnel_targeting with keys from get_targeting_catalog.
- To sell something, build the Offer with compose_offer (one price, a Plan table, an order bump, or a pause with pause_days) or a Payment step with set_up_payment, using keys from get_offer_catalog. A discount that doesn't exist yet goes on the Offer as a discountIntent through update_funnel_draft, and the merchant creates it in Studio. Check what customers will see with review_offer_terms; the merchant approves terms in Studio's Offer tab unless they're an owner or admin signed in to this connection.
- To send answers, Leads or Opportunity stages to the merchant's tools, read get_funnel_integrations, then use save_funnel_routes, set_answer_delivery or set_funnel_alerts, and confirm with send_route_test. For a nurture after someone sees a Funnel (a feature gate, say), route the viewed or viewed_no_action stage with how_often, plus converted so the tool can stop its emails. Connecting a new tool stays in Settings. If a Lead didn't reach a tool, list_failed_lead_deliveries says why and retry_lead_delivery sends it again.
- Images: list_funnel_images lists the merchant's uploads, import_funnel_image adds a public https PNG, JPEG, WebP or AVIF up to 10 MB, and create_image_upload uploads a local file.
${secretsRule}
- If you made a draft only to try something, archive it with archive_funnel_draft when you're done. The merchant can restore it.

Match the merchant's app:
- The brand kit is the way to make Funnels look like the app, and Studio shows it exactly. Read get_brand_kit, then set it in one update_brand_kit call with its expected_revision (owners and admins). If the merchant can't save it, use propose_brand_kit and give them its approve_url. Either one changes every Funnel that uses the brand, live ones too.
- Take the values from the app's own code: its Tailwind config or CSS variables for colors (hex), its fonts, and its Button and Input components for sizes.
- corner_style: square (about 4px), soft (8px), rounded (12px) or pill (fully round buttons).
- style.buttonSize and style.fieldSize: small for controls about 36px tall, medium for 48px, large for 56px. style.buttonWeight: medium, semibold or bold. style.secondaryButton: outline or filled. style.fieldBorder: thin (1px), regular (1.5px) or thick (2px).
- style.cardShadow (none, soft or strong) and style.cardBorder (show or hide) follow the app's cards and dialogs. style.spacing: compact, regular or roomy, from how tight the app's padding is.
- style.bodySize: small for 14px body text, medium for 15px, large for 16px. style.headingSize: small, medium or large.

Custom code:
- Use custom CSS only for what the brand kit can't do: the set_custom_css command in apply_funnel_changes, or customCss through update_funnel_draft. Up to 20 KB. No @import, no position: fixed, and url() only for images in the workspace image library.
- Custom HTML is an element (kind custom_html), up to 20 KB. It allows text, lists, https links, images and tables. No scripts, iframes, forms, inputs, SVG, event handlers, styles, or javascript: or data: links. Link clicks inside it aren't counted in Results yet.
- If the merchant has locked custom code, changes to it are refused. Tell the merchant; don't unlock it yourself unless they ask.`;

const launchSteps = (goal: string, template?: string) => `Goal: ${goal}

1. Call list_funnel_templates.${template ? ` Use the ${template} template if it's available.` : " Pick the template that matches the goal."} If it needs a Feature, choose one from the returned features list (one with a usage limit when needs_feature_with_limit is true).
2. Call create_funnel_draft with a new random UUID v4 as request_key, the template_key and any feature_key. Keep the funnel_id and studio_url.
3. Call get_install_status. If the snippet hasn't been seen, install the SaaSFunnels Web SDK in this app (the snippet is on the Install code page at settings_url). If the site isn't allowed yet, call propose_allowed_site and give the merchant the approve_url.
4. Call get_launch_checklist. For the entry, call propose_funnel_entry_installation, add the binding in this app's code exactly as planned, then apply_funnel_entry and submit_funnel_entry_evidence.
5. If the entry uses an event this app now sends, call confirm_event_mapping so it's read correctly.
6. Call run_funnel_binding_test and trigger the entry in the app with the returned test token. Call get_launch_checklist again until the entry is detected in Test.
7. Call get_funnel_outline, make the changes the goal needs with apply_funnel_changes, and check each step with render_funnel_step.
8. Call validate_funnel_draft, then run_funnel_test. Fix anything that blocks publishing and test again.
9. Call request_publish with a short note, and tell the merchant what you set up, what's left on the checklist, and the studio_url to review and publish.

${rules}`;

/* One setup journey (LEA-2407, LEA-2410, LEA-2424): the Setup page's agent
   path. The merchant pastes one prompt, with a setup code, into each repo.
   The agent says what its repo holds, finds the addresses, asks one yes
   for every change, and works through the parts. Connecting Stripe,
   picking and publishing stay with the merchant. */
const setUpSteps = (codebase?: string) => {
  const scope =
    codebase === "website" || codebase === "app" || codebase === "both"
      ? `The merchant says this repo holds ${codebase === "both" ? "the website and the app" : `the ${codebase}`}.`
      : "Work out what this repo holds: the website (marketing pages), the app (where customers sign in), or both.";
  return `Goal: SaaSFunnels set up in this repo, part by part, the way the merchant's Setup page shows it. You do the code. The merchant only signs in, opens their site or app once, connects Stripe, reviews plans, picks a Funnel and publishes.

${scope}

Start
1. If the merchant's prompt has a setup code, call get_setup_status with setup_code. It picks their workspace: pass its workspace_id on every later call. Otherwise call get_setup_status. Keep setup_url. If path is null, ask the merchant to answer "Where should Funnels show first?" in Setup (setup_url), and wait.
2. Look through this repo and call report_setup_progress with codebase (website, app or both) and your agent_name.
3. Your parts: path says what the merchant picked (website, app or both), codebase what this repo holds. Do the parts for what both include:
   - The website: snippet and confirm_events for its addresses, brand, and opens when the Funnel opens on its pages.
   - The app: snippet and confirm_events for its addresses, app_users, the stripe step, and opens when the Funnel opens on a button or event. Brand too, unless path is both: then the website's agent sets it.
   - If this repo holds a part the merchant didn't pick (offer in get_setup_status), tell them Setup offers to add it, and carry on with what path asks.
   - If coverage shows a part still null that this repo doesn't hold, tell the merchant to paste the same prompt into that part's repo too.
   - If get_setup_status shows parts done, you were set up before: carry on from the first part not done.

Ask once
4. Find every address this repo runs on: its dev server (such as http://localhost:3000, from package.json scripts or the framework config) and its production address (from the deploy config, env files, README or site metadata). Ask the merchant for a production address you can't find.
5. In one message, list every change you'll make to their sites, Stripe and GitHub, only for your parts: the addresses you'll allow, a Funnel server key and sign-in route for the app's server, linking paying Stripe customers to their accounts (this writes each account's key onto its customer in Stripe), a setup key in .env.local to read plans and Features, and a GitHub Action pull request that keeps plans in sync. Ask "OK to make these changes?" On yes, make them as you reach each part, passing confirmed: true. Skip any they say no to.

Work through the parts
6. Work through the steps in order: add, stripe, brand, funnel. Skip a part that is done or hidden, or not yours. Before each part, call report_setup_progress with that part. When you need the merchant, call it again with waiting_for in a few words, ask them in chat, then call get_setup_status every 30 seconds or so until the part is done.

Add SaaSFunnels (add)
7. snippet: Call get_install_status. For each address missing from allowed_sites, call add_allowed_site with part (website or app) and confirmed: true. Add the snippet to the root layout so it loads on every page. Its client key is publishable (NEXT_PUBLIC_SAASFUNNELS_WEB_SDK_CLIENT_KEY in Next.js). Start the dev server if it isn't running, then wait for "Open <local address> once". Production addresses are checked after the merchant deploys; don't wait for them.
8. app_users (the app): Call create_funnel_server_key with confirmed: true. Write value into .env.local as SAASFUNNELS_FUNNELS_SERVER_KEY (check .env.local is git-ignored; never NEXT_PUBLIC_). Add the route from sign_in_route at its path, using the app's own sign-in to get the user, the account ID the app uses, and that account's Stripe customer ID (cus_…) if the app stores it. Use the returned snippet, which calls the route. Then wait for "Open <local address> and sign in once".
9. confirm_events: If events are waiting, call list_mapping_gaps, read the code that sends each event, and call confirm_event_mapping with what it means. Leave an event you're unsure of for the merchant. This never blocks.

Connect Stripe (stripe, the app)
10. connect: Only the merchant can connect Stripe; Setup asks them from the start. Wait for "Connect Stripe in Setup" if it isn't done.
11. import: SaaSFunnels imports products and prices by itself. Wait until it's done.
12. link_customers: Call link_stripe_customers with confirmed: true, then tell the merchant how many were linked; the rest are at customers_url.
13. read_plans: Call create_setup_access_key with confirmed: true, write value into .env.local as SAASFUNNELS_API_KEY without printing it, and run its command here. If a key already exists, use SAASFUNNELS_API_KEY from .env.local. When read_plans needs the merchant, wait for "Review your plans and Features in Setup". Then run \`npx --yes saasfunnels@latest ci catalog-sync --yes\`, commit the workflow it writes on a new branch, open a pull request and give the merchant its link.
14. payments: If payments is open, wait for "Check your payment connection in Setup".

Check your brand (brand)
15. Call get_brand_kit. Take the colors, fonts, corners and button and field sizes from this repo (its Tailwind config or CSS variables, and its Button and Input components) and save them with one update_brand_kit call and its expected_revision. Then wait for "Check your brand in Setup".

Publish your first Funnel (funnel)
16. pick: Only the merchant picks. Wait for "Pick your first Funnel in Setup".
17. opens: Find the picked draft with list_funnels and call get_launch_checklist. If its entry needs code in this repo, call propose_funnel_entry_installation, add the binding exactly as planned (hook the button, or send the event), then apply_funnel_entry and submit_funnel_entry_evidence. Call run_funnel_binding_test and wait for "Click <button> once" or for the event, until get_setup_status shows opens done.
18. publish: Never publish. Call request_publish with a short note, and wait for "Review and publish in Setup".

Finish
19. Call report_setup_progress without a part. End with two short lists: Done (each part you finished) and Needs you (each part still waiting on the merchant, with its fixUrl, and each production address to open after they deploy), then setup_url.

Rules:
- One yes covers the changes you listed. Ask again before any change you didn't list. Pass confirmed: true only after they said yes in this chat.
- Never publish, delete, connect Stripe or change billing for the merchant. Don't commit or push code unless they ask; a GitHub Action goes in a pull request.
- If a tool says only an owner or admin can do this, tell the merchant and carry on with the parts you can do.
- Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp). The merchant signs in; never ask for an API key. The setup code picks their workspace; without one, call list_workspaces if they have more than one and pass workspace_id to every tool.
${agentNameRule}
${secretsRule} A key a tool returns goes straight into .env.local.`;
};

export const saasFunnelsPlaybooks: SaaSFunnelsPlaybook[] = [
  {
    arguments: [
      {
        description: "What this repo holds: app, website or both. Leave it out and the agent works it out.",
        name: "codebase",
        required: false,
      },
    ],
    description:
      "Set up SaaSFunnels in this repo with the merchant: install code, signed-in users, events, Stripe, plans, brand and the first Funnel, with one yes for every change to Stripe, GitHub or their sites.",
    name: "set_up",
    render: (args) => setUpSteps(args.codebase?.trim().toLowerCase() || undefined),
    title: "Set up SaaSFunnels",
  },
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
3. If the change involves an Offer, call get_offer_catalog and use compose_offer or set_up_payment. New discounts are prepared in the draft and created by the merchant in Studio.
4. Make the edits with apply_funnel_changes, or for a bigger rewrite with update_funnel_draft. If update_funnel_draft returns not_applied paths, make those with apply_funnel_changes or tell the merchant.
5. Call render_funnel_step for each step you changed (device both) and look at it. Fix anything that looks wrong: clipped or crowded text, weak contrast, a layout that breaks on mobile. Repeat until it looks right.
6. Call validate_funnel_draft, then run_funnel_test; fix anything that blocks publishing and test again.
7. Call request_publish with a short note, and tell the merchant what changed and the studio_url to review, undo or publish.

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
4. Check the variant with render_funnel_step (pass its variant_key), then call validate_funnel_draft and run_funnel_test.
5. Call request_publish with a short note, and give the merchant the studio_url to review and publish the test.

${rules}`,
    title: "Improve a Funnel",
  },
  {
    arguments: [
      { description: "What the Funnel should do, in the merchant's words.", name: "goal", required: false },
    ],
    description: "Build a Funnel the merchant's app draws with its own React components, while SaaSFunnels runs the rest.",
    name: "build_custom_designed_funnel",
    render: (args) => `Goal: ${args.goal?.trim() || "Build a Funnel that this app draws with its own components."}

First check whether the brand kit is enough. Most Funnels match the app with update_brand_kit and a little custom CSS, and Studio then shows them exactly. Build a custom-designed Funnel only when it needs the app's own components or live data.

1. Build the Funnel's steps, answers and buttons through the MCP as usual: list_funnel_templates, create_funnel_draft, then apply_funnel_changes.
2. Mark it drawn by the app: apply_funnel_changes with the command set_drawn_by_app (drawnByApp true).
3. In the app, run \`npx saasfunnels funnels types <funnel_id> --out <path>\` to write TypeScript types for its steps, fields and buttons.
4. Inside SaaSFunnelsProvider, draw each step with useFunnelResponseStep(placementKey) from @saasfunnels/funnels-react: it returns the step's content, fields and buttons with merge fields filled in, and submit sends the answers. Draw Offer choices with useFunnelActionChoices(placementKey) and its perform, showing exactly the safeTerms it returns. Without React, use the browser runtime's onAppDrawnFunnel, getResponseStep and submitResponseStep.
5. Leave targeting, timing, how often it shows, the step order, answer routing, Offers, payments and Results to SaaSFunnels. Never confirm a payment in the browser; the server confirms it and Results count it.
6. Studio doesn't show how the app draws these steps. Check them in the app with run_funnel_binding_test, then validate_funnel_draft and run_funnel_test.
7. Call request_publish with a short note, and give the merchant the studio_url.

${rules}`,
    title: "Build a custom-designed Funnel",
  },
  {
    arguments: [
      { description: "The files that define plans and prices, if you know them.", name: "source", required: false },
    ],
    description:
      "Make the SaaSFunnels catalog match this app's pricing code and Stripe, draft every fix for the merchant to publish, and turn on automatic sync.",
    name: "sync_catalog",
    render: (args) => {
      const source = args.source?.trim();
      return `Goal: the SaaSFunnels catalog matches this app's pricing code and Stripe, and stays that way. Nothing is published, archived or deleted without the merchant.

1. Read the pricing in this repo. ${source ? `Use these files: ${source}.` : "Use `source` if given. Otherwise run `npx saasfunnels plans discover` and read those files."} Note each plan's name, monthly and annual price, Stripe lookup keys, Features and limits, and which plans the app still sells.
2. Call get_catalog_drift. Keep catalog_url. If draft_waiting is true, tell the merchant a draft is already waiting and list draft_changes before adding to it.
3. If plans_changed_in_stripe lists anything, call accept_stripe_changes for the changes marked acceptable. A change that isn't acceptable needs a decision: say what it is in plain words and ask.
4. List every difference in plain words before changing anything: plans new in code, gone from code or renamed; prices whose amount or interval changed; Features and limits added, removed or changed per plan; and health.items from get_catalog_drift (Stripe products nothing sells, Funnels that lose their Offer, Legacy moves a Funnel blocks). Also say which plans no Funnel and no page in this app sells.
5. Draft the fixes with one propose_catalog_change call. A plan the code no longer sells moves to Legacy, never removed. Keep existing customers' prices on their plan.
6. If funnels_losing_offer lists a Funnel, or a change is refused because a Funnel uses the plan, name the Funnel and what customers lose, with its link, and say to update its Offer before publishing. Keep the rest of the draft.
7. For Stripe products nothing sells, list them with their Stripe link. Don't archive them; say which are safe to archive once the draft is published.
8. If health.automatic_sync.on is false, offer to turn on automatic sync. With the merchant's yes, run \`npx saasfunnels ci catalog-sync --yes\` (add \`--source\` with the files from step 1). The merchant's yes is what --yes passes on: the command still has a workspace owner or admin approve the key in the browser, then saves it as a GitHub secret. It waits for that approval and finishes on its own, so run it in the background, give the merchant the approval link it prints straight away, and don't run it again. Then commit the workflow file it writes on a branch, open a pull request, and give the merchant its link.
9. Finish with a short summary: what you drafted, what's blocked and by which Funnel, what to archive in Stripe, whether automatic sync is on, and catalog_url to review and publish.

Rules: You draft only. Never publish, remove a plan, or archive anything in Stripe. Match prices by Stripe lookup key, then amount and interval; if a price in code has no Stripe Price yet, say so and skip that plan. Use the names the catalog shows, not internal keys. If nothing differs and automatic sync is on, say "Your catalog matches your code and Stripe." and stop.
${connectRule}
${agentNameRule}
${secretsRule}`;
    },
    title: "Keep my catalog in sync",
  },
];

/** One skill or rules file for a coding agent, with every playbook in it. */
export function funnelPlaybookFile(target: "claude-code" | "codex" | "cursor" | "markdown") {
  const body = saasFunnelsPlaybooks
    .map((playbook) => `## ${playbook.title}\n\n${playbook.description}\n\n${playbook.render({})}`)
    .join("\n\n");
  const intro =
    "Use the SaaSFunnels MCP tools to build, wire up and test Funnels in this app. Connect the hosted SaaSFunnels MCP server first: https://app.saasfunnels.com/mcp. `npx saasfunnels agent install` connects it for Claude Code and Cursor.";
  if (target === "claude-code")
    return {
      contents: `---\nname: saasfunnels-funnels\ndescription: Set up SaaSFunnels, and build, wire up and test SaaSFunnels Funnels in this app with the SaaSFunnels MCP tools. Use when asked to set up SaaSFunnels, to add a Funnel, cancellation flow, upgrade prompt or failed-payment recovery, to change or improve one, to make Funnels match the app, to build a Funnel the app draws itself, or to keep the SaaSFunnels catalog in sync with this app's pricing.\n---\n\n# SaaSFunnels Funnels\n\n${intro}\n\n${body}\n`,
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
