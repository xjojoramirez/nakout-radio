# Schedule Insert Menu

Date: 2026-12-01
Status: Approved for planning

## 1. Problem

Schedule slots are start-only: a slot plays until the next start on that day.
A 7:00 AM slot followed by a 10:30 AM slot therefore displays as a single
7:00–10:30 block.

Clicking a colored block opens **Edit slot**, not Add. Changing the start time
to 8:00 AM moves the existing slot: the 7:00 AM start disappears and the slot
count stays the same. A user who clicks inside the 7:00–10:30 block intending
to add a new 8:00 AM slot loses the 7:00 AM schedule instead.

Reproduction on a scratch copy of the database:

1. Monday has Alt R&B at 07:00 and Reggae at 10:30.
2. Click the Alt R&B block and change the start time to 08:00.
3. Save. The slot count stays 25, but Monday now starts at 08:00. The 07:00
   schedule is gone.

The add form already produces the desired result (07:00–08:00 Alt R&B,
08:00–10:30 new genre). The interaction never reaches it.

A second mismatch: the form warns that a duplicate start time will be saved
and the newer slot wins, but the backend rejects it with 409.

## 2. Goals

- Clicking a block offers both actions: edit that slot or insert a new slot at
  the clicked time.
- Inserting at 8:00 inside a 7:00–10:30 block keeps the 7:00 slot, ends it at
  8:00, and runs the new slot 8:00–10:30.
- The add form preview shows both the slot before and the slot after the new
  start.
- The edit form warns when a start-time change moves a slot and offers an
  explicit "add as a new slot" action.
- The duplicate-start warning matches the backend: duplicates are rejected.
- The menu is keyboard accessible and works on narrow screens.

## 3. Non-Goals

- No backend or database change.
- No change to the start-only schedule model or the resolver.
- No takeover or merging of duplicate start times. They stay disallowed.
- No change to Today's schedule on the public homepage.
- No drag-to-resize or end-time editing.

## 4. Interaction

### 4.1 Block click menu

Clicking a slot block in the Week timeline or the Day timeline opens a small
menu at the click point. The menu header shows the slot's genre and its current
range, for example `Alt R&B / Neo-soulfunk, 7:00 AM to 10:30 AM`.

Actions:

- **Edit slot**: opens the existing editor for that slot.
- **Insert a slot at 8:00 AM**: opens the add form with the row's day and the
  clicked minute, rounded to the nearest 30 minutes and clamped to 00:00–23:30.

Clicking the empty part of a row still opens the add form directly at that
time. Clicking a carried block (the hatched block at the start of a day) keeps
opening the add form; it has no slot of its own to edit.

The menu closes on Escape, on a click outside, or after an action. Focus moves
to the first action when it opens and returns to the block when it closes.
When the menu is opened from the keyboard, it anchors to the block's bounding
rectangle instead of a pointer position.

### 4.2 Insert preview

The add form keeps the existing preview and adds a "Before" line for the first
selected day:

- `Before: Classic Rock now ends at 8:00 AM.`
- `New slot: 8:00 AM to 10:30 AM.`
- `Next: Reggae at 10:30 AM.`

When the new start is before the day's first slot, the "before" genre is the
carried slot from the previous day, or "Nothing scheduled" when there is no
carry. When the new start is after the last slot, the existing "runs until
midnight" text is used. If selected days have different before or after slots,
the existing "Other selected days end at a different time" style note is shown.

### 4.3 Edit safety

When the start time changes in the editor, show:

`This moves the slot from 7:00 AM to 8:00 AM. 7:00 AM will no longer have a
scheduled start.`

Below it, a secondary button **Add as a new slot at 8:00 AM instead** closes
the editor and opens the add form with the same genre, days, and new time. The
original slot is not changed. Saving the editor still moves the slot, which is
the deliberate action.

When the start time is unchanged, no warning appears.

### 4.4 Duplicate start message

Replace the current "Both will be saved; when start times tie, the newer slot
takes precedence" text with:

`A slot already starts at 10:30 AM on Mon (Reggae). Choose another time, or
edit that slot.`

The backend still returns 409 and the inline form error still shows the API
message.

## 5. Components

### 5.1 `ScheduleTimeline.tsx`

- Replace `onOpenSlot` with `onOpenBlock(slotId, minute)`.
- On a block click, compute the minute from the click position within the
  timeline strip, stop propagation, and call `onOpenBlock`.
- Keep the block's accessible label and title. Add `aria-haspopup="menu"` and
  `aria-expanded`.

### 5.2 `SchedulePanel.tsx`

- Add menu state: `{ slotId: number; minute: number; x: number; y: number }`
  or null.
- Render the menu in a portal-free absolutely positioned card, clamped to the
  viewport. On screens under 600px, center it horizontally and keep it above
  the bottom edge.
- Week view: the block click calls `onOpenBlock` with the minute computed from
  the `.wkbar` rectangle, the same way empty-space clicks already work.
- Day view: pass `onOpenBlock` to `ScheduleTimeline`.
- Menu actions call `openEdit(slotId)` or `openAdd(minute, day)`.
- Add the before/after preview calculations to `formPreview`.
- Add the move warning and the "Add as a new slot instead" action to the edit
  form.
- Replace the duplicate-start copy.

### 5.3 Styles

Add menu styles to `frontend/src/styles/vintage.css` next to the existing
schedule form styles. Reuse the card surface, border, and shadow tokens. No new
colours.

## 6. Edge Cases

- First slot of the day: the before line uses the carried genre from the
  previous day, or "Nothing scheduled" when there is no carry.
- Last slot of the day: the new slot runs until midnight, matching the
  existing preview.
- Multiple selected days: the preview uses the first day and shows the
  "different time" note when the before or after slots differ.
- A duplicate start time: the form shows the duplicate warning before saving;
  the save still returns 409 and shows the inline error.
- Narrow screens: the menu stays inside the viewport and does not cover the
  form's save button.
- Keyboard: Enter or Space on a block opens the menu; Escape closes it; Tab
  reaches both actions.

## 7. Testing

Frontend only.

- `ScheduleTimeline.dom.test.tsx`: a block click calls `onOpenBlock` with the
  slot id and the rounded minute; clicking a carried block still calls
  `onOpenNew`.
- `SchedulePanel.dom.test.tsx`:
  - a block click opens the menu with both actions;
  - Edit opens the editor for that slot;
  - Insert opens the add form at the clicked time and selected day;
  - the insert preview shows the previous genre ending at the new start and
    the next slot;
  - changing the edit start time shows the move warning;
  - "Add as a new slot" keeps the original slot and opens the add form;
  - the duplicate warning names the conflicting genre and day;
  - Escape closes the menu.
- Commands: `npm test`, `npm run typecheck`, `npm run lint`.

## 8. Rollout

- Frontend-only change. Rebuild `frontend` on local and live:
  `docker compose up -d --build frontend`.
- No backend restart or database migration.
- Add a `docs/changelog.md` entry with the reproduction, the fix, the tests
  run, and the frontend rebuild requirement.
