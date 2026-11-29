import { StrictMode, useCallback, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ThemeMode } from "@liveboard/core";
import { LiveboardSurface } from "@liveboard/ui";
import "@liveboard/ui/styles.css";
import { createStandaloneHost } from "./host";

const THEME_STORAGE_KEY = "liveboard-theme";

function initialTheme(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch {
    // ignore storage refusal
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function initialBoardId(): string | null {
  return new URLSearchParams(window.location.search).get("board");
}

function App() {
  const host = useMemo(() => createStandaloneHost(), []);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [boardId, setBoardId] = useState<string | null>(initialBoardId);

  const handleThemeChange = useCallback((next: ThemeMode) => {
    setTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const handleSelectBoard = useCallback((nextBoardId: string) => {
    setBoardId(nextBoardId);
    const url = new URL(window.location.href);
    url.searchParams.set("board", nextBoardId);
    window.history.replaceState(null, "", url.toString());
  }, []);

  return (
    <LiveboardSurface
      host={host}
      boardId={boardId}
      onSelectBoard={handleSelectBoard}
      theme={theme}
      onThemeChange={handleThemeChange}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
