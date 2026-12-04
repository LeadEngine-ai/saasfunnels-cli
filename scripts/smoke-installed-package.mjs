import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";

import { packOnce, run } from "./pack-utils.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(await readFile(join(repositoryRoot, "package.json"), "utf8"));
const workspace = await mkdtemp(join(tmpdir(), "saasfunnels-install-"));

function runExecutable(executable, args) {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    env: {
      ...process.env,
      SAASFUNNELS_API_BASE_URL: "https://app.saasfunnels.com",
    },
  });
  if (result.status !== 0) {
    throw new Error(
      `saasfunnels ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result.stdout;
}

try {
  run("npm", ["run", "build"], { cwd: repositoryRoot });
  const packed = packOnce(repositoryRoot, join(workspace, "package"));
  const consumer = join(workspace, "consumer");
  run(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--cache",
      join(workspace, "npm-cache"),
      "--prefix",
      consumer,
      packed.tarball,
    ],
    { cwd: repositoryRoot },
  );
  const executable = join(consumer, "node_modules", ".bin", "saasfunnels");

  const help = runExecutable(executable, ["--help"]);
  if (!help.includes("SaaSFunnels CLI") || help.includes("PREVENUE_")) {
    throw new Error("Installed help output did not expose only the SaaSFunnels identity");
  }
  const setupHelp = runExecutable(executable, ["setup", "--help"]);
  if (!setupHelp.includes("saasfunnels@latest setup") || setupHelp.includes("mcp serve")) {
    throw new Error("Installed setup entry point did not provide focused setup guidance");
  }
  const missingAccess = spawnSync(executable, ["setup", "--non-interactive"], {
    encoding: "utf8", env: { PATH: process.env.PATH }, timeout: 5000,
  });
  if (missingAccess.status !== 2 || !missingAccess.stderr.includes("Environment values")) {
    throw new Error("Installed setup did not stop safely with a concrete access recovery step");
  }
  const verification = JSON.parse(runExecutable(executable, ["verify", "--json"]));
  if (!verification.ok) {
    throw new Error("Installed saasfunnels verify command did not pass");
  }

  const librarySmoke = run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      [
        'import { hostedSaaSFunnelsMcpToolDefinitions, SAASFUNNELS_CLI_VERSION } from "saasfunnels/library";',
        "const tools = hostedSaaSFunnelsMcpToolDefinitions();",
        `if (SAASFUNNELS_CLI_VERSION !== ${JSON.stringify(manifest.version)}) throw new Error("Unexpected library version");`,
        'const allowedWrites = ["accept_stripe_changes", "add_allowed_site", "apply_funnel_changes", "apply_funnel_entry", "archive_funnel_draft", "compose_offer", "confirm_event_mapping", "create_funnel_draft", "create_funnel_server_key", "create_image_upload", "create_setup_access_key", "import_funnel_image", "link_stripe_customers", "propose_catalog_change", "report_setup_progress", "request_publish", "retry_lead_delivery", "review_offer_terms", "run_funnel_binding_test", "run_funnel_test", "save_funnel_routes", "send_route_test", "set_answer_delivery", "set_funnel_alerts", "set_funnel_targeting", "set_up_payment", "submit_funnel_entry_evidence", "update_brand_kit", "update_funnel_draft"]; const writes = tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name).sort(); if (!tools.length || JSON.stringify(writes) !== JSON.stringify(allowedWrites)) throw new Error("Unsafe hosted library registry");',
        'process.stdout.write(JSON.stringify({ library: "passed", tools: tools.length }));',
      ].join(" "),
    ],
    { cwd: consumer },
  );
  const library = JSON.parse(librarySmoke);

  const child = spawn(executable, ["mcp", "serve"], {
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (chunk) => stdout.push(String(chunk)));
  child.stderr.on("data", (chunk) => stderr.push(String(chunk)));
  child.stdin.end(
    [
      {
        id: 1,
        jsonrpc: "2.0",
        method: "initialize",
        params: {
          capabilities: {},
          clientInfo: { name: "saasfunnels-release-smoke", version: "1.0.0" },
          protocolVersion: "2025-03-26",
        },
      },
      { id: 2, jsonrpc: "2.0", method: "tools/list" },
    ]
      .map((message) => JSON.stringify(message))
      .join("\n") + "\n",
  );

  const exitCode = await new Promise((resolveExit, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Installed MCP server did not exit after stdin closed"));
    }, 10_000);
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolveExit(code);
    });
  });
  if (exitCode !== 0) {
    throw new Error(`Installed MCP server failed (${exitCode}): ${stderr.join("")}`);
  }

  const messages = stdout
    .join("")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (
    messages.length !== 2 ||
    messages[0]?.result?.serverInfo?.name !== "saasfunnels" ||
    messages[1]?.result?.tools?.[0]?.name !== "validate_event_payload"
  ) {
    throw new Error("Installed MCP server returned an unexpected identity or tool registry");
  }
  if (stdout.join("").includes("PREVENUE_")) {
    throw new Error("Installed MCP output exposed a legacy environment name");
  }

  process.stdout.write(
    `${JSON.stringify({ help: "passed", library, mcp: "passed", verify: "passed" }, null, 2)}\n`,
  );
} finally {
  await rm(workspace, { force: true, recursive: true });
}
