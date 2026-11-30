// Liveboard MCP server — thin adapter over Liveboard's service/HTTP layer.
// Built on the official TypeScript MCP SDK v2 (`@modelcontextprotocol/server` + `@modelcontextprotocol/node`).
// Supports BOTH modern `2026-07-28` and legacy `2025-11-25` clients over Streamable HTTP (`/mcp`)
// and local stdio (`liveboard mcp`) from one shared factory — zero duplicated business logic.

import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import {
  isDividerPage,
  isStoryboardPage,
  orderedSectionsForPage,
  resolveBoardPages,
  type Board,
  type BoardSnapshot,
  type BoardSummary,
  type CaptureSpec,
  type Page,
  type PageKind,
  type Screen,
  type ScreenAnnotation,
  type ScreenProposal,
  type ScreenStateKind,
  type StoryboardBeatMeta,
  type ThemeMode,
  type ViewerFocus,
} from "@liveboard/core";
import { LIVEBOARD_GUIDE_TOPICS, LIVEBOARD_GUIDES } from "./guides.ts";

export const LIVEBOARD_MCP_VERSION = "0.1.0";

/** Exported tool name constants — single source of truth across server, CLI, and tests. */
export const LIVEBOARD_MCP_TOOLS = {
  GET_GUIDE: "liveboard_get_guide",
  GET_BOARD: "liveboard_get_board",
  GET_USER_FOCUS: "liveboard_get_user_focus",
  MANAGE_PAGES: "liveboard_manage_pages",
  CAPTURE_SCREEN: "liveboard_capture_screen",
  UPLOAD_SCREEN: "liveboard_upload_screen",
  WRITE_HTML: "liveboard_write_html",
  ADD_SCREEN_STATE: "liveboard_add_screen_state",
  LIST_ANNOTATIONS: "liveboard_list_annotations",
  GET_ANNOTATION: "liveboard_get_annotation",
  RESPOND_ANNOTATION: "liveboard_respond_annotation",
  GET_SCREEN_IMAGE: "liveboard_get_screen_image",
} as const;

export interface LiveboardMcpBackend {
  listBoards(): Promise<{ readonly seq: number; readonly boards: readonly BoardSummary[] }>;
  createBoard(input: {
    readonly name: string;
    readonly description?: string | null;
    readonly projectPath?: string | null;
  }): Promise<{ readonly seq: number; readonly board: Board }>;
  renameBoard(boardId: string, name: string): Promise<{ readonly seq: number; readonly board: Board }>;
  archiveBoard(boardId: string): Promise<{ readonly seq: number; readonly board: Board }>;
  restoreBoard(boardId: string): Promise<{ readonly seq: number; readonly board: Board }>;
  getBoardSnapshot(boardId: string): Promise<BoardSnapshot | null>;
  getViewerFocus(): Promise<ViewerFocus | null>;
  createPage(
    boardId: string,
    input: {
      readonly title: string;
      readonly description?: string | null;
      readonly kind?: PageKind;
      readonly requestPrompt?: string | null;
      readonly requestStatus?: "pending" | "ready" | null;
    },
  ): Promise<{ readonly seq: number; readonly page: Page }>;
  renamePage(
    pageId: string,
    title: string,
  ): Promise<{ readonly seq: number; readonly page: Page }>;
  deletePage(pageId: string): Promise<{ readonly seq: number; readonly page: Page }>;
  arrangePages(
    boardId: string,
    order: readonly string[],
  ): Promise<{ readonly seq: number; readonly board: Board }>;
  captureScreen(
    boardId: string,
    input: {
      readonly id?: string;
      readonly pageId?: string;
      readonly pageTitle?: string;
      readonly sectionId?: string;
      readonly sectionTitle?: string;
      readonly title?: string;
      readonly route?: string;
      readonly stateLabel?: string;
      readonly persona?: string;
      readonly theme?: ThemeMode;
      readonly commit?: string;
      readonly note?: string;
      readonly beat?: StoryboardBeatMeta | null;
      readonly proposal?: ScreenProposal | null;
      readonly capture: CaptureSpec;
    },
  ): Promise<{ readonly seq: number; readonly screen: Screen }>;
  recaptureScreen(screenId: string): Promise<{ readonly seq: number; readonly screen: Screen }>;
  deleteScreen(screenId: string): Promise<{ readonly seq: number; readonly screen: Screen }>;
  restoreScreen(screenId: string): Promise<{ readonly seq: number; readonly screen: Screen }>;
  uploadScreen(
    boardId: string,
    input: {
      readonly id?: string;
      readonly pageId?: string;
      readonly pageTitle?: string;
      readonly sectionId?: string;
      readonly sectionTitle?: string;
      readonly title: string;
      readonly url?: string;
      readonly route?: string;
      readonly stateLabel?: string;
      readonly persona?: string;
      readonly theme?: ThemeMode;
      readonly note?: string;
      readonly beat?: StoryboardBeatMeta | null;
      readonly proposal?: ScreenProposal | null;
      readonly scale?: number;
      readonly imageBuffer: Buffer;
    },
  ): Promise<{ readonly seq: number; readonly screen: Screen }>;
  addSystemBeat(
    boardId: string,
    input: {
      readonly id?: string;
      readonly pageId?: string;
      readonly pageTitle?: string;
      readonly sectionId?: string;
      readonly sectionTitle?: string;
      readonly title: string;
      readonly description?: string | null;
      readonly transitionLabel?: string | null;
      readonly branchLabel?: string | null;
      readonly proposal?: ScreenProposal | null;
    },
  ): Promise<{ readonly seq: number; readonly screen: Screen }>;
  writeHtmlScreen(
    boardId: string,
    input: {
      readonly id?: string;
      readonly pageId?: string;
      readonly pageTitle?: string;
      readonly sectionId?: string;
      readonly sectionTitle?: string;
      readonly title: string;
      readonly html: string;
      readonly width?: number;
      readonly height?: number;
      readonly interactive?: boolean;
      readonly stateLabel?: string;
      readonly persona?: string;
      readonly theme?: ThemeMode;
      readonly note?: string;
      readonly beat?: StoryboardBeatMeta | null;
      readonly proposal?: ScreenProposal | null;
    },
  ): Promise<{ readonly seq: number; readonly screen: Screen }>;
  addScreenState(
    screenId: string,
    input: {
      readonly id?: string;
      readonly kind?: ScreenStateKind;
      readonly label: string;
      readonly description?: string | null;
      readonly recommended?: boolean;
      readonly html?: string;
      readonly width?: number;
      readonly height?: number;
      readonly interactive?: boolean;
      readonly theme?: ThemeMode;
      readonly capture?: CaptureSpec;
      readonly imageBuffer?: Buffer;
      readonly scale?: number;
      readonly targetScreenId?: string;
    },
  ): Promise<{ readonly seq: number; readonly screen: Screen }>;
  replyAnnotation(
    annotationId: string,
    input: { readonly author?: string; readonly body: string },
  ): Promise<{ readonly seq: number; readonly annotation: ScreenAnnotation }>;
  updateAnnotation(
    annotationId: string,
    patch: { readonly status?: "open" | "resolved" },
  ): Promise<{ readonly seq: number; readonly annotation: ScreenAnnotation }>;
  getScreenPng(
    screenId: string,
    opts?: {
      readonly annotated?: boolean;
      readonly annotationId?: string;
      readonly crop?: boolean;
      readonly includeResolved?: boolean;
    },
  ): Promise<Buffer | null>;
}

