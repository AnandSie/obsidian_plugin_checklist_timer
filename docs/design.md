# Design

How the plugin behaves and why. Read before changing check-off handling, the run
note's format, or the bar chart. Terms follow `GLOSSARY.md`.

## Origin

Personal pain point: weekly planning and weekly review (especially planning)
take too long, and it's not clear which steps are the bottleneck. This plugin
times each checklist item so that recurring processes (like a week plan) can be
measured step by step instead of just as one lump duration.

Primary user is the author, but the plugin is built to be generic enough for
others to use, and is meant to be published as a normal community plugin on
GitHub — open source, no monetization. Development happens locally first; the
dev vault at `~/ObsidianDev` is for that (`npm run vault` installs a checkout's
build there).

## What this is (and isn't)

This is a **checklist plugin with an optional timer**, for checklists and
processes you repeat (e.g. a weekly review):

- Checklists come first: the sidebar, ticking and resetting work without timing,
  so someone who never times anything is a target user too.
- Timing sets it apart from other checklist plugins. It is there for process
  insight, to see which steps eat the most time, not as a general time tracker.
- It is **not** a Pomodoro timer.
- It is **not** an invoicing/billable-hours tool. (It _could_ be abused for
  that, but there are better tools for that job — not a design goal here.)
- It uses the same tag-based convention as the Checklist / Checklist Reset
  plugins to identify checklists. It has its own checklist sidebar, which
  replaces the Checklist plugin's sidebar on desktop: see
  `docs/adr/0001-own-checklist-sidebar.md`.

It started as only a timer, named "Checklist Timer", and was renamed "Checklist
with Timer" once it had its own sidebar and reset. Rejected: "Timed Checklists",
because a timed checklist is only one kind of checklist (see `GLOSSARY.md`). The
plugin id stays `checklist-timer`, as Obsidian doesn't allow changing it after
release, and so do the CSS classes, code names and repo name.

## Core concept

Not every checklist is timed — only ones the user opts into, via a tag (default
suggestion: `#timed`, but should be configurable in settings). This mirrors how
the Checklist/Checklist Reset plugins identify their checklists, so the
mechanism should feel familiar rather than inventing something new.

## Interaction model (v1)

- A checklist is marked as timed by a tag on the line **immediately above the
  list** (default tag `#timed`, configurable) — this is the same convention the
  Checklist plugin uses. Example:

  ```
  #timed
  - [ ] Start week plan
  - [ ] Review calendar
  - [ ] Draft priorities
  - [ ] Send updates
  ```

- The start item is whichever item's text contains the start tag (default
  `#start`, configurable). If no item in the block has that tag, the block's
  **first item** is the start item by default — tagging it is optional, not
  required.
