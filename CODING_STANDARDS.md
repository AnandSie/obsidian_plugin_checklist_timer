# Coding standards

Review rules: apply every one to the diff. Run `npm run lint` and `npm test`
first; what they enforce needs no review.

Get the diff with `git fetch origin main`, then `git diff origin/main...HEAD`. A
local `main` can be behind, and two dots instead of three also show what others
merged since the branch started.

First read `BACKLOG.md`'s "Settled review findings": those were decided, so
leave them be.

## Rules

- **Red first.** A regression test must fail on the code before the fix. Run it
  against the old code (a scratch copy outside the repo) to see it go red. A
  test that passes on both is a finding, even when the fix itself is right.
- **Docs outside the diff.** When behaviour changes, search for every place that
  describes it (`README.md`, `docs/design.md`, code comments) and flag each one
  the diff left stale.
- **Every place it shows.** When a change affects how a step is shown, check
  each place that shows one: the list, the run card, the status bar, the notices
  and the run note. Each one follows, or `docs/design.md` names it as an
  exception.
- **`docs/design.md` says behaviour and why.** New text there states behaviour,
  the decision and its reason, and what was rejected. Function and variable
  names belong to the code, where they can't go stale.

## Severity

- **High**: data loss, a crash, or a run timed wrong.
- **Medium**: a bug a user could hit, a mismatch with the decided behaviour, a
  missing test for specified behaviour, or a misleading comment or doc.
- **Low**: style and nits.
