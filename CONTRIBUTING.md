# Contributing to GitQuire

Thanks for helping make GitQuire better! GitQuire is a community project: bug reports, ideas and
pull requests are all welcome.

- **Found a bug or have an idea?** [Open an issue](https://github.com/docdru/GitQuire/issues/new/choose).
  Say what you were doing, what happened and what you expected; for a bug, add the fewest steps
  that show it and your GitQuire version or image tag.
- **Want to change something?** Open a pull request. For anything larger than a small fix, open
  an issue first so we can agree on the approach before you spend time on it.
- **Security problem?** Please don't open a public issue; see [SECURITY.md](./.github/SECURITY.md).
- **New to the code?** Read [Architecture in 10 minutes](./docs/content/gitquire/architecture.mdx)
  first: it shows how the processes fit together and where to start for common changes.

## How GitQuire relates to OpenKnowledge

GitQuire started as a fork of [OpenKnowledge](https://github.com/inkeep/open-knowledge) by
Inkeep, Inc. to get a head start, and is now developed independently: OpenKnowledge changes are not
merged, and any file in this repository may be changed or removed when that is right for GitQuire.
The license (GPL-3.0-or-later) and the acknowledgement stay. If you find a bug that also exists in
OpenKnowledge, consider reporting it there as well.

### Security fixes from OpenKnowledge

Much of GitQuire's code came from OpenKnowledge, so some of their security fixes apply here too.
Once a month, a maintainer runs the check:

1. `git remote add openknowledge https://github.com/inkeep/open-knowledge` (once), then
   `git fetch openknowledge` and `git log <last-checked>..openknowledge/main`.
2. Read OpenKnowledge's [security advisories](https://github.com/inkeep/open-knowledge/security/advisories)
   published since the last check.
3. Look for security fixes (input validation, authentication, path handling, dependency upgrades
   with advisories) in code GitQuire still has, and port the relevant ones in a pull request that
   links the original commit.
4. Run `pnpm audit --prod` and fix or list what it reports.
5. Add a comment to the `security-sync` issue ([#84](https://github.com/docdru/GitQuire/issues/84)) with the date, the last commit looked
   at and what was ported, so the next check knows where to start.

## Where GitQuire runs

GitQuire runs only in its Docker image: one Linux container (amd64 or arm64) with the wiki in
the `/data` volume. Server and CLI code, tests and docs for other systems (Windows, macOS, a symlinked or
case-aliased content folder, an install on a person's own computer) are not added or kept. The web
app runs in people's browsers on any system, so browser-side handling (such as `⌘`/`Ctrl`
shortcuts) stays. You can still develop on a Mac or Windows machine; CI runs on Linux.

## Development setup

A fresh clone builds and tests with no environment variables, except `TSRS_BINARY` on Windows on Arm (see Toolchain below):

```bash
corepack enable pnpm  # make the pnpm commands below use the packageManager pin
pnpm install
pnpm run check        # lint, typecheck, and tests
```

Run the editor app against a local server (http://localhost:5173):

```bash
cd packages/app && pnpm run dev
```

See `.env.example` for optional settings (OpenTelemetry, a custom dev port).

### Toolchain

The repo pins **Node.js 24.21.0** in `.node-version` and in `package.json`'s `devEngines.runtime`, and the `packageManager` field selects the exact **pnpm 12** version. `pnpm install` downloads that Node.js into the pnpm store the first time, from the per-platform archives `pnpm-lock.yaml` pins by checksum, so the first install needs network access. After that, every command started through `pnpm run`, `pnpm exec` or a package script runs on it, whichever `node` is on your `PATH`, and `engineStrict` in `pnpm-workspace.yaml` checks the `engines.node` range against it. Keep the two pins equal, and run `pnpm install` after changing them so the commands, and the Turbo cache key the install writes, pick up the new version. Corepack and npm both need a Node.js to provide pnpm, so install the `.node-version` release first with your Node version manager (for example `fnm install`), then run `corepack enable pnpm` once so the `pnpm` commands below use Corepack's shim, or install pnpm 12 with `npm install -g pnpm@12`. The standalone installer from [pnpm.io/installation](https://pnpm.io/installation) needs no Node.js. A pnpm 10 older than 10.34.5 on your `PATH` cannot switch itself to pnpm 12, so upgrade it or use Corepack. For a script you start with `node` directly, select `.node-version` first with your Node version manager, for example `fnm use`.


TypeScript is pinned twice on purpose. `@typescript/native` is this repo's alias for `typescript@~7.0.2`, the Go compiler that builds and declaration emit run; it owns the `tsc` binary, so `node_modules/.bin/tsc --version` at the root reports 7. The root's own `typescript` stays on `~6.0.3` only to supply tsserver to your editor, because TypeScript 7 ships none — that is an API resolution, not the compiler. The split means 7.x-only lib typings or an unchecked side-effect import can red a gate your editor calls clean. Open your editor at the repo root, not inside a package, or its language server falls back to a machine-global TypeScript. The typecheck gates run `tsrs` instead of `tsc`: a Rust port of the TypeScript compiler, built from the TypeScript 7.1 beta, with native binaries for macOS, Linux and Windows x64. Each package that runs it declares an exact `tsrs` version, and the guard below checks that pin. On Windows on Arm, `tsrs` has no binary and stops with an error that names its `TSRS_BINARY` setting. Point that setting at the native executable of the TypeScript 7.0.2 Go compiler (tsgo), which `tsrs` then runs with the same arguments. From the repo root, in a Bash-compatible shell:

```bash
export TSRS_BINARY="$(node -p "const p=require('path'),r=require('module').createRequire(require.resolve('@typescript/native/package.json'));p.join(p.dirname(r.resolve('@typescript/typescript-'+process.platform+'-'+process.arch+'/package.json')),'lib',process.platform==='win32'?'tsc.exe':'tsc')")"
```

`turbo.json` passes `TSRS_BINARY` to every task that runs `tsrs` and includes it in those tasks' cache keys, so `pnpm run typecheck` and `pnpm run check` pick it up and never reuse a result from the other compiler. Local checks on that platform then run on TypeScript 7.0.2 instead of 7.1. CI runs the typecheck gate on Linux, with `tsrs`. Any package that runs `tsc` in a script declares `"typescript": "~7.0.2"` of its own; `node scripts/check-typescript-resolution.mjs`, which `pnpm run check:drift:guards` runs, enforces the *resolved* 7.0 line rather than the declared range; the range is a tilde for that reason, because a caret installs clean today and reds once 7.1 ships. Its errors say why.

The base `tsconfig.json` carries three settings that red a first build. `erasableSyntaxOnly: true` makes constructor parameter properties (`constructor(private foo: string)`) an error; write the assignment out. `verbatimModuleSyntax: true` makes a plain `import { SomeType }` an error; write `import type`. `types: []` turns off automatic `@types/*` inclusion, so a package that uses Node globals lists `"types": ["node"]` in its own `tsconfig.json` and `@types/node` in its own `package.json`.

Patched dependencies (listed under `patchedDependencies` in `pnpm-workspace.yaml`, with the diffs in `patches/`) are authored with pnpm: run `pnpm patch <name>@<version>`, edit the printed temp directory, then `pnpm patch-commit <temp-dir>` to write the patch file and register it. A patch that fails to apply fails the install closed — it is never silently skipped.

### Spelling-language combobox

The spelling-language picker uses [shadcn Combobox multiple-selection chips](https://ui.shadcn.com/docs/components/radix/combobox#multiple-selection), backed by Base UI because [Radix Primitives does not provide a Combobox primitive](https://github.com/radix-ui/primitives/issues/3549#issuecomment-2895211522). Other controls, including the surrounding Settings dialog, remain Radix. Keep the popup portal inside that dialog's focus boundary and scope Escape interception to the open spelling combobox, not cmdk Settings search. The combobox inherits reduced-motion styling at the primitive level.

With the installed Base UI version, ArrowLeft from the empty search input moves focus onto a chip and closes the popup. Escape then dismisses Settings because no popup remains open. Keep this distinct from Escape in the expanded input, which closes only the popup first.

The four Floating UI overrides in `pnpm-workspace.yaml` satisfy Base UI's direct and transitive dependency floors, rather than the historical Radix dependency freeze. They are shared with Radix positioning and editor suggestion popups. Changes need regression coverage of Settings, ShareBranchSwitchDialog and CreateProjectDialog, not just the language picker. Keyboard selection/removal, popup-first Escape dismissal, empty search and reduced-motion styling have DOM coverage beside the components.

## Common commands

```bash
pnpm run format       # format (Biome)
pnpm run lint         # lint (Biome)
pnpm run typecheck    # TypeScript
pnpm run test         # tests
pnpm run build        # build all packages
pnpm run check        # lint + typecheck + test
pnpm run check:drift:guards  # unused deps/exports, generated-artifact freshness, toolchain pins (not part of `check`)
```

Run a single package's scripts from its directory, e.g. `cd packages/app && pnpm run test`.

## Code comments

This repo does not use code comments, and `pnpm run lint` enforces that. It inverts the usual open-source norm, so it catches most first-time contributors by surprise — it is deliberate, not an oversight. Put the explanation in a name, a type, a test, your commit message, or the PR body instead.

A short allowlist survives: directives a tool parses (`biome-ignore lint/style/noVar: reason`, `@ts-expect-error the fixture is deliberately malformed`, `@vitest-environment jsdom`, `/// <reference types="vite/client" />`, `SPDX-License-Identifier: GPL-3.0-or-later`), JSDoc carrying `@deprecated` (the audit-tag class is empty in this repo and admits nothing), and comments that BEGIN with a contract marker — `STOP: a cross-file contract a reader must not break`, `WARN: a sibling that silently drifts if this changes`, or `UPSTREAM(electron/electron#19920): a code shape forced on us from outside this repo`.

If lint stops you, the diagnostic names the class of comment, the fix, and links to [`lint-plugins/no-comments/README.md`](./lint-plugins/no-comments/README.md) — the full policy, including how to convert a comment worth keeping into one of the allowed forms. Deleting it is usually the right answer.

## Without access to nodejs.org

`pnpm` downloads the Node.js release pinned in `package.json` (`devEngines.runtime`). Where
nodejs.org is blocked but the npm registry is not (some sandboxes and coding agents), take the same
release from npm and put it first on `PATH`:

```bash
npm pack node-linux-x64@$(cat .node-version) && tar xzf node-linux-x64-*.tgz
export PATH="$PWD/package/bin:$PATH"
```

`pnpm install --frozen-lockfile` still wants to fetch the runtime's checksums. For running tests,
install once with `"onFail": "ignore"` in `package.json` and do not commit that change or the
lockfile it produces.

## Pull requests

- Keep each pull request focused on one change and describe what it does and why.
- CI must be green: the `ci-ok` check of `.github/workflows/checks.yml` (see
  [What CI runs](#what-ci-runs)). Once the test App is configured, pull requests that touch sync
  also run the sync test against it.
- Add or update tests for behavior you change. Changesets are not used in GitQuire.
- New user-facing text goes through Lingui (`t`, `<Trans>`) so it can be translated.
- Use the GitQuire names: `gq`/`gitquire`, `@gitquire/*`, `GITQUIRE_*`, `.gitquire/`, `GQ_*`,
  `Gq*`, `--gq-*`. CI runs `node scripts/check-old-names.mjs`, which fails when a file gains an
  OpenKnowledge-era name (`ok`, `@inkeep/`, `OK_*`, `.ok/`, …) beyond
  `scripts/old-names-baseline.json`. If one is needed on purpose (compatibility, history), run
  `node scripts/check-old-names.mjs --update` and say why in the pull request.

### AI review

`.github/workflows/ai-review.yml` runs the [`docdru/ai-review`](https://github.com/docdru/ai-review)
action on every pull request that is not a draft, comes from a branch in this repository and was
opened by someone with write access. It runs one job per reviewer, Mistral and Claude, and each
posts its own comment with findings from P0 (blocker) to P3 (minor) and updates it on every push. The review is advisory: it is not a required check and is
not part of `ci-ok`. Check each finding before acting on it, and answer in the pull request when
you leave a P0 or P1 as it is.

- Set the repository variable `AI_REVIEW_AUTO` to `off` to stop automatic reviews; unset means
  on. While it is off, the label `ai-review` still starts Claude, and **Actions → AI PR Review →
  Run workflow** starts either reviewer or both.
- What the reviewers look for is in `.github/ai-review.toml`, and so are the Mistral model
  (`model`) and, under `[reviewers.anthropic]`, the Claude model; without that table Claude uses
  the action's default. Both reviewers get the same prompt. The action reads that file from the
  pull request's base branch, so a change to it takes effect after it is merged.
- The workflow pins the action to the commit of its release v1.3.1. Dependabot
  (`.github/dependabot.yml`) opens a monthly pull request when a new release of this or any other
  action is out; it waits seven days after a release, except for `docdru/*` actions. Update the
  version in this line when you merge an upgrade.
- Besides the diff, the changed files and the reference docs, the reviewer gets related files
  (`[related]` in the config): the tests of the changed files, the files that import them and the
  files they import (one step, relative imports only), and the names of neighbouring files. For
  that the action downloads the pull request's head as an archive and reads it in memory; nothing
  is run. A file that defines a contract other code must honour can be sent whenever a given path
  changes, with a `[[related.rules]]` entry.
- The workflow uses plain `pull_request`, never `pull_request_target`, and the action reads the
  pull request through the GitHub API without checking out or running any of it. Pull requests
  from forks and from bots are skipped, so they cannot spend API credit or reach the secret.
- The Mistral job needs the repository secret `MISTRAL_API_KEY`, the Claude job
  `ANTHROPIC_API_KEY`. A job whose secret is not set ends green with a notice and posts nothing, so
  adding or removing a secret switches that reviewer on or off. An invalid key fails the job.
- Pull requests with more than 250 changed files get a "review skipped" comment. Generated files and translation catalogs do not count.

## What CI runs

`.github/workflows/checks.yml` starts with a `plan` job (`scripts/ci-plan.mjs`) that picks the
suites from the event, the base branch, the `full-ci` label and the paths the pull request changes
(`git diff --name-only` of the merge commit against its base). Its decision and the reason are in
the job summary. The `checks` job (lint, translation catalogs, typecheck) always runs; the Docker
build (`.github/workflows/docker.yml`, called from `checks.yml`) runs as one of the suites.

**Everything runs** on a push to `main`, on `workflow_dispatch`, with the `full-ci` label, and when
a pull request changes `pnpm-lock.yaml`, the root `package.json`, `turbo.json`, `tsconfig.json`,
`patches/`, `test-support/`, `.github/` (except `.github/e2e/`), `scripts/`, `lint-plugins/`,
`packages/core/`, or any path the table below does not name.

Otherwise the union of these rows runs:

| Changed | Suites |
| --- | --- |
| `docs/`, `*.md` outside `packages/` | docs |
| `packages/server/` | server 1–4, app unit 1–2, app DOM, app integration 1–6, cli, core and uncached, Docker |
| `packages/app/` | app unit 1–2, app DOM, app integration 1–6, core and uncached, Docker |
| `packages/cli/` | cli, core and uncached, Docker |
| `Dockerfile`, `.dockerignore`, `docker/`, `.github/e2e/` | Docker |

The server row includes the app suites because the app integration tests run against the server
and some app unit and DOM tests import server code. The app row includes uncached because some
uncached tests are app files. The core tests run in the same job as the uncached tests.

The app unit config leaves out the files the app integration config runs, so each file runs once.
The app integration shards are split by duration (`packages/app/tests/duration-shards.ts`, largest
file first into the lightest shard) from `packages/app/tests/integration-durations.json`; a file
missing from that table counts as the median. When a shard gets noticeably slower than the
others, refresh the table from a full run with `node scripts/ci-integration-durations.mjs <run-id>`.

**Stacked pull requests** (base branch other than `main`) run the same selection without Docker,
unless they have the `full-ci` label. When such a pull request is
retargeted to `main`, `.github/workflows/ci-rerun.yml` starts a full run on its branch; adding the
`full-ci` label does the same. A stacked pull request is ready when its reduced set is green; it
is ready to merge into `main` only once the full run after retargeting is green, because a failure
in Docker shows up only then.

`ci-ok` is the one required check: it fails when any needed job failed or was cancelled, and passes
when the plan skipped jobs. `node scripts/ci-timings.mjs <run-id>...` prints how long each job
queued, set up, installed, built and tested.

## Making a release

A release is a merged pull request that changes the version, and then a version tag on `main`. The
tag starts `.github/workflows/release.yml`, which builds, tests and signs the image.

1. On a branch from `main`, run `node scripts/release-version.mjs 1.3.0`. It writes the version to the
   four packages, the docs package and `THIRD_PARTY_NOTICES.md`, and refuses a version that is not
   newer than the current one. It also creates `docs/releases/1.3.0.md` with a comment explaining
   what goes there, unless that file exists.
2. Write the release summary in `docs/releases/1.3.0.md`: upgrade steps first when the upgrade
   needs any, then the highlights. **When the release changes files on the volume, say so in the
   first line**, because an updater that goes back to the old image does not bring the old files
   back. It is Markdown for GitHub, so use full `https://` links. HTML comments are left out of the
   notes, and a file that holds only comments counts as no summary.
3. In the same pull request, add the same summary as a new section at the top of
   `docs/content/gitquire/changelog.mdx`: version, the day you plan to merge, the summary, and a
   link to `releases/tag/v1.3.0`, which works once the release exists. If the release happens on
   another day, correct the date afterwards.
4. Commit as `Release 1.3.0`, open a pull request and merge it when `ci-ok` is green.
5. The run on `main` builds and tests the images as for every commit. Its `release-ready` job then
   says "Version 1.3.0 is ready to release", with a link to GitHub's release form filled in.
6. A maintainer publishes the release with that link, which creates the tag `v1.3.0`. The tag must
   come from a person: one that a workflow creates with its `GITHUB_TOKEN` starts no other workflow.
   The text can stay empty.
7. The tag starts `release.yml`, which
   - fails if the tagged commit is not on `main` or its packages carry another version,
   - builds and tests both images again from the tagged commit, with `docker.yml`,
   - signs the digest of the multi-platform image with [cosign](https://docs.sigstore.dev/), without
     a key: the signature names `release.yml` at exactly this tag,
   - sets the image tags `1.3.0` and `1.3` on the signed digest,
   - puts the summary from `docs/releases/1.3.0.md` and the image line above the text of the GitHub
     release, or above GitHub's list of pull requests when there is no text. It creates the release
     if only the tag was pushed.

The version is only installable when that run is green, some minutes after the release is published.
If it stops halfway, re-run its failed jobs, not all jobs: a new build has another digest, and a
published version never moves. If the tagged commit itself is wrong, release the next number.

To change the summary after the release, edit the GitHub release. A re-run leaves notes that it has
already completed alone.

A pre-release such as `1.3.0-rc.1` can be set as the version, but gets no image tag, no signature and
no release. Test it with the `sha-<commit>` tag that every commit on `main` gets.

Keep the jobs that sign and set tags in `release.yml` itself, and do not add other triggers to it.
Updaters accept only a signature that names this file at a version tag, started by a push.

Choosing the number: raise the middle number for new features and when an upgrade needs a manual
step (a renamed setting, a changed file format), and say so at the top of the release notes when it
does; raise the last number for fixes only. Upgrade notes belong at the top of the release summary.

## License

By contributing, you agree that your work is licensed under the
[GNU General Public License v3.0 or later](./LICENSE) (`GPL-3.0-or-later`), the license GitQuire
inherits from OpenKnowledge. No contributor license agreement is needed.