- Items before the start item (if the start item isn't the first one) are simply
  not part of the timed sequence — checking them off is a no-op.
- After the start item, checking off each subsequent item stops the clock for
  the interval that just elapsed and attributes that duration to the item just
  checked, then immediately starts timing the next one. So each item's recorded
  time = time between the previous check-off and this one.
- Only **one timer active at a time**, vault-wide — no parallel/concurrent
  checklists or items in v1.
- If you start a second timed checklist while one is already running, behavior
  is configurable (default: **auto-switch**): the first is stopped automatically
  (saving whatever it had timed, with `status: stopped`) and the second starts.
  Turning auto-switch off blocks the second checklist instead — its check-offs
  are silently-in-effect but explicitly _not_ tracked, and the plugin says so
  via a notice on every check-off attempt while blocked, not just the first, so
  this can't fail silently.
- A session ends when the last item in the checklist is checked, by a manual
  stop or a reset, or when another checklist is started.
- A running session can be **paused** and **resumed** — for stepping away
  mid-run without that gap being charged to the in-progress item. Three ways in:
  the Pause/Resume commands (bindable to a hotkey or a Commander button), the
  button at the top of the checklist sidebar, and clicking the status bar timer.
  The button and the status bar call `SessionManager.togglePause()` — that uses
  the same pause and resume methods as the commands. The status bar reads
  `<state> <step>: <time> – <action>`: `⏱ … – ⏸` while running, `⏸ … – ▶` while
  paused. The left icon is what is happening, the right icon is what a click
  does, with a tooltip ("Pause timer" / "Resume timer"). The step name is still
  cut to 20 characters so the action icon always shows. The click comes with the
  existing `showActiveTaskTimer` setting; there is no separate setting. The
  pause notice says how to resume (the Resume command, or checking off the next
  step). Not recorded in the run note: pauses leave no trace there, since the
  goal is time per step, not wall-clock span. Pause just records `pausedAt` on
  the in-memory session; resume folds the paused span out by shifting
  `lastEventTime` forward by `now - pausedAt` (`applyPauseOffset`,
  session-manager.ts), so `now - lastEventTime` keeps measuring only active
  time. Checking off the next item while still paused is an implicit resume
  (same fold), so a user who forgets to resume isn't penalised. Pause state is
  purely in-memory, like the rest of the session — a crash mid-pause loses it,
  consistent with "no session-state persistence" above. Only the
  currently-accumulating item is affected; already-recorded items and the finish
  `Total` (summed from those records) never see the pause. The `end` frontmatter
  property is kept in step: `applyPauseOffset` also accumulates each resolved
  pause into `session.pausedMs`, which ending the run subtracts from
  `lastEventTime` when writing `end`, so the `end - start == total` invariant
  the output-format section relies on holds across pauses too. The status bar
  (`showActiveTaskTimer`) freezes its elapsed readout, swaps ⏱ for ⏸ (and the
  action icon ⏸ for ▶), and stops its per-second ticker while paused (restarted
  on resume), reading the `pausedAt` field on `getActiveTask()`'s `ActiveTask`.
- A finished checklist is **reset**: every step is unchecked again, pre-start
  steps included, so a recurring checklist is ready to use again (setting,
  **on** by default). One rule covers timed and untimed checklists: it is
  finished when a check-off leaves every step checked, or when a timed run
  reaches its last step. So a timed checklist whose run was lost (Obsidian
  restarted, or the run was stopped) resets too once its remaining steps are
  checked. Considered and rejected: resetting only timed checklists (a finished
  list then vanishes from the sidebar and has to be reset in its note), and a
  schedule per checklist (much machinery to save one click). The cost is that a
  one-off list, such as groceries, comes back blank when it's finished; its
  notice offers **Undo**.
- Only a check-off triggers that reset. A checklist that is already fully
  checked when Obsidian opens stays as it is, and so does one whose check marks
  come back through undo.
- A manual **stop** never unchecks anything: stopping early leaves the run
  incomplete on purpose, and blanking the list would destroy real progress.
- A **reset by hand** works on one checklist, finished or not: with the button
  in the checklist sidebar, or, for the checklist being timed, with a command
  that works without its note being open. During a run it is "stop, then
  uncheck": the run ends exactly as with Stop, times kept, so there is no third
  way to end a run. No confirmation, but an **Undo** button in the notice for a
  few seconds. Undo brings back the check marks, not the run, and refuses when
  the checklist was used or edited since. There is no command for a whole note:
  the Checklist Reset plugin has one, and the sidebar covers the rest.
- A run also completes when no step after the start step is left, though the
  last one was already checked before its turn; it would otherwise never end.
- When a run completes, its finish notice stands in for the reset notice, so
  that reset has no Undo button: the run's times are safe in its note.
- Because the start item is unambiguous (tagged, or first-by-default), there's
  no "checked an item without starting" edge case to handle in v1.
- Nested/indented checklist items (parent items that would need their own
  rolled-up time from children) are **out of scope for v1** — the author doesn't
  use indentation in their checklists currently. Parked as a future feature, not
  a bug to fix now.
- No _session-state_ persistence/resume: if Obsidian closes or crashes
  mid-session, the in-memory session (start time, which block it belongs to) is
  simply lost — reopening Obsidian will not pick the timer back up. This is
  intentional simplicity, not an oversight — resuming interrupted sessions is
  backlogged, not v1.
- The output note itself, however, is written incrementally (see below), so
  whichever items were already checked off before a crash/abandonment keep their
  recorded time even though the session can't be resumed. With
  `updateSummaryEachStep` on (the default), the summary (totals, longest step,
  slowest-first list) is kept up to date too, so an abandoned run's note holds
  everything except how the run ended.

## Changing a checklist during a run

A checklist is changed between runs, not during one. During a run, the plugin
supports checking off steps and resetting the checklist, nothing else. Noticing
a missing step mid-run is normal; the way to handle it is to jot it down and
edit the checklist afterwards.

Changes during a run aren't blocked, because a typo fix shouldn't cost a run.
Handling them is a **safety net, not a feature**: it protects the times already
recorded, and nothing more. So the plugin warns and carries on, and the messages
say it can't follow changes rather than suggesting it can.

- Steps changed: that edit is never read as a check-off, the clock keeps going,
  and a warning says to edit the list after the run.
- Checklist renamed: the run keeps the name it started with, since its run note
  already carries it, and a warning says so. The sidebar shows the new name.
- Each warning appears once until the next check-off, so typing doesn't repeat
  it.

Rejected: stopping the run on any change (a typo fix would end it), and
following steps by identity (see `BACKLOG.md`), which would make this a feature.

## Target time

A timed checklist can have a target time: how long a run should take at most,
written as `#target/15m` on the line above it. It answers "did I finish my
startup within 15 minutes?", which the step times alone don't.

- It is a target, not a timebox: the run goes on past it. Ending the run would
  lose the times of the remaining steps, which show why it ran over.
- It covers the whole run, not single steps. Targets per step were rejected:
  they take upkeep, and the slowest-first list already points at the step that
  is the problem.
- It is a tag of its own, not a part of the timed tag (`#Timed/15m`): explicit
  over implicit, and a nested timed tag stays free for a checklist's kind (see
  `BACKLOG.md`). Plain text (`(15m)`) was rejected because it would become part
  of the checklist's name.
