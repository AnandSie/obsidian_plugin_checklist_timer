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
dev vault at `~/ObsidianDev` (symlinked to this repo) is for that.

## What this is (and isn't)

This is a **process-insight tool**, not a general time tracker:

- It's for repeatable checklists/processes (e.g. a weekly review template) where
  you want to see which steps eat the most time.
- It is **not** a Pomodoro timer.
- It is **not** an invoicing/billable-hours tool. (It _could_ be abused for
  that, but there are better tools for that job — not a design goal here.)
- It uses the same tag-based convention as the Checklist / Checklist Reset
  plugins to identify checklists. It has its own checklist sidebar, which
  replaces the Checklist plugin's sidebar on desktop: see
  `docs/adr/0001-own-checklist-sidebar.md`.

## Core concept

Not every checklist is timed — only ones the user opts into, via a tag (default
suggestion: `#timed`, but should be configurable in settings). This mirrors how
the Checklist/Checklist Reset plugins identify their checklists, so the
mechanism should feel familiar rather than inventing something new.

## Interaction model (v1)

- A checklist is marked as timed by a tag on its own line **immediately above
  the list** (default tag `#timed`, configurable) — this is the same convention
  the Checklist plugin uses. Example:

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
  (saving whatever it had timed, marked `(stopped early)`) and the second
  starts. Turning auto-switch off blocks the second checklist instead — its
  check-offs are silently-in-effect but explicitly _not_ tracked, and the plugin
  says so via a notice on every check-off attempt while blocked, not just the
  first, so this can't fail silently.
- A session ends either when the last item in the checklist is checked, or via a
  manual stop action in the UI.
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
  pause into `session.pausedMs`, which `finishSession` subtracts from
  `lastEventTime` when writing `end`, so the `end - start == total` invariant
  the output-format section relies on holds across pauses too. The status bar
  (`showActiveTaskTimer`) freezes its elapsed readout, swaps ⏱ for ⏸ (and the
  action icon ⏸ for ▶), and stops its per-second ticker while paused (restarted
  on resume), reading the `pausedAt` field on `getActiveTask()`'s `ActiveTask`.
- When a session ends by reaching the **last item** (not a manual stop), every
  item in the block is automatically unchecked again — a `resetOnCompletion`
  setting, **default on** — so a recurring checklist (e.g. a weekly review
  template) is immediately ready to run again next time without manual cleanup.
  This includes any pre-start items, so the checklist reads as fully blank. A
  manual stop deliberately does _not_ trigger this, since stopping early means
  the run was left incomplete on purpose — blanking it out would destroy real
  progress rather than reset a finished cycle.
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
  recorded time even though the session can't be resumed.

## Output / data storage

The plugin writes to a note in the vault incrementally, one item at a time,
rather than batching everything until the end:

- The note is created (lazily, on the first item checked after the start item)
  and each subsequent check-off appends a line to it immediately, under a
  `## In order` heading (also the `OUTPUT_NOTE_MARKER`) — so an
  abandoned/never-finished checklist still keeps whatever was timed. That
  incrementally-built list is necessarily chronological: items land as they're
  checked off.
- When the session ends — either because the last item was checked, or via
  manual stop (marked `(stopped early)`) — `finishSession` writes a
  `## Slowest first` list of the same items **sorted slowest-first**, followed
  by a "Total" line, _above_ the `## In order` list (inserted by
  string-replacing `OUTPUT_NOTE_MARKER` with the summary block + the marker). So
  the bottleneck view is what the reader sees first on opening the note, without
  scrolling past the raw chronological run; the comparison is never done by eye.
  The final note order is therefore: header → `## Slowest first` → Total →
  `## In order`. If the `OUTPUT_NOTE_MARKER` heading is somehow missing from the
  body at finish time (renamed in an open pane, restructured by another plugin,
  a future change to the constant), `finishSession` falls back to _appending_
  the summary block rather than letting the no-op `.replace` silently drop the
  Total line and the bottleneck list while the run still reports as done.
