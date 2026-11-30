// Host-neutral root component: LiveboardSurface.
// Runs identically standalone, inside Plannotator Inbox, or in an E2E harness.
// Explicit LoadState and ViewMode discriminated unions — no implicit state machines.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconArrowsExpand,
  IconCheck,
  IconChevron,
  IconComment,
  IconCopy,
  IconGear,
  IconHome,
  IconMinus,
  IconMoon,
  IconPlus,
  IconSidebarLeftOpen,
  IconSun,
} from "@pierre/icons";
import {
  DEFAULT_PAGE_ID,
  isDividerPage,
  isStoryboardPage,
  layoutBoard,
  orderedSectionsForPage,
  resolveBoardPages,
  type ActiveTool,
  type AgentConnectionsStatus,
  type AgentHarnessId,
  type BoardSnapshot,
  type BoardSummary,
  type Camera,
  type LiveboardEvent,
  type LiveboardHost,
  type Page,
  type ScreenActivity,
  type ScreenAnnotation,
  type ThemeMode,
  type ViewMode,
} from "@liveboard/core";
import { allOrderedScreens, CanvasView, type CanvasHandle } from "./CanvasView";
import { AgentIcon, isAnnotationUnread, latestAgentActivityAt } from "./AgentIcons";
import { AgentMatrixGlyph } from "./AgentWorkingOverlay";
import type { OpenAnnotationRequest } from "./AnnotationOverlay";
import { BoardsHub } from "./BoardsHub";
import { CommentsPanel, type CommentFeedItem } from "./CommentsPanel";
import { ConnectAgentsModal } from "./ConnectAgentsModal";
import { FocusView, type FocusCompareMode } from "./FocusView";
import { PagesSidebar, type PageNavEntry } from "./PagesSidebar";
import { MARKUP_COLORS, ToolPill } from "./ToolPill";

/** The four signature Plannotator agent marks shown on the Connect agents pill. */
const CONNECT_PILL_AGENTS: readonly AgentHarnessId[] = ["claude", "codex", "pi", "opencode"];

