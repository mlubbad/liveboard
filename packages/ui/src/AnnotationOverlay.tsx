// Shared AnnotationOverlay for both Canvas mode and Focus mode.
// Renders vector markup (freehand, arrow, rect) and Plannotator-style numbered message
// bubbles in screen-local 0..1 coordinates. Explicit discriminated union state only.

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { IconArrowRight, IconCheck, IconReload, IconTrash, IconX } from "@pierre/icons";
import type {
  ActiveTool,
  AgentHarnessId,
  LiveboardHost,
  MarkupElement,
  Point,
  Screen,
  ScreenAnnotation,
} from "@liveboard/core";
import { AgentIcon, latestAgentReply, resolveAgentFromAuthor } from "./AgentIcons";

/** Explicit overlay interaction state — never inferred from scattered booleans. */
type OverlayState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "drawing";
      readonly pointerId: number;
      readonly tool: "draw" | "arrow" | "rect";
      readonly start: Point;
      readonly current: Point;
      readonly points: readonly Point[];
    }
  | {
      readonly kind: "composing";
      readonly anchor: Point;
      readonly markup: readonly MarkupElement[];
    }
  | {
      readonly kind: "viewing";
      readonly annotationId: string;
    };

function clientToNormalized(event: React.PointerEvent, el: HTMLElement): Point {
  const rect = el.getBoundingClientRect();
  const x = (event.clientX - rect.left) / Math.max(1, rect.width);
  const y = (event.clientY - rect.top) / Math.max(1, rect.height);
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}

function makeTempId(): string {
  return `mk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function renderMarkupElement(el: MarkupElement, w: number, h: number, highlighted: boolean) {
  const sw = Math.max(2, el.strokeWidth) * (highlighted ? 1.25 : 1);
  switch (el.kind) {
    case "freehand": {
      if (el.points.length < 2) return null;
      const pts = el.points.map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`).join(" ");
      return (
        <polyline
          key={el.id}
          points={pts}
          fill="none"
          stroke={el.color}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    }
    case "arrow": {
      const x1 = el.from.x * w;
      const y1 = el.from.y * h;
      const x2 = el.to.x * w;
      const y2 = el.to.y * h;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(14, sw * 4.2);
      const a1 = angle - Math.PI / 6;
      const a2 = angle + Math.PI / 6;
      const hx1 = x2 - headLen * Math.cos(a1);
      const hy1 = y2 - headLen * Math.sin(a1);
      const hx2 = x2 - headLen * Math.cos(a2);
      const hy2 = y2 - headLen * Math.sin(a2);
      const sx2 = x2 - headLen * 0.55 * Math.cos(angle);
      const sy2 = y2 - headLen * 0.55 * Math.sin(angle);
      return (
        <g key={el.id}>
          <line
            x1={x1}
            y1={y1}
            x2={sx2}
            y2={sy2}
            stroke={el.color}
            strokeWidth={sw}
            strokeLinecap="round"
          />
          <polygon
            points={`${x2},${y2} ${hx1},${hy1} ${hx2},${hy2}`}
            fill={el.color}
          />
        </g>
      );
    }
    case "rect": {
      return (
        <rect
          key={el.id}
          x={el.rect.x * w}
          y={el.rect.y * h}
          width={el.rect.width * w}
          height={el.rect.height * h}
          rx={6}
          fill={el.color}
          fillOpacity={highlighted ? 0.18 : 0.1}
          stroke={el.color}
          strokeWidth={sw}
        />
      );
    }
  }
}

