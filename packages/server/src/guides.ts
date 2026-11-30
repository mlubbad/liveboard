// Built-in Liveboard MCP guides served on demand via `liveboard_get_guide`.
// Mirrors Paper's `get_guide` pattern: keeps tool descriptions compact while giving any connected
// agent the exact craft playbook for Pages, Storyboards, and visual annotation review.

export const LIVEBOARD_GUIDE_TOPICS = ["overview", "storyboard", "annotations"] as const;
export type LiveboardGuideTopic = (typeof LIVEBOARD_GUIDE_TOPICS)[number];

export const LIVEBOARD_GUIDES: Readonly<Record<LiveboardGuideTopic, string>> = {
  overview: `# Liveboard — Agent Guide

Liveboard is a local, Paper-style infinite canvas of your **real running app**, **HTML mockups & interactive prototypes**, organized into **Pages** (static screens, mockups & states) and **Storyboards** (step-by-step product workflows).

## Core rules
1. **Start by checking state:** Call \`liveboard_get_board\` (omit \`boardId\` to inspect all boards and the active board) and \`liveboard_get_user_focus\` to see which Board, Page, Storyboard, or Screen the human is currently viewing. Liveboard supports multiple boards (like Figma files) — create separate boards with \`liveboard_manage_pages({ action: "create_board", title })\` when working on distinct products or major workstreams, and rename/archive/restore them with \`rename_board\` / \`archive_board\` / \`restore_board\`.
2. **Check for pending requests:** \`liveboard_get_board\` includes \`pendingStoryboards\` — workflows the human clicked **+ New storyboard** to request right from the UI. Pick those up when asked!
3. **Never steal focus:** Every capture, HTML mockup, state variant, upload, or reply streams live to the open browser over SSE without switching the human's active Page.
4. **Separate Pages vs Storyboards cleanly:**
   - Use **Pages** (\`action: "create_page"\`) for inventory maps, HTML design concepts, marketing pages, logged-in screens, mobile layouts, dark vs light comparisons.
   - Use **Storyboards** (\`action: "create_storyboard"\`) for end-to-end user journeys: onboarding, inviting a teammate, checkout with declined card, permission flows.
   - Call \`liveboard_get_guide("storyboard")\` before building a storyboard, and \`liveboard_get_guide("annotations")\` before reviewing human comment bubbles.
5. **HTML mockups & interactive prototypes:** Call \`liveboard_write_html\` whenever exploring UI concepts, redesigns, or interactive prototypes before (or alongside) live app code. Liveboard automatically renders a crisp 2× snapshot for 60 fps canvas pan/zoom AND serves the live sandboxed interactive HTML inside Focus mode.
6. **Attach next-state action buttons instead of building spaghetti graphs:** Whenever a screen (PNG or HTML) has interactive sub-states — modals, dropdowns, validation errors, empty states, loading states, or alternate views — attach them with \`liveboard_add_screen_state\` instead of dumping 10 duplicate screens onto the canvas. Liveboard shows them as a clean vertically stacked column of action buttons right on the screen when zoomed close and pinned beside it in Focus mode.
7. **Propose UI changes, options & decisions cleanly:**
   - To propose an **edit to an existing screen** (PNG or HTML), call \`liveboard_add_screen_state\` with \`kind: "proposed"\`, a short \`label\` (e.g. \`"Path A"\`), and a concise \`description\`. Liveboard automatically surfaces the recommended or latest proposal on the front of the Canvas so the human always sees the latest state first.
   - **Always recommend one option when showing alternatives:** Whenever you attach 2+ proposed options/paths to a screen, you **must** pass \`recommended: true\` on the one you recommend (never dump unranked paths with "none chosen", and avoid duplicating light + dark variants unless specifically asked). Check \`screen.decision\` in \`liveboard_get_board\` to see which option the human picked (\`decision.status === "picked"\`, \`decision.pickedStateLabel\`).
   - To propose a **brand-new screen or Storyboard beat**, pass \`proposalKind: "addition"\` (and \`proposalSummary\`) to \`liveboard_write_html\`, \`liveboard_capture_screen\`, \`liveboard_upload_screen\`, or \`add_system_beat\`. To mark a screen/beat for retirement, pass \`proposalKind: "removal"\`.
8. **Be proactive — keep the Canvas showing the latest state at all times:**
   - The moment you implement feedback or resolve comments, **immediately** update the affected screen in place (\`recaptureScreenId\` for live URLs, or pass \`screenId\` to \`liveboard_write_html\` / \`liveboard_capture_screen\` / \`liveboard_upload_screen\`). Liveboard automatically bumps the screen version (\`v1 → v2 → v3\`), preserves previous snapshots in \`history\`, and clears superseded proposed options so old drafts never linger.
   - When the human asks to remove a screen or an old screen is obsolete, delete it immediately with \`liveboard_manage_pages({ action: "delete_screen", screenId })\` — deleted screens move safely into the page's collapsible Deleted panel and can be restored anytime with \`action: "restore_screen"\`.
9. **Verify visually when it matters:** Call \`liveboard_get_screen_image\` after important captures or HTML mockups to confirm nothing clipped, broke, or rendered an auth/error page by mistake.
10. **Keep labels terse so the canvas speaks for itself:** Keep \`sectionTitle\` and screen \`title\` short (1–4 words, e.g. \`"Mobile"\`, \`"Checkout"\`, \`"Invite modal"\`). Never put status explanations, sentences, or parenthetical commentary into titles — put extra context in \`note\` or \`description\` instead.
11. **Speak in human titles, never raw IDs:** Never print raw \`brd_*\`, \`pag_*\`, \`sec_*\`, \`scr_*\`, or \`ann_*\` IDs in replies to the user — always refer to boards, Pages, Storyboards, and screens by name.`,

  storyboard: `# Liveboard — Building Great Storyboards

A Storyboard shows the **full end-to-end lifecycle of one user workflow** on Liveboard's canvas: where the user starts, what they see and enter, what happens automatically behind the scenes, any key branches, and where things end up.

## 1. Create or pick up the Storyboard
- Check \`liveboard_get_board\` for \`pendingStoryboards\` first if the user requested one from the sidebar.
- Otherwise create one with:
  \`liveboard_manage_pages({ action: "create_storyboard", title: "Invite teammate", description: "Owner sends invite -> email -> invitee joins" })\`

## 2. Break the journey into 3–7 crisp beats
- **User-facing beats (\`beat.kind: "user"\`):** Capture the real running app at each meaningful moment with \`liveboard_capture_screen\`, passing \`pageId\`, \`sectionTitle\` (e.g. \`"Happy path"\`), and:
  \`beat: { kind: "user", transitionLabel: "Clicks Send invite" }\`
  - Keep \`transitionLabel\` terse (2–5 words, plain verbs — shown directly on the arrow leading into that beat).
  - Omit \`transitionLabel\` on the very first beat.
  - Use Playwright \`steps\` (\`click\`, \`fill\`, \`wait\`) and cookies/themes so each beat shows the real interactive state (filled form, open modal, logged-in invitee, success toast).
- **Behind-the-scenes beats (\`beat.kind: "system"\`):** Whenever important automated work happens between screens (sending an email, creating a token, running a webhook, background job), add a distinct dashed system beat card via:
  \`liveboard_manage_pages({ action: "add_system_beat", pageId, sectionTitle: "Happy path", title: "Invite email sent", description: "Signed 7-day token stored & emailed", transitionLabel: "Clicks Send" })\`
  Never fake a screenshot for automated backend work — system beat cards make human actions vs system work visually unmistakable.
- **Branches:** Put alternate paths (e.g. \`"Branch · Expired link"\`, \`"Branch · Card declined"\`) in a second \`sectionTitle\` on the same Storyboard so each path reads cleanly left-to-right.

## 3. Keep words terse, visuals real
- Screen titles should name the beat simply (\`"Owner opens invite modal"\`, \`"Invitee lands in workspace"\`), not route boilerplate.
- After capturing beats, summarize the storyboard briefly and let the user step through it with \`← / →\` or leave comment bubbles on any beat.`,

  annotations: `# Liveboard — Reviewing & Resolving Visual Comments

Humans leave numbered Plannotator-style comment bubbles and freehand/arrow/box drawings directly on screens and storyboard beats.

## Exact workflow
1. Call \`liveboard_list_annotations\` (defaults to \`status: "open"\`; pass \`currentPageOnly: true\` to focus on what the user is viewing).
2. For each open comment you need to act on, call \`liveboard_get_annotation({ annotationId })\`.
   - This returns the full comment thread, screen route/state metadata, AND a **cropped annotated PNG** showing the exact pixels and markup around the bubble.
3. Make the code fix in the app.
4. Refresh the screen in place with \`liveboard_capture_screen({ recaptureScreenId })\` so the human sees the updated UI live without losing their bubble thread.
5. Reply inside the bubble and mark it resolved with \`liveboard_respond_annotation({ annotationId, reply: "Updated spacing to 8px and recaptured.", status: "resolved" })\`.`,
};
