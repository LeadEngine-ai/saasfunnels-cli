/* Connects a coding agent to the hosted SaaSFunnels MCP server during
   `agent install` (LEA-2320). Claude Code is connected with its own CLI,
   Cursor through the repository's .cursor/mcp.json, and Codex gets the
   steps to follow in its settings. Every path is safe to run again. */

import { execFile } from "node:child_process";
import { join } from "node:path";

export const SAASFUNNELS_HOSTED_MCP_URL = "https://app.saasfunnels.com/mcp";
export const SAASFUNNELS_MCP_SERVER_NAME = "saasfunnels";

/* Cursor's pre-registered public OAuth client for the hosted server. The
   client ID is public; there is no secret. */
export const SAASFUNNELS_CURSOR_MCP_CLIENT_ID = "mLHgDxD0qfh3ppa0";
export const SAASFUNNELS_CURSOR_MCP_SCOPES = ["openid", "profile", "user:org:read", "offline_access"];

export type AgentCommandResult = { exitCode: number; stderr: string; stdout: string };

/** Runs a program; resolves null when it isn't installed. `input` is written
    to its stdin, so a secret never appears in its arguments. */
export type AgentCommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; input?: string },
) => Promise<AgentCommandResult | null>;

type AgentFileSystem = {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, contents: string, encoding: "utf8"): Promise<void>;
};

export type AgentMcpConnection = {
  command?: string;
  message: string;
  path?: string;
  status: "added" | "already_connected" | "created" | "manual" | "updated";
  steps?: string[];
};

export const defaultAgentCommandRunner: AgentCommandRunner = (command, args, options) =>
  new Promise((resolve) => {
    const child = execFile(command, args, { cwd: options.cwd, maxBuffer: 1024 * 1024, timeout: 30_000 }, (error, stdout, stderr) => {
      if (!error) return resolve({ exitCode: 0, stderr: String(stderr), stdout: String(stdout) });
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(null);
      const code = (error as { code?: unknown }).code;
      resolve({ exitCode: typeof code === "number" ? code : 1, stderr: String(stderr ?? ""), stdout: String(stdout ?? "") });
    });
    if (options.input !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(options.input);
    }
  });

export function claudeCodeMcpAddArgs(url = SAASFUNNELS_HOSTED_MCP_URL) {
  return ["mcp", "add", "--transport", "http", SAASFUNNELS_MCP_SERVER_NAME, url];
}

const claudeSignIn = "In Claude Code, run /mcp, choose saasfunnels and sign in.";

async function connectClaudeCode(cwd: string, run: AgentCommandRunner): Promise<AgentMcpConnection> {
  const addArgs = claudeCodeMcpAddArgs();
  const command = `claude ${addArgs.join(" ")}`;
  const existing = await run("claude", ["mcp", "get", SAASFUNNELS_MCP_SERVER_NAME], { cwd });
  if (!existing)
    return {
      command,
      message: `Claude Code isn't on your PATH. To connect the SaaSFunnels MCP server, run this in this repository:\n  ${command}\n${claudeSignIn}`,
      status: "manual",
    };
  if (existing.exitCode === 0)
    return {
      command,
      message: `Claude Code already has the saasfunnels MCP server. ${claudeSignIn}`,
      status: "already_connected",
    };
  const added = await run("claude", addArgs, { cwd });
  if (added?.exitCode === 0)
    return { command, message: `Connected the SaaSFunnels MCP server to Claude Code. ${claudeSignIn}`, status: "added" };
  return {
    command,
    message: `Couldn't add the SaaSFunnels MCP server to Claude Code. Run this in this repository:\n  ${command}\n${claudeSignIn}`,
    status: "manual",
  };
}

function cursorServerEntry() {
  return {
    auth: { CLIENT_ID: SAASFUNNELS_CURSOR_MCP_CLIENT_ID, scopes: [...SAASFUNNELS_CURSOR_MCP_SCOPES] },
    url: SAASFUNNELS_HOSTED_MCP_URL,
  };
}

const cursorSignIn = "In Cursor's MCP settings, choose Needs authentication next to saasfunnels to sign in.";

async function connectCursor(cwd: string, fs: AgentFileSystem): Promise<AgentMcpConnection> {
  const path = ".cursor/mcp.json";
  const absolute = join(cwd, path);
  let raw: string | null = null;
  try {
    raw = await fs.readFile(absolute, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const entry = cursorServerEntry();
  const manual = (reason: string): AgentMcpConnection => ({
    message: `${reason} Add this under "mcpServers" in ${path}:\n${JSON.stringify({ saasfunnels: entry }, null, 2)}\n${cursorSignIn}`,
    path,
    status: "manual",
  });
  let config: Record<string, unknown> = {};
  if (raw !== null && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return manual(`${path} isn't a JSON object, so it was left as it is.`);
      config = parsed as Record<string, unknown>;
    } catch {
      return manual(`${path} isn't valid JSON, so it was left as it is.`);
    }
  }
  const servers = config.mcpServers ?? {};
  if (typeof servers !== "object" || Array.isArray(servers) || servers === null)
    return manual(`"mcpServers" in ${path} isn't an object, so it was left as it is.`);
  const current = (servers as Record<string, unknown>)[SAASFUNNELS_MCP_SERVER_NAME];
  if (JSON.stringify(current) === JSON.stringify(entry))
    return { message: `${path} already has the saasfunnels MCP server. ${cursorSignIn}`, path, status: "already_connected" };
  const next = { ...config, mcpServers: { ...(servers as Record<string, unknown>), [SAASFUNNELS_MCP_SERVER_NAME]: entry } };
  await fs.mkdir(join(cwd, ".cursor"), { recursive: true });
  await fs.writeFile(absolute, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  const status = raw === null ? "created" : current === undefined ? "added" : "updated";
  const verb = status === "updated" ? "Updated" : "Added";
  return { message: `${verb} the SaaSFunnels MCP server in ${path}. ${cursorSignIn}`, path, status };
}

export function codexMcpSteps(url = SAASFUNNELS_HOSTED_MCP_URL) {
  return [
    "Open Plugins → MCPs → Connect to a custom MCP.",
    "Name it saasfunnels and pick Streamable HTTP.",
    `Paste ${url} and save. Leave the token and header fields empty.`,
    "Sign in when Codex asks.",
  ];
}

function connectCodex(): AgentMcpConnection {
  const steps = codexMcpSteps();
  return {
    message: `To connect the SaaSFunnels MCP server in Codex:\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join("\n")}`,
    status: "manual",
    steps,
  };
}

export async function connectAgentMcp(input: {
  cwd: string;
  fs: AgentFileSystem;
  run: AgentCommandRunner;
  target: "claude-code" | "codex" | "cursor";
}): Promise<AgentMcpConnection> {
  if (input.target === "claude-code") return connectClaudeCode(input.cwd, input.run);
  if (input.target === "cursor") return connectCursor(input.cwd, input.fs);
  return connectCodex();
}