function buildDraftElement(
  tool: "draw" | "arrow" | "rect",
  start: Point,
  current: Point,
  points: readonly Point[],
  color: string,
): { element: MarkupElement; anchor: Point } | null {
  const dx = current.x - start.x;
  const dy = current.y - start.y;
  const dist = Math.hypot(dx, dy);

  if (tool === "draw") {
    if (points.length < 2) return null;
    // Measure full bounding span (a closed circle ends right where it started, so start->end distance is ~0!).
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    if (Math.hypot(maxX - minX, maxY - minY) < 0.006) return null;
    return {
      element: {
        id: makeTempId(),
        kind: "freehand",
        color,
        strokeWidth: 4,
        points: [...points],
      },
      anchor: { x: Math.min(0.97, maxX), y: Math.max(0.04, minY) },
    };
  }

  if (tool === "arrow") {
    if (dist < 0.01) return null;
    return {
      element: {
        id: makeTempId(),
        kind: "arrow",
        color,
        strokeWidth: 4,
        from: start,
        to: current,
      },
      anchor: start,
    };
  }

  // Box / rect
  const rx = Math.min(start.x, current.x);
  const ry = Math.min(start.y, current.y);
  const rw = Math.abs(dx);
  const rh = Math.abs(dy);
  if (rw < 0.008 || rh < 0.008) return null;
  return {
    element: {
      id: makeTempId(),
      kind: "rect",
      color,
      strokeWidth: 3.5,
      rect: { x: rx, y: ry, width: rw, height: rh },
    },
    anchor: { x: rx + rw, y: ry },
  };
}

export interface OpenAnnotationRequest {
  readonly annotationId: string;
  readonly nonce: number;
}

