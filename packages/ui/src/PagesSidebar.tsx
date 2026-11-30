// Paper-inspired collapsible left navigation rail for switching Pages inside a board.
// Strictly host-neutral — zero fetch, EventSource, location, or storage calls.

import { useEffect, useRef, useState } from "react";
import {
  IconBoard,
  IconCheck,
  IconChevron,
  IconComment,
  IconCommentFill,
  IconDiffDeleted,
  IconFileText,
  IconGear,
  IconHome,
  IconLayers,
  IconMap,
  IconMoon,
  IconPencil,
  IconPlus,
  IconReload,
  IconSidebarLeft,
  IconSun,
  IconSymbolDiffstat,
  IconTrash,
  IconWaiting,
  IconWorkflow,
} from "@pierre/icons";
import {
  isDividerPage,
  isStoryboardPage,
  type AgentHarnessId,
  type BoardSummary,
  type Page,
  type Screen,
  type Section,
  type ThemeMode,
} from "@liveboard/core";
import { AgentIcon } from "./AgentIcons";

export interface PageNavEntry {
  readonly page: Page;
  readonly sections: readonly Section[];
  readonly screenCount: number;
  readonly openAnnotationCount: number;
  readonly unreadReplyCount: number;
  readonly unreadBySection: ReadonlyMap<string, number>;
  readonly proposalCount: number;
  readonly proposalsBySection: ReadonlyMap<string, number>;
  readonly deletedScreens: readonly Screen[];
}

/** Explicit inline page-creation form state — never inferred from booleans. */
type AddPageState =
  | { readonly kind: "idle" }
  | { readonly kind: "editing"; readonly title: string; readonly submitting: boolean };

/** Explicit inline storyboard-request form state. */
type AddStoryboardState =
  | { readonly kind: "idle" }
  | {
      readonly kind: "editing";
      readonly title: string;
      readonly prompt: string;
      readonly submitting: boolean;
    };

/** Explicit board-switcher popover state — never inferred from booleans. */
type BoardSwitcherState =
  | { readonly kind: "closed" }
  | { readonly kind: "list" }
  | { readonly kind: "creating"; readonly name: string; readonly submitting: boolean }
  | { readonly kind: "renaming"; readonly name: string; readonly submitting: boolean };

const CONNECT_PILL_AGENTS: readonly AgentHarnessId[] = ["claude", "codex", "pi", "opencode"];