- Output location: configurable folder path, defaulting to vault root.
- Filename: configurable via a template (further templating, e.g. reusing the
  user's existing Templater templates, is a future idea — not v1).
- Content format (v1): a simple bulleted list of `duration - item name`,
  duration formatted as `HH:MM:SS`.
- The run note carries Obsidian properties (YAML frontmatter), shaped so
  Dataview can query runs without DataviewJS: `start`, `end`, `status`,
  `source`, `total`, `total_minutes`, `longest`, `longest_minutes`,
  `longest_item`. `status` is `running` from creation, then becomes `completed`
  (last step checked off) or `stopped` (manual stop, or auto-switch to another
  checklist); an abandoned run stays `running`. `source` is a quoted
  `[[wikilink]]` to the checklist note, replacing the old `Source:` line in the
  body. `*_minutes` are plain numbers of minutes rounded to 0.1 (whole minutes
  write as `18`), so DQL can do arithmetic without DataviewJS. `longest_item` is
  the slowest step's text, always a double-quoted YAML string; on a tie it names
  the step checked off first. `start` is written the moment the note is created
  (on the first timed item), since the session's actual start time is already
  known by then. `end`, `total`, `total_minutes`, `longest`, `longest_minutes`
  and `longest_item` are declared at that same moment too, but with **empty
  values** — they're not known until the session finishes, but pre-declaring the
  keys (rather than adding them only at the end) means the Properties panel
  shows a consistent shape from the note's first line onward, and a note left
  behind by a crash or an abandoned run (see "No session-state persistence"
  above) reads correctly as _incomplete_ rather than missing the fields
  outright. `finishSession` (session-manager.ts) fills them in via simple
  line-anchored string replacement in the same write that appends the footer —
  no YAML parser involved, consistent with how the rest of this file is built.
  The replacement matches `^end:.*$` (any content on the line), not an exact
  `^end: \n` placeholder — the output note being open in a pane (a real, common
  case here; see `autoOpenOutputNote`/`EditorAccess`) means Obsidian's own
  Properties panel can rewrite the raw frontmatter first (e.g. an empty `end: `
  loses its trailing space down to `end:`), and an exact-match regex would
  silently no-op there, leaving a _completed_ run's note looking exactly like an
  abandoned one. `end` is set from `session.lastEventTime` (the last check-off)
  minus `session.pausedMs` (total time spent paused — see the pause/resume
  bullet under "Interaction model"), not the instant `finishSession` itself runs
  — for a natural completion with no pauses the first two collapse to the same
  instant, but a manual stop can have an arbitrary idle gap between the last
  check-off and pressing stop, and any pause adds time that `total` (a sum of
  pause-excluding item durations) doesn't count. Subtracting both keeps
  `end - start` always equal to `total`, which a Dataview query computing
  session length from these properties would otherwise get wrong. Timestamps use
  UTC (`formatTimestamp`, utils/format.ts) rather than local time, matching
  `renderFilename`'s existing `{{date}}` and keeping output (and tests)
  independent of the machine's timezone — note that new properties default to
  Obsidian's plain Text type, so `start`/`end` don't automatically render with
  its date picker; a user wanting that switches the property's type themselves.
  `total`/`longest` reuse `formatDuration`'s `HH:MM:SS`, matching the body list
  — unlike the body's "Total" line, the frontmatter `total` never gets the
  `(stopped early)` suffix, since that's a display-only annotation and the
  property should hold a plain, parseable duration.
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
is written into the frontmatter at note-creation time (blank until finish), so
it's a reliable "this is one of ours" marker present even on an
incomplete/abandoned run — exactly the case where `## In order` is the only body
signal.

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

A right-sidebar view of every checklist in the vault, grouped by note, with the
run's step times next to its steps. It replaces the Checklist plugin's sidebar
on desktop; why is in `docs/adr/0001-own-checklist-sidebar.md`.

- A list is a checklist when the line above it carries the checklist tag
  (default `#checklist`) or the timed tag: every timed checklist is also a
  checklist, so existing `#timed` notes show up without changes.
- Step text is drawn by Obsidian's own Markdown renderer, not a bundled one, so
  post-processors run on it: Dataview inline queries render, which they don't in
  the Checklist plugin's sidebar. Checklist Timer does not depend on Dataview.
- A tick is a tick: a tick in the sidebar writes the checkbox through the same
  note-write path as every other write, then is handled exactly like a tick in
  the editor, so starting, timing and finishing a run work the same wherever the
  tick happens. No Start button. A tick on a step whose line changed since the
  sidebar drew it is refused (with a notice) rather than ticking the wrong step.
- Untimed checklists only get the tick: no timing, run note or reset.
- Times show only for the run in progress: recorded time for steps checked off,
  a running time for the current one. They vanish when the run ends; the run
  note (opened automatically) is where the result lives. Pause, resume and stop
  sit at the top; the status bar timer stays as it was.
- Step times always go down to the second (steps are often under a minute) and
  add hours, then days, only once reached (`04:12`, `1:05:32`, `2d 3:04:05`),
  independent of the status bar's format setting, which can hide seconds.
- A checklist whose steps are all checked drops out of the sidebar unless **Show
  completed checklists** is on (default off, as in the Checklist plugin); the
  checklist holding the run in progress never does. Timed checklists with reset
  on completion are unchecked at the end, so this mostly affects untimed ones.
- Notices: Obsidian shows them top-right, where the sidebar sits, and has no API
  to move them (a CSS override would move every plugin's notices). So the
  routine ones (run started, a step's time, paused, resumed) follow a **Step
  notices** setting: by default they appear only while the sidebar isn't on
  screen, since it shows the same; _Always_ and _Never_ are the other choices.
  The finish notice and warnings always appear: the finish notice is the way to
  the result, and without warnings a check-off that wasn't timed would go
  unnoticed. Instead of the step notice, a step's row flashes briefly in the
  sidebar when its time is recorded.
- The note holding the run comes first and is marked; other notes are sorted by
  name.
- Clicking a step's text jumps to its line; links inside it open their target.
- Only the features the author used from the Checklist plugin are built; the
  rest are in `BACKLOG.md`.

## Platform scope

Desktop-only for now (`isDesktopOnly` can stay conservative) — weekly
review/planning is assumed to happen at a desk, not on mobile.

## Design philosophy

"Obsidian-first": plain-text, tag-driven, and additive to existing workflows and
plugins rather than a walled-off silo. When in doubt, prefer the convention an
existing well-known Obsidian plugin already uses (e.g. tags for identifying
checklists) over inventing a new mechanism.
