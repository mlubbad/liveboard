// Figma-inspired multi-board file browser ("Boards Hub") for Liveboard.
// Strictly host-neutral — zero fetch, EventSource, location, or storage calls.

import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconArchived,
  IconBoard,
  IconClockArrow,
  IconComment,
  IconEllipsis,
  IconFileText,
  IconGear,
  IconLayers,
  IconMoon,
  IconPencil,
  IconPlus,
  IconReload,
  IconSearch,
  IconSun,
  IconSymbolDiffstat,
  IconX,
} from "@pierre/icons";
import type { AgentHarnessId, BoardSummary, ThemeMode } from "@liveboard/core";
import { AgentIcon } from "./AgentIcons";

type HubFilter = "recents" | "all" | "archived";

type CreateBoardState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "open";
      readonly name: string;
      readonly description: string;
      readonly submitting: boolean;
      readonly error: string | null;
    };

type RenameBoardState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "editing";
      readonly boardId: string;
      readonly name: string;
      readonly submitting: boolean;
    };

const CONNECT_PILL_AGENTS: readonly AgentHarnessId[] = ["claude", "codex", "pi", "opencode"];

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

export interface BoardsHubProps {
  readonly boards: readonly BoardSummary[];
  readonly archivedBoards: readonly BoardSummary[];
  readonly activeBoardId: string | null;
  readonly assetUrl: (hash: string) => string;
  readonly onOpenBoard: (boardId: string) => void;
  readonly onCreateBoard?: (name: string, description: string | null) => Promise<void>;
  readonly onRenameBoard?: (boardId: string, name: string) => Promise<void>;
  readonly onArchiveBoard?: (boardId: string) => Promise<void>;
  readonly onRestoreBoard?: (boardId: string) => Promise<void>;
  readonly onOpenConnectAgents?: () => void;
  readonly connectedAgents?: readonly AgentHarnessId[];
  readonly showShortcuts?: boolean;
  readonly onToggleShortcuts?: () => void;
  readonly theme: ThemeMode;
  readonly onThemeChange?: (next: ThemeMode) => void;
}