- The unit is required. `#target/15` isn't taken as minutes but reported, as is
  a target on a checklist that isn't timed: whoever writes the tag is trying
  something, so doing nothing silently would be wrong. The report comes as a
  notice when the run starts and as a line under the title in the sidebar, never
  as a notice while typing. The run is still timed.
- Pauses don't count, so the time compared with the target is the run's total.
  Both are compared in whole seconds, as the run note shows them, and exactly
  the target is met.
- Only a completed run can meet its target. Going past it is a miss however the
  run ends; stopping before it is no result, since it says nothing about whether
  the target would have been met. Counting no stopped run at all was rejected:
  the worst days would drop out. A stopped run counts the step it was stopped in
  too, though that time isn't recorded: giving up after 20 minutes is a miss,
  also when the last check-off was at 12.
- Passing the target gives one short notice, which follows the step notices
  setting. No sound, and no warning beforehand.
- The run card counts down ("10:48 left"), since time left motivates more than
  time used. Its bar is the time left too, and empties from the left, so it
  doesn't read as progress. Steps are only a number there ("3 of 8"), and the
  current step's own time is left to the list and the status bar: two clocks and
  two bars in one card are hard to tell apart. Without a target the card stays
  as it was. Tried and rejected in a prototype: a percentage, a ring, one bar
  with a marker for the time, a dot per step, and saying "2 steps behind".
- The countdown is in the accent colour while on pace, in the warning colour
  when behind, and in the error colour once over ("02:10 over"). Behind means
  the current step should have been finished by now if every step took equally
  long. That is off for a checklist with one big step; using times from earlier
  runs was rejected, as it means reading old run notes.
- The target shows next to the checklist's title, so it's known before the start
  and confirms that the tag was read.
- The run keeps the target it started with. Changing it during the run gives the
  same kind of warning as renaming the checklist.

## Output / data storage

The plugin writes to a note in the vault incrementally, one item at a time,
rather than batching everything until the end:

- The note is created (lazily, on the first item checked after the start item)
  and each subsequent check-off appends a line to it immediately, under a
  `## In order` heading (also the `OUTPUT_NOTE_MARKER`) — so an
  abandoned/never-finished checklist still keeps whatever was timed. That
  incrementally-built list is necessarily chronological: items land as they're
  checked off.
- The **summary** is a `## Slowest first` list of the same items **sorted
  slowest-first**, followed by a `**Total:**` line, placed _above_ the
  `## In order` list. So the bottleneck view is what the reader sees first on
  opening the note, without scrolling past the raw chronological run; the
  comparison is never done by eye. The note order is: header →
  `## Slowest first` → Total → `## In order`.
