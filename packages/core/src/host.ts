// Host-neutral contract for Liveboard UI.
// Just like Plannotator's ShapeHost, LiveboardSurface never calls fetch, EventSource,
// WebSocket, location, document.cookie, or localStorage directly — the host injects this seam.
import type {
  AgentConnectionsStatus,
  AgentHarnessId,
  Board,
  BoardSnapshot,
  BoardSummary,
  LiveboardEvent,
  MarkupElement,
  Page,
  PageKind,
  Point,
  Screen,
  ScreenActivity,
  ScreenAnnotation,
  ViewerFocus,
} from "./types.ts";

export interface CreateAnnotationInput {
  readonly screenId: string;
  readonly anchor: Point;
  readonly author?: string;
  readonly body: string;
  readonly markup?: readonly MarkupElement[];
}

export interface LiveboardHost {
  listBoards(): Promise<readonly BoardSummary[]>;
  /** List soft-archived boards for the Boards Hub "Archived" view (optional for older servers). */
  listArchivedBoards?(): Promise<readonly BoardSummary[]>;
  loadBoard(boardId: string): Promise<BoardSnapshot>;
  /** Create, rename, archive, or restore boards directly from the Figma-style Boards Hub & switcher. */
  createBoard?(input: {
    readonly name: string;
    readonly description?: string | null;
  }): Promise<Board>;
  renameBoard?(boardId: string, name: string): Promise<Board>;
  archiveBoard?(boardId: string): Promise<Board>;
  restoreBoard?(boardId: string): Promise<Board>;
  /** Subscribe to live server events from `afterSeq`; returns unsubscribe function. */
  subscribe(
    afterSeq: number,
    listener: (event: LiveboardEvent) => void,
    onReconnect?: () => void,
  ): () => void;
  /** Resolve a content-addressed image hash to a loadable URL. */
  assetUrl(hash: string): string;
  /** Resolve a content-addressed HTML prototype hash to a loadable iframe URL. */
  htmlUrl?(hash: string): string;
  /** Open a screen's live URL externally (default host uses window.open). */
  openExternalUrl?(url: string): void;
  /** Slice 2: Plannotator message-bubble annotations & direct image markup. */
  createAnnotation?(
    boardId: string,
    input: CreateAnnotationInput,
  ): Promise<ScreenAnnotation>;
  replyAnnotation?(
    annotationId: string,
    input: { readonly author?: string; readonly body: string },
  ): Promise<ScreenAnnotation>;
  setAnnotationStatus?(
    annotationId: string,
    status: "open" | "resolved",
  ): Promise<ScreenAnnotation>;
  deleteAnnotation?(annotationId: string): Promise<ScreenAnnotation>;
  /** Create or rename Pages & Storyboards inside a board (enables the + buttons in the sidebar). */
  createPage?(
    boardId: string,
    input: {
      readonly title: string;
      readonly description?: string | null;
      readonly kind?: PageKind;
      readonly requestPrompt?: string | null;
      readonly requestStatus?: "pending" | "ready" | null;
    },
  ): Promise<Page>;
  renamePage?(pageId: string, title: string): Promise<Page>;
  /** Optional push/wake hook (injected by Plannotator Inbox) when the user requests a new storyboard from the UI. */
  dispatchStoryboardRequest?(page: Page): Promise<boolean>;
  /** Report what Page/Screen/Bubble the human is currently viewing (best-effort, non-blocking). */
  reportFocus?(focus: Omit<ViewerFocus, "updatedAt">): void;
  /** Subscribe to live server-owned working indicators (e.g. screen capture/refresh in progress). */
  subscribeActivity?(listener: (active: readonly ScreenActivity[]) => void): () => void;
  /** Re-run a screen's saved captureSpec in place without moving it or deleting annotations. */
  recaptureScreen?(screenId: string): Promise<Screen>;
  /** Soft-delete a screen (moves it into the collapsible Deleted panel for that page). */
  deleteScreen?(screenId: string): Promise<Screen>;
  /** Restore a soft-deleted screen back onto its page/section. */
  restoreScreen?(screenId: string): Promise<Screen>;
  /** Persist the human's preferred option/path for a screen (aligned with Plannotator Inbox decisions). */
  pickScreenOption?(screenId: string, pickedStateId: string | null): Promise<Screen>;
  /** Inspect local agent MCP connection status (for the "Connect your agent" modal). */
  getAgentConnections?(): Promise<AgentConnectionsStatus>;
  /** One-click auto-install Liveboard MCP for a local agent harness. */
  installAgentMcp?(
    agentId: AgentHarnessId,
    transport?: "stdio" | "http",
  ): Promise<AgentConnectionsStatus>;
}
