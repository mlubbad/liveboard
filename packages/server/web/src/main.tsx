import { StrictMode, useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ThemeMode } from "@liveboard/core";
import { LiveboardSurface } from "@liveboard/ui";
import "@liveboard/ui/styles.css";
import { createStandaloneHost } from "./host";

const THEME_STORAGE_KEY = "liveboard-theme";
const SHORTCUTS_STORAGE_KEY = "liveboard-show-shortcuts";
const SEEN_ANNOTATIONS_STORAGE_KEY = "liveboard-seen-annotations";

function initialSeenAnnotations(): Readonly<Record<string, string>> {
  try {
    const raw = window.localStorage.getItem(SEEN_ANNOTATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // ignore storage refusal
  }
  return {};
}

function initialTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // ignore storage refusal
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function initialShowShortcuts(): boolean {
  try {
    const stored = window.localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    if (stored === "0" || stored === "false") return false;
  } catch {
    // ignore storage refusal
  }
  return true;
}

function initialBoardId(): string | null {
  return new URLSearchParams(window.location.search).get("board");
}

function initialViewMode(): "boards" | "canvas" {
  return new URLSearchParams(window.location.search).get("view") === "boards" ? "boards" : "canvas";
}

function App() {
  const host = useMemo(() => createStandaloneHost(), []);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [showShortcuts, setShowShortcuts] = useState<boolean>(initialShowShortcuts);
  const [seenAnnotations, setSeenAnnotations] =
    useState<Readonly<Record<string, string>>>(initialSeenAnnotations);
  const [boardId, setBoardId] = useState<string | null>(initialBoardId);
  const [view, setView] = useState<"boards" | "canvas">(initialViewMode);

  useEffect(() => {
    const onPopState = () => {
      setBoardId(initialBoardId());
      setView(initialViewMode());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleThemeChange = useCallback((next: ThemeMode) => {
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const handleShowShortcutsChange = useCallback((next: boolean) => {
    setShowShortcuts(next);
    try {
      window.localStorage.setItem(SHORTCUTS_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore
    }
  }, []);

  const handleSeenAnnotationsChange = useCallback((next: Readonly<Record<string, string>>) => {
    setSeenAnnotations(next);
    try {
      window.localStorage.setItem(SEEN_ANNOTATIONS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const handleSelectBoard = useCallback((nextBoardId: string) => {
    setBoardId(nextBoardId);
    setView("canvas");
    const url = new URL(window.location.href);
    url.searchParams.set("board", nextBoardId);
    url.searchParams.delete("view");
    window.history.pushState(null, "", url.toString());
  }, []);

  const handleViewChange = useCallback((nextView: "boards" | "canvas") => {
    setView(nextView);
    const url = new URL(window.location.href);
    if (nextView === "boards") {
      url.searchParams.set("view", "boards");
    } else {
      url.searchParams.delete("view");
    }
    window.history.pushState(null, "", url.toString());
  }, []);

  return (
    <LiveboardSurface
      host={host}
      boardId={boardId}
      initialView={view}
      onSelectBoard={handleSelectBoard}
      onViewChange={handleViewChange}
      theme={theme}
      onThemeChange={handleThemeChange}
      showShortcuts={showShortcuts}
      onShowShortcutsChange={handleShowShortcutsChange}
      seenAnnotations={seenAnnotations}
      onSeenAnnotationsChange={handleSeenAnnotationsChange}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
