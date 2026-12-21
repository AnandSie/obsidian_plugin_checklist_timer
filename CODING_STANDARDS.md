# Coding standards

Review rules: apply every one to the diff. Mechanical rules live in ESLint,
Prettier and the tests (`npm run lint`, `npm test`), not here.

First read `BACKLOG.md`'s "Settled review findings": those were decided, so
leave them be.

## Rules

- **Red first.** A regression test must fail on the code before the fix. Run it
  against the old code (a scratch copy outside the repo) to see it go red. A
  test that passes on both is a finding, even when the fix itself is right.
- **Docs outside the diff.** When behaviour changes, search for every place that
  describes it (`README.md`, `docs/design.md`, code comments) and flag each one
  the diff left stale. The README's example output is tested; its prose is not.
- **`docs/design.md` says behaviour and why.** New text there states behaviour,
  the decision and its reason, and what was rejected. Function and variable
  names belong to the code, where they can't go stale.

## Severity

- **High**: data loss, a crash, or a run timed wrong.
- **Medium**: a bug a user could hit, a mismatch with the decided behaviour, a
  missing test for specified behaviour, or a misleading comment or doc.
- **Low**: style and nits.
