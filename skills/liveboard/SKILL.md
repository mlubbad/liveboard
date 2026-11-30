---
name: liveboard
description: Map running web or native apps into Liveboard Pages, build step-by-step workflow Storyboards with distinct user screens and behind-the-scenes system beats, and inspect or resolve human visual comment bubbles over Liveboard MCP. Use when the user asks to map screens in Liveboard, create or update a storyboard for an app workflow, capture light/dark/mobile views, or check and fix visual comments on a Liveboard. Do not use for generic static HTML mocks unrelated to Liveboard.
license: MIT
compatibility: Requires a running local Liveboard server connected over MCP (HTTP or stdio).
---

# Liveboard

Control a local Paper-style Liveboard canvas over MCP to map real running app screens into **Pages** and end-to-end product workflows into **Storyboards**.

## Default workflow

Before starting, make sure Liveboard is running locally. If connecting to the Liveboard MCP server fails, remind the user to start Liveboard first (`pnpm serve` or `liveboard serve`) and stop — do not fake results.

1. **Load the guide & orient first.** Call `liveboard_get_guide({ topic: "overview" })` once per session (and again if a long thread may have dropped it), then call `liveboard_get_board` (omit `boardId` to inspect the active/newest board) and `liveboard_get_user_focus`.
2. **Check pending UI requests.** `liveboard_get_board` returns `pendingStoryboards` for workflows the human requested via **+ New storyboard** in the sidebar. Fulfill matching pending requests by reusing their `pageId`.
3. **Choose Pages vs Storyboards cleanly:**
   - **Pages** (`liveboard_manage_pages` with `action: "create_page"`): inventory maps of screens, viewports, themes, and states (e.g. `1 Marketing`, `2 Settings`, `3 Mobile`).
   - **Storyboards** (`action: "create_storyboard"`): left-to-right step-by-step journeys showing a workflow from start to finish.
4. **Load focused craft references only when needed:**
   - Read `references/storyboards.md` (or call `liveboard_get_guide({ topic: "storyboard" })`) before creating or updating any Storyboard.
   - Read `references/annotations.md` (or call `liveboard_get_guide({ topic: "annotations" })`) before reviewing, fixing, or resolving human comment bubbles and drawings.
5. **Never steal the user's focus.** Every capture, upload, system beat, and reply streams to the open browser over SSE without switching the user's current Page.
6. **Refresh in place after code changes.** Call `liveboard_capture_screen({ recaptureScreenId })` instead of creating duplicate screens so the user sees a live `"Refreshing…"` badge and keeps every comment bubble intact.
7. **Verify visually & never leak raw IDs.** Spot-check important captures with `liveboard_get_screen_image` to catch blank/error pages early, and never show raw internal IDs (`brd_*`, `pag_*`, `sec_*`, `scr_*`, `ann_*`) to the user — always use human titles.

## Capturing screens, HTML prototypes, and next states

- Prefer `liveboard_capture_screen` for running `http://localhost` apps; use Playwright `steps` (`click`, `fill`, `hover`, `press`, `wait`), `theme` (`light` / `dark`), and explicit `width`/`height` (`1440×900` desktop, `390×844` mobile) to capture real interactive states.
- Use `liveboard_write_html` to place self-contained HTML mockups and interactive prototypes directly onto any Page or Storyboard (Liveboard auto-renders a crisp 2× snapshot for 60 fps canvas navigation and serves the live interactive HTML in Focus mode).
- Use `liveboard_add_screen_state` to attach clickable next-state action buttons (`kind: "state"`, e.g. `"Click Share"`, `"Card declined"`, or a jump to `targetScreenId`) OR before-vs-after proposed diffs (`kind: "proposed"`, enabling Canvas `See proposed change` + Focus `Before | Split | Side by side | After` compare) onto any PNG or HTML screen. Pass `proposalKind: "addition"` or `"removal"` when proposing net-new or retired screens/beats.
- Use `liveboard_upload_screen` with a local `filePath` (never inline base64) for native macOS/iOS/Android screenshots or external captures.
- Reuse the same `sectionTitle` within a Page or Storyboard so related screens or consecutive storyboard beats stay grouped in one section.

## Completion check

Before finishing:
- Confirm every requested Page, Storyboard beat, or screen landed via the tool's structured response (`seq` advanced, no `isError`).
- Confirm any addressed comment bubbles were recaptured in place and replied to/resolved via `liveboard_respond_annotation`.
- Report briefly what changed on which Page or Storyboard so the user knows where to look.
