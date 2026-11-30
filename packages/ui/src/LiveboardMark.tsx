// Liveboard brand mark — Oblique Canvas (two skewed parallel screen planes on a 32x32 grid).
// Host-neutral, inline SVG using currentColor so it adapts cleanly to light and dark surfaces.

export function LiveboardMark({
  size = 16,
  className,
}: {
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <g id="oblique-canvas">
        <polygon points="8,6 18,6 13,26 3,26" fill="currentColor" />
        <polygon points="20,6 29,6 24,26 15,26" fill="currentColor" opacity="0.45" />
      </g>
    </svg>
  );
}
