// Paper-inspired collapsible left navigation rail for switching Pages inside a board.
// Strictly host-neutral — zero fetch, EventSource, location, or storage calls.

import { useEffect, useRef, useState } from "react";
import {
  Check,
  FileText,
  Map as MapIcon,
  MessageCircle,
  PanelLeftClose,
  Plug,
  Plus,
} from "lucide-react";
import {
  isDividerPage,
  type AgentHarnessId,
  type BoardSummary,
  type Page,
  type Section,
} from "@liveboard/core";
import { AgentIcon } from "./AgentIcons";

export interface PageNavEntry {
  readonly page: Page;
  readonly sections: readonly Section[];
  readonly screenCount: number;
  readonly openAnnotationCount: number;
}

/** Explicit inline page-creation form state — never inferred from booleans. */
type AddPageState =
  | { readonly kind: "idle" }
  | { readonly kind: "editing"; readonly title: string; readonly submitting: boolean };

export function PagesSidebar({
  boardName,
  boardId,
  boards,
  entries,
  activePageId,
  canCreatePage,
  onSelectBoard,
  onSelectPage,
  onJumpToSection,
  onCreatePage,
  onOpenConnectAgents,
  connectedAgents = [],
  onCollapse,
}: {
  boardName: string;
  boardId: string;
  boards: readonly BoardSummary[];
  entries: readonly PageNavEntry[];
  activePageId: string;
  canCreatePage: boolean;
  onSelectBoard: (boardId: string) => void;
  onSelectPage: (pageId: string) => void;
  onJumpToSection: (sectionId: string) => void;
  onCreatePage?: (title: string) => Promise<void>;
  onOpenConnectAgents?: () => void;
  connectedAgents?: readonly AgentHarnessId[];
  onCollapse: () => void;
}) {
  const [addState, setAddState] = useState<AddPageState>({ kind: "idle" });
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (addState.kind === "editing") {
      inputRef.current?.focus();
    }
  }, [addState.kind]);

  const submitNewPage = async () => {
    if (addState.kind !== "editing" || addState.submitting || !onCreatePage) return;
    const trimmed = addState.title.trim();
    if (!trimmed) {
      setAddState({ kind: "idle" });
      return;
    }
    setAddState({ kind: "editing", title: trimmed, submitting: true });
    try {
      await onCreatePage(trimmed);
      setAddState({ kind: "idle" });
    } catch {
      setAddState({ kind: "editing", title: trimmed, submitting: false });
    }
  };

  return (
    <aside
      className="lb-sidebar"
      data-liveboard-sidebar=""
      aria-label="Board pages"
    >
      <div className="lb-sidebar-head">
        <div className="lb-sidebar-brand">
          {boards.length > 1 ? (
            <select
              className="lb-sidebar-board-select"
              aria-label="Select board"
              value={boardId}
              onChange={(e) => onSelectBoard(e.target.value)}
            >
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="lb-sidebar-board-name" data-board-name="" title={boardName}>
              {boardName}
            </span>
          )}
        </div>
        <button
          type="button"
          className="lb-icon-btn lb-sidebar-collapse"
          data-sidebar-toggle=""
          aria-label="Hide pages sidebar"
          title="Hide pages ([)"
          onClick={onCollapse}
        >
          <PanelLeftClose size={15} />
        </button>
      </div>

      <div className="lb-sidebar-section-bar">
        <span className="lb-sidebar-section-label">Pages</span>
        {canCreatePage && (
          <button
            type="button"
            className="lb-icon-btn lb-sidebar-add-btn"
            data-add-page-btn=""
            aria-label="New page"
            title="New page"
            onClick={() => setAddState({ kind: "editing", title: "", submitting: false })}
          >
            <Plus size={14} />
          </button>
        )}
      </div>

      {addState.kind === "editing" && (
        <form
          className="lb-sidebar-add-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submitNewPage();
          }}
        >
          <input
            ref={inputRef}
            type="text"
            className="lb-sidebar-add-input"
            data-add-page-input=""
            placeholder="Page name…"
            value={addState.title}
            disabled={addState.submitting}
            onChange={(e) =>
              setAddState({ kind: "editing", title: e.target.value, submitting: false })
            }
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setAddState({ kind: "idle" });
              }
            }}
            onBlur={() => {
              if (addState.kind === "editing" && !addState.title.trim()) {
                setAddState({ kind: "idle" });
              }
            }}
          />
        </form>
      )}

      <nav className="lb-sidebar-list" aria-label="Pages">
        {entries.map((entry) => {
          if (isDividerPage(entry.page)) {
            return (
              <div
                key={entry.page.id}
                className="lb-sidebar-divider"
                data-page-divider={entry.page.id}
                role="separator"
              >
                {entry.page.title ? (
                  <span className="lb-sidebar-divider-label">{entry.page.title}</span>
                ) : null}
              </div>
            );
          }
          const isActive = entry.page.id === activePageId;
          const isMapLike =
            entry.page.title.trim().startsWith("0") ||
            /\bmap\b/iu.test(entry.page.title);
          return (
            <div key={entry.page.id} className="lb-sidebar-page-group">
              <button
                type="button"
                className={`lb-sidebar-page-row ${isActive ? "lb-sidebar-page-row-active" : ""}`}
                data-page-item={entry.page.id}
                aria-current={isActive ? "page" : undefined}
                onClick={() => onSelectPage(entry.page.id)}
              >
                <span className="lb-sidebar-page-icon" aria-hidden="true">
                  {isMapLike ? <MapIcon size={14} /> : <FileText size={14} />}
                </span>
                <span className="lb-sidebar-page-title">{entry.page.title}</span>
                <span className="lb-sidebar-page-meta">
                  {entry.openAnnotationCount > 0 && (
                    <span
                      className="lb-sidebar-anno-pill"
                      title={`${entry.openAnnotationCount} open ${entry.openAnnotationCount === 1 ? "comment" : "comments"}`}
                    >
                      <MessageCircle size={10} />
                      <span>{entry.openAnnotationCount}</span>
                    </span>
                  )}
                  <span className="lb-sidebar-count">{entry.screenCount}</span>
                  {isActive && (
                    <Check size={13} className="lb-sidebar-check" aria-hidden="true" />
                  )}
                </span>
              </button>

              {isActive && entry.sections.length > 1 && (
                <div className="lb-sidebar-subsections">
                  {entry.sections.map((sec) => (
                    <button
                      key={sec.id}
                      type="button"
                      className="lb-sidebar-sub-row"
                      data-sidebar-section={sec.id}
                      onClick={() => onJumpToSection(sec.id)}
                    >
                      <span className="lb-sidebar-sub-dot" aria-hidden="true" />
                      <span className="lb-sidebar-sub-title">{sec.title}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      {onOpenConnectAgents && (
        <div className="lb-sidebar-foot">
          <button
            type="button"
            className="lb-sidebar-connect-btn"
            data-connect-agents-btn=""
            onClick={onOpenConnectAgents}
          >
            <span className="lb-sidebar-connect-icons" aria-hidden="true">
              {connectedAgents.length > 0 ? (
                connectedAgents.slice(0, 3).map((agentId) => (
                  <span
                    key={agentId}
                    className="lb-sidebar-connect-glyph"
                    data-sidebar-connected-icon={agentId}
                  >
                    <AgentIcon agent={agentId} size={13} />
                  </span>
                ))
              ) : (
                <Plug size={14} />
              )}
            </span>
            <span className="lb-sidebar-connect-label">Connect agents</span>
            {connectedAgents.length > 0 && (
              <span className="lb-sidebar-connect-pill" data-connected-agents-count="">
                <span className="lb-sidebar-connect-dot" aria-hidden="true" />
                {connectedAgents.length}
              </span>
            )}
          </button>
        </div>
      )}
    </aside>
  );
}