export function PagesSidebar({
  boardName,
  boardId,
  boards,
  entries,
  activePageId,
  activeSectionId = null,
  canCreatePage,
  onSelectBoard,
  onOpenBoardsHub,
  onCreateBoard,
  onRenameBoard,
  onSelectPage,
  onJumpToSection,
  onRestoreScreen,
  onCreatePage,
  onCreateStoryboard,
  onOpenConnectAgents,
  connectedAgents = [],
  showShortcuts = true,
  onToggleShortcuts,
  theme,
  onThemeChange,
  onCollapse,
}: {
  boardName: string;
  boardId: string;
  boards: readonly BoardSummary[];
  entries: readonly PageNavEntry[];
  activePageId: string;
  activeSectionId?: string | null;
  canCreatePage: boolean;
  onSelectBoard: (boardId: string) => void;
  onOpenBoardsHub?: () => void;
  onCreateBoard?: (name: string, description: string | null) => Promise<void>;
  onRenameBoard?: (boardId: string, name: string) => Promise<void>;
  onSelectPage: (pageId: string) => void;
  onJumpToSection: (sectionId: string) => void;
  onRestoreScreen?: (screenId: string) => void;
  onCreatePage?: (title: string) => Promise<void>;
  onCreateStoryboard?: (title: string, requestPrompt: string | null) => Promise<void>;
  onOpenConnectAgents?: () => void;
  connectedAgents?: readonly AgentHarnessId[];
  showShortcuts?: boolean;
  onToggleShortcuts?: () => void;
  theme?: ThemeMode;
  onThemeChange?: (next: ThemeMode) => void;
  onCollapse: () => void;
}) {
  const [addState, setAddState] = useState<AddPageState>({ kind: "idle" });
  const [addStoryboardState, setAddStoryboardState] = useState<AddStoryboardState>({
    kind: "idle",
  });
  const [switcherState, setSwitcherState] = useState<BoardSwitcherState>({ kind: "closed" });
  const [deletedOpenByPage, setDeletedOpenByPage] = useState<Readonly<Record<string, boolean>>>({});
  const toggleDeletedForPage = (pageId: string) =>
    setDeletedOpenByPage((prev) => ({ ...prev, [pageId]: !prev[pageId] }));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsWrapRef = useRef<HTMLDivElement | null>(null);
  const switcherWrapRef = useRef<HTMLDivElement | null>(null);
  const switcherInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const storyboardInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (switcherState.kind === "creating" || switcherState.kind === "renaming") {
      switcherInputRef.current?.focus();
      if (switcherState.kind === "renaming") switcherInputRef.current?.select();
    }
  }, [switcherState.kind]);

  useEffect(() => {
    if (switcherState.kind === "closed") return;
    const onPointerDown = (event: PointerEvent) => {
      if (switcherWrapRef.current && !switcherWrapRef.current.contains(event.target as Node)) {
        setSwitcherState({ kind: "closed" });
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSwitcherState({ kind: "closed" });
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [switcherState.kind]);

  const submitNewBoard = async () => {
    if (switcherState.kind !== "creating" || switcherState.submitting || !onCreateBoard) return;
    const trimmed = switcherState.name.trim();
    if (!trimmed) {
      setSwitcherState({ kind: "list" });
      return;
    }
    setSwitcherState({ kind: "creating", name: trimmed, submitting: true });
    try {
      await onCreateBoard(trimmed, null);
      setSwitcherState({ kind: "closed" });
    } catch {
      setSwitcherState({ kind: "creating", name: trimmed, submitting: false });
    }
  };

  const submitRenameBoard = async () => {
    if (switcherState.kind !== "renaming" || switcherState.submitting || !onRenameBoard) return;
    const trimmed = switcherState.name.trim();
    if (!trimmed || trimmed === boardName) {
      setSwitcherState({ kind: "closed" });
      return;
    }
    setSwitcherState({ kind: "renaming", name: trimmed, submitting: true });
    try {
      await onRenameBoard(boardId, trimmed);
      setSwitcherState({ kind: "closed" });
    } catch {
      setSwitcherState({ kind: "renaming", name: trimmed, submitting: false });
    }
  };

  useEffect(() => {
    if (!settingsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (settingsWrapRef.current && !settingsWrapRef.current.contains(event.target as Node)) {
        setSettingsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (addState.kind === "editing") {
      inputRef.current?.focus();
    }
  }, [addState.kind]);

  useEffect(() => {
    if (addStoryboardState.kind === "editing") {
      storyboardInputRef.current?.focus();
    }
  }, [addStoryboardState.kind]);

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

  const submitNewStoryboard = async () => {
    if (
      addStoryboardState.kind !== "editing" ||
      addStoryboardState.submitting ||
      !onCreateStoryboard
    ) {
      return;
    }
    const title = addStoryboardState.title.trim();
    const prompt = addStoryboardState.prompt.trim();
    if (!title) {
      setAddStoryboardState({ kind: "idle" });
      return;
    }
    setAddStoryboardState({ kind: "editing", title, prompt, submitting: true });
    try {
      await onCreateStoryboard(title, prompt || null);
      setAddStoryboardState({ kind: "idle" });
    } catch {
      setAddStoryboardState({ kind: "editing", title, prompt, submitting: false });
    }
  };

  const pageEntries = entries.filter((e) => !isStoryboardPage(e.page));
  const storyboardEntries = entries.filter((e) => isStoryboardPage(e.page));

  return (
    <aside
      className="lb-sidebar"
      data-liveboard-sidebar=""
      aria-label="Board pages"
    >
      <div className="lb-sidebar-head">
        <div className="lb-sidebar-brand" ref={switcherWrapRef}>
          {onOpenBoardsHub && (
            <button
              type="button"
              className="lb-icon-btn lb-sidebar-home-btn"
              data-boards-home-btn=""
              aria-label="All boards"
              title="All boards"
              onClick={onOpenBoardsHub}
            >
              <IconHome size={14} />
            </button>
          )}
          <div className="lb-board-switcher-anchor">
            <button
              type="button"
              className={`lb-board-switcher-btn ${switcherState.kind !== "closed" ? "lb-board-switcher-btn-open" : ""}`}
              data-board-switcher-btn=""
              aria-haspopup="menu"
              aria-expanded={switcherState.kind !== "closed"}
              title={boardName}
              onClick={() =>
                setSwitcherState((cur) => (cur.kind === "closed" ? { kind: "list" } : { kind: "closed" }))
              }
            >
              <span className="lb-sidebar-board-name" data-board-name="">
                {boardName}
              </span>
              <span className="lb-board-switcher-caret" aria-hidden="true">
                <IconChevron size={11} />
              </span>
            </button>

            {switcherState.kind !== "closed" && (
              <div
                className="lb-board-switcher-popover"
                data-board-switcher-popover=""
                role="menu"
                aria-label="Switch board"
              >
                <div className="lb-board-switcher-head">
                  <span>Boards</span>
                  {onCreateBoard && (
                    <button
                      type="button"
                      className="lb-icon-btn lb-board-switcher-add"
                      data-switcher-new-board-btn=""
                      aria-label="New board"
                      title="New board"
                      onClick={() =>
                        setSwitcherState({ kind: "creating", name: "", submitting: false })
                      }
                    >
                      <IconPlus size={13} />
                    </button>
                  )}
                </div>

                {switcherState.kind === "creating" && (
                  <form
                    className="lb-board-switcher-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitNewBoard();
                    }}
                  >
                    <input
                      ref={switcherInputRef}
                      type="text"
                      className="lb-sidebar-add-input"
                      data-switcher-new-board-input=""
                      placeholder="New board name…"
                      value={switcherState.name}
                      disabled={switcherState.submitting}
                      onChange={(e) =>
                        setSwitcherState({
                          kind: "creating",
                          name: e.target.value,
                          submitting: false,
                        })
                      }
                    />
                  </form>
                )}

                {switcherState.kind === "renaming" && (
                  <form
                    className="lb-board-switcher-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitRenameBoard();
                    }}
                  >
                    <input
                      ref={switcherInputRef}
                      type="text"
                      className="lb-sidebar-add-input"
                      data-switcher-rename-input=""
                      placeholder="Board name…"
                      value={switcherState.name}
                      disabled={switcherState.submitting}
                      onChange={(e) =>
                        setSwitcherState({
                          kind: "renaming",
                          name: e.target.value,
                          submitting: false,
                        })
                      }
                    />
                  </form>
                )}

                <div className="lb-board-switcher-list">
                  {boards.map((b) => {
                    const isCurrent = b.id === boardId;
                    return (
                      <button
                        key={b.id}
                        type="button"
                        role="menuitem"
                        className={`lb-board-switcher-item ${isCurrent ? "lb-board-switcher-item-active" : ""}`}
                        data-switcher-board={b.id}
                        onClick={() => {
                          setSwitcherState({ kind: "closed" });
                          if (!isCurrent) onSelectBoard(b.id);
                        }}
                      >
                        <span className="lb-board-switcher-item-icon" aria-hidden="true">
                          <IconBoard size={13} />
                        </span>
                        <span className="lb-board-switcher-item-name">{b.name}</span>
                        <span className="lb-board-switcher-item-meta">
                          <IconLayers size={10} />
                          <span>{b.screenCount}</span>
                        </span>
                        {isCurrent && (
                          <span className="lb-board-switcher-check" aria-hidden="true">
                            <IconCheck size={12} />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {(onRenameBoard || onOpenBoardsHub) && (
                  <div className="lb-board-switcher-foot">
                    {onRenameBoard && (
                      <button
                        type="button"
                        role="menuitem"
                        className="lb-board-switcher-action"
                        data-switcher-rename-btn=""
                        onClick={() =>
                          setSwitcherState({
                            kind: "renaming",
                            name: boardName,
                            submitting: false,
                          })
                        }
                      >
                        <IconPencil size={12} />
                        <span>Rename board</span>
                      </button>
                    )}
                    {onOpenBoardsHub && (
                      <button
                        type="button"
                        role="menuitem"
                        className="lb-board-switcher-action"
                        data-switcher-all-boards-btn=""
                        onClick={() => {
                          setSwitcherState({ kind: "closed" });
                          onOpenBoardsHub();
                        }}
                      >
                        <IconHome size={12} />
                        <span>All boards</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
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
                  {theme && onThemeChange && (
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
          <button
            type="button"
            className="lb-icon-btn lb-sidebar-collapse"
            data-sidebar-toggle=""
            aria-label="Hide pages sidebar"
            title="Hide pages ([)"
            onClick={onCollapse}
          >
            <IconSidebarLeft size={15} />
          </button>
        </div>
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
            <IconPlus size={14} />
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

      <nav className="lb-sidebar-list" aria-label="Pages and Storyboards">
        {pageEntries.map((entry) => {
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
                  {isMapLike ? <IconMap size={14} /> : <IconFileText size={14} />}
                </span>
                <span className="lb-sidebar-page-title">{entry.page.title}</span>
                <span className="lb-sidebar-page-meta">
                  {entry.proposalCount > 0 && (
                    <span
                      className="lb-sidebar-diff-count"
                      data-page-proposal-count={entry.page.id}
                      title={`${entry.proposalCount} proposed ${entry.proposalCount === 1 ? "change" : "changes"}`}
                      aria-label={`${entry.proposalCount} proposed ${entry.proposalCount === 1 ? "change" : "changes"}`}
                    >
                      <IconSymbolDiffstat size={11} />
                      <span>{entry.proposalCount}</span>
                    </span>
                  )}
                  {entry.unreadReplyCount > 0 ? (
                    <span
                      className="lb-sidebar-unread-pill"
                      data-page-unread={entry.page.id}
                      title={`${entry.unreadReplyCount} unread agent ${entry.unreadReplyCount === 1 ? "reply" : "replies"}`}
                    >
                      <IconCommentFill size={10} />
                      <span>{entry.unreadReplyCount}</span>
                    </span>
                  ) : (
                    entry.openAnnotationCount > 0 && (
                      <span
                        className="lb-sidebar-anno-pill"
                        title={`${entry.openAnnotationCount} open ${entry.openAnnotationCount === 1 ? "comment" : "comments"}`}
                      >
                        <IconComment size={10} />
                        <span>{entry.openAnnotationCount}</span>
                      </span>
                    )
                  )}
                  <span className="lb-sidebar-count">{entry.screenCount}</span>
                  {isActive && (
                    <span className="lb-sidebar-check" aria-hidden="true">
                      <IconCheck size={13} />
                    </span>
                  )}
                </span>
              </button>

              {isActive && (entry.sections.length > 1 || entry.deletedScreens.length > 0) && (
                <div className="lb-sidebar-subsections">
                  {entry.sections.length > 1 &&
                    entry.sections.map((sec) => {
                      const isSecActive = sec.id === activeSectionId;
                      const secUnread = entry.unreadBySection.get(sec.id) ?? 0;
                      const secProposals = entry.proposalsBySection.get(sec.id) ?? 0;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          className={`lb-sidebar-sub-row ${isSecActive ? "lb-sidebar-sub-row-active" : ""}`}
                          data-sidebar-section={sec.id}
                          data-sidebar-section-active={isSecActive ? "1" : undefined}
                          aria-current={isSecActive ? "location" : undefined}
                          onClick={() => onJumpToSection(sec.id)}
                        >
                          <span className="lb-sidebar-sub-dot" aria-hidden="true" />
                          <span className="lb-sidebar-sub-title">{sec.title}</span>
                          {(secProposals > 0 || secUnread > 0) && (
                            <span className="lb-sidebar-sub-meta">
                              {secProposals > 0 && (
                                <span
                                  className="lb-sidebar-diff-count"
                                  data-section-proposal-count={sec.id}
                                  title={`${secProposals} proposed ${secProposals === 1 ? "change" : "changes"}`}
                                >
                                  <IconSymbolDiffstat size={11} />
                                  <span>{secProposals}</span>
                                </span>
                              )}
                              {secUnread > 0 && (
                                <span
                                  className="lb-sidebar-unread-pill"
                                  data-section-unread={sec.id}
                                  title={`${secUnread} unread agent ${secUnread === 1 ? "reply" : "replies"}`}
                                >
                                  <IconCommentFill size={10} />
                                  <span>{secUnread}</span>
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  {entry.deletedScreens.length > 0 && (
                    <div className="lb-sidebar-deleted-group" data-deleted-panel={entry.page.id}>
                      <button
                        type="button"
                        className="lb-sidebar-deleted-toggle"
                        data-deleted-toggle={entry.page.id}
                        aria-expanded={Boolean(deletedOpenByPage[entry.page.id])}
                        onClick={() => toggleDeletedForPage(entry.page.id)}
                      >
                        <IconChevron
                          size={10}
                          className="lb-sidebar-deleted-chevron"
                          style={{
                            transform: deletedOpenByPage[entry.page.id]
                              ? "rotate(0deg)"
                              : "rotate(-90deg)",
                          }}
                        />
                        <IconTrash size={11} />
                        <span className="lb-sidebar-deleted-label">Deleted</span>
                        <span className="lb-sidebar-count">{entry.deletedScreens.length}</span>
                      </button>
                      {deletedOpenByPage[entry.page.id] && (
                        <div className="lb-sidebar-deleted-list" data-deleted-list={entry.page.id}>
                          {entry.deletedScreens.map((sc) => (
                            <div
                              key={sc.id}
                              className="lb-sidebar-deleted-row"
                              data-deleted-screen={sc.id}
                            >
                              <span className="lb-sidebar-deleted-icon" aria-hidden="true">
                                <IconDiffDeleted size={12} />
                              </span>
                              <span className="lb-sidebar-deleted-title" title={sc.title}>
                                {sc.title}
                              </span>
                              {onRestoreScreen && (
                                <button
                                  type="button"
                                  className="lb-sidebar-restore-btn"
                                  data-restore-screen={sc.id}
                                  aria-label={`Restore ${sc.title}`}
                                  title={`Restore ${sc.title}`}
                                  onClick={() => onRestoreScreen(sc.id)}
                                >
                                  <IconReload size={11} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {/* Storyboards section right below Pages */}
        <div className="lb-sidebar-section-bar lb-sidebar-storyboards-bar">
          <span className="lb-sidebar-section-label">Storyboards</span>
          {canCreatePage && onCreateStoryboard && (
            <button
              type="button"
              className="lb-icon-btn lb-sidebar-add-btn"
              data-add-storyboard-btn=""
              aria-label="New storyboard"
              title="New storyboard"
              onClick={() =>
                setAddStoryboardState({
                  kind: "editing",
                  title: "",
                  prompt: "",
                  submitting: false,
                })
              }
            >
              <IconPlus size={14} />
            </button>
          )}
        </div>

        {addStoryboardState.kind === "editing" && (
          <form
            className="lb-sidebar-sb-form"
            data-add-storyboard-form=""
            onSubmit={(e) => {
              e.preventDefault();
              void submitNewStoryboard();
            }}
          >
            <input
              ref={storyboardInputRef}
              type="text"
              className="lb-sidebar-add-input"
              data-add-storyboard-title=""
              placeholder="Workflow name (e.g. Invite teammate)"
              value={addStoryboardState.title}
              disabled={addStoryboardState.submitting}
              onChange={(e) =>
                setAddStoryboardState({
                  ...addStoryboardState,
                  title: e.target.value,
                })
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setAddStoryboardState({ kind: "idle" });
                }
              }}
            />
            <textarea
              className="lb-sidebar-sb-textarea"
              data-add-storyboard-prompt=""
              rows={3}
              placeholder="Describe the flow for your agent to capture (optional)…"
              value={addStoryboardState.prompt}
              disabled={addStoryboardState.submitting}
              onChange={(e) =>
                setAddStoryboardState({
                  ...addStoryboardState,
                  prompt: e.target.value,
                })
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setAddStoryboardState({ kind: "idle" });
                } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void submitNewStoryboard();
                }
              }}
            />
            <div className="lb-sidebar-sb-actions">
              <button
                type="button"
                className="lb-chip-btn"
                onClick={() => setAddStoryboardState({ kind: "idle" })}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="lb-chip-btn lb-btn-primary"
                data-add-storyboard-submit=""
                disabled={addStoryboardState.submitting || !addStoryboardState.title.trim()}
              >
                {addStoryboardState.submitting ? "Creating…" : "Create"}
              </button>
            </div>
          </form>
        )}

        {storyboardEntries.length === 0 && addStoryboardState.kind === "idle" && (
          <div className="lb-sidebar-sb-empty">
            Step-by-step workflows appear here.
          </div>
        )}

        {storyboardEntries.map((entry) => {
          const isActive = entry.page.id === activePageId;
          const isPending = entry.page.requestStatus === "pending" && entry.screenCount === 0;
          return (
            <div key={entry.page.id} className="lb-sidebar-page-group">
              <button
                type="button"
                className={`lb-sidebar-page-row ${isActive ? "lb-sidebar-page-row-active" : ""}`}
                data-page-item={entry.page.id}
                data-storyboard-item={entry.page.id}
                aria-current={isActive ? "page" : undefined}
                onClick={() => onSelectPage(entry.page.id)}
              >
                <span className="lb-sidebar-page-icon" aria-hidden="true">
                  <IconWorkflow size={14} />
                </span>
                <span className="lb-sidebar-page-title">{entry.page.title}</span>
                <span className="lb-sidebar-page-meta">
                  {isPending ? (
                    <span
                      className="lb-sidebar-pending-pill"
                      data-storyboard-pending={entry.page.id}
                      title="Waiting for agent"
                      aria-label="Waiting for agent"
                    >
                      <IconWaiting size={11} />
                    </span>
                  ) : (
                    <>
                      {entry.proposalCount > 0 && (
                        <span
                          className="lb-sidebar-diff-count"
                          data-page-proposal-count={entry.page.id}
                          title={`${entry.proposalCount} proposed ${entry.proposalCount === 1 ? "change" : "changes"}`}
                          aria-label={`${entry.proposalCount} proposed ${entry.proposalCount === 1 ? "change" : "changes"}`}
                        >
                          <IconSymbolDiffstat size={11} />
                          <span>{entry.proposalCount}</span>
                        </span>
                      )}
                      {entry.unreadReplyCount > 0 ? (
                        <span
                          className="lb-sidebar-unread-pill"
                          data-page-unread={entry.page.id}
                          title={`${entry.unreadReplyCount} unseen agent ${entry.unreadReplyCount === 1 ? "reply" : "replies"}`}
                        >
                          <IconCommentFill size={10} />
                          <span>{entry.unreadReplyCount}</span>
                        </span>
                      ) : (
                        entry.openAnnotationCount > 0 && (
                          <span
                            className="lb-sidebar-anno-pill"
                            title={`${entry.openAnnotationCount} open ${entry.openAnnotationCount === 1 ? "comment" : "comments"}`}
                          >
                            <IconComment size={10} />
                            <span>{entry.openAnnotationCount}</span>
                          </span>
                        )
                      )}
                      <span className="lb-sidebar-count">{entry.screenCount}</span>
                    </>
                  )}
                  {isActive && (
                    <span className="lb-sidebar-check" aria-hidden="true">
                      <IconCheck size={13} />
                    </span>
                  )}
                </span>
              </button>

              {isActive && (entry.sections.length > 1 || entry.deletedScreens.length > 0) && (
                <div className="lb-sidebar-subsections">
                  {entry.sections.length > 1 &&
                    entry.sections.map((sec) => {
                      const isSecActive = sec.id === activeSectionId;
                      const secUnread = entry.unreadBySection.get(sec.id) ?? 0;
                      const secProposals = entry.proposalsBySection.get(sec.id) ?? 0;
                      return (
                        <button
                          key={sec.id}
                          type="button"
                          className={`lb-sidebar-sub-row ${isSecActive ? "lb-sidebar-sub-row-active" : ""}`}
                          data-sidebar-section={sec.id}
                          data-sidebar-section-active={isSecActive ? "1" : undefined}
                          aria-current={isSecActive ? "location" : undefined}
                          onClick={() => onJumpToSection(sec.id)}
                        >
                          <span className="lb-sidebar-sub-dot" aria-hidden="true" />
                          <span className="lb-sidebar-sub-title">{sec.title}</span>
                          {(secProposals > 0 || secUnread > 0) && (
                            <span className="lb-sidebar-sub-meta">
                              {secProposals > 0 && (
                                <span
                                  className="lb-sidebar-diff-count"
                                  data-section-proposal-count={sec.id}
                                  title={`${secProposals} proposed ${secProposals === 1 ? "change" : "changes"}`}
                                >
                                  <IconSymbolDiffstat size={11} />
                                  <span>{secProposals}</span>
                                </span>
                              )}
                              {secUnread > 0 && (
                                <span
                                  className="lb-sidebar-unread-pill"
                                  data-section-unread={sec.id}
                                  title={`${secUnread} unread agent ${secUnread === 1 ? "reply" : "replies"}`}
                                >
                                  <IconCommentFill size={10} />
                                  <span>{secUnread}</span>
                                </span>
                              )}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  {entry.deletedScreens.length > 0 && (
                    <div className="lb-sidebar-deleted-group" data-deleted-panel={entry.page.id}>
                      <button
                        type="button"
                        className="lb-sidebar-deleted-toggle"
                        data-deleted-toggle={entry.page.id}
                        aria-expanded={Boolean(deletedOpenByPage[entry.page.id])}
                        onClick={() => toggleDeletedForPage(entry.page.id)}
                      >
                        <IconChevron
                          size={10}
                          className="lb-sidebar-deleted-chevron"
                          style={{
                            transform: deletedOpenByPage[entry.page.id]
                              ? "rotate(0deg)"
                              : "rotate(-90deg)",
                          }}
                        />
                        <IconTrash size={11} />
                        <span className="lb-sidebar-deleted-label">Deleted</span>
                        <span className="lb-sidebar-count">{entry.deletedScreens.length}</span>
                      </button>
                      {deletedOpenByPage[entry.page.id] && (
                        <div className="lb-sidebar-deleted-list" data-deleted-list={entry.page.id}>
                          {entry.deletedScreens.map((sc) => (
                            <div
                              key={sc.id}
                              className="lb-sidebar-deleted-row"
                              data-deleted-screen={sc.id}
                            >
                              <span className="lb-sidebar-deleted-icon" aria-hidden="true">
                                <IconDiffDeleted size={12} />
                              </span>
                              <span className="lb-sidebar-deleted-title" title={sc.title}>
                                {sc.title}
                              </span>
                              {onRestoreScreen && (
                                <button
                                  type="button"
                                  className="lb-sidebar-restore-btn"
                                  data-restore-screen={sc.id}
                                  aria-label={`Restore ${sc.title}`}
                                  title={`Restore ${sc.title}`}
                                  onClick={() => onRestoreScreen(sc.id)}
                                >
                                  <IconReload size={11} />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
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
            className="lb-cpill"
            data-connect-agents-btn=""
            onClick={onOpenConnectAgents}
          >
            <span className="lb-cpill-ags" aria-hidden="true">
              {CONNECT_PILL_AGENTS.map((agentId) => (
                <span
                  key={agentId}
                  className="lb-cpill-ag"
                  data-connect-pill-icon={agentId}
                >
                  <AgentIcon agent={agentId} size={15} />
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
  );
}
