// Host-neutral CanvasView: renders sections and artboards at exact world coordinates
// (80 px Paper gaps), driven by CameraController with ZERO React re-renders during pan/zoom.

import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import {
  IconArrowsExpand,
  IconArrowUpRight,
  IconCheck,
  IconCode,
  IconDiffAdd,
  IconDiffDeleted,
  IconDiffModified,
  IconDiffSplit,
  IconRefresh,
  IconStarFill,
} from "@pierre/icons";
import {
  fitCamera,
  resolveFrontStateId,
  type ActiveTool,
  type AgentHarnessId,
  type BoardLayout,
  type Camera,
  type LiveboardHost,
  type ProposalKind,
  type Screen,
  type ScreenActivity,
  type ScreenAnnotation,
  type ScreenLayout,
  type ScreenStateVariant,
  type SectionLayout,
} from "@liveboard/core";
import { AnnotationOverlay, type OpenAnnotationRequest } from "./AnnotationOverlay";
import { AgentMatrixGlyph, DigitalDotMatrixOverlay } from "./AgentWorkingOverlay";
import { CameraController } from "./CameraController";

/** Explicit pointer gesture state — never inferred from booleans. */
type CanvasGesture =
  | { readonly kind: "idle" }
  | {
      readonly kind: "panning";
      readonly pointerId: number;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startCamX: number;
      readonly startCamY: number;
      readonly moved: boolean;
    };

const EMPTY_STATES: readonly ScreenStateVariant[] = [];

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

function ProposalIcon({ kind, size = 13 }: { kind: ProposalKind; size?: number }) {
  switch (kind) {
    case "addition":
      return <IconDiffAdd size={size} />;
    case "removal":
      return <IconDiffDeleted size={size} />;
    case "change":
      return <IconDiffModified size={size} />;
  }
}

