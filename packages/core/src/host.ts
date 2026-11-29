// Host-neutral contract for Liveboard UI.
// Just like Plannotator's ShapeHost, LiveboardSurface never calls fetch, EventSource,
// WebSocket, location, document.cookie, or localStorage directly — the host injects this seam.
import type {
  BoardSnapshot,
  BoardSummary,
  LiveboardEvent,
  MarkupElement,
  Page,
  Point,
  ScreenAnnotation,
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
  loadBoard(boardId: string): Promise<BoardSnapshot>;
  /** Subscribe to live server events from `afterSeq`; returns unsubscribe function. */
  subscribe(
    afterSeq: number,
    listener: (event: LiveboardEvent) => void,
    onReconnect?: () => void,
  ): () => void;
  /** Resolve a content-addressed image hash to a loadable URL. */
  assetUrl(hash: string): string;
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
  /** Create or rename Pages inside a board (optional — enables the + button in the Pages sidebar). */
  createPage?(
    boardId: string,
    input: { readonly title: string; readonly description?: string | null },
  ): Promise<Page>;
  renamePage?(pageId: string, title: string): Promise<Page>;
}