export const AnnotationOverlay = memo(function AnnotationOverlay({
  screen,
  annotations,
  activeTool,
  drawColor,
  showResolved,
  host,
  scaledForCanvas = false,
  connectedAgents = [],
  unreadAnnotationIds,
  openAnnotationRequest,
  onAnnotationViewed,
  onAnnotationCreated,
}: {
  screen: Screen;
  annotations: readonly ScreenAnnotation[];
  activeTool: ActiveTool;
  drawColor: string;
  showResolved: boolean;
  host: LiveboardHost;
  /** True inside CanvasView where CSS --lb-bubble-scale keeps bubbles legible at overview zoom. */
  scaledForCanvas?: boolean;
  connectedAgents?: readonly AgentHarnessId[];
  unreadAnnotationIds?: ReadonlySet<string>;
  openAnnotationRequest?: OpenAnnotationRequest | null;
  onAnnotationViewed?: (annotationId: string) => void;
  onAnnotationCreated?: (ann: ScreenAnnotation) => void;
}) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const lastOpenNonceRef = useRef<number>(0);
  const [state, setState] = useState<OverlayState>({ kind: "idle" });
  const [draftText, setDraftText] = useState("");
  const [replyText, setReplyText] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const visibleAnnotations = showResolved
    ? annotations
    : annotations.filter((a) => a.status === "open");

  // Open a specific bubble when requested from the right-side Comments panel.
  useEffect(() => {
    if (!openAnnotationRequest) return;
    if (openAnnotationRequest.nonce === lastOpenNonceRef.current) return;
    const match = annotations.find((a) => a.id === openAnnotationRequest.annotationId);
    if (!match) return;
    lastOpenNonceRef.current = openAnnotationRequest.nonce;
    setReplyText("");
    setState({ kind: "viewing", annotationId: match.id });
    onAnnotationViewed?.(match.id);
  }, [annotations, onAnnotationViewed, openAnnotationRequest]);

  const activeViewing =
    state.kind === "viewing"
      ? visibleAnnotations.find((a) => a.id === state.annotationId) ?? null
      : null;

  // Close composer/popover on Esc (capture so it runs before FocusView's Esc exit).
  useEffect(() => {
    if (state.kind === "idle") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setState({ kind: "idle" });
        setDraftText("");
        setReplyText("");
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [state.kind]);

  // Clicking outside an open comment box or composer dismisses it first — never spawns a new comment immediately.
  useEffect(() => {
    if (state.kind !== "viewing" && state.kind !== "composing") return;
    const onOutsidePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      // Clicks inside the open comment card or draft composer stay interactive.
      if (target.closest("[data-bubble-card], [data-bubble-composer]")) return;
      // Clicking a pin on this same screen switches/toggles directly via that pin's click handler.
      const marker = target.closest("[data-bubble-marker]");
      if (marker && overlayRef.current?.contains(marker)) return;

      setState({ kind: "idle" });
      setDraftText("");
      setReplyText("");

      // If the user clicked onto any screen while a comment/markup tool is active,
      // swallow this pointerdown so the click only closes the open comment instead of creating a new one.
      if (activeTool !== "select" && !marker && target.closest("[data-anno-overlay]")) {
        event.stopPropagation();
        event.preventDefault();
      }
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [state.kind, activeTool]);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || activeTool === "select") return;
      // Ignore clicks on existing bubbles or popovers.
      if ((event.target as HTMLElement | null)?.closest("[data-bubble-marker], [data-bubble-card]")) {
        return;
      }
      const el = overlayRef.current;
      if (!el) return;
      event.stopPropagation();
      event.preventDefault();

      const pt = clientToNormalized(event, el);
      if (activeTool === "comment") {
        setDraftText("");
        setState({ kind: "composing", anchor: pt, markup: [] });
        return;
      }

      el.setPointerCapture(event.pointerId);
      setState({
        kind: "drawing",
        pointerId: event.pointerId,
        tool: activeTool,
        start: pt,
        current: pt,
        points: [pt],
      });
    },
    [activeTool],
  );

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    setState((prev) => {
      if (prev.kind !== "drawing" || prev.pointerId !== event.pointerId) return prev;
      const el = overlayRef.current;
      if (!el) return prev;
      const pt = clientToNormalized(event, el);
      if (prev.tool === "draw") {
        const last = prev.points[prev.points.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0025) return prev;
        return { ...prev, current: pt, points: [...prev.points, pt] };
      }
      return { ...prev, current: pt };
    });
  }, []);

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      setState((prev) => {
        if (prev.kind !== "drawing" || prev.pointerId !== event.pointerId) return prev;
        const el = overlayRef.current;
        if (el && el.hasPointerCapture(event.pointerId)) {
          el.releasePointerCapture(event.pointerId);
        }
        const built = buildDraftElement(prev.tool, prev.start, prev.current, prev.points, drawColor);
        if (!built) return { kind: "idle" };
        setDraftText("");
        return { kind: "composing", anchor: built.anchor, markup: [built.element] };
      });
    },
    [drawColor],
  );

  const submitDraft = async () => {
    if (state.kind !== "composing" || submitting || !host.createAnnotation) return;
    const text = draftText.trim();
    if (!text && state.markup.length === 0) return;
    setSubmitting(true);
    try {
      const created = await host.createAnnotation(screen.boardId, {
        screenId: screen.id,
        anchor: state.anchor,
        author: "You",
        body: text,
        markup: state.markup,
      });
      setDraftText("");
      setState({ kind: "viewing", annotationId: created.id });
      onAnnotationCreated?.(created);
    } finally {
      setSubmitting(false);
    }
  };

  const submitReply = async (annId: string) => {
    if (submitting || !host.replyAnnotation) return;
    const text = replyText.trim();
    if (!text) return;
    setSubmitting(true);
    try {
      await host.replyAnnotation(annId, { author: "You", body: text });
      setReplyText("");
      onAnnotationViewed?.(annId);
    } finally {
      setSubmitting(false);
    }
  };

  const w = screen.image.width;
  const h = screen.image.height;

  const livePreview =
    state.kind === "drawing"
      ? buildDraftElement(state.tool, state.start, state.current, state.points, drawColor)
      : null;

  const interactive = activeTool !== "select";

  return (
    <div
      ref={overlayRef}
      className={`lb-anno-overlay ${interactive ? "lb-anno-interactive" : ""} ${scaledForCanvas ? "lb-anno-canvas-scaled" : ""}`}
      data-anno-overlay={screen.id}
      data-anno-tool={activeTool}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onDoubleClick={(e) => {
        if (interactive) e.stopPropagation();
      }}
      onClick={(e) => {
        if (interactive) e.stopPropagation();
      }}
    >
      {/* Vector markup layer */}
      <svg
        className="lb-anno-svg"
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {visibleAnnotations.map((ann) =>
          ann.markup.map((el) =>
            renderMarkupElement(
              el,
              w,
              h,
              state.kind === "viewing" && state.annotationId === ann.id,
            ),
          ),
        )}
        {state.kind === "composing" &&
          state.markup.map((el) => renderMarkupElement(el, w, h, true))}
        {livePreview && renderMarkupElement(livePreview.element, w, h, true)}
      </svg>

      {/* Saved Plannotator-style numbered message bubbles */}
      {visibleAnnotations.map((ann) => {
        const isOpen = state.kind === "viewing" && state.annotationId === ann.id;
        const isUnread = Boolean(unreadAnnotationIds?.has(ann.id));
        const latestAgent = latestAgentReply(ann);
        const unreadAgentId = latestAgent
          ? resolveAgentFromAuthor(latestAgent.author, connectedAgents)
          : resolveAgentFromAuthor(ann.author, connectedAgents);
        const rootAgentId = resolveAgentFromAuthor(ann.author, connectedAgents);
        const flipLeft = ann.anchor.x > 0.65;
        const flipUp = ann.anchor.y > 0.65;
        return (
          <div
            key={ann.id}
            className="lb-bubble-anchor"
            style={{
              left: `${ann.anchor.x * 100}%`,
              top: `${ann.anchor.y * 100}%`,
            }}
          >
            <button
              type="button"
              data-bubble-marker={ann.id}
              data-bubble-number={ann.number}
              data-bubble-status={ann.status}
              data-bubble-unread={isUnread ? "1" : undefined}
              aria-label={`Comment ${ann.number}: ${ann.body || "Visual markup"}${isUnread ? " (new agent reply)" : ""}`}
              aria-expanded={isOpen}
              className={`lb-bubble-pin ${ann.status === "resolved" ? "lb-bubble-pin-resolved" : ""} ${isOpen ? "lb-bubble-pin-open" : ""} ${isUnread ? "lb-bubble-pin-unread" : ""}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setReplyText("");
                const willOpen = !(state.kind === "viewing" && state.annotationId === ann.id);
                setState(willOpen ? { kind: "viewing", annotationId: ann.id } : { kind: "idle" });
                if (willOpen) onAnnotationViewed?.(ann.id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <span className="lb-bubble-num">{ann.number}</span>
              {isUnread && (
                <span className="lb-bubble-unread-pip" aria-hidden="true">
                  {unreadAgentId && <AgentIcon agent={unreadAgentId} size={9} />}
                </span>
              )}
            </button>

            {isOpen && activeViewing && (
              <div
                className={`lb-bubble-card ${flipLeft ? "lb-bubble-card-left" : ""} ${flipUp ? "lb-bubble-card-up" : ""}`}
                data-bubble-card={ann.id}
                onClick={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <div className="lb-bubble-card-head">
                  <span className="lb-bubble-badge">#{ann.number}</span>
                  <span className="lb-bubble-author-wrap">
                    {rootAgentId && (
                      <span className="lb-bubble-agent-icon" data-reply-agent-icon={rootAgentId}>
                        <AgentIcon agent={rootAgentId} size={13} />
                      </span>
                    )}
                    <span className="lb-bubble-author">{ann.author}</span>
                  </span>
                  <span className={`lb-bubble-status ${ann.status === "resolved" ? "lb-bubble-status-done" : ""}`}>
                    {ann.status === "resolved" ? "Resolved" : "Open"}
                  </span>
                  <div className="lb-bubble-card-actions">
                    {host.setAnnotationStatus && (
                      <button
                        type="button"
                        className="lb-bubble-icon-btn"
                        data-bubble-resolve=""
                        title={ann.status === "resolved" ? "Reopen" : "Resolve"}
                        onClick={() =>
                          void host.setAnnotationStatus!(
                            ann.id,
                            ann.status === "resolved" ? "open" : "resolved",
                          )
                        }
                      >
                        {ann.status === "resolved" ? <IconReload size={13} /> : <IconCheck size={13} />}
                      </button>
                    )}
                    {host.deleteAnnotation && (
                      <button
                        type="button"
                        className="lb-bubble-icon-btn"
                        data-bubble-delete=""
                        title="Delete comment"
                        onClick={() => {
                          void host.deleteAnnotation!(ann.id);
                          setState({ kind: "idle" });
                        }}
                      >
                        <IconTrash size={13} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="lb-bubble-icon-btn"
                      title="Close"
                      onClick={() => setState({ kind: "idle" })}
                    >
                      <IconX size={13} />
                    </button>
                  </div>
                </div>

                {ann.body ? (
                  <p className="lb-bubble-body">{ann.body}</p>
                ) : (
                  <p className="lb-bubble-body lb-bubble-body-muted">Visual markup attached</p>
                )}

                {ann.replies.length > 0 && (
                  <div className="lb-bubble-replies" data-bubble-replies="">
                    {ann.replies.map((r) => {
                      const replyAgentId = resolveAgentFromAuthor(r.author, connectedAgents);
                      return (
                        <div
                          key={r.id}
                          className={`lb-bubble-reply ${replyAgentId ? "lb-bubble-reply-agent" : ""}`}
                        >
                          <span className="lb-bubble-reply-author">
                            {replyAgentId && (
                              <span
                                className="lb-bubble-agent-icon"
                                data-reply-agent-icon={replyAgentId}
                              >
                                <AgentIcon agent={replyAgentId} size={13} />
                              </span>
                            )}
                            <span>{r.author}</span>
                          </span>
                          <p className="lb-bubble-reply-body">{r.body}</p>
                        </div>
                      );
                    })}
                  </div>
                )}

                {host.replyAnnotation && (
                  <form
                    className="lb-bubble-reply-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitReply(ann.id);
                    }}
                  >
                    <input
                      type="text"
                      className="lb-bubble-input"
                      data-bubble-reply-input=""
                      placeholder="Reply…"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="lb-bubble-send-btn"
                      data-bubble-reply-send=""
                      disabled={submitting || replyText.trim() === ""}
                      aria-label="Send reply"
                    >
                      <IconArrowRight size={12} />
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        );
      })}

      {/* Draft message-bubble composer */}
      {state.kind === "composing" && (
        <div
          className="lb-bubble-anchor"
          style={{
            left: `${state.anchor.x * 100}%`,
            top: `${state.anchor.y * 100}%`,
          }}
        >
          <div className="lb-bubble-pin lb-bubble-pin-draft" aria-hidden="true">
            <span className="lb-bubble-num">+</span>
          </div>
          <div
            className={`lb-bubble-card ${state.anchor.x > 0.65 ? "lb-bubble-card-left" : ""} ${state.anchor.y > 0.65 ? "lb-bubble-card-up" : ""}`}
            data-bubble-composer=""
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <textarea
              autoFocus
              rows={2}
              className="lb-bubble-textarea"
              data-bubble-draft-input=""
              placeholder={
                state.markup.length > 0
                  ? "Add a note about this mark (optional)…"
                  : "Leave a comment…"
              }
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void submitDraft();
                }
              }}
            />
            <div className="lb-bubble-composer-foot">
              <button
                type="button"
                className="lb-chip-btn"
                onClick={() => {
                  setDraftText("");
                  setState({ kind: "idle" });
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="lb-chip-btn lb-btn-primary"
                data-bubble-draft-save=""
                disabled={submitting || (draftText.trim() === "" && state.markup.length === 0)}
                onClick={() => void submitDraft()}
              >
                {state.markup.length > 0 && draftText.trim() === "" ? "Save mark" : "Comment"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