- When the summary is written depends on `updateSummaryEachStep` (default
  **on**, settings tab: "Update summary after each step"). On: the summary and
  the summary properties (below) are rewritten after every check-off, in the
  same write that appends the step's line, and once more when the run ends. Off:
  they are written only when the run ends, as before this setting existed; an
  abandoned run then keeps empty totals. The setting covers only the summary:
  the `## In order` step lines are always written as you go, because they are
  the crash protection. A setting rather than fixed behaviour because rewriting
  a note on every check-off isn't free: it churns a note open in a pane, and
  partial totals of abandoned runs show up in Dataview sums.
- Every summary write places the summary by the same three rules, in order:
  1. If a summary is already there (in the exact shape described below), replace
     it where it stands, even if the user moved it or removed `## In order`.
  2. Otherwise, if `## In order` is there, put it just above that heading.
  3. Otherwise, append it at the end of the note, so the Total line and the
     bottleneck list are never silently dropped.

  Rule 1 keeps a summary appended by rule 3 from being duplicated on the next
  step. A summary is recognised only in its exact shape: the `## Slowest first`
  heading, a blank line, the `- ` list lines, a blank line, then the
  `**Total:**` line. Any edit that breaks that shape (deleting or changing the
  Total line, say) makes it unrecognised, so the next step places a new summary
  (above `## In order`, or at the end) and leaves the old one where it is.
  Nothing is deleted, so the note can then hold two summaries; the stale one is
  for the user to remove by hand. Step lines are never lost this way. When a
  summary is the last thing in the note, a new step line goes above it, so the
  chronological list stays contiguous and the summary stays last.

