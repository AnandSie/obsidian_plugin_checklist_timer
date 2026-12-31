# Known issues and fixed bugs

Read before touching check-off detection (`processBlock`) or any note write
(`writeNoteContent`): these record failure modes that were hit for real.

## Known issues / possible bugs (unconfirmed)

- **Editing text _above_ a running checklist, or splitting its block, detaches
  the session.** The block is identified by its note and first item's line and
  `isSameBlock` compares `session.blockStartLine` to the freshly-parsed line.
  Inserting/deleting lines above the `#timed` tag shifts that line, so
  subsequent check-offs read as a _different_ block — "not tracked" notices, or
  checking the start item auto-switches and stops the run. A blank/paragraph/
  indented line dropped mid-list splits the one block in two (only the top half
  keeps the tag). Not yet addressed; the deliberate design call on the real fix
  (identity-based item matching + a stable block anchor) is written up in
  `BACKLOG.md`. _Within_-block structural edits are handled — see "Fixed" below.

## Fixed

- **Checklists showed through the run card while scrolling.** `styles.css` built
  its accent tints on `--interactive-accent-rgb`, which Obsidian doesn't define.
  An undefined variable voids the whole declaration, so the card lost its solid
  background along with its tint and border, and the current step's tint and the
  flash on a recorded step never showed at all. Fix: `color-mix()` on
  `--interactive-accent`, and the card's solid background is a declaration of
  its own. Rows also showed in the space above the pinned card, because content
  scrolls through a scroll container's padding; that space is now a transparent
  border, which clips it.
- **Cmd+Z after a finished run started a new run.** Undoing the automatic reset
  in the editor checks every step in one event, which read as check-offs: a run
  started and finished on the spot, and the list was reset again, so the undo
  never stuck. Fix: several steps checked at once that bring back what the last
  reset unchecked are taken as the new baseline, not as check-offs. The cost:
  another plugin checking the whole list in one go after a reset looks the same
  and isn't counted. A reset that only removed one check mark can't be told
  apart from a tick and still counts as one. Only the last reset is remembered,
  so undoing back past two resets resets the checklist again.
- **Renaming a note mid-run lost the run.** What was known about a checklist was
  stored by the note's path, so after a rename the run no longer matched its
  checklist. Fix: it is stored by the note itself.
- **A checklist moving back to an old line replayed its check-offs.** State was
  kept for every line a checklist had ever been on. Fix: the state moves along
  with the checklist.
- **The first tick in a note after a restart was missed.** The first change seen
  in a note became its baseline, tick included. Fix: a note's state is recorded
  when it opens.

- **A tick right after a run reset its checklist was missed.** The reset wrote
  the unchecked list, but `blockStates` still held "all checked" until the
  write's own editor or vault event came back. A tick in between (easy from the
  checklist sidebar) was diffed against "all checked", so the start step read as
  unchanged and no run started. Fix: `uncheckChecklist` records the unchecked
  state in the cache as soon as it has written.
- **Quick ticks in the checklist sidebar overwrote each other.** Each
  `toggleStep` reads the note and writes it back; two overlapping ticks read the
  same content and the second write dropped the first tick. Fix: sidebar ticks
  run one at a time (`actionQueue`). The sidebar also showed a tick only after
  Obsidian re-indexed the note, and redrew a note open in a pane from its saved
  file, which could briefly undo a tick still unsaved in the editor; it now
  shows the tick at once and reads open notes from their editor.

- **Inserting/deleting a checklist item mid-run recorded phantom timings.**
  Check-off detection in `processBlock` (session-manager.ts) was a purely
  positional diff: slot N is "newly checked" iff its checked-boolean went
  `false → true` since the previous parse, compared against `blockStates`. That
  assumes the list is stable. Inserting, deleting, or renaming an item anywhere
  above the first unchecked box shifts every slot below it, and the diff then
  misreads the shift as a check-off — appending a bogus `- HH:MM:SS - <item>`
  line to the output note and resetting the in-progress item's clock
  (`lastEventTime`), so the real current item lost its accrued time. (A
  premature `closeRun` / `resetOnCompletion` from this is _not_ reachable: the
  last slot always holds the still-unchecked last item, so it never flips
  `false → true` by a shift alone — only a genuine check-off of the last item
  finishes a run.) Safe cases that had to stay safe: appending items at the end,
  deleting trailing/unchecked items, deleting the current item.
  - **Fix**: `blockStates` now stores `{ checked, text }[]` instead of
    `boolean[]`. Before running the diff, `processBlock` compares item _text_ at
    each shared slot; if any differs, the list moved under us, so it
    re-baselines the cache (already done) and **skips detection for that event**
    — plus a warning that the timer can't follow changes when a session is
    active on the block. A pure tail add/remove leaves every shared slot aligned
    and falls through to the normal diff untouched. One accepted cost: a genuine
    check-off made in the _same_ editor event as a structural edit is skipped
    (rare — the user re-ticks); a mid-run rename also trips the notice. Covered
    by `SessionManager — checklist edited mid-run` in session-manager.test.ts.

- **A note the plugin writes to could lose data if it's also open in an
  editor.** Originally flagged for the output note: `appendItem`/ `closeRun`
  wrote via `vault.append()`/`vault.modify()` (a direct disk write) on every
  check-off, and if that note was _also_ open in a pane, Obsidian's editor held
  its own in-memory copy that could later save back to disk and silently clobber
  the plugin's direct writes (editor buffer stale relative to the out-of-band
  write). The `resetOnCompletion` feature (see Interaction model above) added a
  second, higher-probability instance of the same bug class on the _source_
  checklist note, which is essentially guaranteed to be open in an editor at
  reset time. Mirrors a related bug that _was_ confirmed and fixed earlier (see
  git log around 2026-08-22): checking off items via the Checklist plugin's
  sidebar/Reading View writes to the checklist note directly too, bypassing any
  open editor — fixed then by also listening to `vault.on('modify')` instead of
  relying solely on `editor-change`.
  - **Fix**: both write paths now go through a single
    `SessionManager.writeNoteContent()` helper (session-manager.ts) that checks
    — via a new `EditorAccess` port (timer-port.ts) implemented in main.ts with
    `workspace.iterateAllLeaves()` — whether the target note is open in any
    pane. If so, it mutates that live `Editor`'s buffer directly
    (`getValue()`/`setValue()`) instead of touching disk; only when no editor is
    open does it fall back to `vault.read()` + `vault.modify()`. Unlike the
    earlier assumption, this _is_ coverable by the `node:test` suite —
    `EditorAccess`/`OpenEditor` are narrow enough to fake (see
    `FakeEditorAccess`/`FakeEditor` in session-manager.test.ts) without a real
    Obsidian `Editor`/`MarkdownView`. Still worth a manual pass in the dev vault
    (open the output note and/or a recurring checklist mid-session, keep
    checking off items) since the real `workspace.iterateAllLeaves()` wiring in
    main.ts itself isn't exercised by that test suite.

- **A second run on the same day lost its times.** The default filename is the
  date plus the note's title, so the second run note's path already existed,
  `vault.create()` threw on every step, and each step only showed a "failed to
  write" notice. Two checklists in one note collided the same way. Separately, a
  step checked while the run note was still being created also tried to create
  it, and lost its line.
  - **Fix**: `createRunNote` numbers the name when it's taken (unless
    `overwriteExistingFile` is on), and a run's step writes go one at a time
    through `pendingWrites`. The second part matters more now: overlapping
    writes could otherwise split one run over two numbered notes. `closeRun`
    waits for them too, so stopping mid-write still closes the note, and only
    ends the run it was called for: a step written late used to end the next
    one.
