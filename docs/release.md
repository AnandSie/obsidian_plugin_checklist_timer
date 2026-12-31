# Release process

Learnings from publishing v1.0.0 onward. Read before any version bump or
release.

- **Read the last Obsidian review before bumping.**
  `gh run list --workflow obsidian-review.yml -L 1`, then
  `gh run view <id> --log-failed` if it failed. Wait for a run still in
  progress: it takes up to 5 hours after a release. What it lists is still in
  the code, so the next release gets the same result until it is fixed (1.7.1
  shipped with 1.7.0's two warnings this way).
- **Lint with Obsidian's newest rules before bumping.** Obsidian's scanner
  follows the latest `eslint-plugin-obsidianmd`, so lint can pass here on an
  older version and still get new findings there. Run
  `npm install --no-save eslint-plugin-obsidianmd@latest`, then `npm run lint`,
  then `npm ci` to go back. If it reports something new, fix it and update the
  version in `package.json`.
- **A clean lint doesn't guarantee a clean scan.** Lint leaves more test folders
  alone than the scanner does. The scanner skips `*.test.*` and `*.spec.*` files
  and the folders `test`, `tests`, `__tests__`, `mocks`, `__mocks__` and
  `testUtils*`; anything else is judged as plugin code. That is why the
  stand-ins for Obsidian and the browser are in `src/mocks`: in
  `src/test-support`, lint was silent but the scan of 1.7.0 gave two warnings.
- **Run a preview scan on `main` before bumping.** **Review branch** in
  Obsidian's
  [developer dashboard](https://community.obsidian.md/account/plugins/checklist-timer)
  scans any branch, tag or commit without a release. It needs the maintainer's
  login, so it can't run in CI: ask them for the result. After tagging, a fix
  costs another version. A release that fails its review is removed from search
  within 24 hours.
- **Version bump order matters.** `version-bump.mjs` (run via `npm run version`)
  reads the _target_ version from `process.env.npm_package_version`, i.e. from
  `package.json`'s already-updated `version` field — it does not take a version
  as an argument. So the sequence is: `npm version patch --no-git-tag-version`
  (bumps `package.json`/`package-lock.json` without creating a git tag) →
  `npm run version` (propagates that into `manifest.json` and adds a
  `versions.json` entry) → commit.
- **The bump lands through its own PR** ("Bump to X.Y.Z"), like every other
  change to `main`. Tag only after it is merged, on `origin/main`.
- **`gh pr merge` in a worktree prints
  `fatal: 'main' is already used by worktree`.** That is only its local checkout
  step failing; the merge on GitHub went through. Check with
  `gh pr view <n> --json state`.
- **`versions.json` maps plugin version → `minAppVersion`, not version →
  itself.** The template ships a placeholder (`"1.0.0": "1.0.0"`) that's easy to
  leave un-audited. `version-bump.mjs` only _adds_ a new entry for a new version
  — it never corrects an existing one, so if `minAppVersion` changes (e.g. a new
  Vault API bumps the floor), double check old entries by hand.
- **The release tag must exactly match `manifest.json`'s `version` — no leading
  `v`.** `.github/workflows/release.yml` triggers on any pushed tag
  (`tags: '*'`), so the tag string itself is what becomes the release; it
  doesn't cross-check against the manifest.
- **The release workflow builds fresh in CI** (`npm ci && npm run build`), so
  local build state never matters — but it also means CI needs the repo in a
  state that actually builds cleanly.
- **The workflow creates the release as a draft, on purpose.** Nothing is public
  until it's published — a pushed tag alone does not make a version installable.
  Once the draft's assets (`main.js`, `manifest.json`, `styles.css`) are there,
  `gh release edit <version> --draft=false --latest --notes-file <file>`
  publishes it with its release notes in one step. `gh release list -L 2` shows
  which release is now Latest (`gh release view` has no Latest field).
- **Release notes are written for users, not developers.** One `##` headline
  section per feature saying what it does for them, a "New settings" list (name,
  default, what it does), an "Also in this release" list for smaller changes,
  and a **Changed:** line for anything that now behaves differently. Cover every
  PR since the last tag (`git log <last-tag>..origin/main`). The 1.5.0 release
  is the model.
- **`manifest.json`'s `author` field is required**, not optional, per the
  manifest schema — the sample template ships it blank. `authorUrl` and
  `fundingUrl` are optional; omit them entirely rather than leaving an empty
  string (we have no funding link, per "no monetization" in `docs/design.md`).
- **The dashboard shows "No release matches your manifest version" while the
  release is a draft.** `main` already has the new version by then. The banner
  says nothing about the plugin's code; publishing the draft clears it.
- **After a release, the "Obsidian review" workflow reads Obsidian's review**
  from the Scorecard tab of the
  [public plugin page](https://community.obsidian.md/plugins/checklist-timer#scorecard).
  It runs when a release is published and every Monday, because Obsidian's rules
  also change between releases. Silent means passed with nothing new; otherwise
  the run fails, so GitHub emails you:
  - **"needs a look"**: the result isn't "Passed", or there is a new finding.
    Fix it. A finding that leaves the result at "Passed" can also be added to
    `obsidian-review/accepted-findings.json` with a reason; one that lowers the
    result keeps failing the check even then. A finding is matched on its text
    and file, not its line.
  - **"couldn't check"**: after 5 hours there was still no readable review of
    the latest release. Look at the page yourself, or run the workflow again. If
    this keeps happening, the page has probably changed: there is no official
    API, so `obsidian-review/read-scorecard.mjs` reads the page itself.
  - Only links to code show which commit was scanned. If a review ever has no
    finding with such a link (now `noticeEl`), the check can't tell it from an
    old one and says "couldn't check".
- **The community-directory automated review returns warnings/recommendations
  even on an accepted submission**, not just hard blockers. First round for
  v1.0.0: a warning to adopt `getSettingDefinitions()` (implemented since — see
  release history) and a recommendation to add a release description (set via
  `gh release edit --notes`, see above).
- **Every new release needs its own version bump**, even a docs-only change —
  GitHub tags and Obsidian plugin versions must be unique per release.
- **`getSettingDefinitions()` was implemented on `ChecklistTimerSettingTab`**
  (src/settings.ts) alongside the existing imperative `display()`, not instead
  of it — `manifest.json`'s `minAppVersion` (1.4.0) is below 1.13.0, so
  `display()` stays as the fallback for older Obsidian while
  `getSettingDefinitions()` takes over on 1.13.0+ ("dual support", per
  `eslint-plugin-obsidianmd`'s own `no-deprecated-display` rule). Every setting
  needs entries in **both** — `src/settings.test.ts` fails when one is missing —
  and, since the declarative control types have no `onChange` hook — any
  trim/default-fallback logic goes in the `setControlValue()` override instead
  of inline.
