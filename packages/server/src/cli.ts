#!/usr/bin/env node
// Headless CLI for humans and agents to run Liveboard and populate boards via the HTTP API.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LiveboardRegistry } from "@liveboard/core";
import { createHttpMcpBackend, serveLiveboardStdio } from "./mcp.ts";
import {
  ALL_INSTALLABLE_AGENTS,
  installLiveboardMcp,
  type SupportedAgent,
} from "./mcp-install.ts";
import { startLiveboardServer } from "./server.ts";

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function strFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === "string" ? val : undefined;
}

function resolveServerUrl(flags: Record<string, string | boolean>): string {
  const explicit = strFlag(flags, "server") ?? process.env.LIVEBOARD_URL;
  if (explicit) return explicit.replace(/\/+$/u, "");
  const dataDir = resolve(strFlag(flags, "data-dir") ?? process.env.LIVEBOARD_DATA_DIR ?? ".liveboard");
  const regPath = join(dataDir, "liveboard.json");
  if (!existsSync(regPath)) {
    throw new Error(
      `No running Liveboard server found at ${regPath}. Start one with \`liveboard serve\` or pass --server <url>.`,
    );
  }
  const reg = JSON.parse(readFileSync(regPath, "utf8")) as LiveboardRegistry;
  return reg.url.replace(/\/+$/u, "");
}

