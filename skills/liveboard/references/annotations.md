# Reviewing and Resolving Visual Comments

Read this reference when checking human feedback, comment bubbles, or freehand/arrow/box drawings on Liveboard.

## Step-by-step loop

1. **List open bubbles.** Call `liveboard_list_annotations` (defaults to `status: "open"`). Pass `currentPageOnly: true` when the user asks about "what I'm looking at" or "this page".
2. **Inspect the exact pixels.** For each comment you plan to address, call `liveboard_get_annotation({ annotationId })`.
   - Returns the full comment body, replies, screen route/state metadata, markup geometry, and a **server-composited cropped PNG** showing the exact pixels, drawings, and numbered pin.
   - If you need surrounding screen context beyond the crop, call `liveboard_get_screen_image({ screenId, annotated: true })`.
3. **Fix the app code.** Make the change in the codebase and confirm the running local app reflects it.
4. **Recapture in place.** Call `liveboard_capture_screen({ recaptureScreenId: screenId })`.
   - Uses the screen's saved capture recipe (URL, viewport, theme, cookies, steps).
   - Automatically pulses a live `"Refreshing…"` indicator in the user's browser.
   - Preserves the screen's position and all existing comment bubbles.
5. **Reply and resolve.** Call `liveboard_respond_annotation({ annotationId, reply: "Concise summary of what changed and recaptured.", status: "resolved" })`.
   - If a comment is a question or needs human confirmation before closing, post `reply` without setting `status: "resolved"`.
