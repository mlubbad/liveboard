// FocusView ("bring to front"): inspects one screen at full clarity with its own
// zero-rerender CameraController, keyboard stepping (←/→), Esc to return to canvas,
// and direct "Open live" action.

import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Code2,
  ExternalLink,
  Image as ImageIcon,
  Maximize,
  Minus,
  Plus,
  RefreshCw,
} from "lucide-react";
import {
  focusCamera,
  type ActiveTool,
  type LiveboardHost,
  type Screen,
  type ScreenActivity,
  type ScreenAnnotation,
  type ScreenStateVariant,
} from "@liveboard/core";
import { AnnotationOverlay } from "./AnnotationOverlay";
import { CameraController } from "./CameraController";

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
}: {
  screen: Screen;
  screens: readonly Screen[];
  activeStateId: string | null;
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
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomReadoutRef = useRef<HTMLSpanElement>(null);
  const controllerRef = useRef<CameraController | null>(null);
  const gestureRef = useRef<FocusGesture>({ kind: "idle" });

  if (!controllerRef.current) {
    controllerRef.current = new CameraController({ x: 0, y: 0, zoom: 1 });
  }

  const states = screen.states ?? EMPTY_STATES;
  const activeVariant = activeStateId ? states.find((s) => s.id === activeStateId) ?? null : null;
  const activeHtml = activeVariant?.html ?? screen.html ?? null;
  const activeImage = activeVariant?.image ?? screen.image;
  const canRenderHtml = Boolean(activeHtml && host.htmlUrl);
  const [viewModeHtml, setViewModeHtml] = useState<boolean>(
    Boolean(activeHtml && activeHtml.interactive !== false),
  );

  useEffect(() => {
    setViewModeHtml(Boolean(activeHtml && activeHtml.interactive !== false));
  }, [screen.id, activeHtml?.hash, activeHtml?.interactive]);

  const frameWidth = canRenderHtml && viewModeHtml && activeHtml ? activeHtml.width : activeImage.width;
  const frameHeight = canRenderHtml && viewModeHtml && activeHtml ? activeHtml.height : activeImage.height;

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
        { width: frameWidth, height: frameHeight },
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
    [frameHeight, frameWidth, states.length, viewportSize],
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
      "[data-bubble-marker], [data-bubble-card], [data-bubble-composer], [data-focus-state-rail], iframe, button, input, textarea, a",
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
            <ArrowLeft size={14} />
            <span>Canvas</span>
            <kbd className="lb-kbd">Esc</kbd>
          </button>

          <div className="lb-focus-meta">
            <h1 className="lb-focus-title">{screen.title}</h1>
            {activeHtml && (
              <span className="lb-html-badge" data-focus-html-badge="">
                HTML
              </span>
            )}
            {activity && (
              <span className="lb-working-pill" data-screen-working={screen.id}>
                <span className="lb-working-dot" aria-hidden="true" />
                <span>{activity.label}</span>
              </span>
            )}
            {(activeVariant?.label || screen.stateLabel) && (
              <span className="lb-artboard-pill" data-focus-active-state="">
                {activeVariant?.label ?? screen.stateLabel}
              </span>
            )}
            {screen.persona && <span className="lb-meta-chip">{screen.persona}</span>}
            {screen.route && <span className="lb-meta-mono">{screen.route}</span>}
            <span className="lb-meta-mono">
              {frameWidth}×{frameHeight}
            </span>
            {screen.commit && (
              <span className="lb-meta-mono" title={`Commit ${screen.commit}`}>
                {screen.commit.slice(0, 7)}
              </span>
            )}
          </div>
        </div>

        <div className="lb-focus-right">
          {canRenderHtml && (
            <div className="lb-segmented" data-focus-html-toggle="" role="group" aria-label="Render mode">
              <button
                type="button"
                className={`lb-segmented-btn ${viewModeHtml ? "lb-segmented-btn-active" : ""}`}
                data-focus-view="html"
                onClick={() => setViewModeHtml(true)}
              >
                <Code2 size={12} />
                <span>Live HTML</span>
              </button>
              <button
                type="button"
                className={`lb-segmented-btn ${!viewModeHtml ? "lb-segmented-btn-active" : ""}`}
                data-focus-view="snapshot"
                onClick={() => setViewModeHtml(false)}
              >
                <ImageIcon size={12} />
                <span>Snapshot</span>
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
              <ChevronLeft size={15} />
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
              <ChevronRight size={15} />
            </button>
          </div>

          <div className="lb-btn-group">
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Zoom out"
              onClick={() => {
                const vp = viewportSize();
                controllerRef.current?.zoomAt(0.8, { x: vp.width / 2, y: vp.height / 2 });
              }}
            >
              <Minus size={14} />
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
                controllerRef.current?.zoomAt(1.25, { x: vp.width / 2, y: vp.height / 2 });
              }}
            >
              <Plus size={14} />
            </button>
            <button
              type="button"
              className="lb-icon-btn"
              aria-label="Fit screen"
              title="Fit screen (⌘0)"
              onClick={() => fitScreen(true)}
            >
              <Maximize size={14} />
            </button>
          </div>

          {screen.captureSpec && host.recaptureScreen && (
            <button
              type="button"
              className="lb-btn"
              data-focus-recapture=""
              disabled={Boolean(activity)}
              title="Recapture screen in place"
              onClick={() => void host.recaptureScreen!(screen.id)}
            >
              <RefreshCw size={14} />
              <span>{activity ? "Refreshing…" : "Refresh"}</span>
            </button>
          )}

          {screen.url && (
            <a
              href={screen.url}
              target="_blank"
              rel="noopener noreferrer"
              className="lb-btn lb-btn-primary"
              data-focus-open-live=""
              onClick={(e) => {
                if (host.openExternalUrl) {
                  e.preventDefault();
                  host.openExternalUrl(screen.url!);
                }
              }}
            >
              <ExternalLink size={14} />
              <span>Open live</span>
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
          <div
            className="lb-focus-frame-wrap"
            style={{ width: frameWidth, height: frameHeight }}
          >
            <div className="lb-focus-frame">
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
            </div>
            <AnnotationOverlay
              screen={screen}
              annotations={annotations}
              activeTool={activeTool}
              drawColor={drawColor}
              showResolved={showResolved}
              host={host}
            />
          </div>
        </div>

        {states.length > 0 && (
          <aside
            className="lb-focus-state-rail"
            data-focus-state-rail=""
            aria-label="Screen states"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="lb-state-rail-kicker">
              <span>Next states</span>
              <span>{states.length + 1}</span>
            </div>
            <button
              type="button"
              className={`lb-state-btn ${!activeVariant ? "lb-state-btn-active" : ""}`}
              data-focus-state-btn="default"
              onClick={() => onSelectState(null, null)}
            >
              <span className="lb-state-btn-dot" aria-hidden="true" />
              <span className="lb-state-btn-text">
                <span className="lb-state-btn-label">{screen.stateLabel || "Default"}</span>
              </span>
            </button>
            {states.map((st) => {
              const isActive = activeVariant?.id === st.id;
              const isJump = Boolean(st.targetScreenId && !st.image && !st.html);
              return (
                <button
                  key={st.id}
                  type="button"
                  className={`lb-state-btn ${isActive ? "lb-state-btn-active" : ""}`}
                  data-focus-state-btn={st.id}
                  title={st.description ?? st.label}
                  onClick={() => onSelectState(isActive ? null : st.id, st.targetScreenId ?? null)}
                >
                  {isJump ? (
                    <ArrowUpRight size={13} className="lb-state-btn-icon" aria-hidden="true" />
                  ) : (
                    <span className="lb-state-btn-dot" aria-hidden="true" />
                  )}
                  <span className="lb-state-btn-text">
                    <span className="lb-state-btn-label">{st.label}</span>
                    {st.description && <span className="lb-state-btn-desc">{st.description}</span>}
                  </span>
                </button>
              );
            })}
          </aside>
        )}
      </div>

      {screen.note && (
        <div className="lb-focus-note" data-focus-note="">
          {screen.note}
        </div>
      )}
    </div>
  );
});
