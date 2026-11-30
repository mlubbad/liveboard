// Host-neutral floating tool dock shared between Canvas mode and Focus mode.
// Explicit tool buttons (Select / Comment / Draw / Arrow / Box) + Plannotator semantic
// drawing colors + open/resolved comment visibility toggle.

import { memo } from "react";
import {
  IconArrowUpRight,
  IconCheckCircle,
  IconComment,
  IconCommentFill,
  IconCursor,
  IconPencil,
  IconSquircle,
} from "@pierre/icons";
import type { ActiveTool } from "@liveboard/core";

export const MARKUP_COLORS = [
  { id: "blue", label: "Blue", hex: "#3b63f6" },
  { id: "coral", label: "Red", hex: "#e5484d" },
  { id: "amber", label: "Amber", hex: "#e5930b" },
  { id: "emerald", label: "Green", hex: "#12a594" },
] as const;

const TOOLS: readonly {
  readonly id: ActiveTool;
  readonly label: string;
  readonly shortcut: string;
  readonly icon: typeof IconCursor;
}[] = [
  { id: "select", label: "Select", shortcut: "V", icon: IconCursor },
  { id: "comment", label: "Comment", shortcut: "C", icon: IconComment },
  { id: "draw", label: "Draw", shortcut: "D", icon: IconPencil },
  { id: "arrow", label: "Arrow", shortcut: "A", icon: IconArrowUpRight },
  { id: "rect", label: "Box", shortcut: "R", icon: IconSquircle },
];

export const ToolPill = memo(function ToolPill({
  activeTool,
  drawColor,
  openCount,
  resolvedCount,
  unreadCount = 0,
  commentsOpen = false,
  showResolved,
  onSelectTool,
  onSelectColor,
  onToggleResolved,
  onToggleComments,
}: {
  activeTool: ActiveTool;
  drawColor: string;
  openCount: number;
  resolvedCount: number;
  unreadCount?: number;
  commentsOpen?: boolean;
  showResolved: boolean;
  onSelectTool: (tool: ActiveTool) => void;
  onSelectColor: (hex: string) => void;
  onToggleResolved: () => void;
  onToggleComments?: () => void;
}) {
  const isDrawingTool = activeTool === "draw" || activeTool === "arrow" || activeTool === "rect";

  return (
    <div className="lb-tool-dock" role="toolbar" aria-label="Annotation tools" data-liveboard-tools="">
      <div className="lb-tool-group">
        {TOOLS.map((item) => {
          const Icon = item.icon;
          const active = activeTool === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`lb-tool-btn ${active ? "lb-tool-btn-active" : ""}`}
              data-tool-btn={item.id}
              aria-pressed={active}
              title={`${item.label} (${item.shortcut})`}
              onClick={() => onSelectTool(item.id)}
            >
              <Icon size={14} />
              <span>{item.label}</span>
              <kbd className="lb-tool-kbd">{item.shortcut}</kbd>
            </button>
          );
        })}
      </div>

      {isDrawingTool && (
        <>
          <span className="lb-divider" aria-hidden="true" />
          <div className="lb-color-group" role="radiogroup" aria-label="Markup color">
            {MARKUP_COLORS.map((c) => {
              const on = drawColor === c.hex;
              return (
                <button
                  key={c.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={c.label}
                  data-color-swatch={c.id}
                  className={`lb-color-dot ${on ? "lb-color-dot-active" : ""}`}
                  style={{ background: c.hex }}
                  onClick={() => onSelectColor(c.hex)}
                />
              );
            })}
          </div>
        </>
      )}

      {(openCount > 0 || resolvedCount > 0) && (
        <>
          <span className="lb-divider" aria-hidden="true" />
          <div className="lb-tool-meta">
            {onToggleComments ? (
              <button
                type="button"
                className={`lb-bubble-counter lb-bubble-counter-btn ${commentsOpen ? "lb-bubble-counter-active" : ""} ${unreadCount > 0 ? "lb-bubble-counter-unread" : ""}`}
                data-open-annotations-count=""
                title="Toggle comments panel"
                aria-pressed={commentsOpen}
                onClick={onToggleComments}
              >
                {unreadCount > 0 ? <IconCommentFill size={12} /> : <IconComment size={12} />}
                <span>{openCount}</span>
              </button>
            ) : (
              <span className="lb-bubble-counter" data-open-annotations-count="">
                <IconComment size={12} />
                <span>{openCount}</span>
              </span>
            )}
            {resolvedCount > 0 && (
              <button
                type="button"
                className={`lb-resolved-toggle ${showResolved ? "lb-resolved-toggle-on" : ""}`}
                data-toggle-resolved=""
                onClick={onToggleResolved}
                aria-label={showResolved ? `Hide ${resolvedCount} resolved` : `Show ${resolvedCount} resolved`}
                title={showResolved ? `Hide ${resolvedCount} resolved` : `Show ${resolvedCount} resolved`}
              >
                <IconCheckCircle size={12} />
                <span>{resolvedCount}</span>
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
});
