// FocusView ("bring to front"): inspects one screen at full clarity with its own
// zero-rerender CameraController, keyboard stepping (←/→), Esc to return to canvas,
// and direct "Open live" action.

import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  IconArrow,
  IconArrowsExpand,
  IconArrowsUpDown,
  IconArrowUpRight,
  IconCheck,
  IconChevron,
  IconCode,
  IconDiffAdd,
  IconDiffDeleted,
  IconDiffModified,
  IconImage,
  IconMinus,
  IconNote,
  IconPlus,
  IconRefresh,
  IconStarFill,
  IconX,
} from "@pierre/icons";
import {
  focusCamera,
  resolveFrontStateId,
  type ActiveTool,
  type AgentHarnessId,
  type LiveboardHost,
  type ProposalKind,
  type Screen,
  type ScreenActivity,
  type ScreenAnnotation,
  type ScreenStateVariant,
} from "@liveboard/core";
import { AnnotationOverlay, type OpenAnnotationRequest } from "./AnnotationOverlay";
import { DigitalDotMatrixOverlay } from "./AgentWorkingOverlay";
import { CameraController } from "./CameraController";

/** Explicit Focus diff compare mode — never inferred from booleans. */
export type FocusCompareMode = "before" | "split" | "side-by-side" | "after";

function proposalBadgeLabel(kind: ProposalKind): string {
  switch (kind) {
    case "addition":
      return "Proposed addition";
    case "removal":
      return "Proposed removal";
    case "change":
      return "Proposed change";
  }
}

function FocusProposalIcon({ kind, size = 14 }: { kind: ProposalKind; size?: number }) {
  switch (kind) {
    case "addition":
      return <IconDiffAdd size={size} />;
    case "removal":
      return <IconDiffDeleted size={size} />;
    case "change":
      return <IconDiffModified size={size} />;
  }
}

type FocusGesture =
  | { readonly kind: "idle" }
  | {
      readonly kind: "panning";
      readonly pointerId: number;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startCamX: number;
      readonly startCamY: number;
    };

const EMPTY_STATES: readonly ScreenStateVariant[] = [];

