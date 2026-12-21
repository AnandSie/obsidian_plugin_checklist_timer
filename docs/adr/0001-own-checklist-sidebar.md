# Checklist Timer has its own checklist sidebar

The Checklist plugin's sidebar draws step text with its own Markdown renderer,
so Dataview inline queries in steps show as raw code, and it can't show step
times next to steps. We decided Checklist Timer shows checklists in its own
right-sidebar view, rendering step text with Obsidian's renderer and timed
checklists' times alongside, so one sidebar does both jobs. This reverses the
earlier rule that the plugin doesn't replace the Checklist plugin.

## Considered options

- **Leave it**: the Dataview problem stays and timing lives in a second place.
- **Fix it upstream only**: done in parallel
  (delashum/obsidian-checklist-plugin#226), but it fixes rendering, not the
  split between two sidebars.
- **A second, separate plugin**: still two sidebars and two sets of tag
  settings.

## Consequences

- Only the features the author uses are built first; the rest of the Checklist
  plugin's features are in `BACKLOG.md`.
- Desktop-only for now, unlike the Checklist plugin; mobile is in `BACKLOG.md`.