const MCP_INSTRUCTIONS = [
  "Liveboard is a local Figma/Paper-style multi-board infinite canvas for viewing real running app screens, interactive HTML mockups/prototypes (Pages), and step-by-step product workflows (Storyboards).",
  "Hierarchy: Boards (separate projects/workstreams) -> Pages & Storyboards -> Sections -> Screens (auto-versioned v1->v2->v3, with interactive States, Proposed Options + human Decision, and visual Annotations).",
  "The Liveboard MCP server lets you inspect what the user is viewing, manage boards/pages/storyboards/screens, capture live URLs via headless Playwright, place self-contained HTML prototypes, attach clickable next-state or proposed-option variants, add dashed behind-the-scenes workflow beats, and resolve human visual comment bubbles.",
  "",
  "You MUST load the guide before other Liveboard tools: liveboard_get_guide({ topic: \"overview\" }). Do this once per session; call again if a long thread may have dropped guide text. Call topic \"storyboard\" before building any storyboard, and \"annotations\" before reviewing human comments.",
  "",
  "- Start with liveboard_get_board (omit boardId to inspect all boards and the active/newest board — also check pendingStoryboards for workflows requested from the UI) and liveboard_get_user_focus to see what the human is looking at.",
  "- Liveboard supports multiple boards: create separate boards for distinct apps or workstreams with liveboard_manage_pages({ action: 'create_board', title }), and manage them with rename_board / archive_board / restore_board.",
  "- You cannot switch the user's active Board or Page. Every mutation streams live to their open browser over SSE without disrupting their view.",
  "- Reuse the same sectionTitle when capturing related screens or consecutive storyboard beats so they stay grouped with connecting arrows.",
  "- Keep canvas labels short (1–4 words) so the screens speak for themselves: use crisp nouns for sectionTitle and title (e.g. 'Mobile', 'Checkout', 'Settings'), never sentences, status notes, or parenthetical commentary — put context in note or description instead.",
  "- Use liveboard_write_html for HTML mockups and interactive prototypes (renders a 2x snapshot on Canvas and live sandboxed HTML in Focus mode).",
  "- Use liveboard_add_screen_state to attach clickable next-state action buttons (kind: 'state', e.g. 'Click Share', 'Card declined') OR before-vs-after proposed change diffs (kind: 'proposed') onto any PNG or HTML screen. When proposing multiple options/paths, ALWAYS mark one with recommended: true (Liveboard automatically puts the recommended or latest proposal in front, and records the human's pick in screen.decision.pickedStateId). Mark brand-new or retired screens/beats with proposalKind: 'addition' or 'removal'.",
  "- Be proactive keeping the canvas current: as soon as you act on comments or feedback, immediately update the screen in place (pass screenId or recaptureScreenId — Liveboard auto-versions v1->v2->v3, stores prior snapshots in history, and clears superseded proposals) and delete obsolete screens with liveboard_manage_pages({ action: 'delete_screen', screenId }) so the human always sees the latest state.",
  "- For Storyboards: capture real app UI (or HTML prototypes) for human steps (with terse 2–5 word transitionLabel values on arrows after beat 1) and use liveboard_manage_pages({ action: \"add_system_beat\" }) for automated backend steps.",
  "- For human feedback: call liveboard_list_annotations, then liveboard_get_annotation to see the full thread and cropped annotated PNG, fix the code, update/recapture the screen in place, and reply/resolve via liveboard_respond_annotation (pass your agent name as author so your icon appears).",
  "- Visually verify important captures and HTML mockups with liveboard_get_screen_image when layout or styling matters.",
  "- Never show raw internal IDs (brd_*, pag_*, sec_*, scr_*, ann_*) to the user — refer to Boards, Pages, Storyboards, sections, and screens by their human titles.",
].join("\n");

function toolError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

function jsonResult(data: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

async function resolveBoardId(
  backend: LiveboardMcpBackend,
  explicitBoardId?: string,
): Promise<string | null> {
  if (explicitBoardId?.trim()) return explicitBoardId.trim();
  const focus = await backend.getViewerFocus();
  if (focus?.boardId) return focus.boardId;
  const { boards } = await backend.listBoards();
  return boards[0]?.id ?? null;
}

const CaptureStepSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("go"), url: z.string().url() }),
  z.object({
    kind: z.literal("click"),
    locator: z.object({
      kind: z.enum(["role", "label", "text", "testid", "css"]),
      role: z.string().optional(),
      name: z.string().optional(),
      value: z.string().optional(),
      nth: z.number().int().min(0).optional(),
    }),
  }),
  z.object({
    kind: z.literal("hover"),
    locator: z.object({
      kind: z.enum(["role", "label", "text", "testid", "css"]),
      role: z.string().optional(),
      name: z.string().optional(),
      value: z.string().optional(),
      nth: z.number().int().min(0).optional(),
    }),
  }),
  z.object({
    kind: z.literal("fill"),
    locator: z.object({
      kind: z.enum(["role", "label", "text", "testid", "css"]),
      role: z.string().optional(),
      name: z.string().optional(),
      value: z.string().optional(),
      nth: z.number().int().min(0).optional(),
    }),
    text: z.string(),
  }),
  z.object({ kind: z.literal("press"), keys: z.string().min(1) }),
  z.object({
    kind: z.literal("wait"),
    locator: z.object({
      kind: z.enum(["role", "label", "text", "testid", "css"]),
      role: z.string().optional(),
      name: z.string().optional(),
      value: z.string().optional(),
      nth: z.number().int().min(0).optional(),
    }),
  }),
]);

