# Backlog

Unbuilt _features_, upkeep chores, then open design questions about _existing_
code — review feedback that didn't block a merge but deserves a deliberate
decision rather than a silent resolve in a later PR.

## Unbuilt features (explicitly not v1)

- Nested/indented checklist time rollup.
- Resuming a session after Obsidian restarts/crashes. Saving the time of the
  step in progress (lost on a crash today) would come with it: see "Save as much
  timing as possible" in `docs/design.md`.
- Table-based output format.
- CSV export output, and per-step data across runs for Dataview (run-level
  properties already exist — see `docs/design.md`, "Output / data storage").
- Configurable duration granularity (minutes-only, milliseconds).
- Filename templates that integrate with existing note templates (e.g.
  Templater).
- A "kind" label per checklist via a nested tag (`#timed/week`, `#timed/day`),
  written into the run note's properties, so runs of different checklists can be
  grouped for Dataview analysis, or runs of a checklist that is copied into a
  fresh note each time (e.g. from a template into each weekly note). Checklists
  within one note are already told apart by `list_name`. Nested rather than
  `#timed-week` so Obsidian treats it as a child of `#timed`. Already parses as
  a timed checklist today (the tag match is a substring check); only the output
  side is missing. Grouping by `source` and `list_name` covers the author's
  setup, so this waits.
- Checklist sidebar features the Checklist plugin has beyond the minimum: a
  button to collapse or expand all checklists, every unchecked item in the vault
  (not just tagged lists), only the active file, grouping by tag, subgroups,
  sort order, an include-files filter, a compact look, and hiding tags. The
  minimum is tagged lists, sorted by page, checked steps shown, live updates,
  click to jump to the step's line.