const ArtboardCard = memo(function ArtboardCard({
  item,
  beatNumber,
  activeStateId,
  annotations,
  activity,
  activeTool,
  drawColor,
  showResolved,
  host,
  selected,
  onSelect,
  onFocus,
  onCompareProposed,
  onSelectState,
  onOpenExternal,
  connectedAgents,
  unreadAnnotationIds,
  openAnnotationRequest,
  onAnnotationViewed,
}: {
  item: ScreenLayout;
  beatNumber?: number | null;
  activeStateId?: string | null;
  annotations: readonly ScreenAnnotation[];
  activity: ScreenActivity | null;
  activeTool: ActiveTool;
  drawColor: string;
  showResolved: boolean;
  host: LiveboardHost;
  selected: boolean;
  onSelect: (screenId: string) => void;
  onFocus: (screenId: string) => void;
  onCompareProposed: (screenId: string, stateId: string) => void;
  onSelectState: (screenId: string, stateId: string | null, targetScreenId?: string | null) => void;
  onOpenExternal?: (url: string) => void;
  connectedAgents?: readonly AgentHarnessId[];
  unreadAnnotationIds?: ReadonlySet<string>;
  openAnnotationRequest?: OpenAnnotationRequest | null;
  onAnnotationViewed?: (annotationId: string) => void;
}) {
  const { screen, rect } = item;
  const states = screen.states ?? EMPTY_STATES;
  const proposedStates = states.filter((s) => s.kind === "proposed");
  const regularStates = states.filter((s) => s.kind !== "proposed");
  const frontStateId = resolveFrontStateId(screen);
  const effectiveStateId = activeStateId !== undefined ? activeStateId : frontStateId;
  const activeVariant = effectiveStateId ? states.find((s) => s.id === effectiveStateId) ?? null : null;
  const compareTargetProposed =
    (activeVariant?.kind === "proposed" ? activeVariant : null) ??
    (frontStateId ? proposedStates.find((s) => s.id === frontStateId) ?? null : null) ??
    proposedStates[proposedStates.length - 1] ??
    null;
  const proposalKind: ProposalKind | null =
    screen.proposal?.kind ?? (proposedStates.length > 0 ? "change" : null);
  const displayHash = activeVariant?.image?.hash ?? screen.image.hash;
  const assetUrl = displayHash ? host.assetUrl(displayHash) : "";
  const isHtml = Boolean(activeVariant?.html ?? screen.html);
  const hasManualPreviewState = Boolean(activeStateId !== undefined && activeVariant && activeVariant.kind !== "proposed");
  const recommendedId =
    screen.decision?.recommendedStateId ?? proposedStates.find((s) => s.recommended)?.id ?? null;
  const rawMetaBadge =
    activeVariant?.kind === "proposed"
      ? null
      : (activeVariant?.label ?? screen.beat?.branchLabel ?? screen.stateLabel ?? screen.persona);
  const metaBadge =
    rawMetaBadge && rawMetaBadge.trim().toLowerCase() !== "default" ? rawMetaBadge : null;
  const compact = rect.width < 520;
  const isSystemBeat = screen.beat?.kind === "system" && !screen.image.hash;
  const stepLabel =
    typeof beatNumber === "number" ? String(beatNumber).padStart(2, "0") : null;
  const diffClass = proposalKind ? `lb-artboard-diff-${proposalKind}` : "";

  if (isSystemBeat) {
    return (
      <div
        className={`lb-artboard lb-system-beat ${selected ? "lb-artboard-selected" : ""} ${diffClass}`}
        data-artboard={screen.id}
        data-system-beat={screen.id}
        data-section-id={screen.sectionId}
        data-proposal-kind={proposalKind ?? undefined}
        style={{
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(screen.id);
        }}
      >
        <div className="lb-system-beat-card" data-artboard-frame={screen.id}>
          <div className="lb-system-beat-head">
            {stepLabel && (
              <span className="lb-beat-num" data-beat-index={beatNumber}>
                {stepLabel}
              </span>
            )}
            <span className="lb-system-beat-kicker">Behind the scenes</span>
            {proposalKind && (
              <span
                className={`lb-diff-icon-badge lb-diff-tag-${proposalKind}`}
                data-proposal-badge={proposalKind}
                title={proposalBadgeLabel(proposalKind)}
                aria-label={proposalBadgeLabel(proposalKind)}
              >
                <ProposalIcon kind={proposalKind} size={13} />
              </span>
            )}
            {screen.beat?.branchLabel && (
              <span className="lb-artboard-pill">{screen.beat.branchLabel}</span>
            )}
          </div>
          <div className="lb-system-beat-title">{screen.title}</div>
          {screen.note && <p className="lb-system-beat-body">{screen.note}</p>}
        </div>

        <AnnotationOverlay
          screen={screen}
          annotations={annotations}
          activeTool={activeTool}
          drawColor={drawColor}
          showResolved={showResolved}
          host={host}
          scaledForCanvas
          connectedAgents={connectedAgents}
          unreadAnnotationIds={unreadAnnotationIds}
          openAnnotationRequest={openAnnotationRequest}
          onAnnotationViewed={onAnnotationViewed}
        />
      </div>
    );
  }

  return (
    <div
      className={`lb-artboard ${selected ? "lb-artboard-selected" : ""} ${compact ? "lb-artboard-compact" : ""} ${activity ? "lb-artboard-working" : ""} ${diffClass}`}
      data-artboard={screen.id}
      data-section-id={screen.sectionId}
      data-proposal-kind={proposalKind ?? undefined}
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    >
      <div className="lb-artboard-head" data-artboard-head={screen.id}>
        <div className="lb-artboard-titles">
          {stepLabel && (
            <span className="lb-beat-num" data-beat-index={beatNumber}>
              {stepLabel}
            </span>
          )}
          <span className="lb-artboard-title" title={screen.title}>
            {screen.title}
          </span>
          {proposalKind && (
            <span
              className={`lb-diff-icon-badge lb-diff-tag-${proposalKind}`}
              data-proposal-badge={proposalKind}
              title={proposalBadgeLabel(proposalKind)}
              aria-label={proposalBadgeLabel(proposalKind)}
            >
              <ProposalIcon kind={proposalKind} size={13} />
            </span>
          )}
          {isHtml && (
            <span
              className="lb-html-icon-badge"
              data-html-badge={screen.id}
              title="Interactive HTML"
              aria-label="Interactive HTML"
            >
              <IconCode size={12} />
            </span>
          )}
          {activity && (
            <span
              className="lb-working-pill lb-working-pill-icon"
              data-screen-working={screen.id}
              title={activity.label}
              aria-label={activity.label}
            >
              <AgentMatrixGlyph />
            </span>
          )}
          {metaBadge && <span className="lb-artboard-pill">{metaBadge}</span>}
        </div>
        <div className={`lb-artboard-actions ${compareTargetProposed ? "lb-artboard-actions-visible" : ""}`}>
          {compareTargetProposed && (
            <button
              type="button"
              className="lb-chip-btn lb-compare-btn"
              data-compare-btn={screen.id}
              aria-label={`Compare ${screen.title}`}
              title="Compare before and after"
              onClick={(e) => {
                e.stopPropagation();
                onCompareProposed(screen.id, compareTargetProposed.id);
              }}
            >
              <IconDiffSplit size={12} />
            </button>
          )}
          {screen.captureSpec && host.recaptureScreen && (
            <button
              type="button"
              className="lb-chip-btn"
              data-recapture-btn={screen.id}
              disabled={Boolean(activity)}
              aria-label={`Refresh ${screen.title}`}
              title="Recapture screen in place"
              onClick={(e) => {
                e.stopPropagation();
                void host.recaptureScreen!(screen.id);
              }}
            >
              <IconRefresh size={12} />
            </button>
          )}
          <button
            type="button"
            className="lb-chip-btn"
            aria-label={`Focus ${screen.title}`}
            title="Focus screen (Enter)"
            onClick={(e) => {
              e.stopPropagation();
              onFocus(screen.id);
            }}
          >
            <IconArrowsExpand size={12} />
          </button>
          {screen.url && (
            <button
              type="button"
              className="lb-chip-btn"
              aria-label={`Open ${screen.title} live`}
              title="Open live page"
              onClick={(e) => {
                e.stopPropagation();
                if (onOpenExternal) onOpenExternal(screen.url!);
                else window.open(screen.url!, "_blank", "noopener,noreferrer");
              }}
            >
              <IconArrowUpRight size={12} />
            </button>
          )}
        </div>
      </div>

      <div
        className="lb-artboard-frame"
        data-artboard-frame={screen.id}
        role="button"
        tabIndex={0}
        aria-label={`${screen.title}${metaBadge ? `, ${metaBadge}` : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(screen.id);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          onFocus(screen.id);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onFocus(screen.id);
          }
        }}
      >
        <img
          src={assetUrl}
          alt={activeVariant ? `${screen.title} — ${activeVariant.label}` : screen.title}
          width={rect.width}
          height={rect.height}
          decoding="async"
          draggable={false}
          className="lb-artboard-img"
        />
        {activity && <DigitalDotMatrixOverlay label={activity.label} scaledForCanvas />}
      </div>

      {states.length > 0 && (
        <div
          className="lb-state-rail"
          data-state-rail={screen.id}
          data-has-active-state={hasManualPreviewState ? "1" : undefined}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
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
            data-state-btn="default"
            onClick={() => onSelectState(screen.id, null, null)}
          >
            <span className="lb-state-btn-label">
              {proposedStates.length > 0 ? screen.stateLabel || "Current" : screen.stateLabel || "Default"}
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
                data-state-btn={st.id}
                data-state-kind="proposed"
                data-state-recommended={isRecommended ? "1" : undefined}
                data-state-picked={isPicked ? "1" : undefined}
                title={st.description ?? st.label}
                onClick={() =>
                  onSelectState(screen.id, st.id, st.targetScreenId ?? null)
                }
              >
                <span className="lb-state-btn-main">
                  <IconDiffModified size={12} className="lb-state-btn-icon" />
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
                data-state-btn={st.id}
                data-state-kind="state"
                title={st.description ?? st.label}
                onClick={() =>
                  onSelectState(screen.id, isActive ? null : st.id, st.targetScreenId ?? null)
                }
              >
                <span className="lb-state-btn-main">
                  {isJump && <IconArrowUpRight size={12} className="lb-state-btn-icon" />}
                  <span className="lb-state-btn-label">{st.label}</span>
                </span>
                {isActive && <IconCheck size={12} className="lb-state-btn-check" />}
              </button>
            );
          })}
        </div>
      )}

      <AnnotationOverlay
        screen={screen}
        annotations={annotations}
        activeTool={activeTool}
        drawColor={drawColor}
        showResolved={showResolved}
        host={host}
        scaledForCanvas
        connectedAgents={connectedAgents}
        unreadAnnotationIds={unreadAnnotationIds}
        openAnnotationRequest={openAnnotationRequest}
        onAnnotationViewed={onAnnotationViewed}
      />
    </div>
  );
});

const SectionHeading = memo(function SectionHeading({
  sectionLayout,
}: {
  sectionLayout: SectionLayout;
}) {
  const { section, headerRect } = sectionLayout;
  return (
    <div
      className="lb-section-header"
      data-section-header={section.id}
      style={
        {
          left: headerRect.x,
          top: headerRect.y,
          height: headerRect.height,
          "--lb-section-w": `${headerRect.width}px`,
        } as React.CSSProperties
      }
    >
      <h2 className="lb-section-title" title={section.title}>
        {section.title}
      </h2>
    </div>
  );
});

export interface CanvasHandle {
  fitAll(): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomTo100(): void;
  jumpToSection(sectionId: string): void;
  jumpToScreen(screenId: string): void;
  getCamera(): Camera;
  setCameraImmediate(camera: Camera): void;
}

const EMPTY_ANNOTATIONS: readonly ScreenAnnotation[] = [];

function findCenteredSectionId(
  cam: Camera,
  vp: { width: number; height: number },
  sections: readonly SectionLayout[],
): string | null {
  if (sections.length <= 1) return null;
  const cx = (vp.width / 2 - cam.x) / cam.zoom;
  const cy = (vp.height / 2 - cam.y) / cam.zoom;
  const pad = 96;
  let bestId: string | null = null;
  let bestDist = Infinity;
  for (const s of sections) {
    const b = s.bounds;
    if (
      cx >= b.x - pad &&
      cx <= b.x + b.width + pad &&
      cy >= b.y - pad &&
      cy <= b.y + b.height + pad
    ) {
      const dist = Math.hypot(cx - (b.x + b.width / 2), cy - (b.y + b.height / 2));
      if (dist < bestDist) {
        bestDist = dist;
        bestId = s.section.id;
      }
    }
  }
  return bestId;
}

export const CanvasView = memo(function CanvasView({
  layout,
  activePageId,
  annotationsByScreen,
  activityByScreen,
  activeActivities = [],
  activeStateByScreen,
  activeTool,
  drawColor,
  showResolved,
  host,
  selectedScreenId,
  initialCamera,
  zoomReadoutRef,
  handleRef,
  onSelectScreen,
  onFocusScreen,
  onCompareProposed,
  onSelectScreenState,
  onActiveSectionChange,
  connectedAgents,
  unreadAnnotationIds,
  openAnnotationRequest,
  onAnnotationViewed,
}: {
  layout: BoardLayout;
  activePageId?: string | null;
  annotationsByScreen: ReadonlyMap<string, readonly ScreenAnnotation[]>;
  activityByScreen: ReadonlyMap<string, ScreenActivity>;
  activeActivities?: readonly ScreenActivity[];
  activeStateByScreen: Readonly<Record<string, string | null>>;
  activeTool: ActiveTool;
  drawColor: string;
  showResolved: boolean;
  host: LiveboardHost;
  selectedScreenId: string | null;
  initialCamera: Camera | null;
  zoomReadoutRef: React.RefObject<HTMLElement | null>;
  handleRef: React.MutableRefObject<CanvasHandle | null>;
  onSelectScreen: (screenId: string | null) => void;
  onFocusScreen: (screenId: string, returnCamera: Camera) => void;
  onCompareProposed: (screenId: string, stateId: string, returnCamera: Camera) => void;
  onSelectScreenState: (screenId: string, stateId: string | null, targetScreenId?: string | null) => void;
  onActiveSectionChange?: (sectionId: string | null) => void;
  connectedAgents?: readonly AgentHarnessId[];
  unreadAnnotationIds?: ReadonlySet<string>;
  openAnnotationRequest?: OpenAnnotationRequest | null;
  onAnnotationViewed?: (annotationId: string) => void;
}) {
  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  const stageRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<CameraController | null>(null);
  const gestureRef = useRef<CanvasGesture>({ kind: "idle" });
  const spaceHeldRef = useRef(false);
  const hasFittedRef = useRef(false);
  const hadScreensRef = useRef(layout.byScreenId.size > 0);

  if (!controllerRef.current) {
    controllerRef.current = new CameraController(initialCamera ?? { x: 0, y: 0, zoom: 0.4 });
  }

  const reducedMotion = () =>
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const viewportSize = useCallback(() => {
    const el = stageRef.current;
    return {
      width: el?.clientWidth || 1280,
      height: el?.clientHeight || 800,
    };
  }, []);

  const ghostArtboards = useMemo(() => {
    const gap = layout.isStoryboard ? 260 : 80;
    return activeActivities
      .filter(
        (act) =>
          act.kind === "creating" &&
          Boolean(act.screenId) &&
          !layout.byScreenId.has(act.screenId) &&
          (!act.pageId || act.pageId === activePageId),
      )
      .map((act, ghostIdx) => {
        const width = act.width && act.width > 120 ? act.width : 1280;
        const height = act.height && act.height > 120 ? act.height : 800;
        const matchingSec = act.sectionId
          ? layout.sections.find((s) => s.section.id === act.sectionId)
          : layout.sections[layout.sections.length - 1];
        let x = 80 + ghostIdx * (width + gap);
        let y = 140;
        if (matchingSec && matchingSec.screens.length > 0) {
          const last = matchingSec.screens[matchingSec.screens.length - 1]!;
          x = last.rect.x + last.rect.width + gap + ghostIdx * (width + gap);
          y = last.rect.y;
        } else if (layout.sections.length > 0) {
          x = layout.bounds.x + ghostIdx * (width + gap);
          y = layout.bounds.y + layout.bounds.height + 160;
        }
        return { act, x, y, width, height };
      });
  }, [activeActivities, activePageId, layout]);

  const fitBounds = useMemo(() => {
    if (ghostArtboards.length === 0) return layout.bounds;
    const hasReal = layout.byScreenId.size > 0;
    let minX = hasReal ? layout.bounds.x : Infinity;
    let minY = hasReal ? layout.bounds.y : Infinity;
    let maxX = hasReal ? layout.bounds.x + layout.bounds.width : -Infinity;
    let maxY = hasReal ? layout.bounds.y + layout.bounds.height : -Infinity;
    for (const g of ghostArtboards) {
      if (g.x < minX) minX = g.x;
      if (g.y - 44 < minY) minY = g.y - 44;
      if (g.x + g.width > maxX) maxX = g.x + g.width;
      if (g.y + g.height > maxY) maxY = g.y + g.height;
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    };
  }, [ghostArtboards, layout.bounds, layout.byScreenId.size]);

  const computeFit = useCallback(
    () => fitCamera(fitBounds, viewportSize(), 72),
    [fitBounds, viewportSize],
  );

  // Bind DOM targets once and fit on initial mount (or restore returned camera).
  useEffect(() => {
    const ctrl = controllerRef.current!;
    ctrl.bind({
      world: worldRef.current,
      zoomReadout: zoomReadoutRef.current,
    });
    if (!hasFittedRef.current) {
      hasFittedRef.current = true;
      const startCam = initialCamera ?? computeFit();
      ctrl.setImmediate(startCam);
      ctrl.applyNow();
    }
    return () => {
      ctrl.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-bind zoomReadoutRef if parent mounts it after effect, and auto-fit once when an empty page/storyboard gets its first beats or ghost artboard.
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl) return;
    ctrl.bind({
      world: worldRef.current,
      zoomReadout: zoomReadoutRef.current,
    });
    const hasContentNow = layout.byScreenId.size > 0 || ghostArtboards.length > 0;
    if (!hadScreensRef.current && hasContentNow) {
      hadScreensRef.current = true;
      ctrl.setImmediate(computeFit());
      ctrl.applyNow();
    }
  }, [computeFit, zoomReadoutRef, layout, ghostArtboards.length]);

  // Keep sidebar active subsection synced after manual pan/zoom settles (0 re-renders during gestures).
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !onActiveSectionChange) return;
    ctrl.setOnIdle((cam) => {
      onActiveSectionChange(findCenteredSectionId(cam, viewportSize(), layout.sections));
    });
    return () => ctrl.setOnIdle(null);
  }, [layout.sections, onActiveSectionChange, viewportSize]);

  // Expose imperative controls to the top toolbar (zero React state on pan/zoom).
  useEffect(() => {
    const ctrl = controllerRef.current!;
    handleRef.current = {
      fitAll() {
        ctrl.glideTo(computeFit(), reducedMotion());
        onActiveSectionChange?.(null);
      },
      zoomIn() {
        const vp = viewportSize();
        ctrl.glideZoomAt(1.25, { x: vp.width / 2, y: vp.height / 2 }, reducedMotion());
      },
      zoomOut() {
        const vp = viewportSize();
        ctrl.glideZoomAt(0.8, { x: vp.width / 2, y: vp.height / 2 }, reducedMotion());
      },
      zoomTo100() {
        const vp = viewportSize();
        ctrl.glideToZoomAt(1, { x: vp.width / 2, y: vp.height / 2 }, reducedMotion());
      },
      jumpToSection(sectionId: string) {
        const found = layout.sections.find((s) => s.section.id === sectionId);
        if (!found) return;
        const target = fitCamera(found.bounds, viewportSize(), 80);
        ctrl.glideTo(target, reducedMotion());
        onActiveSectionChange?.(sectionId);
      },
      jumpToScreen(screenId: string) {
        const found = layout.byScreenId.get(screenId);
        if (!found) return;
        const target = fitCamera(found.rect, viewportSize(), 96);
        ctrl.glideTo(target, reducedMotion());
        onActiveSectionChange?.(found.screen.sectionId);
      },
      getCamera() {
        return ctrl.getCamera();
      },
      setCameraImmediate(camera: Camera) {
        ctrl.setImmediate(camera);
        ctrl.applyNow();
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [computeFit, handleRef, layout.byScreenId, layout.sections, onActiveSectionChange, viewportSize]);

  // Non-passive wheel listener for smooth native trackpad pan & pinch-zoom (zero React renders).
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ctrl = controllerRef.current!;

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };

      if (event.ctrlKey || event.metaKey) {
        const clampedDelta = Math.max(-40, Math.min(40, event.deltaY));
        const factor = Math.exp(-clampedDelta * 0.012);
        ctrl.zoomAt(factor, anchor);
      } else {
        ctrl.panBy(-event.deltaX, -event.deltaY);
      }
    };

    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, []);

  // Spacebar pan cursor & keyboard shortcuts (Fit / Zoom).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }
      if (event.code === "Space" && !spaceHeldRef.current) {
        spaceHeldRef.current = true;
        stageRef.current?.classList.add("lb-stage-grab");
      }
      if ((event.metaKey || event.ctrlKey) && event.key === "0") {
        event.preventDefault();
        handleRef.current?.fitAll();
      } else if ((event.metaKey || event.ctrlKey) && (event.key === "=" || event.key === "+")) {
        event.preventDefault();
        handleRef.current?.zoomIn();
      } else if ((event.metaKey || event.ctrlKey) && event.key === "-") {
        event.preventDefault();
        handleRef.current?.zoomOut();
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        spaceHeldRef.current = false;
        stageRef.current?.classList.remove("lb-stage-grab");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [handleRef]);

  const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const isMiddle = event.button === 1;
    const isPrimary = event.button === 0;
    const onInteractive = (event.target as HTMLElement | null)?.closest(
      "[data-artboard-frame], [data-bubble-marker], [data-bubble-card], [data-anno-overlay], [data-state-rail], button",
    );

    // Pan with middle mouse, Space+drag anywhere, or left-drag on canvas background.
    if (isMiddle || (isPrimary && (spaceHeldRef.current || !onInteractive))) {
      event.preventDefault();
      const ctrl = controllerRef.current!;
      const cam = ctrl.getCamera();
      gestureRef.current = {
        kind: "panning",
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startCamX: cam.x,
        startCamY: cam.y,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.classList.add("lb-stage-grabbing");
    }
  }, []);

  const handlePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.kind !== "panning" || g.pointerId !== event.pointerId) return;
    const dx = event.clientX - g.startClientX;
    const dy = event.clientY - g.startClientY;
    if (!g.moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
      gestureRef.current = { ...g, moved: true };
    }
    const ctrl = controllerRef.current!;
    ctrl.setImmediate({
      x: g.startCamX + dx,
      y: g.startCamY + dy,
      zoom: ctrl.getCamera().zoom,
    });
  }, []);

  const handlePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const g = gestureRef.current;
      if (g.kind !== "panning" || g.pointerId !== event.pointerId) return;
      gestureRef.current = { kind: "idle" };
      event.currentTarget.classList.remove("lb-stage-grabbing");
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!g.moved) {
        onSelectScreen(null);
      }
    },
    [onSelectScreen],
  );

  const handleFocus = useCallback(
    (screenId: string) => {
      const cam = controllerRef.current?.getCamera() ?? { x: 0, y: 0, zoom: 1 };
      onFocusScreen(screenId, cam);
    },
    [onFocusScreen],
  );

  const handleCompare = useCallback(
    (screenId: string, stateId: string) => {
      const cam = controllerRef.current?.getCamera() ?? { x: 0, y: 0, zoom: 1 };
      onCompareProposed(screenId, stateId, cam);
    },
    [onCompareProposed],
  );

  return (
    <div
      ref={stageRef}
      className="lb-stage"
      data-liveboard-canvas=""
      data-render-count={renderCountRef.current}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <div ref={worldRef} className="lb-world" data-liveboard-world="">
        {layout.sections.map((sectionLayout) => (
          <SectionHeading key={sectionLayout.section.id} sectionLayout={sectionLayout} />
        ))}
        {layout.isStoryboard &&
          layout.sections.flatMap((sectionLayout) =>
            sectionLayout.screens.slice(1).map((nextItem, idx) => {
              const prevItem = sectionLayout.screens[idx]!;
              const gapWidth = nextItem.rect.x - (prevItem.rect.x + prevItem.rect.width);
              if (gapWidth <= 12) return null;
              const midY = Math.round(
                (prevItem.rect.y + prevItem.rect.height / 2 + nextItem.rect.y + nextItem.rect.height / 2) / 2,
              );
              const leftX = prevItem.rect.x + prevItem.rect.width;
              const label = nextItem.screen.beat?.transitionLabel ?? null;
              return (
                <div
                  key={`conn-${prevItem.screen.id}-${nextItem.screen.id}`}
                  className="lb-beat-connector"
                  data-beat-connector={nextItem.screen.id}
                  style={{
                    left: leftX,
                    top: midY,
                    width: gapWidth,
                  }}
                >
                  {label && <span className="lb-beat-connector-label">{label}</span>}
                  <svg
                    className="lb-beat-connector-svg"
                    viewBox="0 0 120 24"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <line
                      x1="10"
                      y1="12"
                      x2="104"
                      y2="12"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                    />
                    <polyline
                      points="96,5 106,12 96,19"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              );
            }),
          )}
        {layout.sections.flatMap((sectionLayout) =>
          sectionLayout.screens.map((item, idx) => (
            <ArtboardCard
              key={item.screen.id}
              item={item}
              beatNumber={layout.isStoryboard ? idx + 1 : null}
              activeStateId={activeStateByScreen[item.screen.id]}
              annotations={annotationsByScreen.get(item.screen.id) ?? EMPTY_ANNOTATIONS}
              activity={activityByScreen.get(item.screen.id) ?? null}
              activeTool={activeTool}
              drawColor={drawColor}
              showResolved={showResolved}
              host={host}
              selected={selectedScreenId === item.screen.id}
              onSelect={onSelectScreen}
              onFocus={handleFocus}
              onCompareProposed={handleCompare}
              onSelectState={onSelectScreenState}
              onOpenExternal={host.openExternalUrl}
              connectedAgents={connectedAgents}
              unreadAnnotationIds={unreadAnnotationIds}
              openAnnotationRequest={openAnnotationRequest}
              onAnnotationViewed={onAnnotationViewed}
            />
          )),
        )}
        {ghostArtboards.map(({ act, x, y, width, height }) => (
          <div
            key={act.id ?? act.screenId}
            className="lb-artboard lb-artboard-working lb-ghost-artboard"
            data-ghost-artboard={act.screenId}
            style={{ left: x, top: y, width, height }}
          >
            <div className="lb-artboard-head">
              <div className="lb-artboard-titles">
                <span className="lb-artboard-title">{act.title || "New screen"}</span>
                <span className="lb-working-pill lb-working-pill-icon" title={act.label}>
                  <AgentMatrixGlyph />
                </span>
              </div>
            </div>
            <div className="lb-artboard-frame lb-ghost-frame">
              <DigitalDotMatrixOverlay label={act.label} scaledForCanvas />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
});

export function allOrderedScreens(layout: BoardLayout): Screen[] {
  return layout.sections.flatMap((s) => s.screens.map((item) => item.screen));
}