/** Build a fresh McpServer instance bound to `backend` (called per HTTP request or stdio connection). */
export function createLiveboardMcpServer(backend: LiveboardMcpBackend): McpServer {
  const server = new McpServer(
    { name: "liveboard", version: LIVEBOARD_MCP_VERSION },
    {
      instructions: MCP_INSTRUCTIONS,
      cacheHints: {
        "tools/list": { ttlMs: 60_000, cacheScope: "public" },
      },
    },
  );

  // 0. liveboard_get_guide (exact Paper pattern: serve focused craft playbooks on demand)
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.GET_GUIDE,
    {
      title: "Get Liveboard craft guide",
      description:
        "Read a detailed Liveboard guide on a specific topic. Call with topic 'overview' before using other Liveboard tools for best results. Other topics: 'storyboard' (user beats, behind-the-scenes system cards, arrows, branches), 'annotations' (cropped comment bubbles, in-place recapture, resolving).",
      inputSchema: z.object({
        topic: z
          .enum(LIVEBOARD_GUIDE_TOPICS)
          .default("overview")
          .describe("Guide topic to read ('overview', 'storyboard', or 'annotations')."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ topic }) => {
      const text = LIVEBOARD_GUIDES[topic];
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { topic, guide: text },
      };
    },
  );

  // 1. liveboard_get_board
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.GET_BOARD,
    {
      title: "Get board overview",
      description:
        "Inspect a Liveboard (pages with active marker, dividers, sections, screens with dimensions and open comment counts, and current seq). Omit boardId to inspect the board the user is viewing (or list all boards if none exist).",
      inputSchema: z.object({
        boardId: z
          .string()
          .optional()
          .describe("Board ID to inspect. Omit to use the currently viewed or newest board."),
        pageId: z
          .string()
          .optional()
          .describe("Optional page ID to narrow the returned sections and screens."),
        listAll: z
          .boolean()
          .optional()
          .describe("Set true to return a compact list of all boards instead of one board's screens."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ boardId, pageId, listAll }) => {
      try {
        const [{ seq, boards }, focus] = await Promise.all([
          backend.listBoards(),
          backend.getViewerFocus(),
        ]);
        if (listAll || boards.length === 0) {
          return jsonResult({
            seq,
            boards,
            viewerFocus: focus,
          });
        }
        const targetId = await resolveBoardId(backend, boardId);
        if (!targetId) {
          return jsonResult({ seq, boards: [], viewerFocus: focus });
        }
        const snapshot = await backend.getBoardSnapshot(targetId);
        if (!snapshot) {
          return toolError(
            `Board "${targetId}" was not found. Call ${LIVEBOARD_MCP_TOOLS.GET_BOARD} with listAll: true to see valid board IDs.`,
          );
        }
        const allPages = resolveBoardPages(snapshot);
        const openAnnsByScreen = new Map<string, number>();
        for (const a of snapshot.annotations) {
          if (a.deletedAt === null && a.status === "open") {
            openAnnsByScreen.set(a.screenId, (openAnnsByScreen.get(a.screenId) ?? 0) + 1);
          }
        }
        const activeScreens = snapshot.screens.filter((s) => s.deletedAt === null);
        const screensBySection = new Map<string, Screen[]>();
        for (const sc of activeScreens) {
          const list = screensBySection.get(sc.sectionId) ?? [];
          list.push(sc);
          screensBySection.set(sc.sectionId, list);
        }

        const pagesSummary = allPages.map((p) => {
          if (isDividerPage(p)) {
            return { id: p.id, kind: "divider" as const, title: p.title };
          }
          const secs = orderedSectionsForPage(snapshot, p.id);
          let screenCount = 0;
          let openAnnotations = 0;
          for (const sec of secs) {
            const scs = screensBySection.get(sec.id) ?? [];
            screenCount += scs.length;
            for (const sc of scs) openAnnotations += openAnnsByScreen.get(sc.id) ?? 0;
          }
          return {
            id: p.id,
            kind: isStoryboardPage(p) ? ("storyboard" as const) : ("page" as const),
            title: p.title,
            description: p.description,
            requestPrompt: p.requestPrompt ?? null,
            requestStatus: p.requestStatus ?? null,
            isActive: focus?.boardId === snapshot.board.id && focus.pageId === p.id,
            screenCount,
            openAnnotations,
          };
        });

        const pendingStoryboards = pagesSummary.filter(
          (p) => p.kind === "storyboard" && p.requestStatus === "pending",
        );

        const sections = orderedSectionsForPage(snapshot, pageId ?? null).map((sec) => {
          const ordered = sec.screenOrder
            .map((id) => activeScreens.find((s) => s.id === id))
            .filter((s): s is Screen => Boolean(s));
          return {
            id: sec.id,
            pageId: sec.pageId,
            title: sec.title,
            columns: sec.columns,
            screens: ordered.map((sc) => ({
              id: sc.id,
              title: sc.title,
              route: sc.route,
              url: sc.url,
              stateLabel: sc.stateLabel,
              persona: sc.persona,
              theme: sc.theme,
              width: sc.image.width,
              height: sc.image.height,
              isHtml: Boolean(sc.html),
              version: sc.version ?? 1,
              historyCount: sc.history?.length ?? 0,
              beat: sc.beat ?? null,
              proposal: sc.proposal ?? null,
              decision: sc.decision
                ? {
                    status: sc.decision.status,
                    pickedStateId: sc.decision.pickedStateId,
                    pickedStateLabel:
                      sc.decision.pickedStateId === "current"
                        ? sc.stateLabel || "Current"
                        : (sc.states ?? []).find((st) => st.id === sc.decision!.pickedStateId)
                            ?.label ?? null,
                    recommendedStateId: sc.decision.recommendedStateId,
                    recommendedStateLabel:
                      (sc.states ?? []).find((st) => st.id === sc.decision!.recommendedStateId)
                        ?.label ?? null,
                  }
                : null,
              states: (sc.states ?? []).map((st) => ({
                id: st.id,
                kind: st.kind ?? "state",
                label: st.label,
                recommended: Boolean(st.recommended),
                isHtml: Boolean(st.html),
                targetScreenId: st.targetScreenId ?? null,
              })),
              hasCaptureSpec: sc.captureSpec !== null,
              openAnnotations: openAnnsByScreen.get(sc.id) ?? 0,
            })),
          };
        });

        return jsonResult({
          board: {
            id: snapshot.board.id,
            name: snapshot.board.name,
            description: snapshot.board.description,
          },
          seq: snapshot.seq,
          boardsCount: boards.length,
          viewerFocus: focus?.boardId === snapshot.board.id ? focus : null,
          pendingStoryboards,
          pages: pagesSummary,
          sections,
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 2. liveboard_get_user_focus
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.GET_USER_FOCUS,
    {
      title: "Get user focus",
      description:
        "See what the human is currently viewing in Liveboard: active board, active page, selected or focused screen, mode (canvas or focus), and open comment bubble.",
      inputSchema: z.object({}).strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async () => {
      const focus = await backend.getViewerFocus();
      if (!focus) {
        return jsonResult({
          viewerConnected: false,
          focus: null,
          note: "No browser tab has reported focus yet. Use liveboard_get_board to inspect boards.",
        });
      }
      const snapshot = await backend.getBoardSnapshot(focus.boardId);
      const page = snapshot?.pages.find((p) => p.id === focus.pageId) ?? null;
      const screen = snapshot?.screens.find((s) => s.id === focus.screenId) ?? null;
      return jsonResult({
        viewerConnected: true,
        seq: snapshot?.seq ?? 0,
        board: snapshot ? { id: snapshot.board.id, name: snapshot.board.name } : { id: focus.boardId },
        focus: {
          ...focus,
          pageTitle: page?.title ?? null,
          screenTitle: screen?.title ?? null,
          screenRoute: screen?.route ?? null,
        },
      });
    },
  );

  // 3. liveboard_manage_pages
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.MANAGE_PAGES,
    {
      title: "Manage pages & storyboards",
      description:
        "Create a board if needed; create, rename, reorder, or delete Pages, Storyboards, and dividers; or add a dashed 'Behind the scenes' system beat card to a Storyboard without changing which page the user is viewing.",
      inputSchema: z.object({
        action: z
          .enum([
            "create_board",
            "rename_board",
            "archive_board",
            "restore_board",
            "create_page",
            "create_storyboard",
            "create_divider",
            "add_system_beat",
            "rename_page",
            "reorder_pages",
            "delete_page",
            "delete_screen",
            "restore_screen",
          ])
          .describe("Page, storyboard, screen, or board action to perform."),
        boardId: z
          .string()
          .optional()
          .describe("Board ID (defaults to active/newest board; unused for create_board)."),
        pageId: z
          .string()
          .optional()
          .describe("Page or Storyboard ID (for rename_page, delete_page, or add_system_beat)."),
        screenId: z
          .string()
          .optional()
          .describe("Screen ID (for delete_screen or restore_screen). Deleted screens remain recoverable in the page's collapsible Deleted panel."),
        pageTitle: z
          .string()
          .optional()
          .describe("Target Storyboard title for add_system_beat when pageId is omitted."),
        sectionTitle: z
          .string()
          .optional()
          .describe("Section/branch title for add_system_beat (default 'Flow')."),
        title: z
          .string()
          .optional()
          .describe("Title for board, page, storyboard, system beat, or optional divider label."),
        description: z
          .string()
          .optional()
          .describe("Short description (or detail line shown inside a behind-the-scenes system beat card)."),
        transitionLabel: z
          .string()
          .optional()
          .describe("For add_system_beat: short action label on the arrow leading into this beat (e.g. 'Clicks Send')."),
        branchLabel: z
          .string()
          .optional()
          .describe("Optional short branch tag for add_system_beat."),
        proposalKind: z
          .enum(["change", "addition", "removal"])
          .optional()
          .describe("For add_system_beat: mark this beat as a proposed change, addition, or removal."),
        proposalSummary: z
          .string()
          .optional()
          .describe("Optional short summary of the proposed diff."),
        order: z
          .array(z.string())
          .optional()
          .describe("Complete ordered list of all active page, storyboard, and divider IDs for reorder_pages."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: false,
      },
    },
    async ({
      action,
      boardId,
      pageId,
      screenId,
      pageTitle,
      sectionTitle,
      title,
      description,
      transitionLabel,
      branchLabel,
      proposalKind,
      proposalSummary,
      order,
    }) => {
      try {
        if (action === "create_board") {
          if (!title?.trim()) return toolError("Field 'title' is required for create_board.");
          const res = await backend.createBoard({ name: title.trim(), description: description ?? null });
          return jsonResult({ board: { id: res.board.id, name: res.board.name }, seq: res.seq });
        }
        if (action === "rename_board") {
          if (!boardId || !title?.trim()) return toolError("Fields 'boardId' and 'title' are required for rename_board.");
          const res = await backend.renameBoard(boardId, title.trim());
          return jsonResult({ board: { id: res.board.id, name: res.board.name }, seq: res.seq });
        }
        if (action === "archive_board") {
          if (!boardId) return toolError("Field 'boardId' is required for archive_board.");
          const res = await backend.archiveBoard(boardId);
          return jsonResult({ archivedBoardId: res.board.id, name: res.board.name, seq: res.seq, recoverable: true });
        }
        if (action === "restore_board") {
          if (!boardId) return toolError("Field 'boardId' is required for restore_board.");
          const res = await backend.restoreBoard(boardId);
          return jsonResult({ restoredBoardId: res.board.id, name: res.board.name, seq: res.seq });
        }
        if (action === "rename_page") {
          if (!pageId || !title?.trim()) return toolError("Fields 'pageId' and 'title' are required.");
          const res = await backend.renamePage(pageId, title.trim());
          return jsonResult({ seq: res.seq, page: res.page });
        }
        if (action === "delete_page") {
          if (!pageId) return toolError("Field 'pageId' is required.");
          const res = await backend.deletePage(pageId);
          return jsonResult({ seq: res.seq, deletedPageId: res.page.id });
        }
        if (action === "delete_screen") {
          if (!screenId) return toolError("Field 'screenId' is required for delete_screen.");
          const res = await backend.deleteScreen(screenId);
          return jsonResult({
            seq: res.seq,
            deletedScreenId: res.screen.id,
            title: res.screen.title,
            recoverable: true,
          });
        }
        if (action === "restore_screen") {
          if (!screenId) return toolError("Field 'screenId' is required for restore_screen.");
          const res = await backend.restoreScreen(screenId);
          return jsonResult({
            seq: res.seq,
            restoredScreenId: res.screen.id,
            title: res.screen.title,
          });
        }

        const targetBoardId = await resolveBoardId(backend, boardId);
        if (!targetBoardId) {
          return toolError("No board exists yet. Call liveboard_manage_pages with action: 'create_board' first.");
        }

        if (action === "create_page" || action === "create_storyboard" || action === "create_divider") {
          const kind: PageKind =
            action === "create_divider"
              ? "divider"
              : action === "create_storyboard"
                ? "storyboard"
                : "page";
          const res = await backend.createPage(targetBoardId, {
            kind,
            title:
              title?.trim() ??
              (kind === "divider"
                ? ""
                : kind === "storyboard"
                  ? "Untitled storyboard"
                  : "Untitled page"),
            description: description ?? null,
          });
          return jsonResult({ board: { id: targetBoardId }, seq: res.seq, page: res.page });
        }

        if (action === "add_system_beat") {
          if (!title?.trim()) return toolError("Field 'title' is required for add_system_beat.");
          const res = await backend.addSystemBeat(targetBoardId, {
            pageId,
            pageTitle,
            sectionTitle,
            title: title.trim(),
            description: description ?? null,
            transitionLabel: transitionLabel ?? null,
            branchLabel: branchLabel ?? null,
            proposal: proposalKind ? { kind: proposalKind, summary: proposalSummary ?? null } : undefined,
          });
          return jsonResult({
            board: { id: targetBoardId },
            seq: res.seq,
            screen: {
              id: res.screen.id,
              title: res.screen.title,
              beat: res.screen.beat,
            },
          });
        }

        if (action === "reorder_pages") {
          if (!order || order.length === 0) {
            return toolError("Field 'order' with all active page/divider IDs is required.");
          }
          const res = await backend.arrangePages(targetBoardId, order);
          return jsonResult({
            board: { id: res.board.id, name: res.board.name },
            seq: res.seq,
            pageOrder: res.board.pageOrder,
          });
        }

        return toolError(`Unsupported action: ${String(action)}`);
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 4. liveboard_capture_screen
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.CAPTURE_SCREEN,
    {
      title: "Capture or refresh screen",
      description:
        "Capture a live http(s) URL via headless Playwright onto a board Page/Section (automatically pulsing the screen's live 'updating' indicator while running), OR pass recaptureScreenId to re-run an existing screen's saved recipe in place without losing its comment bubbles.",
      inputSchema: z.object({
        recaptureScreenId: z
          .string()
          .optional()
          .describe("Existing screen ID to refresh in place using its saved capture recipe."),
        boardId: z.string().optional().describe("Board ID (defaults to active/newest board)."),
        screenId: z.string().optional().describe("Optional stable screen ID to upsert/replace."),
        url: z.string().url().optional().describe("Target http(s) URL to capture (required unless recaptureScreenId is set)."),
        pageId: z.string().optional().describe("Target Page ID."),
        pageTitle: z.string().optional().describe("Target Page title (reused or created if absent)."),
        sectionId: z.string().optional().describe("Target Section ID."),
        sectionTitle: z.string().optional().describe("Target Section title."),
        title: z.string().optional().describe("Screen title shown above the artboard."),
        stateLabel: z.string().optional().describe("Short state pill (e.g. 'Signed in', 'Dark', 'Share open')."),
        persona: z.string().optional().describe("Persona label (e.g. 'Owner', 'Guest')."),
        theme: z.enum(["light", "dark"]).optional().describe("Emulated color scheme."),
        width: z.number().int().min(200).max(3840).optional().describe("Viewport width in CSS pixels (default 1440)."),
        height: z.number().int().min(200).max(3840).optional().describe("Viewport height in CSS pixels (default 900)."),
        fullPage: z.boolean().optional().describe("Capture full scrollable height instead of viewport."),
        steps: z.array(CaptureStepSchema).optional().describe("Optional Playwright interaction steps before screenshot."),
        transitionLabel: z
          .string()
          .optional()
          .describe("On Storyboards: short verb label shown on the arrow leading into this beat (e.g. 'Clicks Invite')."),
        branchLabel: z
          .string()
          .optional()
          .describe("On Storyboards: optional short branch label (e.g. 'Card declined')."),
        proposalKind: z
          .enum(["change", "addition", "removal"])
          .optional()
          .describe("Optional proposal diff badge ('change', 'addition', or 'removal') for Pages or Storyboards."),
        proposalSummary: z
          .string()
          .optional()
          .describe("Short plain-English summary of what is proposed."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        if (args.recaptureScreenId) {
          const res = await backend.recaptureScreen(args.recaptureScreenId);
          return jsonResult({
            board: { id: res.screen.boardId },
            seq: res.seq,
            refreshed: true,
            screen: {
              id: res.screen.id,
              title: res.screen.title,
              route: res.screen.route,
              width: res.screen.image.width,
              height: res.screen.image.height,
              capturedAt: res.screen.capturedAt,
            },
          });
        }

        if (!args.url) {
          return toolError("Provide either 'url' to capture a screen or 'recaptureScreenId' to refresh an existing one.");
        }
        const targetBoardId = await resolveBoardId(backend, args.boardId);
        if (!targetBoardId) {
          return toolError("No board exists yet. Create one with liveboard_manage_pages first.");
        }
        const res = await backend.captureScreen(targetBoardId, {
          id: args.screenId,
          pageId: args.pageId,
          pageTitle: args.pageTitle,
          sectionId: args.sectionId,
          sectionTitle: args.sectionTitle,
          title: args.title,
          stateLabel: args.stateLabel,
          persona: args.persona,
          theme: args.theme,
          beat:
            args.transitionLabel || args.branchLabel
              ? {
                  kind: "user",
                  transitionLabel: args.transitionLabel ?? null,
                  branchLabel: args.branchLabel ?? null,
                }
              : undefined,
          proposal: args.proposalKind
            ? { kind: args.proposalKind, summary: args.proposalSummary ?? null }
            : undefined,
          capture: {
            url: args.url,
            viewport: { width: args.width ?? 1440, height: args.height ?? 900 },
            deviceScaleFactor: 2,
            colorScheme: args.theme,
            fullPage: args.fullPage,
            steps: args.steps as CaptureSpec["steps"],
          },
        });
        return jsonResult({
          board: { id: targetBoardId },
          seq: res.seq,
          screen: {
            id: res.screen.id,
            sectionId: res.screen.sectionId,
            title: res.screen.title,
            route: res.screen.route,
            stateLabel: res.screen.stateLabel,
            width: res.screen.image.width,
            height: res.screen.image.height,
          },
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 5. liveboard_upload_screen (file path — never asks the model to pass base64 bytes!)
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.UPLOAD_SCREEN,
    {
      title: "Upload local PNG screen",
      description:
        "Attach a local PNG screenshot file from disk (e.g. iOS/macOS simulator or external test shot) onto a Liveboard Page/Section.",
      inputSchema: z.object({
        filePath: z.string().min(1).describe("Absolute path to a local PNG image file."),
        title: z.string().min(1).describe("Screen title shown above the artboard."),
        boardId: z.string().optional().describe("Board ID (defaults to active/newest board)."),
        screenId: z.string().optional().describe("Optional stable screen ID to upsert/replace."),
        pageId: z.string().optional().describe("Target Page ID."),
        pageTitle: z.string().optional().describe("Target Page title."),
        sectionId: z.string().optional().describe("Target Section ID."),
        sectionTitle: z.string().optional().describe("Target Section title."),
        stateLabel: z.string().optional().describe("Short state pill (e.g. 'iOS · Dark')."),
        scale: z.number().positive().max(4).optional().describe("Pixel density scale (e.g. 2 for Retina; default 2)."),
        transitionLabel: z
          .string()
          .optional()
          .describe("On Storyboards: short action label shown on the arrow leading into this beat."),
        branchLabel: z
          .string()
          .optional()
          .describe("On Storyboards: optional branch tag."),
        proposalKind: z
          .enum(["change", "addition", "removal"])
          .optional()
          .describe("Optional proposal diff badge ('change', 'addition', or 'removal')."),
        proposalSummary: z
          .string()
          .optional()
          .describe("Short plain-English summary of what is proposed."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const resolvedPath = resolve(args.filePath);
        if (!existsSync(resolvedPath)) {
          return toolError(`File not found: ${resolvedPath}`);
        }
        const imageBuffer = readFileSync(resolvedPath);
        const targetBoardId = await resolveBoardId(backend, args.boardId);
        if (!targetBoardId) {
          return toolError("No board exists yet. Create one with liveboard_manage_pages first.");
        }
        const res = await backend.uploadScreen(targetBoardId, {
          id: args.screenId,
          pageId: args.pageId,
          pageTitle: args.pageTitle,
          sectionId: args.sectionId,
          sectionTitle: args.sectionTitle,
          title: args.title,
          stateLabel: args.stateLabel,
          beat:
            args.transitionLabel || args.branchLabel
              ? {
                  kind: "user",
                  transitionLabel: args.transitionLabel ?? null,
                  branchLabel: args.branchLabel ?? null,
                }
              : undefined,
          proposal: args.proposalKind
            ? { kind: args.proposalKind, summary: args.proposalSummary ?? null }
            : undefined,
          scale: args.scale ?? 2,
          imageBuffer,
        });
        return jsonResult({
          board: { id: targetBoardId },
          seq: res.seq,
          screen: {
            id: res.screen.id,
            title: res.screen.title,
            width: res.screen.image.width,
            height: res.screen.image.height,
          },
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 6. liveboard_write_html (HTML mockups & interactive prototypes, just like Paper!)
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.WRITE_HTML,
    {
      title: "Create or update HTML mockup/prototype",
      description:
        "Place a self-contained HTML mockup or interactive prototype onto a Liveboard Page or Storyboard. Liveboard saves the HTML for live interaction in Focus mode AND renders a crisp 2x PNG snapshot so Canvas pan/zoom stays 60 fps and comment crops work automatically.",
      inputSchema: z.object({
        title: z.string().min(1).describe("Screen title shown above the artboard."),
        html: z.string().min(1).describe("Self-contained HTML document (inline CSS & optional JS for interactive prototypes)."),
        boardId: z.string().optional().describe("Board ID (defaults to active/newest board)."),
        screenId: z.string().optional().describe("Optional existing screen ID to update in place."),
        pageId: z.string().optional().describe("Target Page or Storyboard ID."),
        pageTitle: z.string().optional().describe("Target Page title."),
        sectionId: z.string().optional().describe("Target Section ID."),
        sectionTitle: z.string().optional().describe("Target Section title (default 'Mockups')."),
        width: z.number().int().min(200).max(3840).optional().describe("Artboard width in CSS pixels (default 1280)."),
        height: z.number().int().min(160).max(3840).optional().describe("Artboard height in CSS pixels (default 800)."),
        interactive: z.boolean().default(true).describe("Enable live interactive iframe in Focus mode (default true)."),
        stateLabel: z.string().optional().describe("Short state pill (e.g. 'Prototype', 'Option A')."),
        theme: z.enum(["light", "dark"]).optional().describe("Preferred color scheme."),
        note: z.string().optional().describe("Short note displayed in Focus mode."),
        transitionLabel: z.string().optional().describe("On Storyboards: short verb label on incoming arrow."),
        branchLabel: z.string().optional().describe("On Storyboards: optional branch tag."),
        proposalKind: z
          .enum(["change", "addition", "removal"])
          .optional()
          .describe("Mark this HTML screen as a proposed change, addition, or removal."),
        proposalSummary: z
          .string()
          .optional()
          .describe("Short plain-English summary of what is proposed."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const targetBoardId = await resolveBoardId(backend, args.boardId);
        if (!targetBoardId) {
          return toolError("No board exists yet. Create one with liveboard_manage_pages first.");
        }
        const res = await backend.writeHtmlScreen(targetBoardId, {
          id: args.screenId,
          pageId: args.pageId,
          pageTitle: args.pageTitle,
          sectionId: args.sectionId,
          sectionTitle: args.sectionTitle,
          title: args.title,
          html: args.html,
          width: args.width,
          height: args.height,
          interactive: args.interactive,
          stateLabel: args.stateLabel,
          theme: args.theme,
          note: args.note,
          beat:
            args.transitionLabel || args.branchLabel
              ? {
                  kind: "user",
                  transitionLabel: args.transitionLabel ?? null,
                  branchLabel: args.branchLabel ?? null,
                }
              : undefined,
          proposal: args.proposalKind
            ? { kind: args.proposalKind, summary: args.proposalSummary ?? null }
            : undefined,
        });
        return jsonResult({
          board: { id: targetBoardId },
          seq: res.seq,
          screen: {
            id: res.screen.id,
            title: res.screen.title,
            width: res.screen.image.width,
            height: res.screen.image.height,
            isHtml: true,
            interactive: res.screen.html?.interactive ?? true,
          },
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 7. liveboard_add_screen_state (vertically stacked next-state action buttons on any screen!)
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.ADD_SCREEN_STATE,
    {
      title: "Add next-state or proposed change diff to a screen",
      description:
        "Attach a named next-state action button (kind: 'state', e.g. 'Click Share', 'Card declined') OR a before-vs-after proposed change (kind: 'proposed', e.g. 'Proposed change') directly to any existing screen (PNG or HTML). When kind is 'proposed', Liveboard labels the screen Proposed change, adds a See proposed change compare action on Canvas, and enables draggable Before/After Split & Side-by-Side Diff Compare in Focus mode.",
      inputSchema: z.object({
        screenId: z.string().min(1).describe("Base screen ID to attach this state or proposed change to."),
        kind: z
          .enum(["state", "proposed"])
          .default("state")
          .describe("'state' for normal interactive UI states; 'proposed' for before-vs-after proposed changes."),
        label: z.string().min(1).describe("Short button label (e.g. 'Click Share', 'Path A', 'Simplified CTA')."),
        description: z.string().optional().describe("Short summary of this state or what changed in the proposal."),
        recommended: z
          .boolean()
          .optional()
          .describe(
            "For kind: 'proposed', set true on the option you recommend (REQUIRED when proposing 2+ alternatives). Liveboard brings your recommended option to the front by default until the human picks another.",
          ),
        url: z.string().url().optional().describe("Live http(s) URL to capture for this state."),
        steps: z.array(CaptureStepSchema).optional().describe("Optional Playwright steps to reach this state before screenshot."),
        html: z.string().optional().describe("Self-contained HTML document for this state."),
        filePath: z.string().optional().describe("Local PNG file path for this state."),
        targetScreenId: z.string().optional().describe("Existing screen ID to jump/transition to when clicked."),
        width: z.number().int().min(200).max(3840).optional().describe("Optional viewport width override."),
        height: z.number().int().min(160).max(3840).optional().describe("Optional viewport height override."),
        theme: z.enum(["light", "dark"]).optional().describe("Optional color scheme override."),
        interactive: z.boolean().default(true).describe("When html is provided, allow live interaction in Focus mode."),
        scale: z.number().positive().max(4).optional().describe("Pixel scale for filePath upload (default 2)."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => {
      try {
        let imageBuffer: Buffer | undefined;
        if (args.filePath) {
          const resolvedPath = resolve(args.filePath);
          if (!existsSync(resolvedPath)) {
            return toolError(`File not found: ${resolvedPath}`);
          }
          imageBuffer = readFileSync(resolvedPath);
        }
        const captureSpec: CaptureSpec | undefined = args.url
          ? {
              url: args.url,
              viewport:
                args.width && args.height ? { width: args.width, height: args.height } : undefined,
              deviceScaleFactor: 2,
              colorScheme: args.theme,
              steps: args.steps as CaptureSpec["steps"],
            }
          : undefined;
        const res = await backend.addScreenState(args.screenId, {
          kind: args.kind,
          label: args.label,
          description: args.description,
          recommended: args.recommended,
          html: args.html,
          width: args.width,
          height: args.height,
          interactive: args.interactive,
          theme: args.theme,
          capture: captureSpec,
          imageBuffer,
          scale: args.scale,
          targetScreenId: args.targetScreenId,
        });
        return jsonResult({
          board: { id: res.screen.boardId },
          seq: res.seq,
          screen: {
            id: res.screen.id,
            title: res.screen.title,
            states: (res.screen.states ?? []).map((st) => ({
              id: st.id,
              kind: st.kind ?? "state",
              label: st.label,
              isHtml: Boolean(st.html),
              targetScreenId: st.targetScreenId ?? null,
            })),
            proposal: res.screen.proposal ?? null,
          },
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 8. liveboard_list_annotations
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.LIST_ANNOTATIONS,
    {
      title: "List screen annotations",
      description:
        "List compact summaries of comment bubbles and visual markups on a Liveboard. Defaults to open (unresolved) annotations. Call liveboard_get_annotation next to view the full thread and cropped annotated PNG.",
      inputSchema: z.object({
        boardId: z.string().optional().describe("Board ID (defaults to active/newest board)."),
        status: z.enum(["open", "resolved", "all"]).default("open").describe("Workflow status filter; defaults to 'open'."),
        pageId: z.string().optional().describe("Filter to annotations on a specific Page."),
        screenId: z.string().optional().describe("Filter to annotations on a specific Screen."),
        currentPageOnly: z.boolean().optional().describe("If true, restrict to the Page the user is currently viewing."),
        search: z.string().optional().describe("Case-insensitive text filter across comment body, replies, and screen title."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ boardId, status, pageId, screenId, currentPageOnly, search }) => {
      try {
        const targetBoardId = await resolveBoardId(backend, boardId);
        if (!targetBoardId) return jsonResult({ seq: 0, annotations: [] });
        const [snapshot, focus] = await Promise.all([
          backend.getBoardSnapshot(targetBoardId),
          backend.getViewerFocus(),
        ]);
        if (!snapshot) return toolError(`Board "${targetBoardId}" not found.`);

        const effectivePageId =
          pageId ?? (currentPageOnly && focus?.boardId === targetBoardId ? focus.pageId ?? undefined : undefined);
        let allowedScreenIds: Set<string> | null = null;
        if (effectivePageId) {
          const secIds = new Set(orderedSectionsForPage(snapshot, effectivePageId).map((s) => s.id));
          allowedScreenIds = new Set(
            snapshot.screens.filter((s) => s.deletedAt === null && secIds.has(s.sectionId)).map((s) => s.id),
          );
        }

        const screensById = new Map(snapshot.screens.map((s) => [s.id, s]));
        const needle = search?.trim().toLowerCase();

        const items = snapshot.annotations
          .filter((a) => a.deletedAt === null)
          .filter((a) => status === "all" || a.status === status)
          .filter((a) => !screenId || a.screenId === screenId)
          .filter((a) => !allowedScreenIds || allowedScreenIds.has(a.screenId))
          .filter((a) => {
            if (!needle) return true;
            const sc = screensById.get(a.screenId);
            return (
              a.body.toLowerCase().includes(needle) ||
              a.author.toLowerCase().includes(needle) ||
              a.replies.some((r) => r.body.toLowerCase().includes(needle)) ||
              (sc?.title.toLowerCase().includes(needle) ?? false)
            );
          })
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
          .map((a) => {
            const sc = screensById.get(a.screenId);
            return {
              id: a.id,
              number: a.number,
              status: a.status,
              screenId: a.screenId,
              screenTitle: sc?.title ?? null,
              screenRoute: sc?.route ?? null,
              author: a.author,
              preview: a.body.length > 220 ? `${a.body.slice(0, 220)}…` : a.body,
              markupKinds: a.markup.map((m) => m.kind),
              replyCount: a.replies.length,
              updatedAt: a.updatedAt,
            };
          });

        return jsonResult({
          board: { id: snapshot.board.id, name: snapshot.board.name },
          seq: snapshot.seq,
          count: items.length,
          annotations: items,
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 7. liveboard_get_annotation (full thread + server-composited cropped PNG in ONE call!)
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.GET_ANNOTATION,
    {
      title: "Get annotation with cropped screenshot",
      description:
        "Inspect one comment bubble in full: all replies, screen route/state metadata, markup geometry, and a server-composited cropped PNG showing the exact pixels, drawings, and bubble pin.",
      inputSchema: z.object({
        annotationId: z.string().min(1).describe("Annotation ID returned by liveboard_list_annotations."),
        boardId: z.string().optional().describe("Optional board ID (inferred automatically if omitted)."),
        includeImage: z.boolean().default(true).describe("Include the cropped annotated PNG image (default true)."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ annotationId, boardId, includeImage }) => {
      try {
        const candidateIds: string[] = [];
        if (boardId) candidateIds.push(boardId);
        else {
          const { boards } = await backend.listBoards();
          for (const b of boards) candidateIds.push(b.id);
        }

        let foundAnn: ScreenAnnotation | null = null;
        let foundSnap: BoardSnapshot | null = null;
        for (const bid of candidateIds) {
          const snap = await backend.getBoardSnapshot(bid);
          if (!snap) continue;
          const match = snap.annotations.find((a) => a.id === annotationId && a.deletedAt === null);
          if (match) {
            foundAnn = match;
            foundSnap = snap;
            break;
          }
        }
        if (!foundAnn || !foundSnap) {
          return toolError(`Annotation "${annotationId}" was not found. Call liveboard_list_annotations first.`);
        }
        const screen = foundSnap.screens.find((s) => s.id === foundAnn!.screenId) ?? null;
        const payload = {
          board: { id: foundSnap.board.id, name: foundSnap.board.name },
          seq: foundSnap.seq,
          annotation: foundAnn,
          screen: screen
            ? {
                id: screen.id,
                title: screen.title,
                route: screen.route,
                url: screen.url,
                stateLabel: screen.stateLabel,
                persona: screen.persona,
                theme: screen.theme,
                width: screen.image.width,
                height: screen.image.height,
              }
            : null,
        };

        const content: Array<
          | { type: "text"; text: string }
          | { type: "image"; data: string; mimeType: string }
        > = [{ type: "text", text: JSON.stringify(payload, null, 2) }];

        if (includeImage) {
          const png = await backend.getScreenPng(foundAnn.screenId, {
            annotated: true,
            annotationId: foundAnn.id,
            crop: true,
            includeResolved: true,
          });
          if (png) {
            content.push({
              type: "image",
              data: png.toString("base64"),
              mimeType: "image/png",
            });
          }
        }

        return {
          content,
          structuredContent: payload,
        };
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 8. liveboard_respond_annotation
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.RESPOND_ANNOTATION,
    {
      title: "Reply to or resolve annotation",
      description:
        "Reply directly inside a screen's comment bubble and/or mark the annotation resolved or open. Changes appear live in the user's canvas over SSE.",
      inputSchema: z.object({
        annotationId: z.string().min(1).describe("Annotation ID to reply to or update."),
        reply: z.string().optional().describe("Reply text to post inside the comment bubble."),
        author: z
          .string()
          .optional()
          .describe(
            "Display name for the reply author — pass your agent name (e.g. 'Claude', 'Codex', 'Cursor') so Liveboard displays your agent icon.",
          ),
        status: z.enum(["open", "resolved"]).optional().describe("Optionally set status to 'resolved' or 'open'."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ annotationId, reply, author, status }) => {
      try {
        if (!reply?.trim() && !status) {
          return toolError("Provide 'reply' text, a 'status' change, or both.");
        }
        let latest: { seq: number; annotation: ScreenAnnotation } | null = null;
        if (reply?.trim()) {
          latest = await backend.replyAnnotation(annotationId, {
            author: author?.trim() || "Agent",
            body: reply.trim(),
          });
        }
        if (status) {
          latest = await backend.updateAnnotation(annotationId, { status });
        }
        return jsonResult({
          board: { id: latest!.annotation.boardId },
          seq: latest!.seq,
          annotation: {
            id: latest!.annotation.id,
            number: latest!.annotation.number,
            status: latest!.annotation.status,
            replyCount: latest!.annotation.replies.length,
          },
        });
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  // 9. liveboard_get_screen_image
  server.registerTool(
    LIVEBOARD_MCP_TOOLS.GET_SCREEN_IMAGE,
    {
      title: "View screen image",
      description:
        "Return a screen's PNG image for visual inspection, optionally with open comment bubbles and markup baked onto it.",
      inputSchema: z.object({
        screenId: z.string().min(1).describe("Screen ID to inspect."),
        annotated: z
          .boolean()
          .default(true)
          .describe("Bake open bubbles and drawings onto the PNG (default true)."),
        includeResolved: z
          .boolean()
          .optional()
          .describe("Include resolved bubbles when annotated is true."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      },
    },
    async ({ screenId, annotated, includeResolved }) => {
      try {
        const png = await backend.getScreenPng(screenId, { annotated, includeResolved });
        if (!png) {
          return toolError(`Screen "${screenId}" or its image asset was not found.`);
        }
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ screenId, annotated, bytes: png.length }),
            },
            {
              type: "image" as const,
              data: png.toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      } catch (err) {
        return toolError(err instanceof Error ? err.message : String(err));
      }
    },
  );

  return server;
}

/**
 * Node HTTP handler for `/mcp` with localhost Host + Origin validation (stops DNS rebinding),
 * zero local auth friction, explicit `maxSubscriptions: 0`, and dual-era 2026-07-28 + 2025-11-25 support.
 */
export function createLiveboardMcpHttpHandler(backend: LiveboardMcpBackend): {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): Promise<void>;
} {
  const mcpHandler = createMcpHandler(() => createLiveboardMcpServer(backend), {
    maxSubscriptions: 0,
  });
  const nodeHandler = toNodeHandler(mcpHandler);
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();

  return {
    async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      if (!validateHost(req, res) || !validateOrigin(req, res)) return;
      await nodeHandler(req, res);
    },
    async close(): Promise<void> {
      await mcpHandler.close();
    },
  };
}

/** Serve Liveboard MCP over local stdio (zero stdout logging!). */
export function serveLiveboardStdio(backend: LiveboardMcpBackend) {
  return serveStdio(() => createLiveboardMcpServer(backend));
}

/** HTTP client implementation of `LiveboardMcpBackend` so `liveboard mcp` stdio talks cleanly to a running server. */
export function createHttpMcpBackend(baseUrl: string): LiveboardMcpBackend {
  const prefix = baseUrl.replace(/\/+$/u, "");

  async function reqJson<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${prefix}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    const parsed = text ? JSON.parse(text) : null;
    if (!res.ok) {
      throw new Error(parsed?.error ?? `HTTP ${res.status} from ${method} ${path}`);
    }
    return parsed as T;
  }

  return {
    listBoards: () => reqJson("GET", "/api/liveboard/boards"),
    createBoard: (input) => reqJson("POST", "/api/liveboard/boards", input),
    renameBoard: (boardId, name) =>
      reqJson("PATCH", `/api/liveboard/boards/${encodeURIComponent(boardId)}`, { name }),
    archiveBoard: (boardId) =>
      reqJson("DELETE", `/api/liveboard/boards/${encodeURIComponent(boardId)}`),
    restoreBoard: (boardId) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/restore`),
    async getBoardSnapshot(boardId) {
      const res = await fetch(`${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} reading board "${boardId}"`);
      return (await res.json()) as BoardSnapshot;
    },
    async getViewerFocus() {
      const data = await reqJson<{ viewerFocus: ViewerFocus | null }>("GET", "/api/liveboard/focus");
      return data.viewerFocus;
    },
    createPage: (boardId, input) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/pages`, input),
    renamePage: (pageId, title) =>
      reqJson("PATCH", `/api/liveboard/pages/${encodeURIComponent(pageId)}`, { title }),
    deletePage: (pageId) => reqJson("DELETE", `/api/liveboard/pages/${encodeURIComponent(pageId)}`),
    arrangePages: (boardId, order) =>
      reqJson("PUT", `/api/liveboard/boards/${encodeURIComponent(boardId)}/pages/order`, { order }),
    captureScreen: (boardId, input) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/capture`, input),
    recaptureScreen: (screenId) =>
      reqJson("POST", `/api/liveboard/screens/${encodeURIComponent(screenId)}/recapture`),
    deleteScreen: (screenId) =>
      reqJson("DELETE", `/api/liveboard/screens/${encodeURIComponent(screenId)}`),
    restoreScreen: (screenId) =>
      reqJson("POST", `/api/liveboard/screens/${encodeURIComponent(screenId)}/restore`),
    uploadScreen: (boardId, input) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/upload`, {
        ...input,
        imageBuffer: undefined,
        imageBase64: input.imageBuffer.toString("base64"),
      }),
    addSystemBeat: (boardId, input) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/system-beat`, input),
    writeHtmlScreen: (boardId, input) =>
      reqJson("POST", `/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/html`, input),
    addScreenState: (screenId, input) =>
      reqJson("POST", `/api/liveboard/screens/${encodeURIComponent(screenId)}/states`, {
        ...input,
        imageBuffer: undefined,
        imageBase64: input.imageBuffer ? input.imageBuffer.toString("base64") : undefined,
      }),
    replyAnnotation: (annotationId, input) =>
      reqJson("POST", `/api/liveboard/annotations/${encodeURIComponent(annotationId)}/replies`, input),
    updateAnnotation: (annotationId, patch) =>
      reqJson("PATCH", `/api/liveboard/annotations/${encodeURIComponent(annotationId)}`, patch),
    async getScreenPng(screenId, opts) {
      if (opts?.annotated === false) {
        // Fetch raw asset via board list lookup if needed; annotated endpoint without annotations also works cleanly.
      }
      const qs = new URLSearchParams();
      if (opts?.annotationId) qs.set("annotationId", opts.annotationId);
      if (opts?.crop) qs.set("crop", "1");
      if (opts?.includeResolved) qs.set("includeResolved", "1");
      if (opts?.annotated === false) qs.set("raw", "1");
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      const res = await fetch(
        `${prefix}/api/liveboard/screens/${encodeURIComponent(screenId)}/annotated.png${suffix}`,
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching screen PNG`);
      return Buffer.from(await res.arrayBuffer());
    },
  };
}
