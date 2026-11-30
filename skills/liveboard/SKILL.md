---
name: liveboard
description: Map running web or native apps into multi-board Liveboard workspaces (Pages and step-by-step Storyboards), propose ranked UI options with recommended defaults, keep screens versioned to the latest state, and inspect or resolve human visual comment bubbles over Liveboard MCP. Use when the user asks to map screens in Liveboard, create or update a board or storyboard, capture light/dark/mobile views, propose visual options, or check and fix visual comments on a Liveboard. Do not use for generic static HTML mocks unrelated to Liveboard.
license: MIT
compatibility: Requires a running local Liveboard server connected over MCP (HTTP or stdio).
---

# Liveboard

Control a local Figma/Paper-style multi-board Liveboard workspace over MCP: **Boards → Pages & Storyboards → Sections → Screens** (with automatic `v1 → v2 → v3` versioning, interactive States, ranked Proposed Options + human Decisions, and visual Annotations).

## Default workflow

Before starting, make sure Liveboard is running locally. If connecting to the Liveboard MCP server fails, remind the user to start Liveboard first (`pnpm serve` or `liveboard serve`) and stop — do not fake results.

1. **Load the guide & orient first.** Call `liveboard_get_guide({ topic: "overview" })` once per session (and again if a long thread may have dropped it), then call `liveboard_get_board` (omit `boardId` to inspect all boards and the active/newest board) and `liveboard_get_user_focus`.
2. **Organize across Boards, Pages, and Storyboards cleanly:**
   - **Boards** (`liveboard_manage_pages` with `action: "create_board"`, `"rename_board"`, `"archive_board"`, `"restore_board"`): separate products, apps, or major workstreams (like Figma files).
   - **Pages** (`action: "create_page"`): static-screen canvases for inventory maps, HTML concepts, viewports, themes, and states (e.g. `1 Marketing`, `2 Settings`, `3 Mobile`).
   - **Storyboards** (`action: "create_storyboard"`): left-to-right step-by-step journeys showing a workflow from start to finish. Check `pendingStoryboards` in `liveboard_get_board` for workflows requested from the UI and reuse their `pageId`.
3. **Load focused craft references only when needed:**
   - Read `references/storyboards.md` (or call `liveboard_get_guide({ topic: "storyboard" })`) before creating or updating any Storyboard.
   - Read `references/annotations.md` (or call `liveboard_get_guide({ topic: "annotations" })`) before reviewing, fixing, or resolving human comment bubbles and drawings.
4. **Never steal the user's focus.** Every capture, HTML mockup, upload, system beat, deletion, or reply streams to the open browser over SSE without switching the user's current Board or Page.
5. **Be proactive — always keep screens on the latest state:**
   - The moment you implement feedback or resolve comments, update the affected screen in place (`recaptureScreenId` for live URLs, or pass `screenId` to `liveboard_write_html` / `liveboard_capture_screen` / `liveboard_upload_screen`). Liveboard automatically bumps `v1 → v2 → v3`, keeps prior snapshots in `history`, and clears superseded proposed options.
   - Delete obsolete screens immediately with `liveboard_manage_pages({ action: "delete_screen", screenId })` — they move safely into the page's collapsible Deleted section and remain restorable via `action: "restore_screen"`.
6. **Keep labels terse & never leak raw IDs.** Keep `sectionTitle` and screen `title` short (1–4 words — put context in `note` or `description`). Spot-check important captures with `liveboard_get_screen_image`, and never print raw internal IDs (`brd_*`, `pag_*`, `sec_*`, `scr_*`, `ann_*`) to the user — always use human titles.

## Capturing screens, HTML prototypes, and ranked options

- Prefer `liveboard_capture_screen` for running `http://localhost` apps; use Playwright `steps` (`click`, `fill`, `hover`, `press`, `wait`), `theme` (`light` / `dark`), and explicit `width`/`height` (`1440×900` desktop, `390×844` mobile) to capture real interactive states.
- Use `liveboard_write_html` to place self-contained HTML mockups and interactive prototypes directly onto any Page or Storyboard (Liveboard auto-renders a crisp 2× snapshot for 60 fps canvas navigation and serves the live interactive HTML in Focus mode).
- Use `liveboard_add_screen_state` to attach clickable next-state buttons (`kind: "state"`, e.g. `"Click Share"`, `"Card declined"`, or a jump to `targetScreenId`) OR proposed change options (`kind: "proposed"`, enabling Canvas compare + Focus `Before | Split | Side by side | After` diffing).
  - **Always recommend one option when proposing alternatives:** Pass `recommended: true` on your top recommendation (never dump unranked paths with "none chosen", and skip unasked light/dark duplicates). Liveboard automatically shows the human's pick (`screen.decision.pickedStateId`) or your recommended option on the front of Canvas.
  - Pass `proposalKind: "addition"` or `"removal"` when proposing net-new or retired screens/beats.
- Use `liveboard_upload_screen` with a local `filePath` (never inline base64) for native macOS/iOS/Android screenshots or external captures.
- Reuse the same `sectionTitle` within a Page or Storyboard so related screens or consecutive storyboard beats stay grouped in one section.

## Completion check

Before finishing:
- Confirm every requested Board, Page, Storyboard beat, or screen landed via the tool's structured response (`seq` advanced, no `isError`).
- Confirm any addressed comment bubbles had their screen updated in place and were replied to/resolved via `liveboard_respond_annotation` (passing your agent name as `author` so your agent icon appears).
- Report briefly what changed on which Board, Page, or Storyboard so the user knows where to look.