async function apiJson(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${parsed?.error ?? text}`);
  }
  return parsed;
}

function printHelp(): void {
  console.log(`Liveboard — Paper-style app screen board for humans and agents

Usage:
  liveboard serve [--port 47910] [--data-dir .liveboard]
  liveboard mcp [--data-dir .liveboard] [--server <url>]
  liveboard mcp install [--agent auto|claude|codex|cursor|antigravity] [--transport stdio|http] [--url http://127.0.0.1:47910/mcp] [--dry-run]
  liveboard board list [--data-dir .liveboard]
  liveboard board create --name "Spaces" [--description "..."] [--project /path]
  liveboard board get <boardId>
  liveboard page create --board <boardId> --title "1 Before sign-in" [--divider] [--description "..."]
  liveboard section create --board <boardId> [--page <pageId>] [--page-title "..."] --title "Desktop" [--columns 4]
  liveboard capture --board <boardId> --url <http://...> [--page <pageId>] [--page-title "..."] [--section <id>] [--section-title "Screens"] [--title "..."] [--viewport 1440x900] [--theme light|dark] [--state "..."] [--persona "..."] [--commit <sha>] [--steps '<json>']
  liveboard recapture <screenId>
  liveboard upload --board <boardId> --file <path.png> [--page <pageId>] [--page-title "..."] [--section <id>] [--section-title "Screens"] [--title "..."] [--scale 2]
  liveboard annotations list --board <boardId> [--status open|resolved] [--screen <screenId>]
  liveboard annotations reply <annotationId> --body "..." [--author "Agent"]
  liveboard annotations resolve <annotationId>
  liveboard annotations reopen <annotationId>
  liveboard annotations export-png --screen <screenId> --out <path.png> [--annotation <id> --crop]
`);
}

async function tryDiscoverRunningUrl(flags: Record<string, string | boolean>): Promise<string | null> {
  const explicit = strFlag(flags, "server") ?? process.env.LIVEBOARD_URL;
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit.replace(/\/+$/u, ""));
  const dataDir = resolve(strFlag(flags, "data-dir") ?? process.env.LIVEBOARD_DATA_DIR ?? ".liveboard");
  const regPath = join(dataDir, "liveboard.json");
  if (existsSync(regPath)) {
    try {
      const reg = JSON.parse(readFileSync(regPath, "utf8")) as LiveboardRegistry;
      if (reg.url) candidates.push(reg.url.replace(/\/+$/u, ""));
    } catch {
      // ignore stale/corrupt registry
    }
  }
  for (const url of candidates) {
    try {
      const res = await fetch(`${url}/api/liveboard/health`, { signal: AbortSignal.timeout(1200) });
      if (res.ok) return url;
    } catch {
      // not listening
    }
  }
  return null;
}

async function main(): Promise<void> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub, arg] = positional;

  if (!cmd || cmd === "help" || flags.help) {
    printHelp();
    return;
  }

  if (cmd === "serve") {
    const dataDir = resolve(strFlag(flags, "data-dir") ?? process.env.LIVEBOARD_DATA_DIR ?? ".liveboard");
    const port = Number.parseInt(strFlag(flags, "port") ?? process.env.LIVEBOARD_PORT ?? "47910", 10);
    const host = strFlag(flags, "host") ?? "127.0.0.1";
    const running = await startLiveboardServer({ dataDir, host, port });
    // Always open straight onto a live canvas (just like Paper) when starting with a fresh data dir.
    if (running.store.listBoards().length === 0) {
      const board = running.store.createBoard({ name: "Liveboard" });
      running.store.createPage({ boardId: board.id, kind: "page", title: "Page 1" });
    }
    console.log(`Liveboard running at ${running.url} (MCP: ${running.mcpUrl} | data: ${dataDir})`);
    const shutdown = async () => {
      await running.close();
      process.exit(0);
    };
    process.on("SIGINT", () => void shutdown());
    process.on("SIGTERM", () => void shutdown());
    return;
  }

  if (cmd === "mcp") {
    if (sub === "install") {
      const agentRaw = strFlag(flags, "agent") ?? "auto";
      const validAgents = ALL_INSTALLABLE_AGENTS;
      const agents: readonly SupportedAgent[] | "auto" =
        agentRaw === "auto" || agentRaw === "all"
          ? agentRaw === "all"
            ? validAgents
            : "auto"
          : agentRaw
              .split(",")
              .map((s) => s.trim().toLowerCase())
              .filter((s): s is SupportedAgent => validAgents.includes(s as SupportedAgent));
      const transport = strFlag(flags, "transport") === "http" ? "http" : "stdio";
      const results = installLiveboardMcp({
        agents,
        transport,
        httpUrl: strFlag(flags, "url"),
        dataDir: strFlag(flags, "data-dir"),
        dryRun: flags["dry-run"] === true,
      });
      console.log(JSON.stringify({ transport, results }, null, 2));
      return;
    }

    // Stdio MCP mode: NEVER write anything to stdout!
    const existingUrl = await tryDiscoverRunningUrl(flags);
    let embedded: Awaited<ReturnType<typeof startLiveboardServer>> | null = null;
    let targetUrl = existingUrl;
    if (!targetUrl) {
      const dataDir = resolve(strFlag(flags, "data-dir") ?? process.env.LIVEBOARD_DATA_DIR ?? ".liveboard");
      embedded = await startLiveboardServer({ dataDir, host: "127.0.0.1", port: 0 });
      targetUrl = embedded.url;
      console.error(`Liveboard MCP started embedded server at ${embedded.url} (data: ${dataDir})`);
    } else {
      console.error(`Liveboard MCP connected to running server at ${targetUrl}`);
    }

    const handle = serveLiveboardStdio(createHttpMcpBackend(targetUrl));
    const shutdown = async () => {
      await handle.close();
      if (embedded) await embedded.close();
    };
    process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
    process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));
    process.stdin.on("end", () => void shutdown());
    return;
  }

  const base = resolveServerUrl(flags);

  if (cmd === "board") {
    if (sub === "list") {
      console.log(JSON.stringify(await apiJson(base, "GET", "/api/liveboard/boards"), null, 2));
      return;
    }
    if (sub === "create") {
      const name = strFlag(flags, "name") ?? arg;
      if (!name) throw new Error("--name is required");
      const out = await apiJson(base, "POST", "/api/liveboard/boards", {
        id: strFlag(flags, "id"),
        name,
        description: strFlag(flags, "description"),
        projectPath: strFlag(flags, "project"),
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }
    if (sub === "get") {
      const id = arg ?? strFlag(flags, "id");
      if (!id) throw new Error("boardId is required");
      console.log(
        JSON.stringify(await apiJson(base, "GET", `/api/liveboard/boards/${encodeURIComponent(id)}`), null, 2),
      );
      return;
    }
  }

  if (cmd === "page" && sub === "create") {
    const boardId = strFlag(flags, "board");
    const isDivider = flags.divider === true;
    const title = strFlag(flags, "title") ?? arg ?? "";
    if (!boardId || (!isDivider && !title)) throw new Error("--board and --title are required");
    const out = await apiJson(
      base,
      "POST",
      `/api/liveboard/boards/${encodeURIComponent(boardId)}/pages`,
      {
        id: strFlag(flags, "id"),
        kind: isDivider ? "divider" : "page",
        title,
        description: strFlag(flags, "description"),
      },
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "recapture") {
    const screenId = sub ?? strFlag(flags, "screen");
    if (!screenId) throw new Error("<screenId> is required");
    const out = await apiJson(
      base,
      "POST",
      `/api/liveboard/screens/${encodeURIComponent(screenId)}/recapture`,
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "section" && sub === "create") {
    const boardId = strFlag(flags, "board");
    const title = strFlag(flags, "title") ?? arg;
    if (!boardId || !title) throw new Error("--board and --title are required");
    const columnsRaw = strFlag(flags, "columns");
    const out = await apiJson(
      base,
      "POST",
      `/api/liveboard/boards/${encodeURIComponent(boardId)}/sections`,
      {
        id: strFlag(flags, "id"),
        pageId: strFlag(flags, "page"),
        pageTitle: strFlag(flags, "page-title"),
        title,
        description: strFlag(flags, "description"),
        columns: columnsRaw ? Number.parseInt(columnsRaw, 10) : undefined,
      },
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "capture") {
    const boardId = strFlag(flags, "board");
    const url = strFlag(flags, "url");
    if (!boardId || !url) throw new Error("--board and --url are required");
    const vpRaw = strFlag(flags, "viewport");
    let viewport: { width: number; height: number } | undefined;
    if (vpRaw) {
      const m = /^(\d+)x(\d+)$/iu.exec(vpRaw);
      if (!m) throw new Error(`Invalid --viewport "${vpRaw}" (expected WIDTHxHEIGHT, e.g. 1440x900)`);
      viewport = { width: Number.parseInt(m[1]!, 10), height: Number.parseInt(m[2]!, 10) };
    }
    const stepsRaw = strFlag(flags, "steps");
    const cookiesRaw = strFlag(flags, "cookies");
    const out = await apiJson(
      base,
      "POST",
      `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/capture`,
      {
        id: strFlag(flags, "id"),
        pageId: strFlag(flags, "page"),
        pageTitle: strFlag(flags, "page-title"),
        sectionId: strFlag(flags, "section"),
        sectionTitle: strFlag(flags, "section-title"),
        title: strFlag(flags, "title"),
        route: strFlag(flags, "route"),
        stateLabel: strFlag(flags, "state"),
        persona: strFlag(flags, "persona"),
        theme: strFlag(flags, "theme"),
        commit: strFlag(flags, "commit"),
        note: strFlag(flags, "note"),
        capture: {
          url,
          viewport,
          colorScheme: strFlag(flags, "theme"),
          steps: stepsRaw ? JSON.parse(stepsRaw) : undefined,
          cookies: cookiesRaw ? JSON.parse(cookiesRaw) : undefined,
          fullPage: flags["full-page"] === true,
        },
      },
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "upload") {
    const boardId = strFlag(flags, "board");
    const file = strFlag(flags, "file");
    if (!boardId || !file) throw new Error("--board and --file are required");
    const buf = readFileSync(resolve(file));
    const scaleRaw = strFlag(flags, "scale");
    const out = await apiJson(
      base,
      "POST",
      `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/upload`,
      {
        id: strFlag(flags, "id"),
        pageId: strFlag(flags, "page"),
        pageTitle: strFlag(flags, "page-title"),
        sectionId: strFlag(flags, "section"),
        sectionTitle: strFlag(flags, "section-title"),
        title: strFlag(flags, "title"),
        url: strFlag(flags, "url"),
        route: strFlag(flags, "route"),
        stateLabel: strFlag(flags, "state"),
        persona: strFlag(flags, "persona"),
        theme: strFlag(flags, "theme"),
        commit: strFlag(flags, "commit"),
        note: strFlag(flags, "note"),
        scale: scaleRaw ? Number.parseFloat(scaleRaw) : undefined,
        imageBase64: buf.toString("base64"),
      },
    );
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "annotations") {
    if (sub === "list") {
      const boardId = strFlag(flags, "board");
      if (!boardId) throw new Error("--board is required");
      const qs = new URLSearchParams();
      const status = strFlag(flags, "status");
      const screenId = strFlag(flags, "screen");
      if (status) qs.set("status", status);
      if (screenId) qs.set("screenId", screenId);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      console.log(
        JSON.stringify(
          await apiJson(base, "GET", `/api/liveboard/boards/${encodeURIComponent(boardId)}/annotations${suffix}`),
          null,
          2,
        ),
      );
      return;
    }
    if (sub === "reply") {
      const id = arg ?? strFlag(flags, "id");
      const body = strFlag(flags, "body");
      if (!id || !body) throw new Error("<annotationId> and --body are required");
      console.log(
        JSON.stringify(
          await apiJson(base, "POST", `/api/liveboard/annotations/${encodeURIComponent(id)}/replies`, {
            author: strFlag(flags, "author") ?? "Agent",
            body,
          }),
          null,
          2,
        ),
      );
      return;
    }
    if (sub === "resolve" || sub === "reopen") {
      const id = arg ?? strFlag(flags, "id");
      if (!id) throw new Error("<annotationId> is required");
      console.log(
        JSON.stringify(
          await apiJson(base, "PATCH", `/api/liveboard/annotations/${encodeURIComponent(id)}`, {
            status: sub === "resolve" ? "resolved" : "open",
          }),
          null,
          2,
        ),
      );
      return;
    }
    if (sub === "export-png") {
      const screenId = strFlag(flags, "screen");
      const outFile = strFlag(flags, "out");
      if (!screenId || !outFile) throw new Error("--screen and --out are required");
      const qs = new URLSearchParams();
      const annId = strFlag(flags, "annotation");
      if (annId) qs.set("annotationId", annId);
      if (flags.crop === true) qs.set("crop", "1");
      if (flags["include-resolved"] === true) qs.set("includeResolved", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await fetch(
        `${base}/api/liveboard/screens/${encodeURIComponent(screenId)}/annotated.png${suffix}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const buf = Buffer.from(await res.arrayBuffer());
      writeFileSync(resolve(outFile), buf);
      console.log(`Saved annotated PNG (${buf.length} bytes) to ${resolve(outFile)}`);
      return;
    }
  }

  throw new Error(`Unknown command: ${positional.join(" ")}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