export function BoardsHub({
  boards,
  archivedBoards,
  activeBoardId,
  assetUrl,
  onOpenBoard,
  onCreateBoard,
  onRenameBoard,
  onArchiveBoard,
  onRestoreBoard,
  onOpenConnectAgents,
  connectedAgents = [],
  showShortcuts = true,
  onToggleShortcuts,
  theme,
  onThemeChange,
}: BoardsHubProps) {
  const [filter, setFilter] = useState<HubFilter>("recents");
  const [query, setQuery] = useState("");
  const [createState, setCreateState] = useState<CreateBoardState>({ kind: "idle" });
  const [renameState, setRenameState] = useState<RenameBoardState>({ kind: "idle" });
  const [menuBoardId, setMenuBoardId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const createInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const settingsWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (createState.kind === "open") {
      createInputRef.current?.focus();
    }
  }, [createState.kind]);

  useEffect(() => {
    if (renameState.kind === "editing") {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renameState.kind, renameState.kind === "editing" ? renameState.boardId : null]);

  useEffect(() => {
    if (!menuBoardId && !settingsOpen && createState.kind === "idle") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (settingsOpen && settingsWrapRef.current && !settingsWrapRef.current.contains(target)) {
        setSettingsOpen(false);
      }
      if (menuBoardId && !target?.closest("[data-board-card-menu-wrap]")) {
        setMenuBoardId(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (createState.kind === "open") {
          event.preventDefault();
          setCreateState({ kind: "idle" });
        } else if (menuBoardId) {
          event.preventDefault();
          setMenuBoardId(null);
        } else if (settingsOpen) {
          event.preventDefault();
          setSettingsOpen(false);
        }
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [createState.kind, menuBoardId, settingsOpen]);

  const visibleBoards = useMemo(() => {
    const source = filter === "archived" ? archivedBoards : boards;
    const q = query.trim().toLowerCase();
    const filtered = q
      ? source.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            (b.description ?? "").toLowerCase().includes(q),
        )
      : [...source];
    if (filter === "all") {
      filtered.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
    } else {
      filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return filtered;
  }, [archivedBoards, boards, filter, query]);

  const submitCreate = async () => {
    if (createState.kind !== "open" || createState.submitting || !onCreateBoard) return;
    const trimmed = createState.name.trim();
    if (!trimmed) {
      setCreateState({ ...createState, error: "Give your board a name." });
      return;
    }
    setCreateState({ ...createState, submitting: true, error: null });
    try {
      await onCreateBoard(trimmed, createState.description.trim() || null);
      setCreateState({ kind: "idle" });
    } catch (err) {
      setCreateState({
        ...createState,
        submitting: false,
        error: err instanceof Error ? err.message : "Could not create board.",
      });
    }
  };

  const submitRename = async () => {
    if (renameState.kind !== "editing" || renameState.submitting || !onRenameBoard) return;
    const trimmed = renameState.name.trim();
    if (!trimmed) {
      setRenameState({ kind: "idle" });
      return;
    }
    setRenameState({ ...renameState, submitting: true });
    try {
      await onRenameBoard(renameState.boardId, trimmed);
      setRenameState({ kind: "idle" });
    } catch {
      setRenameState({ ...renameState, submitting: false });
    }
  };

  const headingLabel =
    filter === "recents" ? "Recents" : filter === "all" ? "All boards" : "Archived";

  return (
    <div className="lb-hub-shell" data-boards-hub="">
      <aside className="lb-hub-rail" aria-label="Boards navigation">
        <div className="lb-sidebar-head">
          <div className="lb-hub-brand">
            <span className="lb-hub-brand-mark" aria-hidden="true">
              <IconBoard size={15} />
            </span>
            <span className="lb-sidebar-board-name">Liveboard</span>
          </div>
          <div className="lb-sidebar-head-actions">
            {onToggleShortcuts && (
              <div ref={settingsWrapRef} className="lb-settings-anchor">
                <button
                  type="button"
                  className={`lb-icon-btn ${settingsOpen ? "lb-icon-btn-active" : ""}`}
                  data-settings-btn=""
                  aria-label="Settings"
                  aria-expanded={settingsOpen}
                  title="Settings"
                  onClick={() => setSettingsOpen((v) => !v)}
                >
                  <IconGear size={14} />
                </button>
                {settingsOpen && (
                  <div
                    className="lb-settings-popover"
                    data-settings-popover=""
                    role="dialog"
                    aria-label="Liveboard settings"
                  >
                    <div className="lb-settings-title">Settings</div>
                    <label className="lb-settings-row">
                      <span className="lb-settings-label">
                        <span>Keyboard shortcuts</span>
                        <span className="lb-settings-sub">Show keycaps on toolbar &amp; controls</span>
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={showShortcuts}
                        data-setting-shortcuts=""
                        className={`lb-switch ${showShortcuts ? "lb-switch-on" : ""}`}
                        onClick={onToggleShortcuts}
                      >
                        <span className="lb-switch-thumb" aria-hidden="true" />
                      </button>
                    </label>
                    {onThemeChange && (
                      <div className="lb-settings-row">
                        <span className="lb-settings-label">
                          <span>Appearance</span>
                        </span>
                        <div className="lb-segmented" role="group" aria-label="Appearance">
                          <button
                            type="button"
                            className={`lb-segmented-btn ${theme === "light" ? "lb-segmented-btn-active" : ""}`}
                            onClick={() => onThemeChange("light")}
                          >
                            <IconSun size={12} />
                            <span>Light</span>
                          </button>
                          <button
                            type="button"
                            className={`lb-segmented-btn ${theme === "dark" ? "lb-segmented-btn-active" : ""}`}
                            onClick={() => onThemeChange("dark")}
                          >
                            <IconMoon size={12} />
                            <span>Dark</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {onThemeChange && (
              <button
                type="button"
                className="lb-icon-btn"
                data-theme-toggle=""
                aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
                onClick={() => onThemeChange(theme === "dark" ? "light" : "dark")}
              >
                {theme === "dark" ? <IconSun size={14} /> : <IconMoon size={14} />}
              </button>
            )}
          </div>
        </div>

        <nav className="lb-hub-nav" aria-label="Views">
          <button
            type="button"
            className={`lb-hub-nav-item ${filter === "recents" ? "lb-hub-nav-item-active" : ""}`}
            data-hub-filter="recents"
            onClick={() => setFilter("recents")}
          >
            <span className="lb-hub-nav-icon" aria-hidden="true">
              <IconClockArrow size={14} />
            </span>
            <span className="lb-hub-nav-label">Recents</span>
            <span className="lb-hub-nav-count">{boards.length}</span>
          </button>

          <button
            type="button"
            className={`lb-hub-nav-item ${filter === "all" ? "lb-hub-nav-item-active" : ""}`}
            data-hub-filter="all"
            onClick={() => setFilter("all")}
          >
            <span className="lb-hub-nav-icon" aria-hidden="true">
              <IconBoard size={14} />
            </span>
            <span className="lb-hub-nav-label">All boards</span>
            <span className="lb-hub-nav-count">{boards.length}</span>
          </button>

          <button
            type="button"
            className={`lb-hub-nav-item ${filter === "archived" ? "lb-hub-nav-item-active" : ""}`}
            data-hub-filter="archived"
            onClick={() => setFilter("archived")}
          >
            <span className="lb-hub-nav-icon" aria-hidden="true">
              <IconArchived size={14} />
            </span>
            <span className="lb-hub-nav-label">Archived</span>
            {archivedBoards.length > 0 && (
              <span className="lb-hub-nav-count">{archivedBoards.length}</span>
            )}
          </button>
        </nav>

        {onOpenConnectAgents && (
          <div className="lb-sidebar-foot">
            <button
              type="button"
              className="lb-cpill lb-cpill-sidebar"
              data-connect-agents-btn=""
              onClick={onOpenConnectAgents}
            >
              <span className="lb-cpill-ags" aria-hidden="true">
                {CONNECT_PILL_AGENTS.map((agentId) => (
                  <span key={agentId} className="lb-cpill-ag">
                    <AgentIcon agent={agentId} size={14} />
                  </span>
                ))}
              </span>
              <span className="lb-cpill-l">Connect agents</span>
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

      <main className="lb-hub-main">
        <header className="lb-hub-topbar">
          <div className="lb-hub-heading">
            <h1>{headingLabel}</h1>
            <span className="lb-hub-heading-count">{visibleBoards.length}</span>
          </div>
          <div className="lb-hub-actions">
            <label className="lb-hub-search">
              <span className="lb-hub-search-icon" aria-hidden="true">
                <IconSearch size={13} />
              </span>
              <input
                type="text"
                className="lb-hub-search-input"
                data-hub-search=""
                placeholder="Search boards…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="lb-hub-search-clear"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                >
                  <IconX size={12} />
                </button>
              )}
            </label>
            {onCreateBoard && (
              <button
                type="button"
                className="lb-hub-new-btn"
                data-hub-new-board-btn=""
                onClick={() =>
                  setCreateState({
                    kind: "open",
                    name: "",
                    description: "",
                    submitting: false,
                    error: null,
                  })
                }
              >
                <IconPlus size={14} />
                <span>New board</span>
              </button>
            )}
          </div>
        </header>

        <div className="lb-hub-content">
          {visibleBoards.length === 0 ? (
            <div className="lb-hub-empty">
              <div className="lb-hub-empty-icon" aria-hidden="true">
                {filter === "archived" ? <IconArchived size={22} /> : <IconBoard size={22} />}
              </div>
              <div className="lb-hub-empty-title">
                {query.trim()
                  ? `No boards matching "${query.trim()}"`
                  : filter === "archived"
                    ? "No archived boards"
                    : "Create your first board"}
              </div>
              <p className="lb-hub-empty-sub">
                {query.trim()
                  ? "Try a different search term."
                  : filter === "archived"
                    ? "Boards you archive appear here and can be restored anytime."
                    : "Each board holds its own Pages, Storyboards, live captures, and comments."}
              </p>
              {filter !== "archived" && !query.trim() && onCreateBoard && (
                <button
                  type="button"
                  className="lb-hub-new-btn"
                  onClick={() =>
                    setCreateState({
                      kind: "open",
                      name: "",
                      description: "",
                      submitting: false,
                      error: null,
                    })
                  }
                >
                  <IconPlus size={14} />
                  <span>New board</span>
                </button>
              )}
            </div>
          ) : (
            <div className="lb-hub-grid" data-hub-grid="">
              {visibleBoards.map((board) => {
                const isArchived = filter === "archived";
                const isActive = !isArchived && board.id === activeBoardId;
                const isRenaming =
                  renameState.kind === "editing" && renameState.boardId === board.id;
                const previews = board.previewHashes ?? [];
                const proposals = board.proposalCount ?? 0;

                return (
                  <article
                    key={board.id}
                    className={`lb-board-card ${isActive ? "lb-board-card-active" : ""}`}
                    data-board-card={board.id}
                  >
                    <button
                      type="button"
                      className="lb-board-card-thumb"
                      disabled={isArchived}
                      onClick={() => {
                        if (!isArchived) onOpenBoard(board.id);
                      }}
                      aria-label={isArchived ? board.name : `Open ${board.name}`}
                    >
                      {previews.length > 0 ? (
                        <div className={`lb-board-preview-strip lb-board-preview-n${previews.length}`}>
                          {previews.map((hash) => (
                            <div key={hash} className="lb-board-preview-frame">
                              <img
                                src={assetUrl(hash)}
                                alt=""
                                loading="lazy"
                                draggable={false}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="lb-board-preview-empty" aria-hidden="true">
                          <div className="lb-board-preview-ghost" />
                          <div className="lb-board-preview-ghost lb-board-preview-ghost-sm" />
                          <span className="lb-board-preview-empty-icon">
                            <IconBoard size={18} />
                          </span>
                        </div>
                      )}
                    </button>

                    <div className="lb-board-card-foot">
                      <div className="lb-board-card-title-row">
                        {isRenaming ? (
                          <form
                            className="lb-board-rename-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void submitRename();
                            }}
                          >
                            <input
                              ref={renameInputRef}
                              type="text"
                              className="lb-board-rename-input"
                              data-board-rename-input=""
                              value={renameState.name}
                              disabled={renameState.submitting}
                              onChange={(e) =>
                                setRenameState({
                                  kind: "editing",
                                  boardId: board.id,
                                  name: e.target.value,
                                  submitting: false,
                                })
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  setRenameState({ kind: "idle" });
                                }
                              }}
                              onBlur={() => {
                                void submitRename();
                              }}
                            />
                          </form>
                        ) : (
                          <button
                            type="button"
                            className="lb-board-card-name"
                            title={board.description ?? board.name}
                            onClick={() => {
                              if (!isArchived) onOpenBoard(board.id);
                            }}
                          >
                            {board.name}
                          </button>
                        )}

                        {isArchived && onRestoreBoard ? (
                          <button
                            type="button"
                            className="lb-board-restore-btn"
                            data-restore-board-btn={board.id}
                            title="Restore board"
                            aria-label={`Restore ${board.name}`}
                            onClick={() => void onRestoreBoard(board.id)}
                          >
                            <IconReload size={12} />
                            <span>Restore</span>
                          </button>
                        ) : !isArchived && (onRenameBoard || onArchiveBoard) ? (
                          <div className="lb-board-card-menu-wrap" data-board-card-menu-wrap="">
                            <button
                              type="button"
                              className={`lb-icon-btn lb-board-card-more ${menuBoardId === board.id ? "lb-icon-btn-active" : ""}`}
                              data-board-card-menu-btn={board.id}
                              aria-label={`Actions for ${board.name}`}
                              aria-expanded={menuBoardId === board.id}
                              onClick={(e) => {
                                e.stopPropagation();
                                setMenuBoardId((cur) => (cur === board.id ? null : board.id));
                              }}
                            >
                              <IconEllipsis size={14} />
                            </button>
                            {menuBoardId === board.id && (
                              <div
                                className="lb-board-card-menu"
                                data-board-card-menu={board.id}
                                role="menu"
                              >
                                {onRenameBoard && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="lb-board-menu-item"
                                    data-board-menu-rename=""
                                    onClick={() => {
                                      setMenuBoardId(null);
                                      setRenameState({
                                        kind: "editing",
                                        boardId: board.id,
                                        name: board.name,
                                        submitting: false,
                                      });
                                    }}
                                  >
                                    <IconPencil size={13} />
                                    <span>Rename</span>
                                  </button>
                                )}
                                {onArchiveBoard && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="lb-board-menu-item lb-board-menu-item-danger"
                                    data-board-menu-archive=""
                                    onClick={() => {
                                      setMenuBoardId(null);
                                      void onArchiveBoard(board.id);
                                    }}
                                  >
                                    <IconArchived size={13} />
                                    <span>Archive</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        ) : null}
                      </div>

                      <div className="lb-board-card-meta">
                        <span className="lb-board-card-stats">
                          <span className="lb-board-stat" title={`${board.pageCount} pages`}>
                            <IconFileText size={11} />
                            <span>{board.pageCount}</span>
                          </span>
                          <span className="lb-board-stat" title={`${board.screenCount} screens`}>
                            <IconLayers size={11} />
                            <span>{board.screenCount}</span>
                          </span>
                          {proposals > 0 && (
                            <span
                              className="lb-board-stat lb-board-stat-diff"
                              title={`${proposals} proposed ${proposals === 1 ? "diff" : "diffs"}`}
                            >
                              <IconSymbolDiffstat size={11} />
                              <span>{proposals}</span>
                            </span>
                          )}
                          {board.openAnnotationCount > 0 && (
                            <span
                              className="lb-board-stat lb-board-stat-comment"
                              title={`${board.openAnnotationCount} open ${board.openAnnotationCount === 1 ? "comment" : "comments"}`}
                            >
                              <IconComment size={11} />
                              <span>{board.openAnnotationCount}</span>
                            </span>
                          )}
                        </span>
                        <span className="lb-board-card-time">
                          {formatRelativeTime(board.updatedAt)}
                        </span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      {createState.kind === "open" && (
        <div
          className="lb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Create board"
          data-create-board-modal=""
          onClick={(e) => {
            if (e.target === e.currentTarget) setCreateState({ kind: "idle" });
          }}
        >
          <form
            className="lb-hub-create-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              void submitCreate();
            }}
          >
            <div className="lb-hub-create-head">
              <h2>New board</h2>
              <button
                type="button"
                className="lb-icon-btn"
                aria-label="Close"
                onClick={() => setCreateState({ kind: "idle" })}
              >
                <IconX size={14} />
              </button>
            </div>
            <label className="lb-hub-field">
              <span>Name</span>
              <input
                ref={createInputRef}
                type="text"
                className="lb-sidebar-add-input"
                data-create-board-name=""
                placeholder="e.g. Mobile Checkout, Design System…"
                value={createState.name}
                disabled={createState.submitting}
                onChange={(e) =>
                  setCreateState({ ...createState, name: e.target.value, error: null })
                }
              />
            </label>
            <label className="lb-hub-field">
              <span>Description (optional)</span>
              <input
                type="text"
                className="lb-sidebar-add-input"
                data-create-board-desc=""
                placeholder="Short scope or app area"
                value={createState.description}
                disabled={createState.submitting}
                onChange={(e) =>
                  setCreateState({ ...createState, description: e.target.value })
                }
              />
            </label>
            {createState.error && <div className="lb-hub-form-error">{createState.error}</div>}
            <div className="lb-hub-create-foot">
              <button
                type="button"
                className="lb-sidebar-add-cancel"
                onClick={() => setCreateState({ kind: "idle" })}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="lb-hub-new-btn"
                data-create-board-submit=""
                disabled={createState.submitting || !createState.name.trim()}
              >
                {createState.submitting ? "Creating…" : "Create board"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
