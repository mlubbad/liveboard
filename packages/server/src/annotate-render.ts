// Composited PNG renderer for agent visual handoff.
// Bakes screen-local vector drawings (freehand, arrows, boxes) and Plannotator-style
// numbered message bubbles directly onto the real screenshot PNG (full screen or tightly
// cropped around a single annotation with context), cached on disk by content hash.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MarkupElement, Screen, ScreenAnnotation } from "@liveboard/core";
import type { CaptureEngine } from "./capture.ts";

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function renderMarkupSvg(el: MarkupElement, w: number, h: number): string {
  const color = escapeXml(el.color);
  const sw = Math.max(2, el.strokeWidth);

  switch (el.kind) {
    case "freehand": {
      if (el.points.length < 2) return "";
      const pts = el.points
        .map((p) => `${(p.x * w).toFixed(1)},${(p.y * h).toFixed(1)}`)
        .join(" ");
      return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`;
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
      // Shorten shaft slightly so it meets the arrowhead cleanly.
      const sx2 = x2 - headLen * 0.55 * Math.cos(angle);
      const sy2 = y2 - headLen * 0.55 * Math.sin(angle);
      return [
        `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${sx2.toFixed(1)}" y2="${sy2.toFixed(1)}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`,
        `<polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${hx1.toFixed(1)},${hy1.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}" fill="${color}" />`,
      ].join("");
    }
    case "rect": {
      const rx = el.rect.x * w;
      const ry = el.rect.y * h;
      const rw = el.rect.width * w;
      const rh = el.rect.height * h;
      return [
        `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="6" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="${sw}" />`,
      ].join("");
    }
  }
}

/** Plannotator-style speech bubble pin with number, anchored at (ax, ay). */
function renderBubbleSvg(ann: ScreenAnnotation, w: number, h: number): string {
  const cx = Math.min(w - 20, Math.max(20, ann.anchor.x * w));
  const cy = Math.min(h - 20, Math.max(20, ann.anchor.y * h));
  const fill = ann.status === "resolved" ? "#6b7280" : "#3b63f6";
  // Speech bubble shape (rounded pill with bottom-left tail pointing at the anchor).
  return `<g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)})" filter="url(#lb-bubble-shadow)">
    <path d="M 0 0 L 2 -8 A 14 14 0 1 1 11 -2 Z" fill="${fill}" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round" />
    <text x="12" y="-14" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="13" font-weight="700">${ann.number}</text>
  </g>`;
}

function computeCropBox(
  ann: ScreenAnnotation,
  w: number,
  h: number,
): { x: number; y: number; width: number; height: number } {
  let minX = ann.anchor.x * w;
  let maxX = ann.anchor.x * w;
  let minY = ann.anchor.y * h;
  let maxY = ann.anchor.y * h;

  const include = (px: number, py: number) => {
    minX = Math.min(minX, px);
    maxX = Math.max(maxX, px);
    minY = Math.min(minY, py);
    maxY = Math.max(maxY, py);
  };

  for (const el of ann.markup) {
    if (el.kind === "freehand") {
      for (const p of el.points) include(p.x * w, p.y * h);
    } else if (el.kind === "arrow") {
      include(el.from.x * w, el.from.y * h);
      include(el.to.x * w, el.to.y * h);
    } else if (el.kind === "rect") {
      include(el.rect.x * w, el.rect.y * h);
      include((el.rect.x + el.rect.width) * w, (el.rect.y + el.rect.height) * h);
    }
  }

  // Generous context padding so vision agents can see surrounding UI labels clearly.
  const pad = 120;
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  const right = Math.min(w, Math.ceil(maxX + pad));
  const bottom = Math.min(h, Math.ceil(maxY + pad));
  return {
    x,
    y,
    width: Math.max(160, Math.min(w - x, right - x)),
    height: Math.max(160, Math.min(h - y, bottom - y)),
  };
}

export async function renderAnnotatedPng(input: {
  readonly capture: CaptureEngine;
  readonly cacheDir: string;
  readonly imageBuffer: Buffer;
  readonly screen: Screen;
  readonly annotations: readonly ScreenAnnotation[];
  readonly cropAnnotationId?: string | null;
}): Promise<Buffer> {
  const { capture, cacheDir, imageBuffer, screen, annotations, cropAnnotationId } = input;
  mkdirSync(cacheDir, { recursive: true });

  const cacheKey = createHash("sha256")
    .update(
      JSON.stringify({
        v: 1,
        hash: screen.image.hash,
        w: screen.image.width,
        h: screen.image.height,
        cropAnnotationId: cropAnnotationId ?? null,
        annotations: annotations.map((a) => ({
          id: a.id,
          number: a.number,
          anchor: a.anchor,
          status: a.status,
          markup: a.markup,
        })),
      }),
    )
    .digest("hex");

  const cachePath = join(cacheDir, `${cacheKey}.png`);
  if (existsSync(cachePath)) {
    return readFileSync(cachePath);
  }

  const w = screen.image.width;
  const h = screen.image.height;
  const targetCropAnn = cropAnnotationId
    ? annotations.find((a) => a.id === cropAnnotationId) ?? null
    : null;
  const drawList = targetCropAnn ? [targetCropAnn] : annotations;

  const markupSvg = drawList
    .flatMap((ann) => ann.markup.map((el) => renderMarkupSvg(el, w, h)))
    .join("\n");
  const bubblesSvg = drawList.map((ann) => renderBubbleSvg(ann, w, h)).join("\n");
  const dataUri = `data:${screen.image.contentType};base64,${imageBuffer.toString("base64")}`;

  const html = `<!doctype html>
<html>
<head>
<style>
  html, body { margin: 0; padding: 0; width: ${w}px; height: ${h}px; overflow: hidden; background: #fff; }
  .stage { position: relative; width: ${w}px; height: ${h}px; }
  img { display: block; width: ${w}px; height: ${h}px; }
  svg { position: absolute; inset: 0; width: ${w}px; height: ${h}px; overflow: visible; }
</style>
</head>
<body>
  <div class="stage">
    <img src="${dataUri}" />
    <svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="lb-bubble-shadow" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="rgba(15,23,42,0.32)" />
        </filter>
      </defs>
      ${markupSvg}
      ${bubblesSvg}
    </svg>
  </div>
</body>
</html>`;

  const browser = await capture.getBrowser();
  const context = await browser.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
  });

  try {
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load" });
    const clip = targetCropAnn ? computeCropBox(targetCropAnn, w, h) : undefined;
    const png = await page.screenshot({ type: "png", ...(clip ? { clip } : {}) });
    writeFileSync(cachePath, png);
    return png;
  } finally {
    await context.close();
  }
}
