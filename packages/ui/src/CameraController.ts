// Zero-React-rerender CameraController for 60-120fps pan and zoom.
// Writes transforms directly to the GPU-composited world layer and dot grid via rAF.
// Explicit gesture state (no scattered booleans); user input cancels any active glide immediately.

import { clampZoom, zoomAroundPoint, type Camera, type Point } from "@liveboard/core";

const GRID_CELL_BASE = 24;
const GLIDE_DURATION_MS = 260;

/** cubic-bezier(0.19, 1, 0.22, 1) ease-out curve. */
function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

export interface CameraDomTargets {
  world: HTMLElement | null;
  grid: HTMLElement | null;
  zoomReadout: HTMLElement | null;
}

export class CameraController {
  private camera: Camera;
  private targets: CameraDomTargets = { world: null, grid: null, zoomReadout: null };
  private rafId: number | null = null;
  private glideRafId: number | null = null;
  private dirty = false;

  constructor(initial: Camera = { x: 0, y: 0, zoom: 1 }) {
    this.camera = initial;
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
  }

  zoomAt(factor: number, anchor: Point): void {
    this.cancelGlide();
    this.camera = zoomAroundPoint(this.camera, this.camera.zoom * factor, anchor);
    this.scheduleApply();
  }

  setZoomAt(nextZoom: number, anchor: Point): void {
    this.cancelGlide();
    this.camera = zoomAroundPoint(this.camera, nextZoom, anchor);
    this.scheduleApply();
  }

  glideTo(target: Camera, reducedMotion = false): void {
    this.cancelGlide();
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
    const started = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / GLIDE_DURATION_MS);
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
    const { world, grid, zoomReadout } = this.targets;
    if (world) {
      world.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoom})`;
      // Screen-legible label & bubble scaling (pure CSS vars — zero React re-renders).
      const labelScale = Math.min(3.0, Math.max(1, 0.9 / zoom));
      const sectionScale = Math.min(2.6, Math.max(1, 0.85 / zoom));
      const bubbleScale = Math.min(2.8, Math.max(1, 0.92 / zoom));
      world.style.setProperty("--lb-label-scale", labelScale.toFixed(3));
      world.style.setProperty("--lb-section-scale", sectionScale.toFixed(3));
      world.style.setProperty("--lb-bubble-scale", bubbleScale.toFixed(3));
      world.dataset.cameraZoom = String(Number(zoom.toFixed(4)));
      world.dataset.cameraX = String(Math.round(x));
      world.dataset.cameraY = String(Math.round(y));
    }
    if (grid) {
      // Keep dot spacing comfortable across deep zoom-out by stepping grid octave cleanly.
      let cell = GRID_CELL_BASE * zoom;
      while (cell < 14) cell *= 2;
      while (cell > 48) cell /= 2;
      grid.style.backgroundSize = `${cell}px ${cell}px`;
      grid.style.backgroundPosition = `${x}px ${y}px`;
    }
    if (zoomReadout) {
      zoomReadout.textContent = `${Math.round(zoom * 100)}%`;
    }
  }
}
