# Glossary

**Checklist** — a list of steps in a note, marked by the checklist tag on the
line directly above it.

**Timed checklist** — a checklist whose steps are timed, marked by the timed
tag. Every timed checklist is also a checklist; not every checklist is timed.
_Avoid_: calling a timed checklist just "checklist" where the difference
matters.

**List name** — the text written next to a checklist's tag. An unnamed checklist
that shares its note with others is called by its position: "List 1", "List 2".

**Checklist name** — what a checklist is called: its note's name, followed by
its list name if it has one. _Avoid_: group (the sidebar shows checklists, not
groups of them).

**Step** — one item of a checklist. Each step's recorded time is the time since
the previous step was checked off.

**Run** — one timing of a checklist, from its start step until the last step is
checked off or the run is stopped. _Avoid_: session (that's the run while it is
still in progress), activity.

A run ends in one of three ways: **completed** (the last step was checked off,
or every step is checked), **stopped** (ended before the last step: by hand, by
a reset, or because another checklist was started), or **abandoned** (Obsidian
closed or crashed while the run was going, so it never ended).

**Target time** — the time a checklist's run should take at most, set by hand
for the whole checklist. A run goes on past its target time; it never ends
because of it. _Avoid_: timebox (that would end the run when the time is up),
time limit, estimate.

**Pause** — a stretch within a run, started and ended by hand, during which no
step builds up time. A run can have any number of pauses; a pause is not a way
for a run to end. Checking off the next step while paused ends the pause.

**Run card** — the box at the top of the checklist sidebar during a run, showing
the current step and its running time, or the time left when the checklist has a
target time. _Avoid_: header, focus view.

**Run note** — the note a run produces, holding each step's time and the run's
totals. One run, one run note.

**Reset** — unchecking every step of one checklist, so it can be used again.
Happens by hand or automatically. Recorded times are kept. _Avoid_: clear,
restart.
