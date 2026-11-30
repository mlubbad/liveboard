// Liveboard local HTTP + cursor-resumable SSE server.
// Uses only standard `node:http` + `node:fs` + `node:path` + `node:crypto` so it runs cleanly
// on Node 22+ and Bun, writes a Plannotator-Inbox-style `liveboard.json` registry file,
// and serves the standalone web bundle + headless agent API + immutable hashed PNGs.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LIVEBOARD_SCHEMA_VERSION,
  type CaptureSpec,
  type LiveboardEvent,
  type LiveboardRegistry,
  type MarkupElement,
  type PageKind,
  type Point,
  type Screen,
  type ScreenActivity,
  type ScreenProposal,
  type ScreenStateKind,
  type StoryboardBeatMeta,
  type ThemeMode,
  type ViewerFocus,
} from "@liveboard/core";
import { LiveboardStore, readPngDimensions } from "@liveboard/core/store";
import { renderAnnotatedPng } from "./annotate-render.ts";
import { CaptureEngine } from "./capture.ts";
import { createLiveboardMcpHttpHandler, type LiveboardMcpBackend } from "./mcp.ts";
import {
  ALL_INSTALLABLE_AGENTS,
  inspectLiveboardAgentConnections,
  installLiveboardMcp,
  type SupportedAgent,
} from "./mcp-install.ts";

export const LIVEBOARD_VERSION = "0.1.0";
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB (supports high-DPI base64 PNG uploads)
const SSE_HEARTBEAT_MS = 20_000;

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: message });
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new HttpError(413, "Request body too large.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "JSON body must be an object.");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "Invalid JSON body.");
  }
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function formatSseFrame(event: LiveboardEvent): string {
  return `id: ${event.seq}\nevent: ${event.payload.kind}\ndata: ${JSON.stringify(event)}\n\n`;
}

export interface LiveboardServerOptions {
  readonly dataDir: string;
  readonly host?: string;
  readonly port?: number;
  readonly webDistDir?: string;
  readonly chromiumPath?: string;
  /** Override home directory for MCP agent detection/install (used by E2E tests). */
  readonly mcpHomeDir?: string;
}

export interface RunningLiveboardServer {
  readonly server: Server;
  readonly store: LiveboardStore;
  readonly capture: CaptureEngine;
  readonly registry: LiveboardRegistry;
  readonly registryPath: string;
  readonly url: string;
  readonly mcpUrl: string;
  readonly port: number;
  close(): Promise<void>;
}

const DEFAULT_WEB_DIST = resolve(fileURLToPath(new URL("../web/dist", import.meta.url)));

