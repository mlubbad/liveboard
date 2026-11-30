# Building Liveboard Storyboards

Read this reference before creating or updating any Storyboard (`kind: "storyboard"`).

A Storyboard shows the full end-to-end lifecycle of one user workflow on Liveboard's canvas: where the user starts, what they see and enter, what happens automatically behind the scenes, any key branches, and where things end up.

## 1. Reuse pending requests or create a new Storyboard

- Check `pendingStoryboards` from `liveboard_get_board`. If the user already created a request from the sidebar, pass its `id` as `pageId` — its `Pending` badge clears automatically as soon as the first beat lands.
- Otherwise create one:

```json
{
  "action": "create_storyboard",
  "title": "Invite teammate",
  "description": "Owner sends invite -> email goes out -> invitee joins workspace"
}
```

## 2. Capture 3–7 clear beats left-to-right

Keep all beats of the primary path in one `sectionTitle` (e.g. `"Happy path"`) so Liveboard lays them out in one horizontal journey with directional arrows between every step.

### User-facing beats (real running UI)

Call `liveboard_capture_screen` (or `liveboard_upload_screen` for native apps):
- Set `pageId` to the Storyboard ID and reuse the same `sectionTitle`.
- Give each beat a crisp, plain title naming the moment (`"Owner opens invite modal"`, `"Teammate lands in workspace"`), not raw URLs.
- Pass `transitionLabel` on every beat **after the first** — 2–5 terse words describing the action that leads into this beat (`"Clicks Send invite"`, `"Clicks email link"`). Omit `transitionLabel` on beat 1.
- Use Playwright `steps` (`fill`, `click`, `wait`) so the screenshot shows the exact state (filled form, open dialog, logged-in persona).

### Behind-the-scenes beats (automated system work)

Whenever meaningful automated work happens between screens (sending an email, minting a token, calling Stripe, running a webhook or background job), insert a distinct dashed system beat card instead of faking a screenshot:

```json
{
  "action": "add_system_beat",
  "pageId": "<storyboardId>",
  "sectionTitle": "Happy path",
  "title": "Invite email sent",
  "description": "Signed 7-day token stored & emailed to invitee",
  "transitionLabel": "Clicks Send invite"
}
```

Liveboard renders system beats as dashed cards vertically centered in the strip so human UI moments and automated work never blur together.

### Branches, next states & proposed diffs

- For major divergent workflow paths, put them in a second `sectionTitle` on the same Storyboard (for example `"Branch · Expired link"` or `"Branch · Card declined"`), optionally tagging beats with `branchLabel`.
- For local interactive sub-states on a single beat (open dropdown, validation error, confirmation modal, empty state), attach them directly to that beat with `liveboard_add_screen_state` (`kind: "state"`) instead of duplicating the beat.
- When proposing a redesign or workflow change, attach the proposed screen directly to the existing beat with `liveboard_add_screen_state({ kind: "proposed", label: "Proposed change", description: "..." })`, and tag any net-new or retired beats with `proposalKind: "addition"` or `proposalKind: "removal"`.

## 3. Gotchas to avoid

- Do not dump 15 micro-clicks into one Storyboard; keep each beat meaningful.
- Do not change `sectionTitle` between consecutive beats of the same path — different titles create separate vertical rows without connecting arrows.
- Do not omit `description` on system beats; one short concrete sentence explains what actually happened under the hood.
