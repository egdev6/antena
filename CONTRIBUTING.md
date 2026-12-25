# Contributing

## Scope and manual review

Read the issue and related PRs first. The current project state, known
limits and the real-world test checklist live in [docs/estado.md](docs/estado.md).
Existing PRs and worktrees may already cover the work: coordinate before starting.
New bug/feature forms enter `status:needs-review`; review remains manual.
The maintainer decides scope and applies `status:approved` explicitly.
Coordinate ownership before using `status:in-progress`; labels do not grant
permission for live accounts, hardware, remote delivery or integration.
No workflow automatically approves, assigns or advances issues.

## Development and checks

Preserve Node >=24, the current ESM/vanilla stack and zero runtime dependencies.
Keep relevant tests and documentation with each reviewable change.
Use test-first development when a meaningful deterministic test applies;
for passive documentation/configuration, record structural checks without fake RED.
Declared checks include `pnpm test` (the full suite) and `pnpm baseline` (the
full TAP/JSON/coverage baseline); record what actually ran. Tests are assigned
exactly once in `test/groups.json`. Update that manifest when adding, moving or
removing a `test/*.test.mjs` file; `test/test-groups.test.mjs` checks it.

- `pnpm test:unit`: fast unit and route tests, without a browser.
- `pnpm test:browser`: Chrome/CDP UI and widget tests.
- `pnpm test:platform`: Windows-sensitive paths, ACLs, file modes, processes,
  shutdown, identity, release/workflow scripts and Chrome launching. Some of
  these tests also launch Chrome because platform coverage takes precedence.

Tests remove every temporary directory they create: use `tempDir()` from
`test/helpers/temp-dir.mjs`, and stop the app (and let `app.store.chain` settle)
before its directory is removed. `node scripts/temp-leaks.mjs <test files...>`
runs each file with a fresh `TMPDIR` (two at a time by default) and lists what it
left behind; it exits 1 when anything remains.

`pnpm baseline --group platform` runs the same TAP/JSON/coverage pipeline on a
subset; the other group names work too. The TAP artifact contains Node's native
TAP bytes, truncated only at the unchanged 5 MiB cap. That cap counts only TAP;
the time limits are unchanged. The reporter records progress synchronously in a
private temporary file; baseline reads and removes it after the runner closes.
In the JSON report, `command` remains the equivalent invocation with
`--test-reporter=tap`; `runner.reporter` records the actual reporter argument.

If the suite hits its time or TAP size limit, baseline stops the runner and
waits for it to close. The stderr warning and `runner.inFlight` in the JSON
report list the files and innermost tests observed still in progress. A file
can be listed without a test if, for example, its tests ended but left a handle
open. On POSIX, baseline kills the owned process group on either limit. It
forwards Ctrl-C (`SIGINT`) and `SIGTERM` to that group and waits for the runner
to close before exiting with the same signal. Processes that create separate
groups are not covered. On Windows, baseline uses `taskkill /T /F` for either
limit, but skips it if the root already exited; descendants may then survive.

Baseline CI runs the full suite on Ubuntu and the `platform` group on Windows,
with Node 24 on both. Both jobs retain the existing browser-regression and skip
gates. New security checks do not replace this functional matrix.

To opt in to the dependency-free pre-push hook, run `pnpm hooks:install`; it sets
`core.hooksPath` to `.githooks` and runs `pnpm test:unit` before a push. It is not
installed by `pnpm install`. Git has `--no-verify`; CI still runs independently.

Baseline (Linux and Windows; Windows is required since #83; macOS is informational since #241,
not yet required), Rust (`cargo test` of the desktop app on Windows and macOS), Code safety
(Semgrep and zizmor) and Secrets scan (gitleaks) run on
every pull request and on every push to main.
Every PR still reports the local checks it ran.
Report security issues privately as described in [SECURITY.md](SECURITY.md), never in a public issue.
Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
Use synthetic data for ordinary tests; report unverified live/platform behavior.
Do not paste credentials, private paths or unsanitized configuration into reports.

## Pull requests and operational boundaries

Link the approved issue and select exactly one existing `type:*` label.
Use `Refs #N` for partial delivery and `Closes #N` only for complete accepted scope.
A merged PR alone does not establish hardware or live streaming acceptance.
Record focused checks, CI results, limitations and remaining dependencies.
Push, PR creation, merge, tags and releases require their own explicit permission.
Real Twitch/YouTube/Meld/OBS actions and account or hardware checks need a
separately agreed target, operation and authorization; never infer them from labels.
Code safety analyzes JS/TS and workflows; Gitleaks scans for secret patterns.
Neither passing check is a universal security or prompt-injection guarantee.
No contributor is required to use Pi or any particular coding assistant.

## Release

A maintainer must configure the GitHub Actions environment `PROD-release` with required
reviewers and store `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` as environment secrets there, not in the
repository or workflow. Windows dependencies, fonts, bundled Node and the installer
are prepared without the environment or signing secrets. A fresh Windows job, gated
by that environment, receives the unsigned installer, the notes and the MusicBee plugin
ZIP, plus the macOS updater archive if that build succeeds. The plugin is attached as
is: it is not code-signed and is not part of the updater manifest. It signs using the exact Tauri CLI packages verified
against the lockfile SHA-512 pins, without installing or running repository
dependencies. Keep those pins in sync when updating the CLI. Windows sidecar
verification in CI supports Windows x64 and fails closed on other platforms; local
Windows copies remain offline. The workflow creates a draft for review, not a
published release. A real Windows workflow run is needed to confirm the installer,
signature, updater manifest and environment protection.

macOS Developer ID and notarization use a separate `macos-signing` environment,
not the minisign key. Uncheck `macos` in the Release dispatch to prepare a
Windows-only draft without macOS approval. Rejecting that approval also leaves
Windows able to proceed under `PROD-release`. The draft gets the DMG only after
the manual resume workflow has stapled and verified it. See [Firma y notarización
de macOS](docs/firma-macos.md) for credentials, recovery and the real Mac checklist.

### Capability contract

[`capabilities.json`](capabilities.json) is Antena's catalog for other tools. Keep it
in sync with MCP discovery, the public HTTP routes and browser sources, and the
Nexo actions. Run `node --test test/capabilities.test.mjs` during release
preparation. It uses the [pinned Kede validator](vendor/kede/README.md) and checks
MCP parity and the tool count in [docs/estado.md](docs/estado.md) without a
separate Kede checkout. The initial catalog uses the earliest verifiable release
for each `since`.

Keep the catalog's `version` equal to `package.json` in every release. For every
release, set `commit` to the `main` SHA that the release is prepared from: the
same SHA after `...` in the release notes' compare link, not the commit that
edits the catalog. A release that adds or changes capabilities must bump the
version and set `since` on each new or changed entry to that release version;
keep `since` on unchanged entries.
When publishing that release (not when creating the draft), send an inter-session
message to the **Criterio** session with the release version, Git tag, and the IDs
and details of the new or changed capabilities. Do not send this notice via Recado.

## Contribution skill

Assistants can follow the local [contribute skill](.agents/skills/contribute/SKILL.md):
open issues are the plan, [docs/estado.md](docs/estado.md) is the current state, and each
issue is delivered as one small tested PR. No contributor is required to use it.