function buildStoryboardAgentPrompt(boardName: string, page: Page): string {
  const details = page.requestPrompt?.trim()
    ? `\n\nWorkflow to capture:\n${page.requestPrompt.trim()}`
    : "";
  return `Build the "${page.title}" Storyboard in Liveboard (board "${boardName}", storyboard pageId "${page.id}").${details}\n\nFirst call liveboard_get_guide({ topic: "storyboard" }), then capture each user beat with liveboard_capture_screen (setting pageId: "${page.id}" and transitionLabel on incoming arrows) and add any automated backend steps with liveboard_manage_pages({ action: "add_system_beat", pageId: "${page.id}", ... }).`;
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Explicit sidebar visibility preference — auto opens when a board has 2+ Pages. */
type SidebarPreference = "auto" | "open" | "closed";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | {
      readonly kind: "ready";
      readonly boards: readonly BoardSummary[];
      readonly archivedBoards: readonly BoardSummary[];
      readonly snapshot: BoardSnapshot | null;
    };

function applyEventToSnapshot(
  snapshot: BoardSnapshot,
  event: LiveboardEvent,
): BoardSnapshot {
  const { payload } = event;
  const nextSeq = Math.max(snapshot.seq, event.seq);

  switch (payload.kind) {
    case "board": {
      if (payload.record.id !== snapshot.board.id) return { ...snapshot, seq: nextSeq };
      return { ...snapshot, seq: nextSeq, board: payload.record };
    }
    case "page": {
      if (payload.record.boardId !== snapshot.board.id) return { ...snapshot, seq: nextSeq };
      const filtered = (snapshot.pages ?? []).filter((p) => p.id !== payload.record.id);
      const next =
        payload.record.deletedAt === null ? [...filtered, payload.record] : filtered;
      return { ...snapshot, seq: nextSeq, pages: next };
    }
    case "section": {
      if (payload.record.boardId !== snapshot.board.id) return { ...snapshot, seq: nextSeq };
      const filtered = snapshot.sections.filter((s) => s.id !== payload.record.id);
      const next =
        payload.record.deletedAt === null ? [...filtered, payload.record] : filtered;
      return { ...snapshot, seq: nextSeq, sections: next };
    }
    case "screen": {
      if (payload.record.boardId !== snapshot.board.id) return { ...snapshot, seq: nextSeq };
      const filteredActive = snapshot.screens.filter((s) => s.id !== payload.record.id);
      const filteredDeleted = (snapshot.deletedScreens ?? []).filter(
        (s) => s.id !== payload.record.id,
      );
      if (payload.record.deletedAt === null) {
        return {
          ...snapshot,
          seq: nextSeq,
          screens: [...filteredActive, payload.record],
          deletedScreens: filteredDeleted,
        };
      }
      return {
        ...snapshot,
        seq: nextSeq,
        screens: filteredActive,
        deletedScreens: [payload.record, ...filteredDeleted],
      };
    }
    case "annotation": {
      if (payload.record.boardId !== snapshot.board.id) return { ...snapshot, seq: nextSeq };
      const filtered = snapshot.annotations.filter((a) => a.id !== payload.record.id);
      const next =
        payload.record.deletedAt === null ? [...filtered, payload.record] : filtered;
      return { ...snapshot, seq: nextSeq, annotations: next };
    }
  }
}

export interface LiveboardSurfaceProps {
  readonly host: LiveboardHost;
  readonly boardId?: string | null;
  readonly initialView?: "boards" | "canvas";
  readonly onSelectBoard?: (boardId: string) => void;
  readonly onViewChange?: (view: "boards" | "canvas") => void;
  readonly theme: ThemeMode;
  readonly onThemeChange?: (next: ThemeMode) => void;
  readonly showShortcuts?: boolean;
  readonly onShowShortcutsChange?: (next: boolean) => void;
  readonly seenAnnotations?: Readonly<Record<string, string>>;
  readonly onSeenAnnotationsChange?: (next: Readonly<Record<string, string>>) => void;
}

export function LiveboardSurface({
  host,
  boardId,
  initialView = "canvas",
  onSelectBoard,
  onViewChange,
  theme,
  onThemeChange,
  showShortcuts: controlledShowShortcuts,
  onShowShortcutsChange,
  seenAnnotations: controlledSeenAnnotations,
  onSeenAnnotationsChange,
}: LiveboardSurfaceProps) {
  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [activeBoardId, setActiveBoardId] = useState<string | null>(boardId ?? null);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [sidebarPref, setSidebarPref] = useState<SidebarPreference>("auto");
  const [viewMode, setViewMode] = useState<ViewMode>(
    initialView === "boards" ? { kind: "boards" } : { kind: "canvas" },
  );
  const [activeTool, setActiveTool] = useState<ActiveTool>("select");
  const [drawColor, setDrawColor] = useState<string>(MARKUP_COLORS[0].hex);
  const [showResolved, setShowResolved] = useState(false);
  const [selectedScreenId, setSelectedScreenId] = useState<string | null>(null);
  const [restoredCamera, setRestoredCamera] = useState<Camera | null>(null);
  const [activeActivities, setActiveActivities] = useState<readonly ScreenActivity[]>([]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [connectedAgents, setConnectedAgents] = useState<readonly AgentHarnessId[]>([]);
  const [activeBeatIndex, setActiveBeatIndex] = useState(0);
  const [copiedStoryboardId, setCopiedStoryboardId] = useState<string | null>(null);
  const [activeStateByScreen, setActiveStateByScreen] = useState<
    Readonly<Record<string, string | null>>
  >({});
  const [focusCompareMode, setFocusCompareMode] = useState<FocusCompareMode | null>(null);
  const [internalShowShortcuts, setInternalShowShortcuts] = useState(true);
  const [internalSeenAnnotations, setInternalSeenAnnotations] = useState<
    Readonly<Record<string, string>>
  >({});
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [openAnnotationRequest, setOpenAnnotationRequest] =
    useState<OpenAnnotationRequest | null>(null);
  const openAnnoNonceRef = useRef(0);
  const pendingJumpScreenRef = useRef<string | null>(null);
  const [hudSettingsOpen, setHudSettingsOpen] = useState(false);
  const hudSettingsRef = useRef<HTMLDivElement | null>(null);

  const showShortcuts = controlledShowShortcuts ?? internalShowShortcuts;
  const seenAnnotations = controlledSeenAnnotations ?? internalSeenAnnotations;
  const seenAnnotationsRef = useRef(seenAnnotations);
  seenAnnotationsRef.current = seenAnnotations;

  const updateSeenAnnotations = useCallback(
    (updater: (prev: Readonly<Record<string, string>>) => Readonly<Record<string, string>>) => {
      const next = updater(seenAnnotationsRef.current);
      if (next === seenAnnotationsRef.current) return;
      seenAnnotationsRef.current = next;
      setInternalSeenAnnotations(next);
      onSeenAnnotationsChange?.(next);
    },
    [onSeenAnnotationsChange],
  );
  const handleToggleShortcuts = useCallback(() => {
    const next = !showShortcuts;
    setInternalShowShortcuts(next);
    onShowShortcutsChange?.(next);
  }, [onShowShortcutsChange, showShortcuts]);

  useEffect(() => {
    if (!hudSettingsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (hudSettingsRef.current && !hudSettingsRef.current.contains(event.target as Node)) {
        setHudSettingsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setHudSettingsOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [hudSettingsOpen]);

  const canvasHandleRef = useRef<CanvasHandle | null>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement | null>(null);
  const activeBoardIdRef = useRef<string | null>(activeBoardId);
  activeBoardIdRef.current = activeBoardId;
  const pagesCountRef = useRef<number>(0);
  const cameraByPageRef = useRef<Map<string, Camera>>(new Map());

  const handleAgentStatusUpdated = useCallback((status: AgentConnectionsStatus) => {
    setConnectedAgents(status.agents.filter((a) => a.connected).map((a) => a.id));
  }, []);

  // Hydrate initial connected agents without blocking board load.
  useEffect(() => {
    if (!host.getAgentConnections) return;
    let cancelled = false;
    void host
      .getAgentConnections()
      .then((status) => {
        if (!cancelled) {
          setConnectedAgents(status.agents.filter((a) => a.connected).map((a) => a.id));
        }
      })
      .catch(() => {
        // Ignore badge hydration errors; modal shows full status/retry on open.
      });
    return () => {
      cancelled = true;
    };
  }, [host]);

  // Keyboard tool shortcuts (V/C/D/A/R) and Esc-to-select in Canvas mode.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (connectOpen || viewMode.kind === "boards") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "v") setActiveTool("select");
      else if (key === "c") setActiveTool("comment");
      else if (key === "d") setActiveTool("draw");
      else if (key === "a") setActiveTool("arrow");
      else if (key === "r") setActiveTool("rect");
      else if (event.key === "[" && viewMode.kind === "canvas") {
        setSidebarPref((prev) => {
          const currentlyOpen = prev === "open" || (prev === "auto" && pagesCountRef.current > 1);
          return currentlyOpen ? "closed" : "open";
        });
      } else if (event.key === "Escape" && viewMode.kind === "canvas" && activeTool !== "select") {
        setActiveTool("select");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTool, connectOpen, viewMode.kind]);

  useEffect(() => {
    if (initialView === "boards") {
      setViewMode({ kind: "boards" });
    } else if (boardId && boardId !== activeBoardIdRef.current) {
      setActiveBoardId(boardId);
      setActivePageId(null);
      setViewMode({ kind: "canvas" });
      setRestoredCamera(null);
      setActiveStateByScreen({});
    } else if (initialView === "canvas" && viewMode.kind === "boards" && boardId) {
      setViewMode({ kind: "canvas" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId, initialView]);

  const refreshBoardLists = useCallback(async () => {
    try {
      const [boards, archivedBoards] = await Promise.all([
        host.listBoards(),
        host.listArchivedBoards ? host.listArchivedBoards().catch(() => []) : Promise.resolve([]),
      ]);
      setLoadState((prev) => (prev.kind === "ready" ? { ...prev, boards, archivedBoards } : prev));
    } catch {
      // ignore transient refresh failure
    }
  }, [host]);

  const loadAll = useCallback(
    async (wantedBoardId: string | null) => {
      try {
        const [boards, archivedBoards] = await Promise.all([
          host.listBoards(),
          host.listArchivedBoards ? host.listArchivedBoards().catch(() => []) : Promise.resolve([]),
        ]);
        const chosenId =
          (wantedBoardId && boards.some((b) => b.id === wantedBoardId) ? wantedBoardId : null) ??
          boards[0]?.id ??
          null;
        const snapshot = chosenId ? await host.loadBoard(chosenId) : null;
        setActiveBoardId(chosenId);
        setLoadState({ kind: "ready", boards, archivedBoards, snapshot });
      } catch (err) {
        setLoadState({
          kind: "error",
          message: err instanceof Error ? err.message : "Unable to load Liveboard.",
        });
      }
    },
    [host],
  );

  // Initial load + reload when board changes.
  useEffect(() => {
    void loadAll(activeBoardId);
  }, [activeBoardId, loadAll]);

  // Subscribe to cursor-resumable live SSE events from the host.
  const currentSeq = loadState.kind === "ready" ? (loadState.snapshot?.seq ?? 0) : 0;
  const isReady = loadState.kind === "ready";

  useEffect(() => {
    if (!isReady) return;
    return host.subscribe(
      currentSeq,
      (event) => {
        setLoadState((prev) => {
          if (prev.kind !== "ready") return prev;
          if (!prev.snapshot) {
            if (event.payload.kind === "board" && event.payload.record.archivedAt === null) {
              void loadAll(event.payload.record.id);
            }
            return prev;
          }
          const nextSnapshot = applyEventToSnapshot(prev.snapshot, event);
          let nextBoards = prev.boards;
          if (event.payload.kind === "board") {
            const b = event.payload.record;
            const exists = prev.boards.some((item) => item.id === b.id);
            if (!exists || b.archivedAt !== null) {
              void refreshBoardLists();
            } else {
              nextBoards = prev.boards.map((item) =>
                item.id === b.id ? { ...item, name: b.name, updatedAt: b.updatedAt } : item,
              );
            }
          } else if (
            event.payload.kind === "screen" &&
            event.payload.record.boardId !== prev.snapshot.board.id
          ) {
            void refreshBoardLists();
          }
          return { ...prev, boards: nextBoards, snapshot: nextSnapshot };
        });
      },
      () => {
        void loadAll(activeBoardIdRef.current);
      },
    );
    // Subscribe once when ready; reconnect reloads cleanly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady, host]);

  const snapshot = loadState.kind === "ready" ? loadState.snapshot : null;
  const boards = loadState.kind === "ready" ? loadState.boards : [];
  const archivedBoards = loadState.kind === "ready" ? loadState.archivedBoards : [];
  const pages = useMemo(() => (snapshot ? resolveBoardPages(snapshot) : []), [snapshot]);
  const canvasPages = useMemo(() => pages.filter((p) => !isDividerPage(p)), [pages]);
  pagesCountRef.current = canvasPages.length;
  const resolvedPageId = useMemo(() => {
    if (activePageId && canvasPages.some((p) => p.id === activePageId)) return activePageId;
    return canvasPages[0]?.id ?? DEFAULT_PAGE_ID;
  }, [activePageId, canvasPages]);
  const activePage = useMemo(
    () => canvasPages.find((p) => p.id === resolvedPageId) ?? null,
    [canvasPages, resolvedPageId],
  );
  const hasMultiplePages = canvasPages.length > 1;
  const hasStoryboards = useMemo(
    () => canvasPages.some((p) => isStoryboardPage(p)),
    [canvasPages],
  );
  const isActiveStoryboard = Boolean(activePage && isStoryboardPage(activePage));
  const sidebarOpen =
    sidebarPref === "open" ||
    (sidebarPref === "auto" && (hasMultiplePages || hasStoryboards || boards.length > 1));

  // Subscribe to automatic server-owned screen working indicators (capture/refresh in progress).
  useEffect(() => {
    if (!host.subscribeActivity) return;
    return host.subscribeActivity((list) => setActiveActivities(list));
  }, [host]);

  const boardActivities = useMemo(() => {
    if (!snapshot) return activeActivities;
    return activeActivities.filter((a) => !a.boardId || a.boardId === snapshot.board.id);
  }, [activeActivities, snapshot]);

  const activityByScreen = useMemo(() => {
    const map = new Map<string, ScreenActivity>();
    for (const item of boardActivities) {
      if (item.screenId) map.set(item.screenId, item);
    }
    return map;
  }, [boardActivities]);

  const currentPageKey = resolvedPageId === DEFAULT_PAGE_ID ? null : resolvedPageId;
  const hasGhostOnCurrentPage = useMemo(
    () =>
      boardActivities.some(
        (a) => a.kind === "creating" && Boolean(a.screenId) && (!a.pageId || a.pageId === currentPageKey),
      ),
    [boardActivities, currentPageKey],
  );
  const primaryActivity = boardActivities[boardActivities.length - 1] ?? null;
  const primaryActivityPage = useMemo(() => {
    if (!primaryActivity?.pageId || primaryActivity.pageId === currentPageKey) return null;
    return canvasPages.find((p) => p.id === primaryActivity.pageId) ?? null;
  }, [canvasPages, currentPageKey, primaryActivity?.pageId]);

  // Report live viewer focus to the server so agents know what Page/Screen the human is viewing.
  const lastFocusKeyRef = useRef<string>("");
  useEffect(() => {
    if (!snapshot || !host.reportFocus || viewMode.kind === "boards") return;
    const payload = {
      boardId: snapshot.board.id,
      pageId: resolvedPageId === DEFAULT_PAGE_ID ? null : resolvedPageId,
      screenId: viewMode.kind === "focus" ? viewMode.screenId : selectedScreenId,
      annotationId: null,
      mode: viewMode.kind,
    } as const;
    const key = `${payload.boardId}|${payload.pageId ?? ""}|${payload.screenId ?? ""}|${payload.mode}`;
    if (key === lastFocusKeyRef.current) return;
    lastFocusKeyRef.current = key;
    host.reportFocus(payload);
  }, [host, resolvedPageId, selectedScreenId, snapshot?.board.id, viewMode]);

  const layout = useMemo(
    () => (snapshot ? layoutBoard(snapshot, resolvedPageId) : null),
    [snapshot, resolvedPageId],
  );
  const orderedScreens = useMemo(() => (layout ? allOrderedScreens(layout) : []), [layout]);

  const annotationsByScreen = useMemo(() => {
    const map = new Map<string, ScreenAnnotation[]>();
    if (!snapshot) return map;
    for (const ann of snapshot.annotations) {
      if (ann.deletedAt !== null) continue;
      const list = map.get(ann.screenId) ?? [];
      list.push(ann);
      map.set(ann.screenId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.number - b.number);
    }
    return map;
  }, [snapshot]);

  const { unreadAnnotationIds, commentFeedItems } = useMemo(() => {
    const unreadIds = new Set<string>();
    const items: CommentFeedItem[] = [];
    if (!snapshot) return { unreadAnnotationIds: unreadIds, commentFeedItems: items };

    const activeScreensById = new Map(
      snapshot.screens.filter((s) => s.deletedAt === null).map((s) => [s.id, s]),
    );
    const sectionMetaById = new Map<
      string,
      { pageId: string; pageTitle: string; sectionTitle: string }
    >();
    for (const page of pages) {
      if (isDividerPage(page)) continue;
      for (const sec of orderedSectionsForPage(snapshot, page.id)) {
        sectionMetaById.set(sec.id, {
          pageId: page.id,
          pageTitle: page.title,
          sectionTitle: sec.title,
        });
      }
    }

    for (const ann of snapshot.annotations) {
      if (ann.deletedAt !== null) continue;
      const sc = activeScreensById.get(ann.screenId);
      if (!sc) continue;
      const meta = sectionMetaById.get(sc.sectionId);
      const unread = isAnnotationUnread(ann, seenAnnotations);
      if (unread) unreadIds.add(ann.id);
      items.push({
        annotation: ann,
        pageId: meta?.pageId ?? DEFAULT_PAGE_ID,
        pageTitle: meta?.pageTitle ?? "Page 1",
        sectionId: sc.sectionId,
        sectionTitle: meta?.sectionTitle ?? "",
        screenId: sc.id,
        screenTitle: sc.title,
        unread,
      });
    }
    return { unreadAnnotationIds: unreadIds, commentFeedItems: items };
  }, [pages, seenAnnotations, snapshot]);

  const totalUnreadCount = unreadAnnotationIds.size;

  const pageNavEntries = useMemo<readonly PageNavEntry[]>(() => {
    if (!snapshot) return [];
    const activeScreens = snapshot.screens.filter((s) => s.deletedAt === null);
    const allDeleted = snapshot.deletedScreens ?? [];
    return pages.map((page) => {
      if (isDividerPage(page)) {
        return {
          page,
          sections: [],
          screenCount: 0,
          openAnnotationCount: 0,
          unreadReplyCount: 0,
          unreadBySection: new Map<string, number>(),
          proposalCount: 0,
          proposalsBySection: new Map<string, number>(),
          deletedScreens: [],
        };
      }
      const sections = orderedSectionsForPage(snapshot, page.id);
      const sectionIds = new Set(sections.map((s) => s.id));
      const unreadBySection = new Map<string, number>();
      const proposalsBySection = new Map<string, number>();
      const deletedScreens = allDeleted.filter((sc) => sectionIds.has(sc.sectionId));
      let screenCount = 0;
      let openAnnotationCount = 0;
      let unreadReplyCount = 0;
      let proposalCount = 0;
      for (const sc of activeScreens) {
        if (!sectionIds.has(sc.sectionId)) continue;
        screenCount += 1;
        if (sc.proposal || (sc.states ?? []).some((st) => st.kind === "proposed")) {
          proposalCount += 1;
          proposalsBySection.set(sc.sectionId, (proposalsBySection.get(sc.sectionId) ?? 0) + 1);
        }
        const anns = annotationsByScreen.get(sc.id);
        if (anns) {
          for (const a of anns) {
            if (a.status === "open") openAnnotationCount += 1;
            if (unreadAnnotationIds.has(a.id)) {
              unreadReplyCount += 1;
              unreadBySection.set(sc.sectionId, (unreadBySection.get(sc.sectionId) ?? 0) + 1);
            }
          }
        }
      }
      return {
        page,
        sections,
        screenCount,
        openAnnotationCount,
        unreadReplyCount,
        unreadBySection,
        proposalCount,
        proposalsBySection,
        deletedScreens,
      };
    });
  }, [annotationsByScreen, pages, snapshot, unreadAnnotationIds]);

  const handleAnnotationViewed = useCallback(
    (annotationId: string) => {
      if (!snapshot) return;
      const ann = snapshot.annotations.find((a) => a.id === annotationId && a.deletedAt === null);
      if (!ann) return;
      const latestAt = latestAgentActivityAt(ann);
      if (!latestAt) return;
      updateSeenAnnotations((prev) => {
        if (prev[annotationId] && prev[annotationId] >= latestAt) return prev;
        return { ...prev, [annotationId]: latestAt };
      });
    },
    [snapshot, updateSeenAnnotations],
  );

  const handleMarkAllCommentsRead = useCallback(() => {
    if (!snapshot) return;
    updateSeenAnnotations((prev) => {
      let changed = false;
      const next: Record<string, string> = { ...prev };
      for (const ann of snapshot.annotations) {
        if (ann.deletedAt !== null) continue;
        const latestAt = latestAgentActivityAt(ann);
        if (latestAt && (!next[ann.id] || next[ann.id]! < latestAt)) {
          next[ann.id] = latestAt;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [snapshot, updateSeenAnnotations]);

  // Execute deferred screen jump right after a cross-page switch mounts the target CanvasView.
  useEffect(() => {
    const pendingId = pendingJumpScreenRef.current;
    if (!pendingId || !layout || viewMode.kind !== "canvas") return;
    if (!layout.byScreenId.has(pendingId)) return;
    pendingJumpScreenRef.current = null;
    setSelectedScreenId(pendingId);
    canvasHandleRef.current?.jumpToScreen(pendingId);
  }, [layout, resolvedPageId, viewMode.kind]);

  const handleJumpToComment = useCallback(
    (item: CommentFeedItem) => {
      handleAnnotationViewed(item.annotation.id);
      if (item.annotation.status === "resolved") {
        setShowResolved(true);
      }
      openAnnoNonceRef.current += 1;
      setOpenAnnotationRequest({
        annotationId: item.annotation.id,
        nonce: openAnnoNonceRef.current,
      });

      if (viewMode.kind === "focus") {
        if (item.pageId === resolvedPageId) {
          setSelectedScreenId(item.screenId);
          setViewMode((prev) =>
            prev.kind === "focus" ? { ...prev, screenId: item.screenId } : prev,
          );
          return;
        }
        setFocusCompareMode(null);
        setViewMode({ kind: "canvas" });
      }

      if (item.pageId !== resolvedPageId) {
        pendingJumpScreenRef.current = item.screenId;
        setRestoredCamera(null);
        setActivePageId(item.pageId);
        setActiveSectionId(item.sectionId);
        setActiveBeatIndex(0);
        setSelectedScreenId(item.screenId);
      } else {
        setSelectedScreenId(item.screenId);
        canvasHandleRef.current?.jumpToScreen(item.screenId);
      }
    },
    [handleAnnotationViewed, resolvedPageId, viewMode.kind],
  );

  const { openCount, resolvedCount } = useMemo(() => {
    const screenIds =
      viewMode.kind === "focus"
        ? new Set([viewMode.screenId])
        : new Set(orderedScreens.map((s) => s.id));
    let open = 0;
    let resolved = 0;
    for (const sid of screenIds) {
      for (const ann of annotationsByScreen.get(sid) ?? []) {
        if (ann.status === "resolved") resolved += 1;
        else open += 1;
      }
    }
    return { openCount: open, resolvedCount: resolved };
  }, [annotationsByScreen, orderedScreens, viewMode]);

  const handleToggleResolved = useCallback(() => setShowResolved((v) => !v), []);
  const handleResetTool = useCallback(() => setActiveTool("select"), []);
  const handleToggleSidebar = useCallback(() => {
    setSidebarPref(sidebarOpen ? "closed" : "open");
  }, [sidebarOpen]);

  const handleSelectBoard = useCallback(
    (nextId: string) => {
      setActiveBoardId(nextId);
      setActivePageId(null);
      setActiveSectionId(null);
      setViewMode({ kind: "canvas" });
      setSelectedScreenId(null);
      setRestoredCamera(null);
      setActiveStateByScreen({});
      onSelectBoard?.(nextId);
      onViewChange?.("canvas");
    },
    [onSelectBoard, onViewChange],
  );

  const handleOpenBoardsHub = useCallback(() => {
    if (snapshot) {
      const curCam = canvasHandleRef.current?.getCamera();
      if (curCam) {
        cameraByPageRef.current.set(`${snapshot.board.id}:${resolvedPageId}`, curCam);
      }
    }
    setViewMode({ kind: "boards" });
    onViewChange?.("boards");
    void refreshBoardLists();
  }, [onViewChange, refreshBoardLists, resolvedPageId, snapshot]);

  const handleCreateBoard = useCallback(
    async (name: string, description: string | null) => {
      if (!host.createBoard) return;
      const created = await host.createBoard({ name, description });
      await loadAll(created.id);
      setActivePageId(null);
      setActiveSectionId(null);
      setSelectedScreenId(null);
      setRestoredCamera(null);
      setActiveStateByScreen({});
      setViewMode({ kind: "canvas" });
      onSelectBoard?.(created.id);
      onViewChange?.("canvas");
    },
    [host, loadAll, onSelectBoard, onViewChange],
  );

  const handleRenameBoard = useCallback(
    async (targetBoardId: string, name: string) => {
      if (!host.renameBoard) return;
      const updated = await host.renameBoard(targetBoardId, name);
      setLoadState((prev) => {
        if (prev.kind !== "ready") return prev;
        return {
          ...prev,
          boards: prev.boards.map((b) =>
            b.id === updated.id ? { ...b, name: updated.name, updatedAt: updated.updatedAt } : b,
          ),
          snapshot:
            prev.snapshot && prev.snapshot.board.id === updated.id
              ? { ...prev.snapshot, board: updated }
              : prev.snapshot,
        };
      });
    },
    [host],
  );

  const handleArchiveBoard = useCallback(
    async (targetBoardId: string) => {
      if (!host.archiveBoard) return;
      await host.archiveBoard(targetBoardId);
      const nextWanted = activeBoardIdRef.current === targetBoardId ? null : activeBoardIdRef.current;
      await loadAll(nextWanted);
    },
    [host, loadAll],
  );

  const handleRestoreBoard = useCallback(
    async (targetBoardId: string) => {
      if (!host.restoreBoard) return;
      await host.restoreBoard(targetBoardId);
      await refreshBoardLists();
    },
    [host, refreshBoardLists],
  );

  const handleSelectPage = useCallback(
    (nextPageId: string) => {
      if (!snapshot || nextPageId === resolvedPageId) return;
      const curCam = canvasHandleRef.current?.getCamera();
      if (curCam) {
        cameraByPageRef.current.set(`${snapshot.board.id}:${resolvedPageId}`, curCam);
      }
      const saved = cameraByPageRef.current.get(`${snapshot.board.id}:${nextPageId}`) ?? null;
      setRestoredCamera(saved);
      setActivePageId(nextPageId);
      setActiveSectionId(null);
      setActiveBeatIndex(0);
      setSelectedScreenId(null);
    },
    [resolvedPageId, snapshot],
  );

  const handleCreatePage = useCallback(
    async (title: string) => {
      if (!snapshot || !host.createPage) return;
      const created = await host.createPage(snapshot.board.id, { title });
      setLoadState((prev) => {
        if (prev.kind !== "ready" || !prev.snapshot || prev.snapshot.board.id !== snapshot.board.id) {
          return prev;
        }
        const exists = (prev.snapshot.pages ?? []).some((p) => p.id === created.id);
        const nextPages = exists ? prev.snapshot.pages : [...(prev.snapshot.pages ?? []), created];
        const nextOrder = prev.snapshot.board.pageOrder.includes(created.id)
          ? prev.snapshot.board.pageOrder
          : [...prev.snapshot.board.pageOrder, created.id];
        return {
          ...prev,
          snapshot: {
            ...prev.snapshot,
            board: { ...prev.snapshot.board, pageOrder: nextOrder },
            pages: nextPages,
          },
        };
      });
      const curCam = canvasHandleRef.current?.getCamera();
      if (curCam) {
        cameraByPageRef.current.set(`${snapshot.board.id}:${resolvedPageId}`, curCam);
      }
      setRestoredCamera(null);
      setActivePageId(created.id);
      setActiveBeatIndex(0);
      setSelectedScreenId(null);
    },
    [host, resolvedPageId, snapshot],
  );

  const handleCreateStoryboard = useCallback(
    async (title: string, requestPrompt: string | null) => {
      if (!snapshot || !host.createPage) return;
      const created = await host.createPage(snapshot.board.id, {
        kind: "storyboard",
        title,
        requestPrompt,
        requestStatus: "pending",
      });
      setLoadState((prev) => {
        if (prev.kind !== "ready" || !prev.snapshot || prev.snapshot.board.id !== snapshot.board.id) {
          return prev;
        }
        const exists = (prev.snapshot.pages ?? []).some((p) => p.id === created.id);
        const nextPages = exists ? prev.snapshot.pages : [...(prev.snapshot.pages ?? []), created];
        const nextOrder = prev.snapshot.board.pageOrder.includes(created.id)
          ? prev.snapshot.board.pageOrder
          : [...prev.snapshot.board.pageOrder, created.id];
        return {
          ...prev,
          snapshot: {
            ...prev.snapshot,
            board: { ...prev.snapshot.board, pageOrder: nextOrder },
            pages: nextPages,
          },
        };
      });
      if (host.dispatchStoryboardRequest) {
        void host.dispatchStoryboardRequest(created).catch(() => {});
      }
      const curCam = canvasHandleRef.current?.getCamera();
      if (curCam) {
        cameraByPageRef.current.set(`${snapshot.board.id}:${resolvedPageId}`, curCam);
      }
      setRestoredCamera(null);
      setActivePageId(created.id);
      setActiveBeatIndex(0);
      setSelectedScreenId(null);
    },
    [host, resolvedPageId, snapshot],
  );

  const jumpToBeat = useCallback(
    (index: number) => {
      if (orderedScreens.length === 0) return;
      const clamped = Math.max(0, Math.min(orderedScreens.length - 1, index));
      const target = orderedScreens[clamped];
      if (!target) return;
      setActiveBeatIndex(clamped);
      setSelectedScreenId(target.id);
      canvasHandleRef.current?.jumpToScreen(target.id);
    },
    [orderedScreens],
  );

  // ArrowLeft / ArrowRight step cleanly through Storyboard beats in Canvas mode.
  useEffect(() => {
    if (!isActiveStoryboard || viewMode.kind !== "canvas" || orderedScreens.length === 0 || connectOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        jumpToBeat(activeBeatIndex + 1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        jumpToBeat(activeBeatIndex - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeBeatIndex, connectOpen, isActiveStoryboard, jumpToBeat, orderedScreens.length, viewMode.kind]);

  const handleFocusScreen = useCallback((screenId: string, returnCamera: Camera) => {
    setSelectedScreenId(screenId);
    setFocusCompareMode(null);
    setViewMode({ kind: "focus", screenId, returnCamera });
  }, []);

  const handleCompareProposed = useCallback(
    (screenId: string, stateId: string, returnCamera: Camera) => {
      setSelectedScreenId(screenId);
      setActiveStateByScreen((prev) => ({ ...prev, [screenId]: stateId }));
      setFocusCompareMode("split");
      setViewMode({ kind: "focus", screenId, returnCamera });
    },
    [],
  );

  const handleExitFocus = useCallback(() => {
    setFocusCompareMode(null);
    setViewMode((prev) => {
      if (prev.kind === "focus") {
        setRestoredCamera(prev.returnCamera);
      }
      return { kind: "canvas" };
    });
  }, []);

  const handleStepFocus = useCallback((screenId: string) => {
    setSelectedScreenId(screenId);
    setViewMode((prev) =>
      prev.kind === "focus" ? { ...prev, screenId } : { kind: "focus", screenId, returnCamera: { x: 0, y: 0, zoom: 1 } },
    );
  }, []);

  const handleSelectScreenState = useCallback(
    (screenId: string, stateId: string | null, targetScreenId?: string | null) => {
      if (targetScreenId) {
        if (viewMode.kind === "focus") {
          handleStepFocus(targetScreenId);
        } else {
          setSelectedScreenId(targetScreenId);
          canvasHandleRef.current?.jumpToScreen(targetScreenId);
        }
        return;
      }
      setActiveStateByScreen((prev) => ({
        ...prev,
        [screenId]: stateId,
      }));
      // When the screen has proposed options, persist the human's choice so it stays on front across reloads
      // and connected agents / Plannotator Inbox can read `screen.decision.pickedStateId`.
      if (host.pickScreenOption && snapshot) {
        const sc = snapshot.screens.find((s) => s.id === screenId);
        const states = sc?.states ?? [];
        const hasProposed = states.some((s) => s.kind === "proposed");
        const chosen = stateId ? states.find((s) => s.id === stateId) : null;
        if (hasProposed && (stateId === null || chosen?.kind === "proposed")) {
          void host.pickScreenOption(screenId, stateId ?? "current").catch(() => {});
        }
      }
    },
    [handleStepFocus, host, snapshot, viewMode.kind],
  );

  const focusedScreen =
    viewMode.kind === "focus"
      ? orderedScreens.find((s) => s.id === viewMode.screenId) ?? null
      : null;

  return (
    <div
      className={`lb-root ${theme === "dark" ? "lb-dark" : "lb-light"}`}
      data-liveboard-root=""
      data-liveboard-theme={theme}
      data-liveboard-mode={viewMode.kind}
      data-hide-shortcuts={showShortcuts ? undefined : "1"}
    >
      {loadState.kind === "loading" && (
        <div className="lb-empty-state">
          <p className="lb-empty-title">Loading Liveboard…</p>
        </div>
      )}

      {loadState.kind === "error" && (
        <div className="lb-empty-state">
          <p className="lb-empty-title">Unable to load board</p>
          <p className="lb-empty-body">{loadState.message}</p>
          <button
            type="button"
            className="lb-btn"
            onClick={() => void loadAll(activeBoardId)}
          >
            Try again
          </button>
        </div>
      )}

      {loadState.kind === "ready" && viewMode.kind === "boards" && (
        <BoardsHub
          boards={boards}
          archivedBoards={archivedBoards}
          activeBoardId={activeBoardId}
          assetUrl={(hash) => host.assetUrl(hash)}
          onOpenBoard={handleSelectBoard}
          onCreateBoard={host.createBoard ? handleCreateBoard : undefined}
          onRenameBoard={host.renameBoard ? handleRenameBoard : undefined}
          onArchiveBoard={host.archiveBoard ? handleArchiveBoard : undefined}
          onRestoreBoard={host.restoreBoard ? handleRestoreBoard : undefined}
          onOpenConnectAgents={host.getAgentConnections ? () => setConnectOpen(true) : undefined}
          connectedAgents={connectedAgents}
          showShortcuts={showShortcuts}
          onToggleShortcuts={handleToggleShortcuts}
          theme={theme}
          onThemeChange={onThemeChange}
        />
      )}

      {loadState.kind === "ready" && viewMode.kind !== "boards" && !snapshot && (
        <div className="lb-empty-state" data-liveboard-empty="">
          <h1 className="lb-empty-title">No boards yet</h1>
          <p className="lb-empty-body">
            Connect your coding agent to capture screens automatically, or create a board right
            here. Screens appear live as they arrive.
          </p>
          <div className="lb-empty-actions">
            {host.createBoard && (
              <button
                type="button"
                className="lb-hub-new-btn"
                data-empty-new-board-btn=""
                onClick={handleOpenBoardsHub}
              >
                <IconPlus size={14} />
                <span>Create a board</span>
              </button>
            )}
            {host.getAgentConnections && (
              <button
                type="button"
                className="lb-cpill lb-empty-connect-btn"
                data-connect-agents-btn=""
                onClick={() => setConnectOpen(true)}
              >
                <span className="lb-cpill-ags" aria-hidden="true">
                  {CONNECT_PILL_AGENTS.map((agentId) => (
                    <span key={agentId} className="lb-cpill-ag">
                      <AgentIcon agent={agentId} size={15} />
                    </span>
                  ))}
                </span>
                <span className="lb-cpill-l">Connect agents</span>
              </button>
            )}
          </div>
          <pre className="lb-empty-code">
            {`liveboard board create --name "My App"\nliveboard capture --board <id> --url http://localhost:3000`}
          </pre>
        </div>
      )}

      {loadState.kind === "ready" && viewMode.kind !== "boards" && snapshot && layout && (
        <>
          {viewMode.kind === "canvas" && (
            <div className="lb-canvas-shell">
              {sidebarOpen && (
                <PagesSidebar
                  boardName={snapshot.board.name}
                  boardId={snapshot.board.id}
                  boards={boards}
                  entries={pageNavEntries}
                  activePageId={resolvedPageId}
                  activeSectionId={activeSectionId}
                  canCreatePage={Boolean(host.createPage)}
                  onSelectBoard={handleSelectBoard}
                  onOpenBoardsHub={handleOpenBoardsHub}
                  onCreateBoard={host.createBoard ? handleCreateBoard : undefined}
                  onRenameBoard={host.renameBoard ? handleRenameBoard : undefined}
                  onSelectPage={handleSelectPage}
                  onJumpToSection={(sectionId) => {
                    setActiveSectionId(sectionId);
                    canvasHandleRef.current?.jumpToSection(sectionId);
                  }}
                  onRestoreScreen={
                    host.restoreScreen
                      ? (screenId) => {
                          void host.restoreScreen!(screenId);
                        }
                      : undefined
                  }
                  onCreatePage={host.createPage ? handleCreatePage : undefined}
                  onCreateStoryboard={host.createPage ? handleCreateStoryboard : undefined}
                  onOpenConnectAgents={
                    host.getAgentConnections ? () => setConnectOpen(true) : undefined
                  }
                  connectedAgents={connectedAgents}
                  showShortcuts={showShortcuts}
                  onToggleShortcuts={handleToggleShortcuts}
                  theme={theme}
                  onThemeChange={onThemeChange}
                  onCollapse={() => setSidebarPref("closed")}
                />
              )}

              <div className="lb-stage-wrap">
                <header className="lb-hud-top" data-liveboard-toolbar="">
                  {!sidebarOpen ? (
                    <div className="lb-hud-group">
                      <button
                        type="button"
                        className="lb-icon-btn"
                        data-boards-home-btn=""
                        aria-label="All boards"
                        title="All boards"
                        onClick={handleOpenBoardsHub}
                      >
                        <IconHome size={14} />
                      </button>
                      <button
                        type="button"
                        className="lb-icon-btn"
                        data-sidebar-toggle=""
                        aria-label="Show pages sidebar"
                        title="Show pages ([)"
                        onClick={handleToggleSidebar}
                      >
                        <IconSidebarLeftOpen size={15} />
                      </button>
                      <button
                        type="button"
                        className="lb-hud-board-pill"
                        data-board-name=""
                        title="All boards"
                        onClick={handleOpenBoardsHub}
                      >
                        {snapshot.board.name}
                      </button>
                      {hasMultiplePages && activePage && (
                        <>
                          <span className="lb-divider" aria-hidden="true" />
                          <span className="lb-board-name" data-active-page-name="">
                            {activePage.title}
                          </span>
                        </>
                      )}
                    </div>
                  ) : (
                    <div aria-hidden="true" />
                  )}

                  {isActiveStoryboard && orderedScreens.length > 0 && (
                    <nav
                      className="lb-storyboard-stepper"
                      data-storyboard-stepper=""
                      aria-label="Storyboard beats"
                    >
                      <button
                        type="button"
                        className="lb-icon-btn lb-stepper-arrow"
                        data-stepper-prev=""
                        aria-label="Previous beat"
                        disabled={activeBeatIndex <= 0}
                        onClick={() => jumpToBeat(activeBeatIndex - 1)}
                      >
                        <IconChevron size={13} style={{ transform: "rotate(90deg)" }} />
                      </button>
                      <div className="lb-stepper-beats">
                        {orderedScreens.map((sc, idx) => (
                          <button
                            key={sc.id}
                            type="button"
                            className={`lb-stepper-pill ${idx === activeBeatIndex ? "lb-stepper-pill-active" : ""}`}
                            data-stepper-beat={idx}
                            onClick={() => jumpToBeat(idx)}
                          >
                            <span className="lb-stepper-num">{idx + 1}</span>
                            <span className="lb-stepper-label">{sc.title}</span>
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="lb-icon-btn lb-stepper-arrow"
                        data-stepper-next=""
                        aria-label="Next beat"
                        disabled={activeBeatIndex >= orderedScreens.length - 1}
                        onClick={() => jumpToBeat(activeBeatIndex + 1)}
                      >
                        <IconChevron size={13} style={{ transform: "rotate(-90deg)" }} />
                      </button>
                    </nav>
                  )}

                  <div className="lb-hud-group">
                    {!sidebarOpen && host.getAgentConnections && (
                      <button
                        type="button"
                        className="lb-cpill lb-cpill-compact"
                        data-connect-agents-btn=""
                        onClick={() => setConnectOpen(true)}
                      >
                        <span className="lb-cpill-ags" aria-hidden="true">
                          {CONNECT_PILL_AGENTS.map((agentId) => (
                            <span
                              key={agentId}
                              className="lb-cpill-ag"
                              data-connect-pill-icon={agentId}
                            >
                              <AgentIcon agent={agentId} size={14} />
                            </span>
                          ))}
                        </span>
                        <span className="lb-cpill-l">Connect agents</span>
                        {connectedAgents.length > 0 && (
                          <span className="lb-sidebar-connect-pill" data-connected-agents-count="">
                            <span className="lb-sidebar-connect-dot" aria-hidden="true" />
                            {connectedAgents.length}
                          </span>
                        )}
                      </button>
                    )}
                    <div className="lb-btn-group">
                      <button
                        type="button"
                        className="lb-icon-btn"
                        aria-label="Zoom out"
                        title="Zoom out (⌘-)"
                        onClick={() => canvasHandleRef.current?.zoomOut()}
                      >
                        <IconMinus size={14} />
                      </button>
                      <span
                        ref={zoomReadoutRef}
                        className="lb-zoom-readout"
                        data-zoom-readout=""
                      >
                        100%
                      </span>
                      <button
                        type="button"
                        className="lb-icon-btn"
                        aria-label="Zoom in"
                        title="Zoom in (⌘+)"
                        onClick={() => canvasHandleRef.current?.zoomIn()}
                      >
                        <IconPlus size={14} />
                      </button>
                      <button
                        type="button"
                        className="lb-icon-btn"
                        aria-label="Fit board"
                        title="Fit page (⌘0)"
                        data-fit-btn=""
                        onClick={() => canvasHandleRef.current?.fitAll()}
                      >
                        <IconArrowsExpand size={14} />
                      </button>
                    </div>

                    {!sidebarOpen && (
                      <div ref={hudSettingsRef} className="lb-settings-anchor">
                        <button
                          type="button"
                          className={`lb-icon-btn ${hudSettingsOpen ? "lb-icon-btn-active" : ""}`}
                          data-settings-btn=""
                          aria-label="Settings"
                          aria-expanded={hudSettingsOpen}
                          title="Settings"
                          onClick={() => setHudSettingsOpen((v) => !v)}
                        >
                          <IconGear size={14} />
                        </button>
                        {hudSettingsOpen && (
                          <div
                            className="lb-settings-popover lb-settings-popover-right"
                            data-settings-popover=""
                            role="dialog"
                            aria-label="Liveboard settings"
                          >
                            <div className="lb-settings-title">Settings</div>
                            <label className="lb-settings-row">
                              <span className="lb-settings-label">
                                <span>Keyboard shortcuts</span>
                                <span className="lb-settings-sub">Show keycaps on toolbar &amp; controls</span>
                              </span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={showShortcuts}
                                data-setting-shortcuts=""
                                className={`lb-switch ${showShortcuts ? "lb-switch-on" : ""}`}
                                onClick={handleToggleShortcuts}
                              >
                                <span className="lb-switch-thumb" aria-hidden="true" />
                              </button>
                            </label>
                          </div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      className={`lb-icon-btn lb-comments-toggle-btn ${commentsOpen ? "lb-icon-btn-active" : ""} ${totalUnreadCount > 0 ? "lb-comments-toggle-unread" : ""}`}
                      data-comments-toggle=""
                      aria-label={
                        totalUnreadCount > 0
                          ? `Comments (${totalUnreadCount} unread agent replies)`
                          : "Comments"
                      }
                      aria-pressed={commentsOpen}
                      title={
                        totalUnreadCount > 0
                          ? `Comments (${totalUnreadCount} new)`
                          : "Comments panel"
                      }
                      onClick={() => setCommentsOpen((v) => !v)}
                    >
                      <IconComment size={14} />
                      {totalUnreadCount > 0 && (
                        <span className="lb-hud-unread-badge" data-hud-unread-count="">
                          {totalUnreadCount}
                        </span>
                      )}
                    </button>

                    {onThemeChange && (
                      <button
                        type="button"
                        className="lb-icon-btn"
                        data-theme-toggle=""
                        aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                        title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                        onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
                      >
                        {theme === "dark" ? <IconSun size={14} /> : <IconMoon size={14} />}
                      </button>
                    )}
                  </div>
                </header>

                <CanvasView
                  key={`${snapshot.board.id}:${resolvedPageId}`}
                  layout={layout}
                  activePageId={currentPageKey}
                  annotationsByScreen={annotationsByScreen}
                  activityByScreen={activityByScreen}
                  activeActivities={boardActivities}
                  activeStateByScreen={activeStateByScreen}
                  activeTool={activeTool}
                  drawColor={drawColor}
                  showResolved={showResolved}
                  host={host}
                  selectedScreenId={selectedScreenId}
                  initialCamera={restoredCamera}
                  zoomReadoutRef={zoomReadoutRef}
                  handleRef={canvasHandleRef}
                  onSelectScreen={setSelectedScreenId}
                  onFocusScreen={handleFocusScreen}
                  onCompareProposed={handleCompareProposed}
                  onSelectScreenState={handleSelectScreenState}
                  onActiveSectionChange={setActiveSectionId}
                  connectedAgents={connectedAgents}
                  unreadAnnotationIds={unreadAnnotationIds}
                  openAnnotationRequest={openAnnotationRequest}
                  onAnnotationViewed={handleAnnotationViewed}
                />

                {orderedScreens.length === 0 && !hasGhostOnCurrentPage && (
                  <div
                    className="lb-empty-state"
                    data-page-empty=""
                    data-storyboard-empty={isActiveStoryboard ? activePage?.id : undefined}
                  >
                    {isActiveStoryboard && activePage ? (
                      <div className="lb-sb-request-card">
                        <div className="lb-sb-request-kicker">
                          <span className="lb-sb-request-dot" aria-hidden="true" />
                          <span>Waiting for agent to build storyboard</span>
                        </div>
                        <h2 className="lb-empty-title">{activePage.title}</h2>
                        {activePage.requestPrompt ? (
                          <p className="lb-sb-request-prompt">{activePage.requestPrompt}</p>
                        ) : (
                          <p className="lb-empty-body">
                            Copy the prompt below and paste it into your connected agent, or ask
                            your agent directly over MCP to capture beats onto this storyboard.
                          </p>
                        )}
                        <div className="lb-sb-request-actions">
                          <button
                            type="button"
                            className="lb-prompt-pill lb-prompt-pill-featured"
                            data-copy-storyboard-prompt=""
                            onClick={() => {
                              const prompt = buildStoryboardAgentPrompt(
                                snapshot.board.name,
                                activePage,
                              );
                              void copyToClipboard(prompt).then((ok) => {
                                if (ok) {
                                  setCopiedStoryboardId(activePage.id);
                                  window.setTimeout(() => {
                                    setCopiedStoryboardId((cur) =>
                                      cur === activePage.id ? null : cur,
                                    );
                                  }, 1800);
                                }
                              });
                            }}
                          >
                            {copiedStoryboardId === activePage.id ? (
                              <IconCheck size={13} />
                            ) : (
                              <IconCopy size={13} />
                            )}
                            <span>
                              {copiedStoryboardId === activePage.id
                                ? "Copied prompt for agent"
                                : "Copy prompt for agent"}
                            </span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="lb-empty-title">{activePage?.title ?? "Canvas ready"}</p>
                        <p className="lb-empty-body">
                          Connect your agent or ask it to capture pages, build a storyboard, or
                          drop an HTML prototype — screens stream right onto this canvas.
                        </p>
                        {connectedAgents.length === 0 && host.getAgentConnections && (
                          <button
                            type="button"
                            className="lb-cpill lb-empty-connect-btn"
                            data-connect-agents-btn=""
                            onClick={() => setConnectOpen(true)}
                          >
                            <span className="lb-cpill-ags" aria-hidden="true">
                              {CONNECT_PILL_AGENTS.map((agentId) => (
                                <span key={agentId} className="lb-cpill-ag">
                                  <AgentIcon agent={agentId} size={15} />
                                </span>
                              ))}
                            </span>
                            <span className="lb-cpill-l">Connect agents</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}

                {primaryActivity && (
                  <div
                    className={`lb-agent-hud ${primaryActivity.kind === "deleting" ? "lb-agent-hud-deleting" : ""}`}
                    data-agent-presence-hud=""
                    data-agent-activity-kind={primaryActivity.kind ?? "updating"}
                    role="status"
                    aria-live="polite"
                  >
                    <AgentMatrixGlyph />
                    <span className="lb-agent-hud-label">{primaryActivity.label}</span>
                    {boardActivities.length > 1 && (
                      <span className="lb-agent-hud-more">+{boardActivities.length - 1}</span>
                    )}
                    {primaryActivityPage && (
                      <button
                        type="button"
                        className="lb-agent-hud-jump"
                        onClick={() => handleSelectPage(primaryActivityPage.id)}
                      >
                        on {primaryActivityPage.title}
                      </button>
                    )}
                  </div>
                )}

                {host.createAnnotation && (
                  <ToolPill
                    activeTool={activeTool}
                    drawColor={drawColor}
                    openCount={openCount}
                    resolvedCount={resolvedCount}
                    unreadCount={totalUnreadCount}
                    commentsOpen={commentsOpen}
                    showResolved={showResolved}
                    onSelectTool={setActiveTool}
                    onSelectColor={setDrawColor}
                    onToggleResolved={handleToggleResolved}
                    onToggleComments={() => setCommentsOpen((v) => !v)}
                  />
                )}
              </div>

              {commentsOpen && (
                <CommentsPanel
                  items={commentFeedItems}
                  activePageId={resolvedPageId}
                  connectedAgents={connectedAgents}
                  onJumpToComment={handleJumpToComment}
                  onMarkAllRead={handleMarkAllCommentsRead}
                  onClose={() => setCommentsOpen(false)}
                />
              )}
            </div>
          )}

          {viewMode.kind === "focus" && focusedScreen && (
            <>
              <FocusView
                screen={focusedScreen}
                screens={orderedScreens}
                activeStateId={activeStateByScreen[focusedScreen.id]}
                initialCompareMode={focusCompareMode}
                annotations={annotationsByScreen.get(focusedScreen.id) ?? []}
                activity={activityByScreen.get(focusedScreen.id) ?? null}
                activeTool={activeTool}
                drawColor={drawColor}
                showResolved={showResolved}
                host={host}
                onExit={handleExitFocus}
                onStepScreen={handleStepFocus}
                onSelectState={(stateId, targetScreenId) =>
                  handleSelectScreenState(focusedScreen.id, stateId, targetScreenId)
                }
                onResetTool={handleResetTool}
                connectedAgents={connectedAgents}
                unreadAnnotationIds={unreadAnnotationIds}
                openAnnotationRequest={openAnnotationRequest}
                onAnnotationViewed={handleAnnotationViewed}
              />
              {host.createAnnotation && (
                <ToolPill
                  activeTool={activeTool}
                  drawColor={drawColor}
                  openCount={openCount}
                  resolvedCount={resolvedCount}
                  unreadCount={totalUnreadCount}
                  commentsOpen={commentsOpen}
                  showResolved={showResolved}
                  onSelectTool={setActiveTool}
                  onSelectColor={setDrawColor}
                  onToggleResolved={handleToggleResolved}
                  onToggleComments={() => setCommentsOpen((v) => !v)}
                />
              )}
            </>
          )}
        </>
      )}
      {connectOpen && host.getAgentConnections && (
        <ConnectAgentsModal
          host={host}
          onClose={() => setConnectOpen(false)}
          onStatusUpdated={handleAgentStatusUpdated}
        />
      )}
    </div>
  );
}
