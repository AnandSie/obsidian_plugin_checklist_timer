# Checklist with Timer

An Obsidian plugin for recurring checklists (e.g. a weekly plan): it shows them
in one sidebar, resets them when finished, and can time each step so the
bottleneck steps show up. Checklists come first, timing is the optional extra:
not a Pomodoro timer, not billable-hours tracking. The plugin id is
`checklist-timer` and never changes. Desktop-only. Open source, published as a
community plugin. Test in the dev vault `~/ObsidianDev`: `npm run vault` builds
and installs the current checkout, worktrees included.

## Where to look

- `GLOSSARY.md`: the domain terms (checklist, step, run, run note). Use them in
  code, docs and PRs.
- `docs/design.md`: behaviour and the reasons behind it (interaction model, run
  note format and properties, bar chart). Read before changing what the plugin
  does or writes.
- `docs/history.md`: known issues and bugs that were fixed. Read before touching
  check-off detection (`processBlock`) or any note write.
- `docs/release.md`: the version-bump and release sequence. Read before bumping
  a version or tagging.
- `docs/obsidian-plugin-guidelines.md`: Obsidian's plugin policies, manifest
  rules and UI copy style. Read before adding commands, settings UI or network
  access.
- `BACKLOG.md`: unbuilt features and open design questions about existing code.
  Check it when starting work in an area it mentions; nothing else will bring
  those questions up again.
- `README.md`: the user-facing settings list, example output and Dataview
  advice. Update it when a setting or the run note format changes; a test fails
  when the example output drifts.
- `CODING_STANDARDS.md`: review rules and severity. Reviewers: read it first.

## Gotchas

- Every note write goes through `SessionManager.writeNoteContent()`. It edits
  the open editor's buffer when the note is open in a pane. A direct
  `vault.modify()` on an open note gets overwritten by the editor.
- Frontmatter values are filled by line-anchored `^key:.*$` replacement, not an
  exact `key: ` match. Obsidian's Properties panel rewrites empty values.
- The bar chart is Reading-view only. Injecting it into Live Preview
  (CodeMirror) crashed the plugin before.
- Prefer an existing Obsidian plugin's convention (tags, as the Checklist plugin
  uses) over inventing a new mechanism.
- Markdown is wrapped by prettier: run `npm run format:md`, don't wrap by hand.
