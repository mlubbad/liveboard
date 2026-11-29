# Liveboard Protocol & Storage

Liveboard uses a single-writer append-only JSONL log, content-addressed PNG assets, a local discovery registry file, and a cursor-resumable Server-Sent Events (SSE) stream. Web clients, agents, Plannotator Inbox, and native desktop clients all speak this same contract.

## Data directory layout

Default data directory: `.liveboard/` (configurable via `--data-dir` or `LIVEBOARD_DATA_DIR`).

```text
.liveboard/
  liveboard.json       Discovery registry for the running server
  liveboard.jsonl      Append-only record log (one JSON object per line, monotonic `seq`)
  assets/<sha256>.png  Immutable content-addressed screen PNGs
  rendered/<hash>.png  Cached server-composited annotated PNGs
```

### Discovery registry (`liveboard.json`)

```json
{
  "v": 1,
  "pid": 12345,
  "port": 47910,
  "url": "http://127.0.0.1:47910",
  "version": "0.1.0",
  "serverSession": "lbs_...",
  "startedAt": "2026-11-29T18:00:00.000Z",
  "dataDir": "/path/to/.liveboard"
}
```

### Append-only log & SSE events

Every mutation appends one record with a monotonic integer `seq`:

```json
{
  "v": 1,
  "seq": 42,
  "at": "2026-11-29T18:00:01.000Z",
  "payload": {
    "kind": "board | page | section | screen | annotation",
    "record": { "..." : "..." }
  }
}
```

Clients stream live updates from:

```text
GET /api/liveboard/events?cursor=<lastSeq>
```

The server sends an initial `event: ready` frame, replays all records with `seq > cursor` (with `id: <seq>` and `event: <kind>`), streams new mutations live, and emits `: ping` heartbeats every 20 seconds.

## HTTP API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/liveboard/health` | Server version, current `seq`, `serverSession`, `dataDir` |
| `POST` | `/mcp` | Embedded dual-era (`2026-07-28` + `2025-11-25`) Streamable HTTP MCP endpoint (localhost `Host`/`Origin` validated, zero local auth) |
| `GET` / `POST` | `/api/liveboard/focus` | Ephemeral viewer focus (active board, Page, Screen, mode) |
| `GET` | `/api/liveboard/activity` | Ephemeral server-owned working indicators (screens currently capturing/refreshing) |
| `GET` | `/api/liveboard/events?cursor=<seq>` | Cursor-resumable SSE event stream (plus live `activity` and `focus` frames) |
| `GET` | `/api/liveboard/assets/:sha256.png` | Immutable content-addressed PNG asset |
| `GET` | `/api/liveboard/boards` | List active boards with page/section/screen/annotation counts |
| `POST` | `/api/liveboard/boards` | Create a board (`name`, optional `id`, `description`, `projectPath`, `threadIds`) |
| `GET` | `/api/liveboard/boards/:id` | Full hydrated `BoardSnapshot` (`seq`, `board`, `pages`, `sections`, `screens`, `annotations`) |
| `PATCH` | `/api/liveboard/boards/:id` | Update board metadata, `pageOrder`, or `sectionOrder` |
| `POST` | `/api/liveboard/boards/:id/pages` | Create or update a Page or visual `divider` (`title`, optional `id`, `kind`, `description`) |
| `PUT` | `/api/liveboard/boards/:id/pages/order` | Atomically reorder all active pages and dividers (`order: string[]`) |
| `PATCH` / `DELETE` | `/api/liveboard/pages/:pageId` | Update or soft-delete a Page |
| `POST` | `/api/liveboard/boards/:id/sections` | Create or update a Section (`title`, optional `pageId` or `pageTitle`, `columns`) |
| `POST` | `/api/liveboard/boards/:id/screens/capture` | Capture a URL via isolated headless Playwright context (auto-pulses screen activity) |
| `POST` | `/api/liveboard/screens/:screenId/recapture` | Re-run a screen's saved `captureSpec` in place, preserving ID, layout, and annotations |
| `POST` | `/api/liveboard/boards/:id/screens/upload` | Upload a base64-encoded PNG (with optional `scale` or explicit `width`/`height`) |
| `DELETE` | `/api/liveboard/screens/:screenId` | Soft-delete a screen |
| `GET` | `/api/liveboard/boards/:id/annotations` | List annotations (`?status=open|resolved&screenId=...`) with screen metadata & PNG URLs |
| `POST` | `/api/liveboard/boards/:id/screens/:screenId/annotations` | Create a message bubble + optional screen-local `0..1` vector markup (`freehand`, `arrow`, `rect`) |
| `POST` | `/api/liveboard/annotations/:id/replies` | Append a reply to a bubble thread |
| `PATCH` / `DELETE` | `/api/liveboard/annotations/:id` | Resolve/reopen, edit, or soft-delete an annotation |
| `GET` | `/api/liveboard/screens/:screenId/annotated.png` | Server-composited PNG (`?annotationId=<id>&crop=1&includeResolved=1`) |