export async function startLiveboardServer(
  options: LiveboardServerOptions,
): Promise<RunningLiveboardServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 47910;
  const webDistDir = options.webDistDir ?? DEFAULT_WEB_DIST;
  const store = new LiveboardStore(options.dataDir);
  const capture = new CaptureEngine({ executablePath: options.chromiumPath });
  const serverSession = `lbs_${randomBytes(12).toString("hex")}`;
  const sseClients = new Set<ServerResponse>();
  let viewerFocus: ViewerFocus | null = null;
  const activeScreens = new Map<string, ScreenActivity>();
  const activityTimers = new Set<ReturnType<typeof setTimeout>>();
  let serverUrl = `http://${host}:${requestedPort}`;

  const broadcastRaw = (eventName: string, data: unknown) => {
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const broadcastActivity = () => {
    broadcastRaw("activity", { activeScreens: [...activeScreens.values()] });
  };

  const setViewerFocus = (next: Omit<ViewerFocus, "updatedAt">): ViewerFocus => {
    viewerFocus = { ...next, updatedAt: new Date().toISOString() };
    broadcastRaw("focus", { viewerFocus });
    return viewerFocus;
  };

  const pulseActivity = (
    item: Omit<ScreenActivity, "startedAt" | "id"> & { readonly id?: string },
    durationMs = 1500,
  ) => {
    const key = item.id ?? `pulse_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    activeScreens.set(key, {
      ...item,
      id: key,
      startedAt: new Date().toISOString(),
    });
    broadcastActivity();
    const timer = setTimeout(() => {
      activityTimers.delete(timer);
      if (activeScreens.delete(key)) {
        broadcastActivity();
      }
    }, durationMs);
    timer.unref();
    activityTimers.add(timer);
  };

  const withActivity = async <T>(
    item: Omit<ScreenActivity, "startedAt" | "id"> & { readonly id?: string },
    fn: () => Promise<T>,
  ): Promise<T> => {
    const key = item.id ?? item.screenId;
    activeScreens.set(key, {
      ...item,
      id: key,
      startedAt: new Date().toISOString(),
    });
    broadcastActivity();
    try {
      return await fn();
    } finally {
      activeScreens.delete(key);
      broadcastActivity();
    }
  };

  const runCaptureScreen = async (
    boardId: string,
    body: {
      readonly id?: string;
      readonly pageId?: string;
      readonly pageTitle?: string;
      readonly sectionId?: string;
      readonly sectionTitle?: string;
      readonly title?: string;
      readonly route?: string;
      readonly stateLabel?: string | null;
      readonly persona?: string | null;
      readonly theme?: ThemeMode | null;
      readonly commit?: string | null;
      readonly note?: string | null;
      readonly beat?: StoryboardBeatMeta | null;
      readonly proposal?: ScreenProposal | null;
      readonly position?: Point | null;
      readonly capture: CaptureSpec;
    },
  ): Promise<Screen> => {
    const section = body.sectionId?.trim()
      ? store.getBoardSnapshot(boardId)?.sections.find((s) => s.id === body.sectionId?.trim()) ??
        store.ensureDefaultSection(boardId, "Screens", {
          pageId: body.pageId,
          pageTitle: body.pageTitle,
        })
      : body.sectionTitle?.trim()
        ? store.findOrCreateSectionByTitle(boardId, body.sectionTitle, {
            pageId: body.pageId,
            pageTitle: body.pageTitle,
          })
        : store.ensureDefaultSection(boardId, "Screens", {
            pageId: body.pageId,
            pageTitle: body.pageTitle,
          });
    const sectionId = section.id;
    const isExisting = Boolean(body.id && store.getScreen(body.id));
    const pendingId = body.id?.trim() || `pending_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const displayTitle = body.title?.trim() || body.route || "New screen";
    const vpWidth = body.capture.viewport?.width ?? 1440;
    const vpHeight = body.capture.viewport?.height ?? 900;

    return withActivity(
      {
        id: pendingId,
        screenId: pendingId,
        boardId,
        pageId: section.pageId,
        sectionId,
        title: displayTitle,
        kind: isExisting ? "updating" : "creating",
        label: isExisting ? `Updating ${displayTitle}…` : `Capturing ${displayTitle}…`,
        width: vpWidth,
        height: vpHeight,
      },
      async () => {
        const captured = await capture.capture(body.capture);
        const hash = store.putAsset(captured.buffer, "png");
        const parsedTargetUrl = new URL(captured.finalUrl);

        return store.upsertScreen({
          id: body.id,
          boardId,
          sectionId,
          title:
            body.title?.trim()
              ? body.title
              : captured.pageTitle || parsedTargetUrl.pathname,
          url: captured.finalUrl,
          route: body.route ?? `${parsedTargetUrl.pathname}${parsedTargetUrl.search}`,
          stateLabel: body.stateLabel ?? null,
          persona: body.persona ?? null,
          theme: body.theme ?? body.capture.colorScheme ?? null,
          commit: body.commit ?? null,
          note: body.note ?? null,
          beat: body.beat ?? null,
          proposal: body.proposal ?? null,
          position: body.position ?? null,
          image: {
            hash,
            naturalWidth: captured.naturalWidth,
            naturalHeight: captured.naturalHeight,
            width: captured.width,
            height: captured.height,
            contentType: "image/png",
          },
          captureSpec: body.capture,
        });
      },
    );
  };

  const runRecaptureScreen = async (screenId: string): Promise<Screen> => {
    const existing = store.getScreen(screenId);
    if (!existing) throw new Error(`Screen "${screenId}" not found.`);
    if (!existing.captureSpec) {
      throw new Error(`Screen "${screenId}" has no saved captureSpec to refresh.`);
    }
    const sec = store.getBoardSnapshot(existing.boardId)?.sections.find((s) => s.id === existing.sectionId);
    return withActivity(
      {
        id: existing.id,
        screenId: existing.id,
        boardId: existing.boardId,
        pageId: sec?.pageId ?? null,
        sectionId: existing.sectionId,
        title: existing.title,
        kind: "updating",
        label: `Refreshing ${existing.title}…`,
        width: existing.image.width,
        height: existing.image.height,
      },
      async () => {
        const captured = await capture.capture(existing.captureSpec!);
        const hash = store.putAsset(captured.buffer, "png");
        return store.upsertScreen({
          id: existing.id,
          boardId: existing.boardId,
          sectionId: existing.sectionId,
          title: existing.title,
          url: captured.finalUrl,
          route: existing.route,
          stateLabel: existing.stateLabel,
          persona: existing.persona,
          theme: existing.theme,
          commit: existing.commit,
          note: existing.note,
          position: existing.position,
          image: {
            hash,
            naturalWidth: captured.naturalWidth,
            naturalHeight: captured.naturalHeight,
            width: captured.width,
            height: captured.height,
            contentType: "image/png",
          },
          captureSpec: existing.captureSpec,
        });
      },
    );
  };

  const renderScreenPng = async (
    screenId: string,
    opts?: {
      readonly annotated?: boolean;
      readonly annotationId?: string;
      readonly crop?: boolean;
      readonly includeResolved?: boolean;
    },
  ): Promise<Buffer | null> => {
    const screen = store.getScreen(screenId);
    if (!screen || !screen.image.hash) return null;
    const asset = store.readAsset(screen.image.hash);
    if (!asset) return null;
    if (opts?.annotated === false) return asset.buffer;

    const allAnns = store.listAnnotations(screen.boardId, { screenId });
    const filteredAnns = opts?.annotationId
      ? allAnns.filter((a) => a.id === opts.annotationId)
      : opts?.includeResolved
        ? allAnns
        : allAnns.filter((a) => a.status === "open");

    return renderAnnotatedPng({
      capture,
      cacheDir: join(store.dataDir, "rendered"),
      imageBuffer: asset.buffer,
      screen,
      annotations: filteredAnns,
      cropAnnotationId: opts?.crop && opts?.annotationId ? opts.annotationId : null,
    });
  };

  // Shared in-process backend powering the embedded `/mcp` Streamable HTTP endpoint.
  const mcpBackend: LiveboardMcpBackend = {
    async listBoards() {
      return { seq: store.currentSeq(), boards: store.listBoards() };
    },
    async createBoard(input) {
      const board = store.createBoard(input);
      return { seq: store.currentSeq(), board };
    },
    async renameBoard(boardId, name) {
      const board = store.updateBoard(boardId, { name });
      return { seq: store.currentSeq(), board };
    },
    async archiveBoard(boardId) {
      const board = store.archiveBoard(boardId);
      return { seq: store.currentSeq(), board };
    },
    async restoreBoard(boardId) {
      const board = store.restoreBoard(boardId);
      return { seq: store.currentSeq(), board };
    },
    async getBoardSnapshot(boardId) {
      return store.getBoardSnapshot(boardId);
    },
    async getViewerFocus() {
      return viewerFocus;
    },
    async createPage(boardId, input) {
      const page = store.createPage({ boardId, ...input });
      pulseActivity({
        screenId: "",
        boardId,
        pageId: page.id,
        kind: "creating",
        label:
          page.kind === "storyboard"
            ? `Created storyboard · ${page.title}`
            : `Created page · ${page.title}`,
      });
      return { seq: store.currentSeq(), page };
    },
    async renamePage(pageId, title) {
      const page = store.updatePage(pageId, { title });
      return { seq: store.currentSeq(), page };
    },
    async deletePage(pageId) {
      const page = store.deletePage(pageId);
      pulseActivity({
        screenId: "",
        boardId: page.boardId,
        pageId: page.id,
        kind: "deleting",
        label: `Removed ${page.title}`,
      });
      return { seq: store.currentSeq(), page };
    },
    async arrangePages(boardId, order) {
      const board = store.arrangePages(boardId, order);
      return { seq: store.currentSeq(), board };
    },
    async captureScreen(boardId, input) {
      const screen = await runCaptureScreen(boardId, input);
      return { seq: store.currentSeq(), screen };
    },
    async recaptureScreen(screenId) {
      const screen = await runRecaptureScreen(screenId);
      return { seq: store.currentSeq(), screen };
    },
    async deleteScreen(screenId) {
      const screen = store.deleteScreen(screenId);
      const sec = store.getBoardSnapshot(screen.boardId)?.sections.find((s) => s.id === screen.sectionId);
      pulseActivity({
        screenId: "",
        boardId: screen.boardId,
        pageId: sec?.pageId ?? null,
        kind: "deleting",
        label: `Removed ${screen.title}`,
      });
      return { seq: store.currentSeq(), screen };
    },
    async restoreScreen(screenId) {
      const screen = store.restoreScreen(screenId);
      const sec = store.getBoardSnapshot(screen.boardId)?.sections.find((s) => s.id === screen.sectionId);
      pulseActivity({
        screenId: screen.id,
        boardId: screen.boardId,
        pageId: sec?.pageId ?? null,
        kind: "updating",
        label: `Restored ${screen.title}`,
      });
      return { seq: store.currentSeq(), screen };
    },
    async uploadScreen(boardId, input) {
      const dims = readPngDimensions(input.imageBuffer);
      const scale = input.scale && input.scale > 0 ? input.scale : 1;
      const naturalWidth = dims?.width ?? 1440;
      const naturalHeight = dims?.height ?? 900;
      const sectionId =
        input.sectionId?.trim()
          ? input.sectionId.trim()
          : input.sectionTitle?.trim()
            ? store.findOrCreateSectionByTitle(boardId, input.sectionTitle, {
                pageId: input.pageId,
                pageTitle: input.pageTitle,
              }).id
            : store.ensureDefaultSection(boardId, "Screens", {
                pageId: input.pageId,
                pageTitle: input.pageTitle,
              }).id;
      const hash = store.putAsset(input.imageBuffer, "png");
      const screen = store.upsertScreen({
        id: input.id,
        boardId,
        sectionId,
        title: input.title,
        url: input.url ?? null,
        route: input.route ?? null,
        stateLabel: input.stateLabel ?? null,
        persona: input.persona ?? null,
        theme: input.theme ?? null,
        note: input.note ?? null,
        beat: input.beat ?? null,
        proposal: input.proposal ?? null,
        image: {
          hash,
          naturalWidth,
          naturalHeight,
          width: Math.round(naturalWidth / scale),
          height: Math.round(naturalHeight / scale),
          contentType: "image/png",
        },
        captureSpec: null,
      });
      return { seq: store.currentSeq(), screen };
    },
    async addSystemBeat(boardId, input) {
      const sectionId =
        input.sectionId?.trim()
          ? input.sectionId.trim()
          : input.sectionTitle?.trim()
            ? store.findOrCreateSectionByTitle(boardId, input.sectionTitle, {
                pageId: input.pageId,
                pageTitle: input.pageTitle,
              }).id
            : store.ensureDefaultSection(boardId, "Flow", {
                pageId: input.pageId,
                pageTitle: input.pageTitle,
              }).id;
      const screen = store.upsertScreen({
        id: input.id,
        boardId,
        sectionId,
        title: input.title,
        note: input.description ?? null,
        beat: {
          kind: "system",
          transitionLabel: input.transitionLabel ?? null,
          branchLabel: input.branchLabel ?? null,
        },
        proposal: input.proposal ?? null,
        image: {
          hash: "",
          naturalWidth: 560,
          naturalHeight: 340,
          width: 560,
          height: 340,
          contentType: "image/png",
        },
        captureSpec: null,
      });
      return { seq: store.currentSeq(), screen };
    },
    async writeHtmlScreen(boardId, input) {
      const section = input.sectionId?.trim()
        ? store.getBoardSnapshot(boardId)?.sections.find((s) => s.id === input.sectionId?.trim()) ??
          store.ensureDefaultSection(boardId, "Mockups", {
            pageId: input.pageId,
            pageTitle: input.pageTitle,
          })
        : input.sectionTitle?.trim()
          ? store.findOrCreateSectionByTitle(boardId, input.sectionTitle, {
              pageId: input.pageId,
              pageTitle: input.pageTitle,
            })
          : store.ensureDefaultSection(boardId, "Mockups", {
              pageId: input.pageId,
              pageTitle: input.pageTitle,
            });
      const sectionId = section.id;
      const width = Math.max(200, Math.min(3840, Math.round(input.width ?? 1280)));
      const height = Math.max(160, Math.min(3840, Math.round(input.height ?? 800)));
      const htmlHash = store.putHtmlAsset(input.html);
      const isExisting = Boolean(input.id && store.getScreen(input.id));
      const pendingId =
        input.id?.trim() || `pending_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const displayTitle = input.title.trim() || "HTML Mockup";
      const screen = await withActivity(
        {
          id: pendingId,
          screenId: pendingId,
          boardId,
          pageId: section.pageId,
          sectionId,
          title: displayTitle,
          kind: isExisting ? "updating" : "creating",
          label: isExisting ? `Updating ${displayTitle}…` : `Rendering ${displayTitle}…`,
          width,
          height,
        },
        async () => {
          const rendered = await capture.captureHtml({
            html: input.html,
            width,
            height,
            colorScheme: input.theme ?? "light",
          });
          const pngHash = store.putAsset(rendered.buffer, "png");
          return store.upsertScreen({
            id: input.id,
            boardId,
            sectionId,
            title: input.title.trim() || rendered.pageTitle || "HTML Mockup",
            stateLabel: input.stateLabel ?? null,
            persona: input.persona ?? null,
            theme: input.theme ?? null,
            note: input.note ?? null,
            beat: input.beat ?? null,
            proposal: input.proposal ?? null,
            image: {
              hash: pngHash,
              naturalWidth: rendered.naturalWidth,
              naturalHeight: rendered.naturalHeight,
              width: rendered.width,
              height: rendered.height,
              contentType: "image/png",
            },
            html: {
              hash: htmlHash,
              width: rendered.width,
              height: rendered.height,
              interactive: input.interactive !== false,
            },
            captureSpec: null,
          });
        },
      );
      return { seq: store.currentSeq(), screen };
    },
    async addScreenState(screenId, input) {
      const base = store.getScreen(screenId);
      if (!base) throw new Error(`Screen "${screenId}" not found.`);
      const sec = store.getBoardSnapshot(base.boardId)?.sections.find((s) => s.id === base.sectionId);
      let image = null;
      let htmlMeta = null;
      let captureSpec = null;

      if (input.html && input.html.trim() !== "") {
        const width = Math.max(200, Math.min(3840, Math.round(input.width ?? base.image.width)));
        const height = Math.max(160, Math.min(3840, Math.round(input.height ?? base.image.height)));
        const htmlHash = store.putHtmlAsset(input.html);
        const rendered = await withActivity(
          {
            id: base.id,
            screenId: base.id,
            boardId: base.boardId,
            pageId: sec?.pageId ?? null,
            sectionId: base.sectionId,
            title: base.title,
            kind: "updating",
            label:
              input.kind === "proposed"
                ? `Building proposed change · ${input.label}…`
                : `Rendering state · ${input.label}…`,
            width,
            height,
          },
          () =>
            capture.captureHtml({
              html: input.html!,
              width,
              height,
              colorScheme: input.theme ?? base.theme ?? "light",
            }),
        );
        const pngHash = store.putAsset(rendered.buffer, "png");
        image = {
          hash: pngHash,
          naturalWidth: rendered.naturalWidth,
          naturalHeight: rendered.naturalHeight,
          width: rendered.width,
          height: rendered.height,
          contentType: "image/png" as const,
        };
        htmlMeta = {
          hash: htmlHash,
          width: rendered.width,
          height: rendered.height,
          interactive: input.interactive !== false,
        };
      } else if (input.capture) {
        const rendered = await withActivity(
          {
            id: base.id,
            screenId: base.id,
            boardId: base.boardId,
            pageId: sec?.pageId ?? null,
            sectionId: base.sectionId,
            title: base.title,
            kind: "updating",
            label:
              input.kind === "proposed"
                ? `Capturing proposed change · ${input.label}…`
                : `Capturing state · ${input.label}…`,
            width: base.image.width,
            height: base.image.height,
          },
          () => capture.capture(input.capture!),
        );
        const pngHash = store.putAsset(rendered.buffer, "png");
        image = {
          hash: pngHash,
          naturalWidth: rendered.naturalWidth,
          naturalHeight: rendered.naturalHeight,
          width: rendered.width,
          height: rendered.height,
          contentType: "image/png" as const,
        };
        captureSpec = input.capture;
      } else if (input.imageBuffer && input.imageBuffer.length > 0) {
        const dims = readPngDimensions(input.imageBuffer);
        const scale = input.scale && input.scale > 0 ? input.scale : 2;
        const naturalWidth = dims?.width ?? base.image.naturalWidth;
        const naturalHeight = dims?.height ?? base.image.naturalHeight;
        const pngHash = store.putAsset(input.imageBuffer, "png");
        image = {
          hash: pngHash,
          naturalWidth,
          naturalHeight,
          width: Math.round(naturalWidth / scale),
          height: Math.round(naturalHeight / scale),
          contentType: "image/png" as const,
        };
      } else if (!input.targetScreenId) {
        throw new Error("Provide 'html', 'capture'/'url', 'imageBuffer', or 'targetScreenId' for a screen state.");
      }

      const screen = store.upsertScreenState(screenId, {
        id: input.id,
        kind: input.kind,
        label: input.label,
        description: input.description ?? null,
        recommended: input.recommended,
        image,
        html: htmlMeta,
        targetScreenId: input.targetScreenId ?? null,
        captureSpec,
      });
      return { seq: store.currentSeq(), screen };
    },
    async replyAnnotation(annotationId, input) {
      const annotation = store.replyAnnotation(annotationId, input);
      pulseActivity({
        screenId: annotation.screenId,
        boardId: annotation.boardId,
        kind: "thinking",
        label: `Replied to comment #${annotation.number}`,
      });
      return { seq: store.currentSeq(), annotation };
    },
    async updateAnnotation(annotationId, patch) {
      const annotation = store.updateAnnotation(annotationId, patch);
      if (patch.status) {
        pulseActivity({
          screenId: annotation.screenId,
          boardId: annotation.boardId,
          kind: "thinking",
          label:
            patch.status === "resolved"
              ? `Resolved comment #${annotation.number}`
              : `Reopened comment #${annotation.number}`,
        });
      }
      return { seq: store.currentSeq(), annotation };
    },
    getScreenPng: renderScreenPng,
  };

  const mcpHttp = createLiveboardMcpHttpHandler(mcpBackend);

  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(": ping\n\n");
      } catch {
        sseClients.delete(res);
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeat.unref();

  const unsubscribeStore = store.subscribe((event) => {
    const frame = formatSseFrame(event);
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  });

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? "GET";
    const parsedUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const pathname = parsedUrl.pathname;

    // Embedded Streamable HTTP MCP endpoint (dual-era 2026-07-28 + 2025-11-25, localhost Host/Origin guarded).
    if (pathname === "/mcp") {
      await mcpHttp.handle(req, res);
      return;
    }

    // Local dev CORS support for Vite dev server
    if (req.headers.origin) {
      res.setHeader("access-control-allow-origin", req.headers.origin);
      res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
      res.setHeader("access-control-allow-headers", "content-type");
    }
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    // Health
    if (method === "GET" && pathname === "/api/liveboard/health") {
      sendJson(res, 200, {
        ok: true,
        version: LIVEBOARD_VERSION,
        seq: store.currentSeq(),
        serverSession,
        dataDir: store.dataDir,
      });
      return;
    }

    // Ephemeral viewer focus (lets agents know what Page/Screen/Bubble the human is looking at)
    if (pathname === "/api/liveboard/focus") {
      if (method === "GET") {
        sendJson(res, 200, { viewerFocus });
        return;
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.boardId !== "string" || body.boardId.trim() === "") {
          throw new HttpError(400, "Field 'boardId' is required.");
        }
        const saved = setViewerFocus({
          boardId: body.boardId,
          pageId: typeof body.pageId === "string" ? body.pageId : null,
          screenId: typeof body.screenId === "string" ? body.screenId : null,
          annotationId: typeof body.annotationId === "string" ? body.annotationId : null,
          mode: body.mode === "focus" ? "focus" : "canvas",
        });
        sendJson(res, 200, { viewerFocus: saved });
        return;
      }
    }

    // Ephemeral live screen activity (automatic working indicators during capture/refresh)
    if (method === "GET" && pathname === "/api/liveboard/activity") {
      sendJson(res, 200, { activeScreens: [...activeScreens.values()] });
      return;
    }

    // Local agent MCP connection status & one-click auto-install (for "Connect your agent" modal)
    if (method === "GET" && pathname === "/api/liveboard/mcp/status") {
      const status = inspectLiveboardAgentConnections({
        serverUrl,
        mcpUrl: `${serverUrl}/mcp`,
        dataDir: store.dataDir,
        homeDir: options.mcpHomeDir,
      });
      sendJson(res, 200, status);
      return;
    }

    if (method === "POST" && pathname === "/api/liveboard/mcp/install") {
      const body = await readJsonBody(req);
      const agentId = typeof body.agentId === "string" ? body.agentId.trim().toLowerCase() : "";
      if (!ALL_INSTALLABLE_AGENTS.includes(agentId as SupportedAgent)) {
        throw new HttpError(400, `Unsupported or non-auto-installable agent "${agentId}".`);
      }
      const transport = body.transport === "http" ? "http" : "stdio";
      const results = installLiveboardMcp({
        agents: [agentId as SupportedAgent],
        transport,
        httpUrl: `${serverUrl}/mcp`,
        dataDir: store.dataDir,
        homeDir: options.mcpHomeDir,
      });
      const status = inspectLiveboardAgentConnections({
        serverUrl,
        mcpUrl: `${serverUrl}/mcp`,
        dataDir: store.dataDir,
        homeDir: options.mcpHomeDir,
      });
      sendJson(res, 200, { results, status });
      return;
    }

    // Cursor-resumable SSE stream (matches Plannotator Inbox + Swift EventStream.swift)
    if (method === "GET" && pathname === "/api/liveboard/events") {
      const cursorParam =
        parsedUrl.searchParams.get("cursor") ?? (req.headers["last-event-id"] as string | undefined);
      const afterSeq = cursorParam ? Math.max(0, Number.parseInt(cursorParam, 10) || 0) : 0;

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      res.write(`event: ready\ndata: ${JSON.stringify({ seq: store.currentSeq(), serverSession })}\n\n`);
      res.write(`event: activity\ndata: ${JSON.stringify({ activeScreens: [...activeScreens.values()] })}\n\n`);

      if (cursorParam !== null && cursorParam !== undefined) {
        for (const entry of store.eventsSince(afterSeq)) {
          res.write(formatSseFrame(entry));
        }
      }

      sseClients.add(res);
      req.on("close", () => {
        sseClients.delete(res);
      });
      return;
    }

    // Immutable hashed HTML prototype serving (sandboxed iframe source)
    const htmlAssetMatch = /^\/api\/liveboard\/assets\/([a-f0-9]{64})\.html$/u.exec(pathname);
    if (method === "GET" && htmlAssetMatch) {
      const html = store.readHtmlAsset(htmlAssetMatch[1]!);
      if (html === null) {
        sendError(res, 404, "HTML asset not found.");
        return;
      }
      const buf = Buffer.from(html, "utf8");
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "content-length": buf.length,
        "cache-control": "public, max-age=31536000, immutable",
      });
      res.end(buf);
      return;
    }

    // Immutable hashed asset serving
    const assetMatch = /^\/api\/liveboard\/assets\/([a-f0-9]{64})(?:\.(?:png|webp|jpg))?$/u.exec(
      pathname,
    );
    if (method === "GET" && assetMatch) {
      const found = store.readAsset(assetMatch[1]!);
      if (!found) {
        sendError(res, 404, "Asset not found.");
        return;
      }
      res.writeHead(200, {
        "content-type": found.contentType,
        "content-length": found.buffer.length,
        "cache-control": "public, max-age=31536000, immutable",
      });
      res.end(found.buffer);
      return;
    }

    // Boards collection
    if (pathname === "/api/liveboard/boards") {
      if (method === "GET") {
        sendJson(res, 200, {
          seq: store.currentSeq(),
          boards: store.listBoards(),
          archivedBoards: store.listBoards({ archivedOnly: true }),
        });
        return;
      }
      if (method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.name !== "string" || body.name.trim() === "") {
          throw new HttpError(400, "Field 'name' is required.");
        }
        const board = store.createBoard({
          id: typeof body.id === "string" ? body.id : undefined,
          name: body.name,
          description: typeof body.description === "string" ? body.description : null,
          projectPath: typeof body.projectPath === "string" ? body.projectPath : null,
          threadIds: Array.isArray(body.threadIds)
            ? body.threadIds.filter((t): t is string => typeof t === "string")
            : undefined,
        });
        sendJson(res, 201, { seq: store.currentSeq(), board });
        return;
      }
    }

    // Single board
    const boardMatch = /^\/api\/liveboard\/boards\/([^/]+)$/u.exec(pathname);
    if (boardMatch) {
      const boardId = decodeURIComponent(boardMatch[1]!);
      if (method === "GET") {
        const snapshot = store.getBoardSnapshot(boardId);
        if (!snapshot) {
          sendError(res, 404, `Board "${boardId}" not found.`);
          return;
        }
        sendJson(res, 200, snapshot);
        return;
      }
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const board = store.updateBoard(boardId, {
          name: typeof body.name === "string" ? body.name : undefined,
          description:
            typeof body.description === "string" || body.description === null
              ? body.description
              : undefined,
          projectPath:
            typeof body.projectPath === "string" || body.projectPath === null
              ? body.projectPath
              : undefined,
          threadIds: Array.isArray(body.threadIds)
            ? body.threadIds.filter((t): t is string => typeof t === "string")
            : undefined,
          pageOrder: Array.isArray(body.pageOrder)
            ? body.pageOrder.filter((p): p is string => typeof p === "string")
            : undefined,
          sectionOrder: Array.isArray(body.sectionOrder)
            ? body.sectionOrder.filter((s): s is string => typeof s === "string")
            : undefined,
        });
        sendJson(res, 200, { seq: store.currentSeq(), board });
        return;
      }
      if (method === "DELETE") {
        const board = store.archiveBoard(boardId);
        sendJson(res, 200, { seq: store.currentSeq(), board });
        return;
      }
    }

    const restoreBoardMatch = /^\/api\/liveboard\/boards\/([^/]+)\/restore$/u.exec(pathname);
    if (restoreBoardMatch && method === "POST") {
      const boardId = decodeURIComponent(restoreBoardMatch[1]!);
      const board = store.restoreBoard(boardId);
      sendJson(res, 200, { seq: store.currentSeq(), board });
      return;
    }

    // Pages & Storyboards (Paper-style separate canvases, storyboards, and optional dividers)
    const createPageMatch = /^\/api\/liveboard\/boards\/([^/]+)\/pages$/u.exec(pathname);
    if (createPageMatch && method === "POST") {
      const boardId = decodeURIComponent(createPageMatch[1]!);
      const body = await readJsonBody(req);
      const kind: PageKind =
        body.kind === "divider"
          ? "divider"
          : body.kind === "storyboard"
            ? "storyboard"
            : "page";
      if (kind !== "divider" && (typeof body.title !== "string" || body.title.trim() === "")) {
        throw new HttpError(400, "Field 'title' is required.");
      }
      const page = store.createPage({
        id: typeof body.id === "string" ? body.id : undefined,
        boardId,
        kind,
        title: typeof body.title === "string" ? body.title : "",
        description: typeof body.description === "string" ? body.description : null,
        requestPrompt: typeof body.requestPrompt === "string" ? body.requestPrompt : null,
        requestStatus:
          body.requestStatus === "pending" || body.requestStatus === "ready"
            ? body.requestStatus
            : undefined,
      });
      sendJson(res, 201, { seq: store.currentSeq(), page });
      return;
    }

    const orderPagesMatch = /^\/api\/liveboard\/boards\/([^/]+)\/pages\/order$/u.exec(pathname);
    if (orderPagesMatch && method === "PUT") {
      const boardId = decodeURIComponent(orderPagesMatch[1]!);
      const body = await readJsonBody(req);
      if (!Array.isArray(body.order) || !body.order.every((id) => typeof id === "string")) {
        throw new HttpError(400, "Field 'order' (array of page IDs) is required.");
      }
      const board = store.arrangePages(boardId, body.order as string[]);
      sendJson(res, 200, { seq: store.currentSeq(), board });
      return;
    }

    const singlePageMatch = /^\/api\/liveboard\/pages\/([^/]+)$/u.exec(pathname);
    if (singlePageMatch) {
      const pageId = decodeURIComponent(singlePageMatch[1]!);
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const page = store.updatePage(pageId, {
          title: typeof body.title === "string" ? body.title : undefined,
          description:
            typeof body.description === "string" || body.description === null
              ? body.description
              : undefined,
          sectionOrder: Array.isArray(body.sectionOrder)
            ? body.sectionOrder.filter((s): s is string => typeof s === "string")
            : undefined,
        });
        sendJson(res, 200, { seq: store.currentSeq(), page });
        return;
      }
      if (method === "DELETE") {
        const page = store.deletePage(pageId);
        sendJson(res, 200, { seq: store.currentSeq(), page });
        return;
      }
    }

    // Sections
    const sectionMatch = /^\/api\/liveboard\/boards\/([^/]+)\/sections$/u.exec(pathname);
    if (sectionMatch && method === "POST") {
      const boardId = decodeURIComponent(sectionMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.title !== "string" || body.title.trim() === "") {
        throw new HttpError(400, "Field 'title' is required.");
      }
      const section = store.createSection({
        id: typeof body.id === "string" ? body.id : undefined,
        boardId,
        pageId: typeof body.pageId === "string" ? body.pageId : undefined,
        pageTitle: typeof body.pageTitle === "string" ? body.pageTitle : undefined,
        title: body.title,
        description: typeof body.description === "string" ? body.description : null,
        columns: typeof body.columns === "number" ? body.columns : null,
      });
      sendJson(res, 201, { seq: store.currentSeq(), section });
      return;
    }

    // Capture screen via headless Playwright (delegates to shared runCaptureScreen with live activity)
    const captureMatch = /^\/api\/liveboard\/boards\/([^/]+)\/screens\/capture$/u.exec(pathname);
    if (captureMatch && method === "POST") {
      const boardId = decodeURIComponent(captureMatch[1]!);
      const body = await readJsonBody(req);
      const spec = (body.capture ?? body) as Partial<CaptureSpec>;
      if (typeof spec.url !== "string" || !/^https?:\/\//u.test(spec.url)) {
        throw new HttpError(400, "A valid http(s) 'url' is required for capture.");
      }
      const screen = await runCaptureScreen(boardId, {
        id: typeof body.id === "string" ? body.id : undefined,
        pageId: typeof body.pageId === "string" ? body.pageId : undefined,
        pageTitle: typeof body.pageTitle === "string" ? body.pageTitle : undefined,
        sectionId: typeof body.sectionId === "string" ? body.sectionId : undefined,
        sectionTitle: typeof body.sectionTitle === "string" ? body.sectionTitle : undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        route: typeof body.route === "string" ? body.route : undefined,
        stateLabel: typeof body.stateLabel === "string" ? body.stateLabel : null,
        persona: typeof body.persona === "string" ? body.persona : null,
        theme:
          body.theme === "light" || body.theme === "dark" ? (body.theme as ThemeMode) : null,
        commit: typeof body.commit === "string" ? body.commit : null,
        note: typeof body.note === "string" ? body.note : null,
        beat: parseBeatMeta(body.beat),
        proposal: parseProposal(body.proposal),
        position: isPoint(body.position) ? body.position : null,
        capture: spec as CaptureSpec,
      });
      sendJson(res, 201, { seq: store.currentSeq(), screen });
      return;
    }

    // Add a behind-the-scenes / automated system beat card to a Storyboard (no screenshot needed)
    const systemBeatMatch = /^\/api\/liveboard\/boards\/([^/]+)\/screens\/system-beat$/u.exec(pathname);
    if (systemBeatMatch && method === "POST") {
      const boardId = decodeURIComponent(systemBeatMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.title !== "string" || body.title.trim() === "") {
        throw new HttpError(400, "Field 'title' is required.");
      }
      const resBeat = await mcpBackend.addSystemBeat(boardId, {
        id: typeof body.id === "string" ? body.id : undefined,
        pageId: typeof body.pageId === "string" ? body.pageId : undefined,
        pageTitle: typeof body.pageTitle === "string" ? body.pageTitle : undefined,
        sectionId: typeof body.sectionId === "string" ? body.sectionId : undefined,
        sectionTitle: typeof body.sectionTitle === "string" ? body.sectionTitle : undefined,
        title: body.title.trim(),
        description: typeof body.description === "string" ? body.description : null,
        transitionLabel: typeof body.transitionLabel === "string" ? body.transitionLabel : null,
        branchLabel: typeof body.branchLabel === "string" ? body.branchLabel : null,
        proposal: parseProposal(body.proposal),
      });
      sendJson(res, 201, resBeat);
      return;
    }

    // Create or update an HTML mockup / interactive prototype (saves HTML + renders 2x PNG snapshot)
    const htmlScreenMatch = /^\/api\/liveboard\/boards\/([^/]+)\/screens\/html$/u.exec(pathname);
    if (htmlScreenMatch && method === "POST") {
      const boardId = decodeURIComponent(htmlScreenMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.html !== "string" || body.html.trim() === "") {
        throw new HttpError(400, "Field 'html' is required.");
      }
      const resHtml = await mcpBackend.writeHtmlScreen(boardId, {
        id: typeof body.id === "string" ? body.id : undefined,
        pageId: typeof body.pageId === "string" ? body.pageId : undefined,
        pageTitle: typeof body.pageTitle === "string" ? body.pageTitle : undefined,
        sectionId: typeof body.sectionId === "string" ? body.sectionId : undefined,
        sectionTitle: typeof body.sectionTitle === "string" ? body.sectionTitle : undefined,
        title: typeof body.title === "string" ? body.title : "HTML Mockup",
        html: body.html,
        width: typeof body.width === "number" ? body.width : undefined,
        height: typeof body.height === "number" ? body.height : undefined,
        interactive: body.interactive !== false,
        stateLabel: typeof body.stateLabel === "string" ? body.stateLabel : undefined,
        persona: typeof body.persona === "string" ? body.persona : undefined,
        theme: body.theme === "light" || body.theme === "dark" ? (body.theme as ThemeMode) : undefined,
        note: typeof body.note === "string" ? body.note : undefined,
        beat: parseBeatMeta(body.beat),
        proposal: parseProposal(body.proposal),
      });
      sendJson(res, 201, resHtml);
      return;
    }

    // Attach or delete a named next-state action button on any screen (PNG or HTML)
    const screenStatesMatch = /^\/api\/liveboard\/screens\/([^/]+)\/states$/u.exec(pathname);
    if (screenStatesMatch && method === "POST") {
      const screenId = decodeURIComponent(screenStatesMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.label !== "string" || body.label.trim() === "") {
        throw new HttpError(400, "Field 'label' is required for a screen state.");
      }
      const imageBuffer =
        typeof body.imageBase64 === "string" && body.imageBase64.trim()
          ? Buffer.from(body.imageBase64.replace(/^data:image\/[a-z]+;base64,/iu, ""), "base64")
          : undefined;
      const captureSpec =
        body.capture && typeof body.capture === "object"
          ? (body.capture as CaptureSpec)
          : typeof body.url === "string" && /^https?:\/\//u.test(body.url)
            ? ({
                url: body.url,
                viewport:
                  typeof body.width === "number" && typeof body.height === "number"
                    ? { width: body.width, height: body.height }
                    : undefined,
                colorScheme:
                  body.theme === "light" || body.theme === "dark"
                    ? (body.theme as ThemeMode)
                    : undefined,
                steps: Array.isArray(body.steps) ? (body.steps as CaptureSpec["steps"]) : undefined,
              } satisfies CaptureSpec)
            : undefined;
      const resState = await mcpBackend.addScreenState(screenId, {
        id: typeof body.id === "string" ? body.id : undefined,
        kind: body.kind === "proposed" ? ("proposed" as ScreenStateKind) : "state",
        label: body.label.trim(),
        description: typeof body.description === "string" ? body.description : null,
        recommended: body.recommended === true ? true : body.recommended === false ? false : undefined,
        html: typeof body.html === "string" ? body.html : undefined,
        width: typeof body.width === "number" ? body.width : undefined,
        height: typeof body.height === "number" ? body.height : undefined,
        interactive: body.interactive !== false,
        theme: body.theme === "light" || body.theme === "dark" ? (body.theme as ThemeMode) : undefined,
        capture: captureSpec,
        imageBuffer,
        scale: typeof body.scale === "number" ? body.scale : undefined,
        targetScreenId: typeof body.targetScreenId === "string" ? body.targetScreenId : undefined,
      });
      sendJson(res, 201, resState);
      return;
    }

    const deleteScreenStateMatch = /^\/api\/liveboard\/screens\/([^/]+)\/states\/([^/]+)$/u.exec(pathname);
    if (deleteScreenStateMatch && method === "DELETE") {
      const screenId = decodeURIComponent(deleteScreenStateMatch[1]!);
      const stateId = decodeURIComponent(deleteScreenStateMatch[2]!);
      const screen = store.deleteScreenState(screenId, stateId);
      sendJson(res, 200, { seq: store.currentSeq(), screen });
      return;
    }

    // In-place recapture using a screen's saved captureSpec (preserves ID, layout, and annotations)
    const recaptureMatch = /^\/api\/liveboard\/screens\/([^/]+)\/recapture$/u.exec(pathname);
    if (recaptureMatch && method === "POST") {
      const screenId = decodeURIComponent(recaptureMatch[1]!);
      const screen = await runRecaptureScreen(screenId);
      sendJson(res, 200, { seq: store.currentSeq(), screen });
      return;
    }

    // Upload raw image (for Swift/macOS, iOS, Android, or external Playwright scripts)
    const uploadMatch = /^\/api\/liveboard\/boards\/([^/]+)\/screens\/upload$/u.exec(pathname);
    if (uploadMatch && method === "POST") {
      const boardId = decodeURIComponent(uploadMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.imageBase64 !== "string" || body.imageBase64.trim() === "") {
        throw new HttpError(400, "Field 'imageBase64' is required.");
      }
      const cleanB64 = body.imageBase64.replace(/^data:image\/[a-z]+;base64,/iu, "");
      const buffer = Buffer.from(cleanB64, "base64");
      if (buffer.length === 0) {
        throw new HttpError(400, "Empty image payload.");
      }

      const pageId = typeof body.pageId === "string" && body.pageId.trim() !== "" ? body.pageId.trim() : undefined;
      const pageTitle = typeof body.pageTitle === "string" && body.pageTitle.trim() !== "" ? body.pageTitle.trim() : undefined;
      const sectionId =
        typeof body.sectionId === "string" && body.sectionId.trim() !== ""
          ? body.sectionId.trim()
          : typeof body.sectionTitle === "string" && body.sectionTitle.trim() !== ""
            ? store.findOrCreateSectionByTitle(boardId, body.sectionTitle, { pageId, pageTitle }).id
            : store.ensureDefaultSection(boardId, "Screens", { pageId, pageTitle }).id;

      const dims = readPngDimensions(buffer);
      const scale = typeof body.scale === "number" && body.scale > 0 ? body.scale : 1;
      const naturalWidth =
        dims?.width ?? (typeof body.naturalWidth === "number" ? body.naturalWidth : 1440);
      const naturalHeight =
        dims?.height ?? (typeof body.naturalHeight === "number" ? body.naturalHeight : 900);
      const width =
        typeof body.width === "number" && body.width > 0
          ? body.width
          : Math.round(naturalWidth / scale);
      const height =
        typeof body.height === "number" && body.height > 0
          ? body.height
          : Math.round(naturalHeight / scale);

      const hash = store.putAsset(buffer, "png");
      const screen = store.upsertScreen({
        id: typeof body.id === "string" ? body.id : undefined,
        boardId,
        sectionId,
        title: typeof body.title === "string" ? body.title : "Uploaded screen",
        url: typeof body.url === "string" ? body.url : null,
        route: typeof body.route === "string" ? body.route : null,
        stateLabel: typeof body.stateLabel === "string" ? body.stateLabel : null,
        persona: typeof body.persona === "string" ? body.persona : null,
        theme:
          body.theme === "light" || body.theme === "dark" ? (body.theme as ThemeMode) : null,
        commit: typeof body.commit === "string" ? body.commit : null,
        note: typeof body.note === "string" ? body.note : null,
        beat: parseBeatMeta(body.beat),
        proposal: parseProposal(body.proposal),
        position: isPoint(body.position) ? body.position : null,
        image: {
          hash,
          naturalWidth,
          naturalHeight,
          width,
          height,
          contentType: "image/png",
        },
        captureSpec: null,
      });

      sendJson(res, 201, { seq: store.currentSeq(), screen });
      return;
    }

    // Persist the human's preferred option/path for a screen (aligned with Plannotator Inbox decisions)
    const decisionMatch = /^\/api\/liveboard\/screens\/([^/]+)\/decision$/u.exec(pathname);
    if (decisionMatch && method === "POST") {
      const screenId = decodeURIComponent(decisionMatch[1]!);
      const body = await readJsonBody(req);
      const pickedStateId =
        typeof body.pickedStateId === "string" && body.pickedStateId.trim() !== ""
          ? body.pickedStateId.trim()
          : null;
      const screen = store.setScreenDecision(screenId, pickedStateId);
      sendJson(res, 200, { seq: store.currentSeq(), screen });
      return;
    }

    // Restore soft-deleted screen
    const restoreScreenMatch = /^\/api\/liveboard\/screens\/([^/]+)\/restore$/u.exec(pathname);
    if (restoreScreenMatch && method === "POST") {
      const screenId = decodeURIComponent(restoreScreenMatch[1]!);
      const screen = store.restoreScreen(screenId);
      const sec = store.getBoardSnapshot(screen.boardId)?.sections.find((s) => s.id === screen.sectionId);
      pulseActivity({
        screenId: screen.id,
        boardId: screen.boardId,
        pageId: sec?.pageId ?? null,
        kind: "updating",
        label: `Restored ${screen.title}`,
      });
      sendJson(res, 200, { seq: store.currentSeq(), screen });
      return;
    }

    // Delete screen
    const screenMatch = /^\/api\/liveboard\/screens\/([^/]+)$/u.exec(pathname);
    if (screenMatch && method === "DELETE") {
      const screenId = decodeURIComponent(screenMatch[1]!);
      const screen = store.deleteScreen(screenId);
      const sec = store.getBoardSnapshot(screen.boardId)?.sections.find((s) => s.id === screen.sectionId);
      pulseActivity({
        screenId: "",
        boardId: screen.boardId,
        pageId: sec?.pageId ?? null,
        kind: "deleting",
        label: `Removed ${screen.title}`,
      });
      sendJson(res, 200, { seq: store.currentSeq(), screen });
      return;
    }

    // List board annotations (agent-ready payload with screen metadata + composited PNG URLs)
    const boardAnnsMatch = /^\/api\/liveboard\/boards\/([^/]+)\/annotations$/u.exec(pathname);
    if (boardAnnsMatch && method === "GET") {
      const boardId = decodeURIComponent(boardAnnsMatch[1]!);
      const snapshot = store.getBoardSnapshot(boardId);
      if (!snapshot) {
        sendError(res, 404, `Board "${boardId}" not found.`);
        return;
      }
      const statusParam = parsedUrl.searchParams.get("status");
      const statusFilter =
        statusParam === "open" || statusParam === "resolved" ? statusParam : undefined;
      const screenIdFilter = parsedUrl.searchParams.get("screenId") ?? undefined;
      const screensById = new Map(snapshot.screens.map((s) => [s.id, s]));
      const items = store
        .listAnnotations(boardId, { screenId: screenIdFilter, status: statusFilter })
        .map((ann) => {
          const sc = screensById.get(ann.screenId);
          return {
            ...ann,
            screen: sc
              ? {
                  id: sc.id,
                  title: sc.title,
                  url: sc.url,
                  route: sc.route,
                  stateLabel: sc.stateLabel,
                  persona: sc.persona,
                  theme: sc.theme,
                  commit: sc.commit,
                  width: sc.image.width,
                  height: sc.image.height,
                }
              : null,
            annotatedImageUrl: `/api/liveboard/screens/${encodeURIComponent(ann.screenId)}/annotated.png`,
            cropImageUrl: `/api/liveboard/screens/${encodeURIComponent(ann.screenId)}/annotated.png?annotationId=${encodeURIComponent(ann.id)}&crop=1`,
          };
        });
      sendJson(res, 200, { seq: store.currentSeq(), boardId, annotations: items });
      return;
    }

    // Create screen annotation (message bubble + optional vector markup)
    const createAnnMatch =
      /^\/api\/liveboard\/boards\/([^/]+)\/screens\/([^/]+)\/annotations$/u.exec(pathname);
    if (createAnnMatch && method === "POST") {
      const boardId = decodeURIComponent(createAnnMatch[1]!);
      const screenId = decodeURIComponent(createAnnMatch[2]!);
      const body = await readJsonBody(req);
      if (!isPoint(body.anchor)) {
        throw new HttpError(400, "Field 'anchor' ({ x, y } in 0..1) is required.");
      }
      const markup = Array.isArray(body.markup) ? (body.markup as MarkupElement[]) : [];
      const text = typeof body.body === "string" ? body.body.trim() : "";
      if (!text && markup.length === 0) {
        throw new HttpError(400, "Provide comment text ('body') or at least one markup element.");
      }
      const annotation = store.createAnnotation({
        id: typeof body.id === "string" ? body.id : undefined,
        boardId,
        screenId,
        anchor: body.anchor,
        author: typeof body.author === "string" ? body.author : undefined,
        body: text,
        markup,
      });
      sendJson(res, 201, { seq: store.currentSeq(), annotation });
      return;
    }

    // Reply to annotation thread
    const replyAnnMatch = /^\/api\/liveboard\/annotations\/([^/]+)\/replies$/u.exec(pathname);
    if (replyAnnMatch && method === "POST") {
      const annotationId = decodeURIComponent(replyAnnMatch[1]!);
      const body = await readJsonBody(req);
      if (typeof body.body !== "string" || body.body.trim() === "") {
        throw new HttpError(400, "Field 'body' is required.");
      }
      const annotation = store.replyAnnotation(annotationId, {
        author: typeof body.author === "string" ? body.author : undefined,
        body: body.body,
      });
      sendJson(res, 201, { seq: store.currentSeq(), annotation });
      return;
    }

    // Update or delete annotation
    const annMatch = /^\/api\/liveboard\/annotations\/([^/]+)$/u.exec(pathname);
    if (annMatch) {
      const annotationId = decodeURIComponent(annMatch[1]!);
      if (method === "PATCH") {
        const body = await readJsonBody(req);
        const status =
          body.status === "open" || body.status === "resolved" ? body.status : undefined;
        const text = typeof body.body === "string" ? body.body : undefined;
        const annotation = store.updateAnnotation(annotationId, { status, body: text });
        sendJson(res, 200, { seq: store.currentSeq(), annotation });
        return;
      }
      if (method === "DELETE") {
        const annotation = store.deleteAnnotation(annotationId);
        sendJson(res, 200, { seq: store.currentSeq(), annotation });
        return;
      }
    }

    // Composited PNG with drawings + numbered Plannotator bubbles baked onto the screenshot
    const annotatedPngMatch = /^\/api\/liveboard\/screens\/([^/]+)\/annotated\.png$/u.exec(
      pathname,
    );
    if (annotatedPngMatch && method === "GET") {
      const screenId = decodeURIComponent(annotatedPngMatch[1]!);
      const raw = parsedUrl.searchParams.get("raw") === "1";
      const includeResolved = parsedUrl.searchParams.get("includeResolved") === "1";
      const annIdParam = parsedUrl.searchParams.get("annotationId") ?? undefined;
      const crop = parsedUrl.searchParams.get("crop") === "1";

      const png = await renderScreenPng(screenId, {
        annotated: !raw,
        annotationId: annIdParam,
        crop,
        includeResolved,
      });
      if (!png) {
        sendError(res, 404, `Screen "${screenId}" not found.`);
        return;
      }

      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": png.length,
        "cache-control": "no-cache",
      });
      res.end(png);
      return;
    }

    // Static web bundle (standalone Liveboard UI)
    if (method === "GET" && !pathname.startsWith("/api/")) {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/u, "");
      const candidate = resolve(webDistDir, rel);
      const safeFile =
        candidate.startsWith(webDistDir) && existsSync(candidate) && !candidate.endsWith("/")
          ? candidate
          : join(webDistDir, "index.html");

      if (existsSync(safeFile)) {
        const content = readFileSync(safeFile);
        const ext = extname(safeFile).toLowerCase();
        res.writeHead(200, {
          "content-type": MIME_BY_EXT[ext] ?? "application/octet-stream",
          "content-length": content.length,
          "cache-control":
            ext === ".html" ? "no-cache, must-revalidate" : "public, max-age=31536000, immutable",
        });
        res.end(content);
        return;
      }

      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("Liveboard API is running. Run `pnpm build:web` to build the standalone UI.");
      return;
    }

    sendError(res, 404, `Not found: ${method} ${pathname}`);
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      if (res.headersSent) return;
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const status = /not found/iu.test(message) ? 404 : /already exists/iu.test(message) ? 409 : 500;
      sendError(res, status, message);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(requestedPort, host, () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;
  const url = `http://${host}:${actualPort}`;
  serverUrl = url;
  const registryPath = join(store.dataDir, "liveboard.json");

  const registry: LiveboardRegistry = {
    v: LIVEBOARD_SCHEMA_VERSION,
    pid: process.pid,
    port: actualPort,
    url,
    version: LIVEBOARD_VERSION,
    serverSession,
    startedAt: new Date().toISOString(),
    dataDir: store.dataDir,
  };
  writeFileSync(registryPath, `${JSON.stringify(registry, null, 2)}\n`, "utf8");

  return {
    server,
    store,
    capture,
    registry,
    registryPath,
    url,
    mcpUrl: `${url}/mcp`,
    port: actualPort,
    async close() {
      clearInterval(heartbeat);
      for (const t of activityTimers) clearTimeout(t);
      activityTimers.clear();
      unsubscribeStore();
      await mcpHttp.close();
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      await capture.close();
      await new Promise<void>((done) => server.close(() => done()));
      try {
        // Only remove registry if it still points to this server session.
        if (existsSync(registryPath)) {
          const current = JSON.parse(readFileSync(registryPath, "utf8")) as Partial<LiveboardRegistry>;
          if (current.serverSession === serverSession) rmSync(registryPath, { force: true });
        }
      } catch {
        // ignore cleanup race
      }
    },
  };
}

function isPoint(value: unknown): value is Point {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof (value as Point).x === "number" &&
    typeof (value as Point).y === "number"
  );
}

function parseBeatMeta(value: unknown): StoryboardBeatMeta | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const kind = raw.kind === "system" ? "system" : "user";
  const transitionLabel =
    typeof raw.transitionLabel === "string" && raw.transitionLabel.trim()
      ? raw.transitionLabel.trim()
      : null;
  const branchLabel =
    typeof raw.branchLabel === "string" && raw.branchLabel.trim()
      ? raw.branchLabel.trim()
      : null;
  return { kind, transitionLabel, branchLabel };
}

function parseProposal(value: unknown): ScreenProposal | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind !== "change" && raw.kind !== "addition" && raw.kind !== "removal") {
    return null;
  }
  const summary =
    typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim() : null;
  return { kind: raw.kind, summary };
}
