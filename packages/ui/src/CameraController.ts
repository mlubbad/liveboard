// Zero-React-rerender CameraController for 60-120fps pan and zoom.
// Writes transforms directly to the GPU-composited world layer via rAF.
// Explicit gesture state (no scattered booleans); user input cancels any active glide immediately.

import { clampZoom, zoomAroundPoint, type Camera, type Point } from "@liveboard/core";

const MIN_GLIDE_MS = 200;
const MAX_GLIDE_MS = 310;

/** Exponential ease-out curve (snappy start, velvety settle). */
function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

function computeGlideDuration(from: Camera, to: Camera): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const zoomDelta = Math.abs(Math.log2(Math.max(0.01, to.zoom) / Math.max(0.01, from.zoom)));
  const raw = 175 + dist * 0.045 + zoomDelta * 36;
  return Math.max(MIN_GLIDE_MS, Math.min(MAX_GLIDE_MS, Math.round(raw)));
}

export interface CameraDomTargets {
  world: HTMLElement | null;
  zoomReadout: HTMLElement | null;
}

export class CameraController {
  private camera: Camera;
  private targets: CameraDomTargets = { world: null, zoomReadout: null };
  private rafId: number | null = null;
  private glideRafId: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private onIdle: ((camera: Camera) => void) | null = null;
  private dirty = false;

  constructor(initial: Camera = { x: 0, y: 0, zoom: 1 }) {
    this.camera = initial;
  }

  setOnIdle(cb: ((camera: Camera) => void) | null): void {
    this.onIdle = cb;
  }

  private scheduleIdle(): void {
    if (!this.onIdle) return;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.onIdle?.(this.camera);
    }, 160);
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  getCamera(): Camera {
    return this.camera;
  }

  bind(targets: CameraDomTargets): void {
    this.targets = targets;
    this.applyNow();
  }

  setImmediate(next: Camera): void {
    this.cancelGlide();
    this.camera = { x: next.x, y: next.y, zoom: clampZoom(next.zoom) };
    this.scheduleApply();
  }

  panBy(dx: number, dy: number): void {
    this.cancelGlide();
    this.camera = {
      x: this.camera.x + dx,
      y: this.camera.y + dy,
      zoom: this.camera.zoom,
    };
    this.scheduleApply();
    this.scheduleIdle();
  }

  zoomAt(factor: number, anchor: Point): void {
    this.cancelGlide();
    this.camera = zoomAroundPoint(this.camera, this.camera.zoom * factor, anchor);
    this.scheduleApply();
    this.scheduleIdle();
  }

  setZoomAt(nextZoom: number, anchor: Point): void {
    this.cancelGlide();
    this.camera = zoomAroundPoint(this.camera, nextZoom, anchor);
    this.scheduleApply();
    this.scheduleIdle();
  }

  /** Smooth interruptible zoom glide for toolbar +/- buttons (never used on 1:1 trackpad pinch). */
  glideZoomAt(factor: number, anchor: Point, reducedMotion = false): void {
    const target = zoomAroundPoint(this.camera, this.camera.zoom * factor, anchor);
    this.glideTo(target, reducedMotion);
  }

  glideToZoomAt(nextZoom: number, anchor: Point, reducedMotion = false): void {
    const target = zoomAroundPoint(this.camera, nextZoom, anchor);
    this.glideTo(target, reducedMotion);
  }

  glideTo(target: Camera, reducedMotion = false): void {
    this.cancelGlide();
    this.clearIdle();
    const clamped: Camera = {
      x: target.x,
      y: target.y,
      zoom: clampZoom(target.zoom),
    };
    if (reducedMotion) {
      this.camera = clamped;
      this.applyNow();
      return;
    }
    const from = this.camera;
    const duration = computeGlideDuration(from, clamped);
    const started = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const e = easeOutExpo(t);
      this.camera = {
        x: from.x + (clamped.x - from.x) * e,
        y: from.y + (clamped.y - from.y) * e,
        zoom: from.zoom + (clamped.zoom - from.zoom) * e,
      };
      this.applyNow();
      if (t < 1) {
        this.glideRafId = requestAnimationFrame(step);
      } else {
        this.glideRafId = null;
      }
    };
    this.glideRafId = requestAnimationFrame(step);
  }

  cancelGlide(): void {
    if (this.glideRafId !== null) {
      cancelAnimationFrame(this.glideRafId);
      this.glideRafId = null;
    }
  }

  dispose(): void {
    this.cancelGlide();
    this.clearIdle();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private scheduleApply(): void {
    if (this.dirty) return;
    this.dirty = true;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.dirty = false;
      this.applyNow();
    });
  }

  applyNow(): void {
    const { x, y, zoom } = this.camera;
    const { world, zoomReadout } = this.targets;
    if (world) {
      world.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
      // Screen-legible label & bubble scaling (pure CSS vars — zero React re-renders).
      const labelScale = Math.min(3.0, Math.max(1, 0.9 / zoom));
      const railScale = Math.min(1.45, Math.max(1, 0.9 / zoom));
      const sectionScale = Math.min(2.6, Math.max(1, 0.85 / zoom));
      const bubbleScale = Math.min(2.8, Math.max(1, 0.92 / zoom));
      world.style.setProperty("--lb-label-scale", labelScale.toFixed(3));
      world.style.setProperty("--lb-rail-scale", railScale.toFixed(3));
      world.style.setProperty("--lb-section-scale", sectionScale.toFixed(3));
      world.style.setProperty("--lb-bubble-scale", bubbleScale.toFixed(3));
      world.dataset.cameraZoom = String(Number(zoom.toFixed(4)));
      world.dataset.cameraX = String(Math.round(x));
      world.dataset.cameraY = String(Math.round(y));
      if (zoom >= 0.55) {
        world.dataset.zoomClose = "1";
      } else {
        delete world.dataset.zoomClose;
      }
    }
    if (zoomReadout) {
      zoomReadout.textContent = `${Math.round(zoom * 100)}%`;
    }
  }
}
