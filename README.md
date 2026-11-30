# Liveboard

A Paper-style infinite canvas for viewing every page, viewport, theme, and state of your application side by side — controlled headlessly by agents and annotated directly by humans.

Part of the [Plannotator](https://github.com/plannotator) ecosystem. Runs standalone on Node 22+ or Bun, embeds into host apps (like Plannotator Inbox) via a host-neutral UI seam, and speaks a cursor-resumable HTTP/SSE protocol ready for native desktop clients.

## Features

- **Headless agent API, MCP & CLI:** Create boards, Pages, and Storyboards; capture live URLs via isolated headless Playwright sessions (cookies, `localStorage`, headers, light/dark color scheme, click/fill/wait steps); upload raw PNGs; or write self-contained HTML mockups and interactive prototypes (`liveboard_write_html`).
- **Pages & Storyboards:** Separate **Pages** for screen inventories and **Storyboards** for left-to-right user journeys with numbered beats (`01`, `02`, `03`), directional transition arrows, dashed `Behind the scenes` system beat cards, top-bar stepper (`← / →`), and UI-authored pending storyboard requests (`+ New storyboard`).
- **HTML prototypes, next states & proposed diffs:** HTML prototypes render 2× PNG snapshots on Canvas (60 fps) and live sandboxed `<iframe>`s in Focus mode. Attach vertically stacked next-state action buttons (`liveboard_add_screen_state`) or before-vs-after proposed changes (`kind: "proposed"`, `proposalKind: "change" | "addition" | "removal"`) with Canvas **Compare** actions and Focus **Before | Split | Side by side | After** diff comparison.
- **60–120 fps canvas & Focus mode:** Transform-only GPU camera with 0 React re-renders during pan/zoom, inverse-zoom legible labels, and double-click **Focus mode** (`Open live`, `←`/`→` stepping, `Esc` exact camera restore).
- **Visual annotations for agents:** Numbered message bubbles with threaded replies plus freehand, arrow, and box markup in screen-local `0..1` coordinates — usable in both Canvas and Focus modes (including over live HTML prototypes). Agents fetch structured JSON and server-composited full or cropped PNGs.

## Install

Install the **Liveboard** agent skill (works across Claude Code, Codex, Cursor, OpenCode, Pi, Antigravity, Gemini CLI, and other Agent Skills harnesses):

```bash
npx skills add plannotator/liveboard
```

List available skills first:

```bash
npx skills add plannotator/liveboard --list
```

Or install via native plugin marketplaces:

- **Claude Code:**
  ```text
  /plugin marketplace add plannotator/liveboard
  /plugin install liveboard@liveboard-marketplace
  ```
- **Codex:**
  ```bash
  codex plugin marketplace add plannotator/liveboard
  codex plugin add liveboard@liveboard-marketplace
  ```

## Quick start

Requires Node 22+ (with native TypeScript execution) and `pnpm`.

```bash
pnpm install
pnpm build
pnpm serve
```

Open `http://127.0.0.1:47910` and click **Connect agents** in the bottom-left sidebar to auto-install Liveboard's local MCP server for your agents (embedded Streamable HTTP MCP endpoint is live at `http://127.0.0.1:47910/mcp` with zero local auth).

### Connect your agents (zero-friction MCP)

Auto-install Liveboard's local MCP server from the **Connect agents** modal in the UI or via CLI (zero auth, non-destructive):

```bash
pnpm liveboard mcp install
# Or connect directly over Streamable HTTP instead of stdio:
pnpm liveboard mcp install --transport http
```

Supports both modern **MCP `2026-07-28`** and legacy **`2025-11-25`** clients over Streamable HTTP (`/mcp`) and local stdio (`liveboard mcp`), with 12 focused tools:
`liveboard_get_guide` (`overview`, `storyboard`, `annotations`), `liveboard_get_board`, `liveboard_get_user_focus`, `liveboard_manage_pages`, `liveboard_capture_screen`, `liveboard_upload_screen`, `liveboard_write_html`, `liveboard_add_screen_state`, `liveboard_list_annotations`, `liveboard_get_annotation` (returns full thread + cropped annotated PNG), `liveboard_respond_annotation`, and `liveboard_get_screen_image`.

### Populate a board from the CLI

```bash
# Create a board and two Pages
pnpm liveboard board create --name "My App"
pnpm liveboard page create --board <boardId> --title "1 Marketing"
pnpm liveboard page create --board <boardId> --title "2 Inside the app"

# Capture live pages (light, dark, desktop, mobile)
pnpm liveboard capture --board <boardId> --page <pageId> --section-title "Desktop" \
  --title "Home" --url http://localhost:3000/ --viewport 1440x900 --theme light

pnpm liveboard capture --board <boardId> --page <pageId> --section-title "Desktop" \
  --title "Home" --url http://localhost:3000/ --viewport 1440x900 --theme dark --state "Dark"

# Upload a raw PNG (e.g. from iOS/macOS simulator or CI)
pnpm liveboard upload --board <boardId> --page <pageId> --file ./ios-home.png --title "Home (iOS)" --scale 2

# Read human annotations and export a cropped annotated PNG for an agent
pnpm liveboard annotations list --board <boardId> --status open
pnpm liveboard annotations export-png --screen <screenId> --annotation <annId> --crop --out ./crop.png
pnpm liveboard annotations reply <annId> --body "Updated button spacing" --author "Agent"
pnpm liveboard annotations resolve <annId>
```

## Repository structure

```text
packages/
  core/     @liveboard/core   Schema, Paper layout engine, append-only JSONL store, LiveboardHost contract
  ui/       @liveboard/ui     Host-neutral React UI (Canvas, Focus, PagesSidebar, AnnotationOverlay, ToolPill)
  server/   @liveboard/server Node/Bun HTTP + SSE server, Playwright capture, PNG compositor, CLI, web app
tests/
  host-neutral.test.mjs       Static boundary guard ensuring @liveboard/ui never touches host globals
  e2e/run.mjs                 16-check Playwright E2E suite (geometry, 0-rerender perf, SSE, annotations, Pages, Storyboards, HTML prototypes, diffs)
docs/
  protocol.md                 Storage layout, discovery registry, HTTP routes, SSE events, and LiveboardHost
```

## Embedding in another app

`@liveboard/ui` never calls `fetch`, `EventSource`, `WebSocket`, `location`, `document.cookie`, or `localStorage` (enforced by `pnpm test:host-neutral`). Mount `<LiveboardSurface />` with any `LiveboardHost` adapter:

```tsx
import { LiveboardSurface } from "@liveboard/ui";
import "@liveboard/ui/styles.css";

<LiveboardSurface host={myHost} theme="dark" onThemeChange={setTheme} />;
```

## Verification

```bash
pnpm test
```

Runs `pnpm typecheck`, `pnpm build:web`, `pnpm test:host-neutral`, and the full Playwright E2E suite (`pnpm test:e2e`).

## License

[MIT](LICENSE)