- How often a checklist met its target time, in the sidebar ("met 4 of the last
  5" next to its title). It means reading old run notes, which the sidebar
  doesn't do; the plugin helps with running a checklist, and looking back is
  Dataview's job (the README has a query).
- A "Check off current step" command, so a hotkey can work through a run without
  the mouse or with the sidebar closed. The run card's checkbox covers the
  click.
- Showing the last finished run's step times in the checklist sidebar. Today
  they vanish when the run ends (the reset unchecks the steps, and the run note
  opens); keeping them means remembering the last run or reading its run note.
- Showing a step's rendered text outside the checklist sidebar. A step with a
  Dataview inline query shows as code elsewhere. The run note comes first: the
  query itself is written into it and runs again there, so `this` means the run
  note and the result can change later; it should hold the result as it was at
  check-off. After that the status bar timer and the notices. All of them need
  the result as plain text, which Dataview can fill in late.
- Mobile support. `isDesktopOnly` covers the whole plugin, so the timer would
  run on mobile too; mobile has no status bar, so pause/resume would live only
  in the sidebar; the incremental run note writes are untested on mobile.

## Upkeep

- Add a screenshot of the checklist sidebar, with a run going, to the README. It
  has no images yet, and one picture shows "checklist with a timer" faster than
  the text does. The author takes it in Obsidian.
- Prune `docs/design.md` down to behaviour and the reasons behind it. Many
  bullets restate the code (the pause/resume bullet names `applyPauseOffset`,
  `pausedMs`, `lastEventTime`; parts of "Output / data storage" and "Bar chart
  display" walk through function internals), so they go stale with every change.
  Keep what the code can't say (behaviour, decision, reason, what was rejected);
  drop names and step-by-step mechanics. From the retro on #34.

# Open design questions

## NotifyOptions: generic options bag vs. a dedicated finish-only callback

Raised in review of PR #17 (`autoOpenOutputNote`).

`NotifyOptions` is a single generic bag of optional fields (`outputFile`,
`durationMs`, `openInReadingView`, `autoOpen`, ...) passed to the one `Notifier`
callback used by every notice `SessionManager` fires — roughly nine call sites
(session-already-timed, blocked-session, the per-item "⏱" notice, two
write-failure notices, "not tracked", stop, and the finish notice).

Only the finish-notice call site is _supposed_ to ever set `autoOpen: true` (and
`openInReadingView`, added in #16 the same way). Nothing besides a doc comment
enforces that — a future edit to the shared `resultFileOptions()` helper, or a
new call site that copies the finish notice's options literal, could silently
make the output note auto-open on every checked item, or on a blocked-session
notice — exactly the "disruptive" behavior the code explicitly says to avoid.

**Suggested fix (not applied):** a dedicated finish-only callback (e.g.
`onSessionFinished(file, opts)`) fired only from `announceFinish`, separate from
the generic `Notifier`, making the misuse structurally impossible instead of
convention-dependent.

**Why not done immediately:** `openInReadingView` already follows the same "flag
on the shared bag" pattern (introduced in #16, before `autoOpen` existed).
Splitting only `autoOpen` off onto its own mechanism would leave the two flags
inconsistent with each other; doing both properly is a bigger redesign of the
`Notifier`/`NotifyOptions` port (timer-port.ts) than a single PR's review pass
should decide unilaterally. Needs a deliberate call on whether to redesign both
together, and if so how.

## Check-off detection: positional diff vs. identity-based matching

Raised alongside the mid-run-edit safety net (PR for
`guard-mid-run-checklist-edits`).

`processBlock` (session-manager.ts) detects a check-off purely positionally: it
re-parses the whole note on every event and compares each slot's checked-boolean
to the previous parse, kept in `blockStates` per note and per checklist, which
follows a checklist that moves to another line. Item N is "newly checked" iff
slot N went `false → true`. Nothing is matched by item identity.

The safety net that shipped only _contains_ the failure mode: when item text at
a shared slot changes (an insert/delete/rename that shifted the list), it skips
detection for that event and notifies the user, rather than recording a phantom
timing. It does **not** make mid-run edits work — the edit is simply not timed,
and these cases are still unhandled:

- **Edits above the block / block splits.** Inserting or deleting lines above
  the `#timed` tag moves `block.startLine`, so `isSameBlock` stops matching and
  the session detaches (the stored state does follow the list, so the session
  could too). A blank/paragraph/indented line mid-list splits the block; only
  the tagged top half stays timed.
- **Deleting or moving the start item itself mid-run.** The safety net updates
  `session.items` and recomputes `session.startIndex` on a shift, but if the
  in-progress item slides up to become the new index-0 start item, checking it
  off next hits the `index === startIndex` branch in `handleItemChecked` and is
  read as a restart ("already being timed"), losing that item's elapsed time.
  Proper handling needs identity-based start-item tracking (point 2 below).
- **A genuine check-off in the same editor event as a structural edit** is
  swallowed by the safety net (the user has to re-tick).
- **Two checklists in one note with the same step texts.** Deleting the upper
  one moves the lower one onto its line, and its check marks then read as
  check-offs.
- **A block whose items all share identical text.** An insertion preserves the
  common prefix, so the text comparison sees no shift. Degenerate; noted only
  for completeness (identical text is already indistinguishable downstream).

- **Times next to the wrong steps in the sidebar.** Recorded times are kept by
  the step's position, so inserting or deleting a step above ones already
  checked off shows their times one row off. The run note is correct.

**Fuller fix (not applied):**

1. Match previous → current items by **text identity** (index as tiebreaker for
   duplicate text), so "newly checked" is an item whose state went
   `false → true` _by identity_, not by slot. Insert-above / delete-above /
   reorder then just work — the plugin follows the actual items.
2. Anchor the session to something **stable** — the start item's text, or the
   `#timed` tag line tracked as its own entity — instead of the first item's
   line number, so edits above the list don't detach the run.
3. "Last item" / completion detection (`index === items.length - 1`) becomes
   last-by-identity rather than last-by-position.

**Not intended for now:** changing a checklist during a run is deliberately not
a feature (see "Changing a checklist during a run" in `docs/design.md`), and the
safety net is enough to protect recorded times. This plan is kept in case that
decision changes. It would also be a real redesign of the detection core and its
cache shape, touching completion/reset logic and needing duplicate-text
disambiguation. The positional approach is also load-bearing for the "no session
resume" baseline-scan behavior (`!previousState` early return). Freezing the
list at the start of a run and rejecting all edits was rejected as too rigid.

# Settled review findings

Findings a code review raised that were deliberately left as they are.
Reviewers: don't re-raise these.

- ⏸ shows in both states (action icon while running, state icon while paused):
  agreed layout, left icon is state, right icon is the click's action.
- `data-tooltip-position="top"` was not asked for: it only places the requested
  tooltip.
- `formatStatusBar` branches on `paused` twice (state and action icon): clearer
  than a lookup table for two values.
- Checklist sidebar (#39): `hasChecklistTag` matches tags the way
  `findChecklists` matches the line above (lower-cased substring of either tag),
  on purpose, same as the timed tag; `#checklists` matching too is the existing
  convention.
- Checklist sidebar (#39): `checklist-sidebar.ts` stays one view file (draw,
  tick, flash, navigation) while it's under ~500 lines; its ticker is a plain
  `setInterval` cleared in `onClose`, like the status bar's in main.ts.
- Checklist sidebar (#39): the "Open checklists" command, the run card's
  progress bar and the open-step counts were asked for (ribbon + UI polish); the
  stale-step notice is a warning, so it ignores the Step notices setting.
- `.prettierignore` lists `main.js`, `package-lock.json` and `dist` although
  only Markdown is checked: a cheap guard if the prettier glob ever widens.
- Run card (#57): a few pixels of a checklist can show at the card's rounded top
  corners while scrolling. Barely visible, left as it is.
- Checklist sidebar (#57): without a run, checklists also stop 12px below the
  top while scrolling. The space at the top is the same with and without a run
  card.
