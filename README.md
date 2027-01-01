# Checklist with Timer

Keep the checklists you use again and again, like a weekly review or a deploy
checklist, together in one sidebar. Tick steps off there or in the note, and a
finished checklist resets itself for next time.

Want to know where the time goes? Add a timer to a checklist, and see how long
each step takes and which ones slow you down.

## Mark a checklist

A checklist is a list with a tag on the line directly above it. Use `#checklist`
for a plain checklist:

```
#checklist
- [ ] Passport
- [ ] Charger
- [ ] Keys
```

Use `#Timed` for a checklist with a timer:

```
#Timed
- [ ] Start week plan
- [ ] Review calendar
- [ ] Draft priorities
- [ ] Send updates
```

A `#Timed` list doesn't need `#checklist` as well. Both tags can be changed in
settings, and upper or lower case doesn't matter: `#timed` works too.

## Checklist sidebar

Click the ribbon icon, or run "Open checklists", to show every checklist in your
vault in the right sidebar, sorted by note. Step text is drawn by Obsidian
itself, so links work and Dataview inline queries (`` `= this.file.name` ``)
show their result.

- Tick a step in the sidebar and it's checked off in the note, exactly as if
  you'd ticked it in the note itself.
- Click a step's text to jump to its line in the note.
- A checklist goes by its note's name. Write a name next to the tag to add it:
  `#Timed Morning routine` in the note "Week Plan" shows as "Week Plan - Morning
  routine". Unnamed checklists that share a note are numbered: "Week Plan - List
  2". Notices and run notes use the same name.
- Click a checklist's title to collapse it, and again to open it. Collapsed
  checklists stay collapsed when you restart Obsidian. Renaming a checklist
  opens it again, and so does adding a second checklist next to an unnamed one;
  renaming or moving its note doesn't.

A finished checklist, timed or not, is reset automatically: every step is
unchecked, ready for next time. Turn off **Reset checklist when finished** to
keep the check marks; a finished checklist then disappears from the sidebar,
unless you turn on **Show completed checklists**.

Reset a checklist you didn't finish with the reset button next to its title,
shown once a step is checked. **Undo** in the notice puts the check marks back.

## Time a checklist

Checking off the first item of a `#Timed` list starts the clock. Each time you
check off the next item, the time since the previous check-off is recorded
against it, and timing continues automatically through the rest of the list. Use
it to see which steps in a recurring process are actually eating the time; it's
not a Pomodoro timer, and it's not an invoicing/billable-hours tool.

Want a different item to be the starting point instead of the first one? Tag it
with `#Start` (also configurable) anywhere in the list — items before it are
simply not timed:

```
#Timed
- [ ] Gather notes (not timed)
- [ ] #Start Kickoff
- [ ] Next step
```

While a run is going, its checklist comes first in the sidebar. Each step
already checked off shows its time, and the current step shows a running time.
The card at the top shows the current step: check it off there to move on to the
next, or pause, resume or stop the timer.

