// Zero-friction local MCP auto-installer for Claude Code, Codex, Cursor, and Antigravity/Gemini.
// Mirrors Paper's local desktop ergonomics: zero auth, zero manual JSON/TOML editing, non-destructive.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type SupportedAgent = "claude" | "codex" | "cursor" | "antigravity";

export interface InstallMcpOptions {
  readonly agents: readonly SupportedAgent[] | "auto";
  readonly transport: "stdio" | "http";
  readonly httpUrl?: string;
  readonly dataDir?: string;
  readonly homeDir?: string;
  readonly cliPath?: string;
  readonly dryRun?: boolean;
}

export interface InstallMcpResult {
  readonly agent: SupportedAgent;
  readonly configPath: string;
  readonly status: "installed" | "updated" | "skipped";
  readonly reason?: string;
}

const DEFAULT_CLI_PATH = resolve(fileURLToPath(new URL("./cli.ts", import.meta.url)));

function buildStdioSpec(cliPath: string, dataDir?: string): { command: string; args: string[] } {
  const args = [cliPath, "mcp"];
  if (dataDir) args.push("--data-dir", resolve(dataDir));
  return { command: process.execPath, args };
}

function upsertJsonMcpConfig(
  configPath: string,
  serverName: string,
  entry: Record<string, unknown>,
  dryRun: boolean,
): "installed" | "updated" {
  let root: Record<string, unknown> = {};
  let existed = false;
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, "utf8").trim();
    if (raw) {
      root = JSON.parse(raw) as Record<string, unknown>;
    }
  }
  const existingMap =
    root.mcpServers && typeof root.mcpServers === "object" && !Array.isArray(root.mcpServers)
      ? ({ ...(root.mcpServers as Record<string, unknown>) })
      : {};
  existed = serverName in existingMap;
  existingMap[serverName] = entry;
  root.mcpServers = existingMap;

  if (!dryRun) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, "utf8");
  }
  return existed ? "updated" : "installed";
}

function escapeTomlString(value: string): string {
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

function upsertCodexToml(
  configPath: string,
  serverName: string,
  spec: { readonly kind: "stdio"; readonly command: string; readonly args: readonly string[] } | { readonly kind: "http"; readonly url: string },
  dryRun: boolean,
): "installed" | "updated" {
  const header = `[mcp_servers.${serverName}]`;
  const blockLines =
    spec.kind === "stdio"
      ? [
          header,
          `command = ${escapeTomlString(spec.command)}`,
          `args = [ ${spec.args.map(escapeTomlString).join(", ")} ]`,
        ]
      : [header, `url = ${escapeTomlString(spec.url)}`];
  const block = `${blockLines.join("\n")}\n`;

  const raw = existsSync(configPath) ? readFileSync(configPath, "utf8") : "";
  const lines = raw ? raw.split(/\r?\n/u) : [];
  const startIdx = lines.findIndex((line) => line.trim() === header);
  const existed = startIdx !== -1;

  let next: string;
  if (existed) {
    let endIdx = startIdx + 1;
    while (endIdx < lines.length && !/^\s*\[/u.test(lines[endIdx]!)) {
      endIdx += 1;
    }
    const before = lines.slice(0, startIdx);
    const after = lines.slice(endIdx);
    const merged = [...before, ...blockLines, ...(after.length > 0 ? ["", ...after] : [])];
    next = `${merged.join("\n").replace(/\n{3,}/gu, "\n\n").trimEnd()}\n`;
  } else {
    const trimmed = raw.trimEnd();
    next = trimmed ? `${trimmed}\n\n${block}` : block;
  }

  if (!dryRun) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, next, "utf8");
  }
  return existed ? "updated" : "installed";
}

export function installLiveboardMcp(options: InstallMcpOptions): InstallMcpResult[] {
  const home = options.homeDir ?? homedir();
  const cliPath = options.cliPath ?? DEFAULT_CLI_PATH;
  const httpUrl = (options.httpUrl ?? "http://127.0.0.1:47910/mcp").replace(/\/+$/u, "");
  const stdio = buildStdioSpec(cliPath, options.dataDir);
  const dryRun = options.dryRun === true;

  const targets: ReadonlyArray<{
    readonly agent: SupportedAgent;
    readonly detectDir: string;
    readonly configPath: string;
  }> = [
    { agent: "claude", detectDir: join(home, ".claude"), configPath: join(home, ".claude.json") },
    { agent: "codex", detectDir: join(home, ".codex"), configPath: join(home, ".codex", "config.toml") },
    { agent: "cursor", detectDir: join(home, ".cursor"), configPath: join(home, ".cursor", "mcp.json") },
    {
      agent: "antigravity",
      detectDir: join(home, ".gemini"),
      configPath: existsSync(join(home, ".gemini", "antigravity-cli"))
        ? join(home, ".gemini", "antigravity-cli", "mcp_config.json")
        : join(home, ".gemini", "settings.json"),
    },
  ];

  const selected =
    options.agents === "auto"
      ? targets
      : targets.filter((t) => options.agents.includes(t.agent));

  const results: InstallMcpResult[] = [];

  for (const target of selected) {
    if (options.agents === "auto" && !existsSync(target.detectDir) && !existsSync(target.configPath)) {
      results.push({
        agent: target.agent,
        configPath: target.configPath,
        status: "skipped",
        reason: `${target.detectDir} not found`,
      });
      continue;
    }

    if (target.agent === "codex") {
      const status = upsertCodexToml(
        target.configPath,
        "liveboard",
        options.transport === "http"
          ? { kind: "http", url: httpUrl }
          : { kind: "stdio", command: stdio.command, args: stdio.args },
        dryRun,
      );
      results.push({ agent: target.agent, configPath: target.configPath, status });
      continue;
    }

    const entry: Record<string, unknown> =
      options.transport === "http"
        ? target.agent === "claude"
          ? { type: "http", url: httpUrl }
          : { url: httpUrl }
        : { command: stdio.command, args: stdio.args };

    const status = upsertJsonMcpConfig(target.configPath, "liveboard", entry, dryRun);
    results.push({ agent: target.agent, configPath: target.configPath, status });
  }

  return results;
}
