// Standalone host adapter for LiveboardSurface.
// All HTTP, EventSource, and URL handling lives here — never inside @liveboard/ui.

import type {
  AgentConnectionsStatus,
  AgentHarnessId,
  Board,
  BoardSnapshot,
  BoardSummary,
  CreateAnnotationInput,
  LiveboardEvent,
  LiveboardHost,
  Page,
  PageKind,
  Screen,
  ScreenActivity,
  ScreenAnnotation,
  ViewerFocus,
} from "@liveboard/core";

export function createStandaloneHost(baseUrl = ""): LiveboardHost {
  const prefix = baseUrl.replace(/\/+$/u, "");
  const activityListeners = new Set<(active: readonly ScreenActivity[]) => void>();
  let latestActivity: readonly ScreenActivity[] = [];

  return {
    async listBoards(): Promise<readonly BoardSummary[]> {
      const res = await fetch(`${prefix}/api/liveboard/boards`);
      if (!res.ok) throw new Error(`Failed to list boards (HTTP ${res.status})`);
      const data = (await res.json()) as { boards: BoardSummary[] };
      return data.boards;
    },

    async listArchivedBoards(): Promise<readonly BoardSummary[]> {
      const res = await fetch(`${prefix}/api/liveboard/boards`);
      if (!res.ok) throw new Error(`Failed to list boards (HTTP ${res.status})`);
      const data = (await res.json()) as { archivedBoards?: BoardSummary[] };
      return Array.isArray(data.archivedBoards) ? data.archivedBoards : [];
    },

    async loadBoard(boardId: string): Promise<BoardSnapshot> {
      const res = await fetch(`${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}`);
      if (!res.ok) throw new Error(`Failed to load board "${boardId}" (HTTP ${res.status})`);
      return (await res.json()) as BoardSnapshot;
    },

    async createBoard(input: {
      readonly name: string;
      readonly description?: string | null;
    }): Promise<Board> {
      const res = await fetch(`${prefix}/api/liveboard/boards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`Failed to create board (HTTP ${res.status})`);
      const data = (await res.json()) as { board: Board };
      return data.board;
    },

    async renameBoard(boardId: string, name: string): Promise<Board> {
      const res = await fetch(`${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) throw new Error(`Failed to rename board (HTTP ${res.status})`);
      const data = (await res.json()) as { board: Board };
      return data.board;
    },

    async archiveBoard(boardId: string): Promise<Board> {
      const res = await fetch(`${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`Failed to archive board (HTTP ${res.status})`);
      const data = (await res.json()) as { board: Board };
      return data.board;
    },

    async restoreBoard(boardId: string): Promise<Board> {
      const res = await fetch(
        `${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}/restore`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Failed to restore board (HTTP ${res.status})`);
      const data = (await res.json()) as { board: Board };
      return data.board;
    },

    subscribe(
      afterSeq: number,
      listener: (event: LiveboardEvent) => void,
      onReconnect?: () => void,
    ): () => void {
      let openedOnce = false;
      const es = new EventSource(`${prefix}/api/liveboard/events?cursor=${afterSeq}`);

      const handleEvent = (raw: MessageEvent<string>) => {
        try {
          const parsed = JSON.parse(raw.data) as LiveboardEvent;
          listener(parsed);
        } catch {
          // ignore malformed frame
        }
      };

      es.addEventListener("ready", () => {
        if (openedOnce) onReconnect?.();
        openedOnce = true;
      });
      es.addEventListener("board", handleEvent);
      es.addEventListener("page", handleEvent);
      es.addEventListener("section", handleEvent);
      es.addEventListener("screen", handleEvent);
      es.addEventListener("annotation", handleEvent);
      es.addEventListener("activity", (raw: MessageEvent<string>) => {
        try {
          const parsed = JSON.parse(raw.data) as { activeScreens?: ScreenActivity[] };
          if (Array.isArray(parsed.activeScreens)) {
            latestActivity = parsed.activeScreens;
            for (const fn of activityListeners) fn(latestActivity);
          }
        } catch {
          // ignore malformed frame
        }
      });

      return () => {
        es.close();
      };
    },

    assetUrl(hash: string): string {
      return `${prefix}/api/liveboard/assets/${hash}.png`;
    },

    htmlUrl(hash: string): string {
      return `${prefix}/api/liveboard/assets/${hash}.html`;
    },

    openExternalUrl(url: string): void {
      window.open(url, "_blank", "noopener,noreferrer");
    },

    async createAnnotation(
      boardId: string,
      input: CreateAnnotationInput,
    ): Promise<ScreenAnnotation> {
      const res = await fetch(
        `${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}/screens/${encodeURIComponent(input.screenId)}/annotations`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) throw new Error(`Failed to create annotation (HTTP ${res.status})`);
      const data = (await res.json()) as { annotation: ScreenAnnotation };
      return data.annotation;
    },

    async replyAnnotation(
      annotationId: string,
      input: { readonly author?: string; readonly body: string },
    ): Promise<ScreenAnnotation> {
      const res = await fetch(
        `${prefix}/api/liveboard/annotations/${encodeURIComponent(annotationId)}/replies`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) throw new Error(`Failed to reply (HTTP ${res.status})`);
      const data = (await res.json()) as { annotation: ScreenAnnotation };
      return data.annotation;
    },

    async setAnnotationStatus(
      annotationId: string,
      status: "open" | "resolved",
    ): Promise<ScreenAnnotation> {
      const res = await fetch(
        `${prefix}/api/liveboard/annotations/${encodeURIComponent(annotationId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status }),
        },
      );
      if (!res.ok) throw new Error(`Failed to update annotation (HTTP ${res.status})`);
      const data = (await res.json()) as { annotation: ScreenAnnotation };
      return data.annotation;
    },

    async deleteAnnotation(annotationId: string): Promise<ScreenAnnotation> {
      const res = await fetch(
        `${prefix}/api/liveboard/annotations/${encodeURIComponent(annotationId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(`Failed to delete annotation (HTTP ${res.status})`);
      const data = (await res.json()) as { annotation: ScreenAnnotation };
      return data.annotation;
    },

    async createPage(
      boardId: string,
      input: {
        readonly title: string;
        readonly description?: string | null;
        readonly kind?: PageKind;
        readonly requestPrompt?: string | null;
        readonly requestStatus?: "pending" | "ready" | null;
      },
    ): Promise<Page> {
      const res = await fetch(
        `${prefix}/api/liveboard/boards/${encodeURIComponent(boardId)}/pages`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if (!res.ok) throw new Error(`Failed to create page (HTTP ${res.status})`);
      const data = (await res.json()) as { page: Page };
      return data.page;
    },

    async renamePage(pageId: string, title: string): Promise<Page> {
      const res = await fetch(
        `${prefix}/api/liveboard/pages/${encodeURIComponent(pageId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title }),
        },
      );
      if (!res.ok) throw new Error(`Failed to rename page (HTTP ${res.status})`);
      const data = (await res.json()) as { page: Page };
      return data.page;
    },

    reportFocus(focus: Omit<ViewerFocus, "updatedAt">): void {
      void fetch(`${prefix}/api/liveboard/focus`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(focus),
      })
        .then((res) => res.arrayBuffer())
        .catch(() => {
          // Best-effort presence ping; never disrupt canvas UX.
        });
    },

    subscribeActivity(listener: (active: readonly ScreenActivity[]) => void): () => void {
      activityListeners.add(listener);
      if (latestActivity.length > 0) listener(latestActivity);
      return () => {
        activityListeners.delete(listener);
      };
    },

    async recaptureScreen(screenId: string): Promise<Screen> {
      const res = await fetch(
        `${prefix}/api/liveboard/screens/${encodeURIComponent(screenId)}/recapture`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Failed to refresh screen (HTTP ${res.status})`);
      const data = (await res.json()) as { screen: Screen };
      return data.screen;
    },

    async deleteScreen(screenId: string): Promise<Screen> {
      const res = await fetch(
        `${prefix}/api/liveboard/screens/${encodeURIComponent(screenId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(`Failed to delete screen (HTTP ${res.status})`);
      const data = (await res.json()) as { screen: Screen };
      return data.screen;
    },

    async restoreScreen(screenId: string): Promise<Screen> {
      const res = await fetch(
        `${prefix}/api/liveboard/screens/${encodeURIComponent(screenId)}/restore`,
        { method: "POST" },
      );
      if (!res.ok) throw new Error(`Failed to restore screen (HTTP ${res.status})`);
      const data = (await res.json()) as { screen: Screen };
      return data.screen;
    },

    async pickScreenOption(screenId: string, pickedStateId: string | null): Promise<Screen> {
      const res = await fetch(
        `${prefix}/api/liveboard/screens/${encodeURIComponent(screenId)}/decision`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pickedStateId }),
        },
      );
      if (!res.ok) throw new Error(`Failed to save screen choice (HTTP ${res.status})`);
      const data = (await res.json()) as { screen: Screen };
      return data.screen;
    },

    async getAgentConnections(): Promise<AgentConnectionsStatus> {
      const res = await fetch(`${prefix}/api/liveboard/mcp/status`);
      if (!res.ok) throw new Error(`Failed to load agent status (HTTP ${res.status})`);
      return (await res.json()) as AgentConnectionsStatus;
    },

    async installAgentMcp(
      agentId: AgentHarnessId,
      transport: "stdio" | "http" = "stdio",
    ): Promise<AgentConnectionsStatus> {
      const res = await fetch(`${prefix}/api/liveboard/mcp/install`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agentId, transport }),
      });
      if (!res.ok) throw new Error(`Failed to install MCP for ${agentId} (HTTP ${res.status})`);
      const data = (await res.json()) as { status: AgentConnectionsStatus };
      return data.status;
    },
  };
}