A run ends when the last item is checked off, or you stop it manually from the
checklist sidebar or with the "Stop active timer" command, or reset its
checklist. The timing note is written incrementally as you go, so even an
abandoned checklist keeps whatever was already timed. A summary sorted by
duration (slowest first), with the total, sits above the step list so the
bottleneck is easy to spot. It is kept up to date after every step (see "Update
summary after each step" under Settings), so an abandoned checklist has it too.

Stopping the timer leaves the check marks alone. To stop a run and reset its
checklist in one go, use the reset button or run the "Reset active checklist"
command: the timer stops first and its times are kept.

If you need to step away mid-run, pause the timer: click the timer in the status
bar (`⏱ Step: 00:04:12 – ⏸`), or run the "Pause active timer" command. Time
spent paused isn't counted against the current step. Click again
(`⏸ Step: 00:04:12 – ▶`), run "Resume active timer", or just check off the next
step to carry on. All these commands can be bound to a hotkey in Obsidian's
Hotkeys settings, or to a button with the Commander plugin.

Change a checklist between runs, not during one. If you do change it while it's
being timed, the timer keeps going and warns you, but it can't follow the
changes.

Only one checklist can be timed at a time. If you start a second one while
another is running, by default the first is stopped automatically (saving what
it had timed) and the second starts — this is configurable.

## Set a target time

Want to finish a checklist within a certain time? Put a target next to its tag:

```
#Timed #target/15m Daily startup
- [ ] Check calendar
- [ ] Clear inbox
- [ ] Pick the top three
```

Write the time with its unit: `15m`, `1h` or `1h30m`. It covers the whole run,
from checking off the first item until the last one, without pauses. A notice
tells you when you pass it. The run goes on, so you still see where the time
went.

During the run, the card at the top of the sidebar counts down. The bar is the
time you have left. It changes colour when you fall behind, which is when you
should already have finished the current step if every step took equally long,
and again once you're over.

When you finish, the notice and the run note say whether you met the target.
Finishing in exactly the target time counts. Stopping early before the target
gives no result; stopping after it is a miss. To see how often you make it, see
"Analyse with Dataview".

A target the plugin can't use, such as `#target/15`, is shown under the
checklist's title in the sidebar, and in a notice when you start the run. The
run is then timed without a target. If you change the target during a run, the
change counts from the next one.

## Example output

With the bar chart on (the default), the plugin also writes a tip under the
title pointing at Reading view; it's left out here.

```
# Week Plan timing

## Slowest first

- 00:08:41 - Draft priorities
- 00:02:14 - Review calendar
- 00:01:03 - Send updates

**Total:** 00:11:58

## In order

- 00:02:14 - Review calendar
- 00:08:41 - Draft priorities
- 00:01:03 - Send updates
```

## Analyse with Dataview

Each run note has frontmatter properties that Dataview can query directly, with
no DataviewJS needed:

| Property                           | Meaning                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`, `end`                     | When the run started, and when its last step was checked off (UTC)                                                                          |
| `status`                           | `running` while the run is going; then `completed`, or `stopped` (stopped by hand, by a reset, or because another checklist was started)    |
| `source`                           | Link to the checklist note that was timed                                                                                                   |
| `list_name`                        | The name next to the checklist's tag, or "List 2" for an unnamed one that shares its note; empty for an unnamed checklist alone in its note |
| `total`, `longest`                 | Total run time, and the slowest step's time, as `HH:MM:SS`                                                                                  |
| `total_minutes`, `longest_minutes` | The same two durations as plain numbers of minutes, to one decimal place, for maths in queries                                              |
| `longest_item`                     | Text of the slowest step (on a tie, the one checked off first)                                                                              |
| `target`, `target_minutes`         | The target time when the run started, as `HH:MM:SS` and in minutes; empty without one                                                       |
| `target_met`                       | `true` if the run was completed within its target, `false` once it went past it; empty without a target, or when there is no result         |

A note still at `status: running` from an earlier day is an abandoned run:
Obsidian was closed or crashed while it was going. Those runs never finish, so
`end` stays empty. With "Update summary after each step" on (the default), their
`total`, `longest` and `*_minutes` hold the steps checked off so far, which is
partial. With it off they stay empty. So when summing or averaging runs, filter
on `status`, e.g. `WHERE status = "completed"`.

Runs of one checklist over time:

```dataview
TABLE start, total_minutes, longest_item, status
FROM "<folder>"
WHERE source = [[Week Plan]]
SORT start DESC
```

Runs of one checklist in a note that holds several:

```dataview
TABLE start, total_minutes, longest_item, status
FROM "<folder>"
WHERE source = [[Week Plan]] AND list_name = "Morning routine"
SORT start DESC
```

Which step is most often the slowest (completed runs only):

```dataview
TABLE length(rows) AS times
FROM "<folder>"
WHERE source = [[Week Plan]] AND status = "completed"
GROUP BY longest_item
SORT length(rows) DESC
```

How often each checklist met its target:

```dataview
TABLE length(filter(rows, (r) => r.target_met)) AS met, length(rows) AS runs
FROM "<folder>"
WHERE target_met != null
GROUP BY [source, list_name] AS checklist
```

Replace `<folder>` with your output folder, or drop the `FROM` line to search
the whole vault. `source` is a link, so `source.file.name` gives just the
checklist's file name, which is handy for grouping runs of several checklists.

## Settings

- **Checklist tag** — marks a list as a checklist for the sidebar (default
  `#checklist`, matched case-insensitively).
- **Step notices** — when the notices for a run starting, each step's time, a
  target time passing, pause and resume appear: when the sidebar is hidden
  (default; it shows the same), always, or never. The finish notice and warnings
  always appear.
- **Show completed checklists** — keep fully checked checklists in the sidebar
  (default off).
- **Timed checklist tag** — marks a checklist as timed (default `#Timed`,
  matched case-insensitively).
- **Start item tag** — marks the start item within a timed checklist (default
  `#Start`, matched case-insensitively).
- **Target time tag** — with a time after it, sets how long a run of a timed
  checklist should take at most (default `#target`, as in `#target/15m`, matched
  case-insensitively; the `#` may be left out here).
- **Auto-switch between checklists** — automatically stop-and-switch when a
  second timed checklist is started while one is running, instead of blocking it
  (default on).
- **Reset checklist when finished** — uncheck every step once they're all
  checked, or once a timed run reaches its last step (default on).
- **Update summary after each step** — keep the note's totals and slowest-first
  list up to date after every step, so an abandoned run still has them (default
  on). Turn it off to fill them in only when the run ends.
- **Output folder** — where timing notes are saved (default: vault root).
- **Filename template** — supports `{{date}}`, `{{title}}` (the checklist's full
  name, "Week Plan - Morning routine") and `{{list}}` (only the name next to its
  tag, or the note's name if it has none). Characters a filename can't hold
  become `-`, and long list names are shortened. With `{{list}}` but no
  `{{title}}`, lists with the same name in different notes get the same
  filename. If the name is taken, for example by an earlier run the same day,
  the new note gets a number: `… timing 2`.
- **Overwrite existing file** — replace whatever note has the name, even one you
  wrote yourself, instead of numbering the new one (default off).

## Scope

Desktop only. Nested/indented checklist items aren't rolled up into their
parent's time yet. There's no session persistence — if Obsidian closes or
crashes mid-session, the in-progress timer is lost, but anything already timed
and written to the note is safe.

## Possible future features

Not planned yet. Open or upvote an issue if you'd use one of these:

- **Checklist kinds via a sub-tag**: `#timed/week` or `#timed/day` on the line
  above a checklist, recorded on each run so you can group runs of different
  checklists in Dataview, or of a checklist you copy into a new note each time.
  To tell apart checklists within one note, name them (see `list_name`).

## Installation

Available from Obsidian's Community Plugins:

1. Settings → Community plugins → Browse.
2. Search for "Checklist with Timer".
3. Install, then enable it.

To manually install a specific release instead (e.g. to try a version before
it's landed in Community Plugins):

1. Download `main.js`, `manifest.json` and `styles.css` from the desired release
   at https://github.com/AnandSie/obsidian_plugin_checklist_timer/releases
2. Create a folder named `checklist-timer` inside
   `<YourVault>/.obsidian/plugins/`. The folder is named after the plugin's id,
   which differs from its display name.
3. Copy the files into that folder.
4. Reload Obsidian and enable **Checklist with Timer** under Settings →
   Community plugins.

## Development

```
npm install
npm run dev    # rebuilds on change
npm test       # unit tests
npm run build  # production build
npm run vault  # build and install into ~/ObsidianDev (or $OBSIDIAN_PLUGIN_DIR)
```