export const FocusView = memo(function FocusView({
  screen,
  screens,
  activeStateId,
  initialCompareMode,
  annotations,
  activity,
  activeTool,
  drawColor,
  showResolved,
  host,
  onExit,
  onStepScreen,
  onSelectState,
  onResetTool,
  connectedAgents,
  unreadAnnotationIds,
  openAnnotationRequest,
  onAnnotationViewed,
}: {
  screen: Screen;
  screens: readonly Screen[];
  activeStateId?: string | null;
  initialCompareMode?: FocusCompareMode | null;
  annotations: readonly ScreenAnnotation[];
  activity: ScreenActivity | null;
  activeTool: ActiveTool;
  drawColor: string;
  showResolved: boolean;
  host: LiveboardHost;
  onExit: () => void;
  onStepScreen: (screenId: string) => void;
  onSelectState: (stateId: string | null, targetScreenId?: string | null) => void;
  onResetTool: () => void;
  connectedAgents?: readonly AgentHarnessId[];
  unreadAnnotationIds?: ReadonlySet<string>;
  openAnnotationRequest?: OpenAnnotationRequest | null;
  onAnnotationViewed?: (annotationId: string) => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement>(null);
  const splitFrameRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<CameraController | null>(null);
  const gestureRef = useRef<FocusGesture>({ kind: "idle" });

  if (!controllerRef.current) {
    controllerRef.current = new CameraController({ x: 0, y: 0, zoom: 1 });
  }

  const states = screen.states ?? EMPTY_STATES;
  const proposedStates = states.filter((s) => s.kind === "proposed");
  const regularStates = states.filter((s) => s.kind !== "proposed");
  const effectiveStateId =
    activeStateId !== undefined ? activeStateId : resolveFrontStateId(screen);
  const activeVariant = effectiveStateId
    ? states.find((s) => s.id === effectiveStateId) ?? null
    : null;
  const isProposedActive = Boolean(
    activeVariant && activeVariant.kind === "proposed" && activeVariant.image?.hash,
  );
  const recommendedId =
    screen.decision?.recommendedStateId ?? proposedStates.find((s) => s.recommended)?.id ?? null;
  const proposalKind: ProposalKind | null =
    screen.proposal?.kind ?? (proposedStates.length > 0 ? "change" : null);

  const [compareMode, setCompareMode] = useState<FocusCompareMode>(
    isProposedActive ? (initialCompareMode ?? "split") : "after",
  );
  const [splitPct, setSplitPct] = useState<number>(50);
  const [noteOpen, setNoteOpen] = useState<boolean>(false);

  useEffect(() => {
    setNoteOpen(false);
    if (isProposedActive) {
      setCompareMode(initialCompareMode ?? "split");
    } else {
      setCompareMode("after");
    }
  }, [screen.id, activeVariant?.id, isProposedActive, initialCompareMode]);

  const effectiveCompare: FocusCompareMode = isProposedActive ? compareMode : "after";
  const showingBeforeOnly = isProposedActive && effectiveCompare === "before";

  const activeHtml = showingBeforeOnly
    ? (screen.html ?? null)
    : (activeVariant?.html ?? screen.html ?? null);
  const activeImage = showingBeforeOnly
    ? screen.image
    : (activeVariant?.image ?? screen.image);
  const canRenderHtml = Boolean(activeHtml && host.htmlUrl);
  const [viewModeHtml, setViewModeHtml] = useState<boolean>(
    Boolean(activeHtml && activeHtml.interactive !== false),
  );

  useEffect(() => {
    setViewModeHtml(Boolean(activeHtml && activeHtml.interactive !== false));
  }, [screen.id, activeHtml?.hash, activeHtml?.interactive]);

  const frameWidth =
    canRenderHtml && viewModeHtml && activeHtml && effectiveCompare !== "split"
      ? activeHtml.width
      : activeImage.width;
  const frameHeight =
    canRenderHtml && viewModeHtml && activeHtml && effectiveCompare !== "split"
      ? activeHtml.height
      : activeImage.height;

  const sideBySideGap = 28;
  const worldFitWidth =
    effectiveCompare === "side-by-side" ? frameWidth * 2 + sideBySideGap : frameWidth;
  const worldFitHeight =
    effectiveCompare === "side-by-side" ? frameHeight + 34 : frameHeight;

  const proposalSummary =
    (isProposedActive ? activeVariant?.description : null) ?? screen.proposal?.summary ?? null;

  const index = screens.findIndex((s) => s.id === screen.id);
  const prevScreen = index > 0 ? screens[index - 1] : null;
  const nextScreen = index >= 0 && index < screens.length - 1 ? screens[index + 1] : null;

  const viewportSize = useCallback(() => {
    const el = stageRef.current;
    return {
      width: el?.clientWidth || 1280,
      height: el?.clientHeight || 760,
    };
  }, []);

  const fitScreen = useCallback(
    (animate = false) => {
      const ctrl = controllerRef.current!;
      const vp = viewportSize();
      // Reserve clean breathing room on the right when a per-screen state rail is visible.
      const usableVp =
        states.length > 0 ? { width: Math.max(480, vp.width - 248), height: vp.height } : vp;
      const target = focusCamera(
        { width: worldFitWidth, height: worldFitHeight },
        usableVp,
        48,
      );
      if (animate) {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        ctrl.glideTo(target, reduced);
      } else {
        ctrl.setImmediate(target);
        ctrl.applyNow();
      }
    },
    [worldFitHeight, worldFitWidth, states.length, viewportSize],
  );

  useEffect(() => {
    const ctrl = controllerRef.current!;
    ctrl.bind({
      world: worldRef.current,
      zoomReadout: zoomReadoutRef.current,
    });
    fitScreen(false);
    return () => ctrl.dispose();
  }, [fitScreen]);

  // Wheel pan & pinch-zoom inside Focus mode.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ctrl = controllerRef.current!;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      if (event.ctrlKey || event.metaKey) {
        const clamped = Math.max(-40, Math.min(40, event.deltaY));
        ctrl.zoomAt(Math.exp(-clamped * 0.012), anchor);
      } else {
        ctrl.panBy(-event.deltaX, -event.deltaY);
      }
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  // Keyboard navigation: Esc back to canvas, ←/→ step screens, Cmd+0 fit.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (activeTool !== "select") onResetTool();
        else onExit();
      } else if (event.key === "ArrowLeft" && prevScreen) {
        event.preventDefault();
        onStepScreen(prevScreen.id);
      } else if (event.key === "ArrowRight" && nextScreen) {
        event.preventDefault();
        onStepScreen(nextScreen.id);
      } else if ((event.metaKey || event.ctrlKey) && event.key === "0") {
        event.preventDefault();
        fitScreen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTool, fitScreen, nextScreen, onExit, onResetTool, onStepScreen, prevScreen]);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    const onInteractive = (event.target as HTMLElement | null)?.closest(
      "[data-bubble-marker], [data-bubble-card], [data-bubble-composer], [data-focus-state-rail], [data-split-handle], iframe, button, input, textarea, a",
    );
    if (event.button === 0 && onInteractive) return;
    event.preventDefault();
    const cam = controllerRef.current!.getCamera();
    gestureRef.current = {
      kind: "panning",
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startCamX: cam.x,
      startCamY: cam.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.classList.add("lb-stage-grabbing");
  }, []);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.kind !== "panning" || g.pointerId !== event.pointerId) return;
    const ctrl = controllerRef.current!;
    ctrl.setImmediate({
      x: g.startCamX + (event.clientX - g.startClientX),
      y: g.startCamY + (event.clientY - g.startClientY),
      zoom: ctrl.getCamera().zoom,
    });
  }, []);

  const handlePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.kind !== "panning" || g.pointerId !== event.pointerId) return;
    gestureRef.current = { kind: "idle" };
    event.currentTarget.classList.remove("lb-stage-grabbing");
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  return (
    <div className="lb-focus-shell" data-liveboard-focus={screen.id}>
      <header className="lb-focus-bar">
        <div className="lb-focus-left">
          <button
            type="button"
            className="lb-btn"
            data-focus-back=""
            onClick={onExit}
            title="Back to canvas (Esc)"
          >
            <IconArrow size={14} />
            <span>Canvas</span>
            <kbd className="lb-kbd">Esc</kbd>
          </button>

          <div className="lb-focus-meta">
            <h1 className="lb-focus-title">{screen.title}</h1>
            {proposalKind && (
              <span
                className={`lb-diff-icon-badge lb-diff-tag-${proposalKind}`}
                data-focus-proposal-badge={proposalKind}
                title={proposalBadgeLabel(proposalKind)}
                aria-label={proposalBadgeLabel(proposalKind)}
              >
                <FocusProposalIcon kind={proposalKind} size={14} />
              </span>
            )}
            {activeHtml && (
              <span
                className="lb-html-icon-badge"
                data-focus-html-badge=""
                title="Interactive HTML"
                aria-label="Interactive HTML"
              >
                <IconCode size={12} />
              </span>
            )}
            {(proposalSummary || screen.note) && (
              <button
                type="button"
                className={`lb-icon-btn lb-focus-note-toggle ${noteOpen ? "lb-icon-btn-active" : ""}`}
                data-focus-proposal-note-btn=""
                aria-label={noteOpen ? "Hide notes" : "Show notes"}
                aria-expanded={noteOpen}
                title={noteOpen ? "Hide notes" : "Show change notes"}
                onClick={() => setNoteOpen((v) => !v)}
              >
                <IconNote size={14} />
              </button>
            )}
            {activity && (
              <span className="lb-working-pill" data-screen-working={screen.id}>
                <span className="lb-working-dot" aria-hidden="true" />
                <span>{activity.label}</span>
              </span>
            )}
            {((activeVariant && activeVariant.kind !== "proposed" ? activeVariant.label : null) ||
              (!isProposedActive && screen.stateLabel && screen.stateLabel.toLowerCase() !== "default"
                ? screen.stateLabel
                : null)) && (
              <span className="lb-artboard-pill" data-focus-active-state="">
                {activeVariant?.label ?? screen.stateLabel}
              </span>
            )}
            {screen.persona && <span className="lb-meta-chip">{screen.persona}</span>}
            {screen.route && <span className="lb-meta-mono">{screen.route}</span>}
            <span className="lb-meta-mono">
              {frameWidth}×{frameHeight}
            </span>
            {screen.version && screen.version > 1 && (
              <span
                className="lb-meta-mono lb-version-chip"
                data-screen-version={screen.version}
                title={
                  screen.history?.length
                    ? `Version ${screen.version} (${screen.history.length} prior ${screen.history.length === 1 ? "version" : "versions"} stored)`
                    : `Version ${screen.version}`
                }
              >
                v{screen.version}
              </span>
            )}
            {screen.commit && (
              <span className="lb-meta-mono" title={`Commit ${screen.commit}`}>
                {screen.commit.slice(0, 7)}
              </span>
            )}
          </div>
        </div>

        <div className="lb-focus-right">
          {isProposedActive && (
            <div
              className="lb-segmented lb-diff-compare-bar"
              data-focus-compare-bar=""
              role="group"
              aria-label="Diff comparison mode"
            >
              {(
                [
                  ["before", "Before"],
                  ["split", "Split"],
                  ["side-by-side", "Side by side"],
                  ["after", "After"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`lb-segmented-btn ${effectiveCompare === mode ? "lb-segmented-btn-active" : ""}`}
                  data-compare-mode={mode}
                  onClick={() => setCompareMode(mode)}
                >
                  <span>{label}</span>
                </button>
              ))}
            </div>
          )}
          {canRenderHtml && (!isProposedActive || effectiveCompare === "after" || effectiveCompare === "before") && (
            <div className="lb-segmented" data-focus-html-toggle="" role="group" aria-label="Render mode">
              <button
                type="button"
                className={`lb-segmented-btn ${viewModeHtml ? "lb-segmented-btn-active" : ""}`}
                data-focus-view="html"
                title="Interactive HTML"
                aria-label="Interactive HTML"
                onClick={() => setViewModeHtml(true)}
              >
                <IconCode size={13} />
              </button>
              <button
                type="button"
                className={`lb-segmented-btn ${!viewModeHtml ? "lb-segmented-btn-active" : ""}`}
                data-focus-view="snapshot"
                title="Static snapshot"
                aria-label="Static snapshot"
                onClick={() => setViewModeHtml(false)}
              >
                <IconImage size={13} />
              </button>
            </div>
          )}
          <div className="lb-btn-group">
            <button
              type="button"
              className="lb-icon-btn"
              disabled={!prevScreen}
              aria-label="Previous screen"
              title="Previous screen (←)"
              onClick={() => prevScreen && onStepScreen(prevScreen.id)}
            >
              <IconChevron size={13} style={{ transform: "rotate(90deg)" }} />
            </button>
            <span className="lb-step-counter">
              {index + 1} / {screens.length}
            </span>
            <button
              type="button"
              className="lb-icon-btn"
              disabled={!nextScreen}
              aria-label="Next screen"
              title="Next screen (→)"
              onClick={() => nextScreen && onStepScreen(nextScreen.id)}
            >
              <IconChevron size={13} style={{ transform: "rotate(-90deg)" }} />
            </button>
          </div>

          <div className="lb-btn-group">
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Zoom out"
              onClick={() => {
                const vp = viewportSize();
                const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                controllerRef.current?.glideZoomAt(0.8, { x: vp.width / 2, y: vp.height / 2 }, reduced);
              }}
            >
              <IconMinus size={14} />
            </button>
            <span ref={zoomReadoutRef} className="lb-zoom-readout">
              100%
            </span>
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Zoom in"
              onClick={() => {
                const vp = viewportSize();
                const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                controllerRef.current?.glideZoomAt(1.25, { x: vp.width / 2, y: vp.height / 2 }, reduced);
              }}
            >
              <IconPlus size={14} />
            </button>
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Fit screen"
              title="Fit screen (⌘0)"
              onClick={() => fitScreen(true)}
            >
              <IconArrowsExpand size={14} />
            </button>
          </div>

          {screen.captureSpec && host.recaptureScreen && (
            <button
              type="button"
              className="lb-icon-btn"
              data-focus-recapture=""
              disabled={Boolean(activity)}
              aria-label={activity ? "Refreshing screen" : "Refresh screen"}
              title="Recapture screen in place"
              onClick={() => void host.recaptureScreen!(screen.id)}
            >
              <IconRefresh size={14} />
            </button>
          )}

          {screen.url && (
            <a
              href={screen.url}
              target="_blank"
              rel="noopener noreferrer"
              className="lb-icon-btn lb-focus-open-btn"
              data-focus-open-live=""
              aria-label="Open live page"
              title="Open live page"
              onClick={(e) => {
                if (host.openExternalUrl) {
                  e.preventDefault();
                  host.openExternalUrl(screen.url!);
                }
              }}
            >
              <IconArrowUpRight size={14} />
            </a>
          )}
        </div>
      </header>

      <div
        ref={stageRef}
        className="lb-focus-stage"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div ref={worldRef} className="lb-world lb-focus-world">
          {isProposedActive && effectiveCompare === "split" ? (
            <div
              className="lb-focus-frame-wrap"
              style={{ width: frameWidth, height: frameHeight }}
            >
              <div
                ref={splitFrameRef}
                className="lb-focus-frame lb-diff-split-frame"
                data-split-slider=""
                data-split-pct={Math.round(splitPct)}
              >
                <img
                  src={host.assetUrl(screen.image.hash)}
                  alt={`${screen.title} — Before`}
                  width={frameWidth}
                  height={frameHeight}
                  decoding="async"
                  draggable={false}
                  className="lb-diff-split-layer"
                  style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                />
                <img
                  src={host.assetUrl(activeImage.hash)}
                  alt={`${screen.title} — ${activeVariant?.label ?? "Proposed"}`}
                  width={frameWidth}
                  height={frameHeight}
                  decoding="async"
                  draggable={false}
                  className="lb-diff-split-layer"
                  style={{ clipPath: `inset(0 0 0 ${splitPct}%)` }}
                />
                <div
                  className="lb-diff-split-divider"
                  style={{ left: `${splitPct}%` }}
                >
                  <button
                    type="button"
                    className="lb-diff-split-handle"
                    data-split-handle=""
                    role="slider"
                    aria-label="Drag to compare before and after"
                    aria-valuemin={5}
                    aria-valuemax={95}
                    aria-valuenow={Math.round(splitPct)}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      const btn = e.currentTarget;
                      btn.setPointerCapture(e.pointerId);
                      const updateFromClientX = (clientX: number) => {
                        const rect = splitFrameRef.current?.getBoundingClientRect();
                        if (!rect || rect.width <= 0) return;
                        const pct = ((clientX - rect.left) / rect.width) * 100;
                        setSplitPct(Math.max(5, Math.min(95, pct)));
                      };
                      const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
                      const onUp = () => {
                        btn.removeEventListener("pointermove", onMove);
                        btn.removeEventListener("pointerup", onUp);
                        btn.removeEventListener("pointercancel", onUp);
                      };
                      btn.addEventListener("pointermove", onMove);
                      btn.addEventListener("pointerup", onUp);
                      btn.addEventListener("pointercancel", onUp);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") {
                        e.stopPropagation();
                        e.preventDefault();
                        setSplitPct((p) => Math.max(5, p - 5));
                      } else if (e.key === "ArrowRight") {
                        e.stopPropagation();
                        e.preventDefault();
                        setSplitPct((p) => Math.min(95, p + 5));
                      }
                    }}
                  >
                    <IconArrowsUpDown size={13} style={{ transform: "rotate(90deg)" }} />
                  </button>
                </div>
              </div>
              <AnnotationOverlay
                screen={screen}
                annotations={annotations}
                activeTool={activeTool}
                drawColor={drawColor}
                showResolved={showResolved}
                host={host}
                connectedAgents={connectedAgents}
                unreadAnnotationIds={unreadAnnotationIds}
                openAnnotationRequest={openAnnotationRequest}
                onAnnotationViewed={onAnnotationViewed}
              />
            </div>
          ) : isProposedActive && effectiveCompare === "side-by-side" ? (
            <div
              className="lb-diff-sbs"
              data-diff-side-by-side=""
              style={{ width: worldFitWidth, gap: sideBySideGap }}
            >
              <div className="lb-diff-sbs-col" style={{ width: frameWidth }}>
                <div className="lb-diff-sbs-label">Before · Current</div>
                <div className="lb-focus-frame" style={{ width: frameWidth, height: frameHeight }}>
                  <img
                    src={host.assetUrl(screen.image.hash)}
                    alt={`${screen.title} — Before`}
                    width={frameWidth}
                    height={frameHeight}
                    decoding="async"
                    draggable={false}
                    className="lb-artboard-img"
                  />
                </div>
              </div>
              <div className="lb-diff-sbs-col" style={{ width: frameWidth }}>
                <div className="lb-diff-sbs-label lb-diff-sbs-label-after">
                  After · {activeVariant?.label ?? "Proposed"}
                </div>
                <div
                  className="lb-focus-frame lb-focus-frame-diff-change"
                  style={{ width: frameWidth, height: frameHeight }}
                >
                  {canRenderHtml && viewModeHtml && activeHtml ? (
                    <iframe
                      key={activeHtml.hash}
                      src={host.htmlUrl!(activeHtml.hash)}
                      title={`${screen.title} — ${activeVariant?.label ?? "Proposed"}`}
                      sandbox="allow-scripts allow-forms"
                      className="lb-focus-iframe"
                      data-liveboard-html-frame={screen.id}
                      style={{ pointerEvents: activeTool === "select" ? "auto" : "none" }}
                    />
                  ) : (
                    <img
                      src={host.assetUrl(activeImage.hash)}
                      alt={`${screen.title} — ${activeVariant?.label ?? "Proposed"}`}
                      width={frameWidth}
                      height={frameHeight}
                      decoding="async"
                      draggable={false}
                      className="lb-artboard-img"
                    />
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div
              className="lb-focus-frame-wrap"
              style={{ width: frameWidth, height: frameHeight }}
            >
              <div
                className={`lb-focus-frame ${isProposedActive && effectiveCompare === "after" ? "lb-focus-frame-diff-change" : ""}`}
              >
                {canRenderHtml && viewModeHtml && activeHtml ? (
                  <iframe
                    key={activeHtml.hash}
                    src={host.htmlUrl!(activeHtml.hash)}
                    title={activeVariant ? `${screen.title} — ${activeVariant.label}` : screen.title}
                    sandbox="allow-scripts allow-forms"
                    className="lb-focus-iframe"
                    data-liveboard-html-frame={screen.id}
                    style={{ pointerEvents: activeTool === "select" ? "auto" : "none" }}
                  />
                ) : (
                  <img
                    src={host.assetUrl(activeImage.hash)}
                    alt={activeVariant ? `${screen.title} — ${activeVariant.label}` : screen.title}
                    width={frameWidth}
                    height={frameHeight}
                    decoding="async"
                    draggable={false}
                    className="lb-artboard-img"
                  />
                )}
                {activity && <DigitalDotMatrixOverlay label={activity.label} />}
              </div>
              <AnnotationOverlay
                screen={screen}
                annotations={annotations}
                activeTool={activeTool}
                drawColor={drawColor}
                showResolved={showResolved}
                host={host}
                connectedAgents={connectedAgents}
                unreadAnnotationIds={unreadAnnotationIds}
                openAnnotationRequest={openAnnotationRequest}
                onAnnotationViewed={onAnnotationViewed}
              />
            </div>
          )}
        </div>

        {states.length > 0 && (
          <aside
            className="lb-focus-state-rail"
            data-focus-state-rail=""
            aria-label="Screen states and proposals"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {proposedStates.length === 0 && (
              <div className="lb-state-rail-head">
                <span>States</span>
                <span className="lb-state-rail-count">{states.length + 1}</span>
              </div>
            )}
            <button
              type="button"
              className={`lb-state-btn ${!activeVariant ? "lb-state-btn-active" : ""}`}
              data-focus-state-btn="default"
              onClick={() => onSelectState(null, null)}
            >
              <span className="lb-state-btn-text">
                <span className="lb-state-btn-label">
                  {proposedStates.length > 0
                    ? screen.stateLabel || "Current"
                    : screen.stateLabel || "Default"}
                </span>
              </span>
              {!activeVariant && <IconCheck size={12} className="lb-state-btn-check" />}
            </button>
            {proposedStates.map((st) => {
              const isActive = activeVariant?.id === st.id;
              const isRecommended = st.id === recommendedId;
              const isPicked =
                screen.decision?.status === "picked" && screen.decision.pickedStateId === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  className={`lb-state-btn lb-state-btn-proposed ${isActive ? "lb-state-btn-proposed-active" : ""}`}
                  data-focus-state-btn={st.id}
                  data-state-kind="proposed"
                  data-state-recommended={isRecommended ? "1" : undefined}
                  data-state-picked={isPicked ? "1" : undefined}
                  title={st.description ?? st.label}
                  onClick={() => onSelectState(st.id, st.targetScreenId ?? null)}
                >
                  <span className="lb-state-btn-main">
                    <IconDiffModified size={13} className="lb-state-btn-icon" />
                    <span className="lb-state-btn-label">{st.label}</span>
                    {isRecommended && (
                      <span className="lb-state-rec-star" title="Agent recommended">
                        <IconStarFill size={10} />
                      </span>
                    )}
                  </span>
                  {isActive && <IconCheck size={12} className="lb-state-btn-check" />}
                </button>
              );
            })}
            {proposedStates.length > 0 && regularStates.length > 0 && (
              <div className="lb-state-sep" role="separator" />
            )}
            {regularStates.map((st) => {
              const isActive = activeVariant?.id === st.id;
              const isJump = Boolean(st.targetScreenId && !st.image && !st.html);
              return (
                <button
                  key={st.id}
                  type="button"
                  className={`lb-state-btn ${isActive ? "lb-state-btn-active" : ""}`}
                  data-focus-state-btn={st.id}
                  data-state-kind="state"
                  title={st.description ?? st.label}
                  onClick={() => onSelectState(isActive ? null : st.id, st.targetScreenId ?? null)}
                >
                  <span className="lb-state-btn-main">
                    {isJump && <IconArrowUpRight size={13} className="lb-state-btn-icon" />}
                    <span className="lb-state-btn-label">{st.label}</span>
                  </span>
                  {isActive && <IconCheck size={12} className="lb-state-btn-check" />}
                </button>
              );
            })}
          </aside>
        )}
      </div>

      {noteOpen && (proposalSummary || screen.note) && (
        <div
          className="lb-focus-note-popover"
          data-focus-proposal-summary={proposalSummary ? "" : undefined}
          data-focus-note={!proposalSummary && screen.note ? "" : undefined}
          role="dialog"
          aria-label="Screen notes"
        >
          <div className="lb-focus-note-head">
            <span>{activeVariant?.label || "Notes"}</span>
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Close notes"
              onClick={() => setNoteOpen(false)}
            >
              <IconX size={13} />
            </button>
          </div>
          <p className="lb-focus-note-body">{proposalSummary || screen.note}</p>
        </div>
      )}
    </div>
  );
});
