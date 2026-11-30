---
name: liveboard
description: Map real running apps into Liveboard Pages, build step-by-step workflow Storyboards with distinct user and behind-the-scenes beats, and resolve visual comment bubbles over Liveboard MCP. Use when the user asks to map an app in Liveboard, storyboard a user flow, capture screens, or review Liveboard comments.
---

# Liveboard

Use Liveboard's local MCP server to turn a running app into a visual map of **Pages** (static screens & states) and **Storyboards** (end-to-end workflow journeys).

## First move
1. Call `liveboard_get_board` (omit `boardId` to inspect the active/newest board) and `liveboard_get_user_focus`.
2. Call `liveboard_get_guide` for the exact craft rules before creating content:
   - `liveboard_get_guide({ topic: "overview" })` — board structure & focus rules
   - `liveboard_get_guide({ topic: "storyboard" })` — user beats, behind-the-scenes system cards, arrows, and branches
   - `liveboard_get_guide({ topic: "annotations" })` — inspecting cropped comment bubbles, fixing code, recapturing in place, and resolving

## Storyboards
- Check `pendingStoryboards` returned by `liveboard_get_board` for workflows requested from Liveboard's `+ New storyboard` button.
- Create new storyboards with `liveboard_manage_pages({ action: "create_storyboard", title, description })`.
- Capture each human UI beat in order with `liveboard_capture_screen`, attaching `beat: { kind: "user", transitionLabel: "Clicks Invite" }`.
- Insert automated backend steps between screens with `liveboard_manage_pages({ action: "add_system_beat", pageId, title, description, transitionLabel })` so system work looks visually distinct from user screens.
- Put error or alternate paths in a separate `sectionTitle` (e.g., `"Branch · Expired link"`) on the same Storyboard.

## Visual comments
- Always inspect open feedback via `liveboard_list_annotations` → `liveboard_get_annotation` (reads the cropped annotated PNG) → fix code → `liveboard_capture_screen({ recaptureScreenId })` → `liveboard_respond_annotation`.