- The `**Total:**` line is always just the duration: no `(so far)` while
  running, no `(stopped early)` after a stop. How the run ended, or that it
  hasn't, is recorded in one place only, the `status` property, so the note
  never carries two labels for one fact. (The finish notice still says
  `(stopped early)`: it's a one-off message, not stored data.) Older run notes
  keep their suffix; nothing rewrites them.
- Output location: configurable folder path, defaulting to vault root.
- The run note's title, its filename and the notices use the checklist's full
  name (see "Checklist sidebar" for how it's formed), so two checklists in one
  note get separate run notes. In a filename, `{{list}}` gives the list name
  alone, characters a filename can't hold become `-`, and the list name is cut
  short: a tag inside a long sentence makes the whole sentence the name, and a
  filename that is too long would lose the run note. Names that become the same
  that way get a number, so two checklists in one note never share a run note
  (if the filename template leaves the name out, the numbering below keeps them
  apart).
- Filename: configurable via a template (further templating, e.g. reusing the
  user's existing Templater templates, is a future idea — not v1).
- Name already taken (the default template gives every run of a checklist on one
  day the same name): the new run note gets the next free number, `… timing 2`.
  Failing would lose the run's times, and asking would interrupt the run. The
  free name is picked when the note is created, not when the run starts. With
  `overwriteExistingFile` on, the existing note is replaced instead, whichever
  checklist it belongs to.
- Content format (v1): a simple bulleted list of `duration - item name`,
  duration formatted as `HH:MM:SS`.
- The run note carries Obsidian properties (YAML frontmatter), shaped so
  Dataview can query runs without DataviewJS: `start`, `end`, `status`,
  `source`, `list_name`, `total`, `total_minutes`, `longest`, `longest_minutes`,
  `longest_item`, `target`, `target_minutes`, `target_met`. `status` is
  `running` from creation, then becomes `completed` (last step checked off) or
  `stopped` (manual stop, a reset, or auto-switch to another checklist); an
  abandoned run stays `running`. `source` is a quoted `[[wikilink]]` to the
  checklist note, replacing the old `Source:` line in the body. `list_name` is
  the checklist's list name, because `source` can't tell apart checklists that
  share a note; it is empty for an unnamed checklist alone in its note.
  `*_minutes` are plain numbers of minutes rounded to 0.1 (whole minutes write
  as `18`), so DQL can do arithmetic without DataviewJS. `longest_item` is the
  slowest step's text, always a double-quoted YAML string; on a tie it names the
  step checked off first. `target` and `target_minutes` are written at creation
  and stay empty without a target. `target_met` is `true`, `false`, or empty
  when there is no result (see "Target time"). A miss is written at the first
  check-off past the target, if `updateSummaryEachStep` is on, so an abandoned
  run has it too; everything else waits for the end of the run. `start` is
  written the moment the note is created (on the first timed item), since the
  session's actual start time is already known by then; `source` is also written
  once, then. Every other key is declared at that same moment, so the Properties
  panel shows a consistent shape from the note's first line onward. The
  **summary properties** (`total`, `total_minutes`, `longest`,
  `longest_minutes`, `longest_item`) follow `updateSummaryEachStep`: with it on
  they hold the values for the steps checked off so far, rewritten after each
  check-off; with it off they stay empty until the run ends. `end` and `status`
  change only when the run ends, whatever the setting: an `end` on an unfinished
  run would make it read as finished, and an abandoned run's `end` can be worked
  out as `start + total`. An abandoned run therefore reads as `status: running`
  with an empty `end`. With the setting on, abandoned runs carry partial totals,
  so a Dataview query that sums or averages runs should filter on `status` (e.g.
  `WHERE status = "completed"`). The properties are filled in via simple
  line-anchored string replacement in the same write as the summary — no YAML
  parser involved, consistent with how the rest of this file is built. The
  replacement matches `^end:.*$` (any content on the line), not an exact
  `^end: \n` placeholder — the output note being open in a pane (a real, common
  case here; see `autoOpenOutputNote`/`EditorAccess`) means Obsidian's own
  Properties panel can rewrite the raw frontmatter first (e.g. an empty `end: `
  loses its trailing space down to `end:`), and an exact-match regex would
  silently no-op there, leaving a _completed_ run's note looking exactly like an
  abandoned one. `end` is set from `session.lastEventTime` (the last check-off)
  minus `session.pausedMs` (total time spent paused — see the pause/resume
  bullet under "Interaction model"), not the instant the run is ended — for a
  natural completion with no pauses the first two collapse to the same instant,
  but a manual stop can have an arbitrary idle gap between the last check-off
  and pressing stop, and any pause adds time that `total` (a sum of
  pause-excluding item durations) doesn't count. Subtracting both keeps
  `end - start` always equal to `total`, which a Dataview query computing
  session length from these properties would otherwise get wrong. Timestamps use
  UTC (`formatTimestamp`, utils/format.ts) rather than local time, matching
  `renderFilename`'s existing `{{date}}` and keeping output (and tests)
  independent of the machine's timezone — note that new properties default to
  Obsidian's plain Text type, so `start`/`end` don't automatically render with
  its date picker; a user wanting that switches the property's type themselves.
  `total`/`longest` reuse `formatDuration`'s `HH:MM:SS`, matching the body list
  and the `**Total:**` line.
- Duration granularity (minutes-only, or including milliseconds) should be
  configurable eventually, but `HH:MM:SS` is the v1 default.
- `autoOpenOutputNote` (default **on**) opens the output note automatically the
  moment a session finishes (completed or stopped early), instead of only
  linking to it from the clickable finish notice. It rides the same
  `NotifyOptions.filePath` the finish notice already carries — a new `autoOpen`
  flag on that notify call (session-manager.ts) marks _only_ the finish notice
  as eligible, since per-item notices also carry `filePath` (for their own
  click-to-open) but auto-opening on every single check-off would be disruptive
  rather than helpful. main.ts's notify implementation is what actually calls
  `workspace.getLeaf(false).openFile()` when both the flag and the setting are
  true — SessionManager stays Obsidian-UI-agnostic and never opens anything
  itself.

Future direction for output format (not v1, but worth designing toward): a
structure that's easy to consume from Dataview queries and/or export to CSV —
keep the core data model simple (name + duration per item) so richer output
formats (table, CSV, Dataview-friendly frontmatter) can be layered on without a
rewrite.

### Bar chart display (default on)

`showReadingViewBarChart` (**default on**) lets the output note show at a glance
which item was the bottleneck, without the user comparing raw `HH:MM:SS` numbers
by eye — the same at-a-glance-bottleneck goal the note exists for, so it's on by
default and the user opts _out_. It renders a small bar next to each timed item
(`main.ts`'s `renderDurationBars()`, driven by the pure duration-matching/sizing
logic in `utils/duration-bars.ts`) via `registerMarkdownPostProcessor()` —
Reading view only, on purpose. Live Preview/Source mode is a separate rendering
path (CodeMirror), and an earlier attempt at injecting a bar there repeatedly
crashed the plugin with internal CodeMirror errors — see the git history (and
`docs/history.md`) before attempting that path again, and build it incrementally
rather than assuming it'll just work.

Because it's **default on** rather than opt-in, note scoping needs two signals,
not one. The post-processor guards with `sectionInfo.text` (the whole note's raw
source) containing _both_ `OUTPUT_NOTE_MARKER` (`## In order`) _and_ a
`^longest:` frontmatter line. The heading alone is a generic string an unrelated
note (workout splits, cooking times, a timestamped log with `HH:MM:SS - text`
list items) could carry — an acceptable false-positive while the feature was
opt-in, but every user's problem once it renders by default. The `longest:` key
is written into the frontmatter at note-creation time (filled in from the first
check-off when `updateSummaryEachStep` is on, otherwise only at finish), so it's
a reliable "this is one of ours" marker present even on an incomplete/abandoned
run — exactly the case where `## In order` is the only body signal.

There is deliberately **no migration** for the default flip. `saveSettings()`
persists the whole settings object, so any existing user who ever changed a
setting has `showReadingViewBarChart: false` in `data.json` and won't pick up
the new default — only fresh installs and never-configured users do. A
write-on-load force-flip was considered and rejected: it can't distinguish a
deliberate opt-out from a `false` persisted as a side-effect of saving something
unrelated, and a persistent "already migrated" marker plus a write from
`loadSettings()` is a lot of moving parts for a cosmetic default. Existing users
(the author included) just enable it once per vault; the release notes call this
out.

The bar renders on its own line below the item's text (a block-level `<div>`
child of the `<li>`), not inline next to it — an inline bar's starting position
would vary with each item's text length, since it'd sit right after wherever
that text happens to end, making the bars hard to visually compare against each
other. On its own line, every bar starts at the same left edge (the item's own
text indentation) regardless of how long the item's text is.

Since this is Reading-view-only, two more pieces close the loop so a user
actually lands on a rendered chart instead of quietly missing it:

- Clicking the finish notice (main.ts) opens the output note with
  `{ state: { mode: 'preview' } }` — straight into Reading view — but only when
  `showReadingViewBarChart` is on; otherwise the click respects whatever mode
  the leaf would normally default to, since there's nothing Reading-view-only to
  show. `autoOpenOutputNote`'s auto-open (see above) goes through the same
  `openOutputFile()` helper and honors this too, so an auto-opened note also
  lands in Reading view when the bar chart is on.
- The output note itself gets a one-time static hint (a `> [!tip]` callout,
  written into the header alongside the other setting-gated content in
  `appendItem()`) pointing at Reading view — written once, into the note, rather
  than only in a transient notice, so it's still there for anyone who opens the
  note later rather than right after the session ends.

A plain-text character bar (`#`/`-`) in the written note content itself was also
tried, but dropped in favor of the rendered bar alone — see the git history for
why an earlier, uncommitted attempt at a plain-text bar using Unicode block
characters was treated with caution (a suspected, never-conclusively-root-caused
Obsidian crash).

## Checklist sidebar

A right-sidebar view of every checklist in the vault, each under its own name,
with the run's step times next to its steps. It replaces the Checklist plugin's
sidebar on desktop; why is in `docs/adr/0001-own-checklist-sidebar.md`.

- A list is a checklist when the line above it carries the checklist tag
  (default `#checklist`) or the timed tag: every timed checklist is also a
  checklist, so existing `#timed` notes show up without changes.
- A checklist's name is its note's name plus the text next to its tag, if any
  (`#timed Morning routine`), without tags and formatting. Unnamed checklists
  sharing a note are called by their position in it ("List 2"), counting named
  and completed ones too, so a number doesn't change when another list is
  finished. A second checklist with the same name in one note gets a number.
  Rejected: naming a list after the heading it's under, which can be missing or
  the same for two lists.
- Every checklist has its own title and collapses on its own, so the user can
  focus on one, also when a note holds several. Clicking anywhere on the title
  toggles it. Checklists start open.
- What's collapsed is remembered across restarts by note and list name, not by
  line, so editing the note above a checklist doesn't open it. Renaming a
  checklist, or giving an unnamed one a neighbour (it becomes "List 1"),
  therefore opens it again; renaming or moving its note doesn't. It is stored
  next to the settings but isn't one, so it isn't in the settings tab.
- Starting a run never opens or collapses a checklist: the user decides what's
  open, and the run card at the top shows the current step either way.
- Step text is drawn by Obsidian's own Markdown renderer, not a bundled one, so
  post-processors run on it: Dataview inline queries render, which they don't in
  the Checklist plugin's sidebar. Checklist with Timer does not depend on
  Dataview.
- The run card draws the current step the same way as the list, and a click on
  it does the same. A long query result scrolls inside the card, which stays
  pinned at the top and would otherwise cover the checklist. The status bar
  timer, the notices and the run note still use the step's raw text; see
  `BACKLOG.md`.
- The run card has a checkbox for the current step, so a run can be worked
  through from one spot without finding each step in the list. It sits left of
  the step, as in the list. Rejected: a button next to pause and stop, where a
  misclick ends the run. After a tick, the next step appears under the pointer,
  or, when the run ends and the card disappears, a step in the list. So for half
  a second, another click on that same spot is ignored: a double-click would
  otherwise tick that step too, or start a new run. The checkbox only checks a
  step off and never unchecks one that was checked elsewhere a moment before.
  The card has no undo; a wrong tick is unticked in the list, and the card then
  goes back to that step. When the current step can't be found (lines were added
  above the checklist), there is no checkbox.
- A tick is a tick: a tick in the sidebar writes the checkbox through the same
  note-write path as every other write, then is handled exactly like a tick in
  the editor, so starting, timing and finishing a run work the same wherever the
  tick happens. No Start button. A tick on a step whose line changed since the
  sidebar drew it is refused (with a notice) rather than ticking the wrong step.
- Untimed checklists get the tick and the reset, but no timing or run note.
- A checklist with at least one checked step has a reset button, at the top,
  next to its title, and hidden while the checklist is collapsed. Rejected:
  below the steps, where it is out of sight on a long checklist; and on a row of
  its own above the steps, which would push them down under the pointer on the
  first tick.
- Times show only for the run in progress: recorded time for steps checked off,
  a running time for the current one. They vanish when the run ends; the run
  note (opened automatically) is where the result lives. Pause, resume and stop
  sit at the top; the status bar timer stays as it was.
- Step times always go down to the second (steps are often under a minute) and
  add hours, then days, only once reached (`04:12`, `1:05:32`, `2d 3:04:05`),
  independent of the status bar's format setting, which can hide seconds.
- A checklist whose steps are all checked drops out of the sidebar unless **Show
  completed checklists** is on (default off, as in the Checklist plugin); the
  checklist holding the run in progress never does. With the automatic reset on,
  finished checklists are blank again, so this mostly matters with it off.
- Notices: Obsidian shows them top-right, where the sidebar sits, and has no API
  to move them (a CSS override would move every plugin's notices). So the
  routine ones (run started, a step's time, target passed, paused, resumed)
  follow a **Step notices** setting: by default they appear only while the
  sidebar isn't on screen, since it shows the same; _Always_ and _Never_ are the
  other choices. The finish notice and warnings always appear: the finish notice
  is the way to the result, and without warnings a check-off that wasn't timed
  would go unnoticed. Instead of the step notice, a step's row flashes briefly
  in the sidebar when its time is recorded.
- The checklist being timed comes first and is marked. The others are sorted by
  note name, then by their order in the note.
- Clicking a step's text, in the list or the run card, jumps to its line; links
  inside it open their target.
- Only the features the author used from the Checklist plugin are built; the
  rest are in `BACKLOG.md`.

## Platform scope

Desktop-only for now (`isDesktopOnly` can stay conservative) — weekly
review/planning is assumed to happen at a desk, not on mobile.

## Design philosophy

**Save as much timing as possible.** Every value that can be worked out from the
steps checked off so far is written right away, so an abandoned run's note holds
everything except how it ended. Only what can't be known before the end (`end`,
the final `status`) waits for it. The time of the step in progress is the
exception: it's only known when that step is checked off, so a crash mid-step
loses it. Saving it would take a periodic background write, which belongs with
resuming a session after a crash (backlog).

"Obsidian-first": plain-text, tag-driven, and additive to existing workflows and
plugins rather than a walled-off silo. When in doubt, prefer the convention an
existing well-known Obsidian plugin already uses (e.g. tags for identifying
checklists) over inventing a new mechanism.
