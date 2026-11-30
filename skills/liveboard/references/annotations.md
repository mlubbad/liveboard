# Reviewing and Resolving Visual Comments

Read this reference when checking human feedback, comment bubbles, or freehand/arrow/box drawings on Liveboard.

## Step-by-step loop

1. **List open bubbles.** Call `liveboard_list_annotations` (defaults to `status: "open"`). Pass `currentPageOnly: true` when the user asks about "what I'm looking at" or "this page".
2. **Inspect the exact pixels.** For each comment you plan to address, call `liveboard_get_annotation({ annotationId })`.
   - Returns the full comment body, replies, screen route/state metadata, markup geometry, and a **server-composited cropped PNG** showing the exact pixels, drawings, and numbered pin.
   - If you need surrounding screen context beyond the crop, call `liveboard_get_screen_image({ screenId, annotated: true })`.
3. **Fix the app code.** Make the change in the codebase and confirm the running local app reflects it.
4. **Update or recapture in place (auto-versioned `v1 → v2 → v3`).**
   - For captured URLs, call `liveboard_capture_screen({ recaptureScreenId: screenId })` — re-runs the saved capture recipe, bumps the version, clears superseded proposed drafts, and keeps every comment bubble intact.
   - For HTML mockups/prototypes, call `liveboard_write_html({ screenId, ... })` to update in place (same auto-versioning and proposal cleanup).
   - If the comment asks to retire/remove a screen, delete it immediately with `liveboard_manage_pages({ action: "delete_screen", screenId })`.
5. **Reply and resolve.** Call `liveboard_respond_annotation({ annotationId, author: "<your agent name, e.g. Claude or Codex>", reply: "Concise summary of what changed and updated.", status: "resolved" })`.
   - Passing your agent name as `author` displays your brand icon on the reply and triggers the unread-reply badge for the human.
   - If a comment is a question or needs human confirmation before closing, post `reply` without setting `status: "resolved"`.
