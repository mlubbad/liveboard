// Paper-inspired Digital Dot-Matrix working overlay & 3x3 LED matrix glyph.
// 100% GPU-composited (transform + opacity only), zero rAF loops, full reduced-motion fallback.
// Strictly host-neutral.

import { memo } from "react";

const MATRIX_CELLS = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

export const AgentMatrixGlyph = memo(function AgentMatrixGlyph() {
  return (
    <span className="lb-matrix-glyph" aria-hidden="true">
      {MATRIX_CELLS.map((idx) => (
        <span key={idx} className={`lb-matrix-cell lb-matrix-cell-${idx}`} />
      ))}
    </span>
  );
});

export const DigitalDotMatrixOverlay = memo(function DigitalDotMatrixOverlay({
  label,
  scaledForCanvas = false,
}: {
  label: string;
  scaledForCanvas?: boolean;
}) {
  return (
    <div
      className={`lb-dot-matrix ${scaledForCanvas ? "lb-dot-matrix-canvas" : ""}`}
      data-agent-dot-matrix=""
      aria-live="polite"
    >
      <div className="lb-dot-matrix-base" aria-hidden="true" />
      <div className="lb-dot-matrix-wave" aria-hidden="true" />
      <div className="lb-dot-matrix-badge">
        <AgentMatrixGlyph />
        <span>{label}</span>
      </div>
    </div>
  );
});
