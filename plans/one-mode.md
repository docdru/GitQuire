# One mode, one way to describe a host

The owner's plan is the project doc `claude/gitquire-plan-one-mode.md` (written 2026-11-27 from `main` at `679cd3b`). This file holds the plan in short, the requirements, the stage 0 findings, the design as built and the choices made on the owner's behalf. Pull requests go into the feature branch `one-mode`; the owner merges `one-mode` into `main`.

## The plan in short

- **One mode.** The container is always the front door. `GITQUIRE_WIKIS` and the single-wiki server go away.
- **One way to describe a host.** `GITQUIRE_HOSTS` lists every host; each is described by `GITQUIRE_HOST_<KEY>_…`. There is no first host.
- **Wikis are added in the app.** `GITQUIRE_REPO` goes away.
- **No migration of single-wiki volumes.** Such a volume is refused with a clear message; the owner starts fresh. The moving code is deleted.
- **An old setting never fails silently:** GitQuire stops and names the new variable.
- With it, a clean-up of everything that only existed for the second mode or for older names.

### Decided by the owner (2026-11-27)

Several wikis always on, no switch. Host settings do not depend on any mode. `GITQUIRE_BRANCH` dropped: a wiki follows its repository's default branch. Single-wiki volumes are not migrated; `gitquire wikis adopt` and `unadopt` and their code are removed. Scalability work runs in parallel on `main`. The run is unattended. No backward compatibility yet. Only the owner merges into `main`.

### Recommended, not yet confirmed (built as written)

- Running without sign-in is dropped; a **set-up page** takes its place when no host is configured.
- Old variables are **refused at start**, all at once, each with its replacement.
- `GITQUIRE_ALLOW_EXTERNAL` is removed; the image always accepts connections.
- `GITQUIRE_SYNC_MODE` is removed from the environment (Wiki administration does not offer it per wiki, so it goes entirely).
- Old names (`OK_*`, `ok`, `open-knowledge`, `.ok/`): compatibility removed.
- `GITQUIRE_MCP_CONNECTORS` stays a switch.
- The version bump to the next middle number is prepared and left open.

### Settings after the change

```env
GITQUIRE_EXTERNAL_URL=https://wiki.example.org
GITQUIRE_SESSION_SECRET=…
GITQUIRE_HOSTS=github,forgejo
GITQUIRE_HOST_GITHUB_CLIENT_ID=…
GITQUIRE_HOST_GITHUB_CLIENT_SECRET=…
GITQUIRE_HOST_GITHUB_APP_ID=…
GITQUIRE_HOST_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/app.pem
GITQUIRE_HOST_GITHUB_ALLOWED_OWNERS=team
GITQUIRE_HOST_GITHUB_ADMINS=alice
GITQUIRE_HOST_FORGEJO_URL=https://git.example.org
GITQUIRE_HOST_FORGEJO_CLIENT_ID=…
GITQUIRE_HOST_FORGEJO_CLIENT_SECRET=…
GITQUIRE_HOST_FORGEJO_TOKEN=…
GITQUIRE_HOST_FORGEJO_ALLOWED_OWNERS=team
GITQUIRE_HOST_FORGEJO_ADMINS=alice
```

A key that is `github` or `forgejo` is also the kind. Keys, addresses (`/w/<key>/…`, `/mcp/<key>`, `/auth/<key>/callback`), person ids and folders stay as they are, so a several-wikis volume needs no data move. `_ALLOWED_OWNERS` is required for every host. Every secret also as `_FILE`.

### Old to new

| Old | New |
| --- | --- |
| `GITQUIRE_WIKIS` | removed (always on) |
| `GITQUIRE_REPO` | removed; wikis are added in the app |
| `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | `GITQUIRE_HOST_GITHUB_CLIENT_ID`, `_CLIENT_SECRET` |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_PRIVATE_KEY_FILE` | `GITQUIRE_HOST_GITHUB_APP_ID`, `_APP_PRIVATE_KEY`, `_APP_PRIVATE_KEY_FILE` |
| `GITQUIRE_GITHUB_WEB_URL`, `GITQUIRE_GITHUB_API_URL` | `GITQUIRE_HOST_GITHUB_URL`, `_API_URL` |
| `GITQUIRE_HOST=forgejo`, `GITQUIRE_HOST_URL`, `_API_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_TOKEN` | `forgejo` in `GITQUIRE_HOSTS`; `GITQUIRE_HOST_FORGEJO_URL`, `_API_URL`, `_CLIENT_ID`, `_CLIENT_SECRET`, `_TOKEN` |
| `GITQUIRE_HOST_REPO_TOKEN` | removed; a server administrator enters each wiki's token in the app |
| `GITQUIRE_ADMINS`, `GITQUIRE_ALLOWED_OWNERS` | `GITQUIRE_HOST_<KEY>_ADMINS`, `_ALLOWED_OWNERS` |
| `GITQUIRE_COMMIT_EMAIL_FORMAT` | `GITQUIRE_HOST_<KEY>_COMMIT_EMAIL_FORMAT` |
| `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN`, `GITQUIRE_AUTH`, `GITQUIRE_BRANCH`, `GITQUIRE_SYNC_MODE`, `GITQUIRE_DRAFTS_DIR`, `GITQUIRE_ALLOW_EXTERNAL` | removed |

### Other changes of the same kind

C1 start summary per host in the log (never a secret). C2 administrators and allowed owners the host does not know are warned about at start. C3 a value with a trailing comment is refused. C4 a sample env file `deploy/gitquire.env.example`. C5 every environment variable the code reads is documented or removed, checked in CI (`GITQUIRE_TEST_*` exempt). C6 old-name compatibility removed (`OK_*`, `ok`, `open-knowledge`, `.ok/`). C7 leftover names (`open-knowledge-server`, `.okignore`). C8 one session cookie form. C9 DEPLOY.md as one path.

## Requirements

| # | Requirement |
| --- | --- |
| O1 | A several-wikis volume made by today's `main` starts with only the variables renamed: every wiki, token, agent token, per-person file and draft is found again; nothing is moved |
| O2 | A single-wiki volume is never taken over, cloned over or written to: the start stops first and says what to do |
| O3 | No removed variable is silently ignored; no renamed variable keeps a meaning under its old name |
| O4 | No route reaches a wiki without the host's access check. With the single-wiki gate, `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN` and `GITQUIRE_AUTH` gone, nothing may remain that lets a request in on a local rule |
| O5 | An editor process answers only with the internal secret, whoever starts it; it cannot be started as a public server |
| O6 | A host's secrets go only to that host's address after the renaming, `_FILE` forms included (S4) |
| O7 | The set-up page and the start summary show no secret and no wiki name |
| O8 | Nothing test-only in the published image |
| O9 | R1–R18, S1–S9 and P1–P12 of the earlier plans still hold; the review map is updated in the pull request that changes what it describes |

## Blocks

| # | Block | Review | Pull request | State |
| --- | --- | --- | --- | --- |
| B0 | Branch and stage 0 (this file) | | #273 | merged |
| B3 | Remove moving over (done before B1, see Assumptions) | | #275 | merged |
| B1 | Host list and refusals; C1, C2, C3 | yes | #278 | merged |
| B2 | Always the front door; set-up page; one volume | yes | #281 | merged |
| B5 | Tests on the front door only (done before B4, Assumption 14) | | #289 | merged |
| B4 | Remove the single-wiki paths; C8; O4 and O5 by reading every route | yes | #290 | merged |
| B6 | Old names and unused settings; C5, C6, C7 | | #291 | merged |
| B7 | Docs; C4, C9; release notes; version bump left open | | #292 (version bump #293, left open) | merged |
| — | Whole-branch review findings | | this pull request | |
| — | `one-mode` → `main`, whole-branch review | yes | | |

## Stage 0 findings (B0)

Read on `one-mode` at `7b2c35b` (`main` after #270, the load-test harness).

### Readers of the removed variables

| Variable | Read by (non-test) |
| --- | --- |
| `GITQUIRE_WIKIS` | `docker/entrypoint.sh`; `front-door/settings.ts` (`wikisModeFromEnv`, error texts); `front-door/start.ts`; `index.ts` (single wiki refuses `GITQUIRE_HOSTS`); `front-door/move-over.ts`; `cli` `front-door` command; `loadtest/`; `prototypes.yml`, `h5_*.py`, `pp_rows.py` |
| `GITQUIRE_BEHIND_FRONT_DOOR` | `request-person.ts` (chooses the gate), `host/names.ts`, `front-door/wiki-processes.ts` (sets it for editors); with `GITQUIRE_REPO` also `wiki-name.ts`, `mentions.ts`, `chat-notifier.ts` |
| `GITQUIRE_REPO` | operator side: `front-door/settings.ts` (default wiki and default allowed owner), `move-over.ts`, `cli` `wikis` and `gitquire-bootstrap`, `entrypoint.sh`, `docker.yml`, `sync-e2e.sh`. Editor side (set by `wiki-processes.ts` for each editor): `github-auth-config.ts`, `github-app.ts`, `host/forgejo-repo.ts`, `door-token.ts`, `repo-pin.ts`, `routes.ts`, `semantic-search.ts`, `chat/setup.ts`, `wiki-name.ts`, `behind-front-door-gate.ts` |
| `GITQUIRE_HOST`, `GITQUIRE_HOST_URL`, `_API_URL` | operator side: `front-door/settings.ts` (first host), `hosts.ts` (reserved prefixes), `index.ts`, `host/data-folder.ts`, `entrypoint.sh`. Editor side: `host/names.ts`, `github-auth-config.ts`, `door-token.ts`, `host/forgejo-repo.ts`, `routes.ts`; `wiki-processes.ts` sets them per editor from the host record |
| `GITQUIRE_HOST_CLIENT_*`, `_TOKEN`, `_REPO_TOKEN` | `front-door/settings.ts`, `hosts.ts`, `host/forgejo-repo.ts`, `host/forgejo.ts`, `github-auth-config.ts`, `move-over*.ts`, `start.ts`; `drafts/instances.ts` strips them from drafts |
| `GITHUB_APP_*` | `front-door/settings.ts`, `github-auth-config.ts`, `github-app.ts`, `routes.ts`, `entrypoint.sh`, `docker.yml` (the "missing settings" check), `sync-e2e.sh` |
| `GITQUIRE_GITHUB_WEB_URL`, `_API_URL` | `front-door/settings.ts`; editor side `github-auth-config.ts`, `github-app.ts`, `door-token.ts` (set by `wiki-processes.ts`) |
| `GITQUIRE_ADMINS` | `front-door/settings.ts`; editor side `github-auth-config.ts`, `behind-front-door-gate.ts` (set by `wiki-processes.ts` from the host's administrators) |
| `GITQUIRE_ALLOWED_OWNERS` | `front-door/settings.ts`, `move-over.ts` |
| `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN`, `GITQUIRE_AUTH` | `github-auth-config.ts` (single-wiki gate), `routes.ts`; refused by `front-door/settings.ts` |
| `GITQUIRE_BRANCH` | `workspace.ts`, `github-app.ts`, `host/forgejo-repo.ts`, `door-token.ts`, `drafts/instances.ts`, `move-over.ts`, `sync-e2e.sh`. Never passed to editors by the front door (not in its allowlist) |
| `GITQUIRE_SYNC_MODE`, `GITQUIRE_AUTO_SYNC_MODE` | `index.ts`, `drafts/setup.ts`, `repo-bootstrap.ts`; `wiki-processes.ts` passes both from the operator's environment to every editor |
| `GITQUIRE_DRAFTS_DIR` | `drafts/store.ts`, `move-over.ts`, `deploy/compose.yaml` (the `/drafts` volume) |
| `GITQUIRE_ALLOW_EXTERNAL` | `Dockerfile` (`ENV`), `cli` `start`, `core` `config/env-layer.ts`, server `ingress-policy.ts`, `boot.ts`, `http-app.ts`, `mcp-mount.ts`, `collaboration-host.ts`; `wiki-processes.ts` sets it for editors (which bind to `127.0.0.1` and a socket) |
| `GITQUIRE_COMMIT_EMAIL_FORMAT` | `front-door/settings.ts`, `hosts.ts`, `host/names.ts`; `wiki-processes.ts` sets it per editor |

Two sides have to be told apart: the **operator's** environment, read by the front door, and the **editor's** environment, which `front-door/wiki-processes.ts` builds from an allowlist and the wiki's host record. Most "removed" names are read only on the editor side, where the front door sets them; the operator never reaches them except through the allowlist (`PASSED_SETTINGS`), which today passes `GITQUIRE_ADMINS`, `GITQUIRE_SYNC_MODE`, `GITQUIRE_AUTO_SYNC_MODE`, `GITQUIRE_COMMIT_EMAIL_FORMAT`, `GITQUIRE_HOST*` and `GITQUIRE_GITHUB_*_URL` from the operator (for the first host), the last ones overwritten by the host record.

### What the single-wiki start does that the front door does not

- `gitquire init` on an empty `/data` (a local folder with no host) and `GITQUIRE_AUTH=off`: replaced by the set-up page.
- A wiki on a branch other than the default (`GITQUIRE_BRANCH`): dropped by decision.
- People let in without write access (`GITQUIRE_ALLOWED_USERS`) and one shared agent token (`GITQUIRE_MCP_TOKEN`): dropped (O4).
- Sync mode `follow` or `off` for the whole server (`GITQUIRE_SYNC_MODE`): dropped; every wiki syncs both ways (`full`), as behind the front door by default today.
- The second volume `/drafts` (`GITQUIRE_DRAFTS_DIR`): the front door keeps drafts on `/data` already (`/data/wikis/.gitquire-drafts/`).
- Everything else an editor does (AGENTS.md, the data folder, sync, drafts, AI chat, mentions) runs in the editor process the front door starts, so nothing is lost.

### What starts a single-wiki server today

- `docker.yml`: the smoke test (`gq`, no sign-in), the Playwright suite `.github/e2e/gitquire.e2e.mjs` (`gq-e2e`, no sign-in), the sign-in check (`gq-auth`, `GITHUB_APP_*`), the "missing settings" check (`GITHUB_APP_ID=1` alone).
- `prototypes.yml`: the stage 0 rows (`gitquire init` in a volume), the single-wiki H5 rows (`gq-h5` on Forgejo with `GITQUIRE_HOST=forgejo`), `h5_adopt.py` (adopt and unadopt).
- `sync-nightly.yml` through `.github/scripts/sync-e2e.sh` (single wiki on the test GitHub App, `GITQUIRE_BRANCH`).
- Unit suites starting the single-wiki gate: `access-gate.test.ts`, `agent-gate.test.ts`, `oauth-server.test.ts`, `routes.test.ts` and others under `packages/server/src/gitquire/`; core and server suites around `GITQUIRE_ALLOW_EXTERNAL`.
- The load-test harness already starts the front door (`GITQUIRE_WIKIS=on`, first-host variables); only its names change.

### What the app shows without a wiki prefix

`lib/gitquire/wiki-prefix.ts` gives no prefix outside `/w/<key>/<owner>/<repo>/`; then `GitQuireWikiMenu` is not shown (plain `WebProjectName`), no `/api/front-door/…` call is made, storage keys have no namespace. Behind the front door a page always has the prefix, so these branches become dead once the single wiki is gone. They are browser code and harmless; removing them is listed for B4 if it stays small, otherwise left.

### Nothing breaks the design

No. Two points shape how it is built:

- `gitquire wikis adopt` reads `GITQUIRE_REPO` and the first-host variables. Removing those in B1 would leave `adopt` half working until B3 deletes it, so **B3 is done before B1** (Assumption 1).
- The editor-side names are an internal interface of the front door. They are not the operator's settings (Assumption 2).

## Assumptions (change freely)

1. **Order:** B3 (remove moving over) comes before B1, because B1 removes the variables `adopt` reads; doing B3 first avoids adapting code that is deleted next. Otherwise the blocks keep the plan's order.
2. **Editor-side environment:** the variables the front door sets for its editor processes (`GITQUIRE_REPO`, `GITQUIRE_HOST`, `GITQUIRE_HOST_URL`, `GITQUIRE_ADMINS`, …) are the front door's internal interface, not settings. The operator's values for these names never reach an editor: the front door refuses them at start (B1), and the allowlist no longer passes any host, sync or administrator setting from the operator. Where B4 removes single-wiki code, names that only served it go; names still needed stay internal.
3. **CI:** pull requests into `one-mode` count as stacked and leave out the Docker job; each one gets the `full-ci` label so the image is built and smoke-tested on every block.
4. **Sync mode:** with `GITQUIRE_SYNC_MODE` gone, every wiki syncs both ways (`full`).
5. **Plain http to a host** is accepted only for `127.0.0.1`, `localhost` and `[::1]`; everything else must be https. Before, the first GitHub host's addresses were not checked at all; the in-process test fake runs on loopback http.
6. **Start check of every host (B1):** all hosts are checked in parallel. A host that refuses GitQuire's settings (a wrong token, not admin) stops the start, as the first host did before; a host that cannot be reached is warned about and the start goes on (before, the first host was retried until it answered, which with several hosts would hold up the other).
7. **Old settings count when present, even empty**, so a half-renamed env file is noticed.
8. **`GITQUIRE_WIKIS`, `GITQUIRE_ALLOW_EXTERNAL` and `GITQUIRE_DRAFTS_DIR` are refused from B2 on**, together with the entrypoint, Dockerfile and compose changes that stop setting them; refusing them in B1 would stop the image that still sets them.
9. **`primary`** stays as "the first host listed" from B1 to B4, only for the session cookie's one-account form (C8 removes it in B4). It no longer decides owner pins, the editor's environment or the start check.
10. **Owner pins of a table from `main`:** `owners` belonged to `main`'s first host; the host is found from the record whose owner id and name the pin names (the first wiki under that owner, which made the pin). The file keeps its layout.
11. **Unknown names (C2)** are asked after the start, never delaying it: GitHub `GET /users/<name>` without a token (users and organisations; at most 60 calls an hour per address, plenty for a start), Forgejo `GET /users/<name>`, then `/orgs/<name>`, with the bot token. Only a clear 404 warns.
12. **Bridges until B5 (B2):** with the entrypoint always the front door, the CI jobs that test the single-wiki server (the Docker job's browser suite and layout screenshots, the stage 0 rows and the single-wiki `forgejo-h5` rows) start it with an explicit `--entrypoint` running `gitquire start` (after `init` or `gitquire-bootstrap`, as the old entrypoint did). B5 moves them to the front door; B4 removes `gitquire start` as a public server. The nightly sync test (`sync-e2e.sh`) is left for B5 as it is; it needs the test GitHub App, which has never been set up.
13. **Set-up page (B2):** shown when anything required is missing (`GITQUIRE_EXTERNAL_URL`, `GITQUIRE_SESSION_SECRET`, `GITQUIRE_HOSTS`, a host's own settings). A value that is present but wrong (an address with a path, a short secret, a bad host key, http to another machine) and any old setting still stop the start, because the page could not say which value is wrong without showing it. Every address answers 503 with the page; it is not a wiki and not ready.
14. **Order B5 before B4:** B2 left CI bridges (the Docker job's browser suite and layout screenshots, the stage 0 P rows, the single-wiki `forgejo-h5` rows) that start the single-wiki server through an explicit `--entrypoint`, and B4 removes what they use. B5 moves them first; the remaining order is B4, B6, B7.
15. **Nightly sync test removed (B5):** `sync-nightly.yml` and `.github/scripts/sync-e2e.sh` tested a single wiki on a throwaway branch (`GITQUIRE_BRANCH`, dropped by decision) through a test GitHub App that was never set up, and adding a wiki now needs a person's sign-in on GitHub. The same rows (pull, push, both sides, restart) run in CI on the GitHub fake and on the real Forgejo; a real GitHub stays the owner's hand test. The section in CONTRIBUTING.md goes with it.
16. **Stage 0 P rows removed (B5):** the `gitquire-rows` job (two single-wiki servers behind the prototype `front-proxy.mjs`, P1–P4) is covered by the front door's own rows (`h5_two_wikis.py`), the browser suite under `/w/…` and the load test (stop, kill, memory); `front-proxy.mjs`, `p_rows.mjs` and `forgejo_setup.py` are deleted. The F rows (`forgejo-rows`, Forgejo only) stay.
17. **R17 on the front door (B5):** the single-wiki start check "the bot must be an administrator of the repository" is, behind the front door, the Add a wiki refusal: the repository is offered as blocked (`bot-not-admin`) and Make this a wiki answers 409 until the bot is an administrator. The `forgejo-h5` row checks that instead of a start that stops.
18. **"Today's main image" (B5):** the O1 and O2 rows pull `ghcr.io/docdru/gitquire:latest` and print its digest. Once `one-mode` is merged into `main`, `latest` is this branch's own image and the rows test nothing new; they are removed then (listed under "Later"). Removed after `one-mode` was merged (#299), before the 1.1.0 release: `latest` is now this image, so the rows would test it against itself. The O2 row with a volume the job makes itself stays in the Docker job.
19. **Push row (B5):** `gitquire push` inside the container needed the single-wiki server; the H5 push row commits in the wiki's folder and asks the wiki's sync through `POST /w/…/api/sync/trigger` as alice.
20. **Agent token after access removal (B5):** an agent token belongs to a person on a host, not to a wiki, so removing bob from one repository no longer revokes it (as the single wiki did); the row checks that his agent then reaches no wiki (`list_wikis` empty) and that `/w/…` answers 404.
21. **The editor's gate comes with the front door's secret (B4, O5):** `GITQUIRE_BEHIND_FRONT_DOOR` is gone. An editor process installs the front-door gate when it was handed its internal secret (since #300 over a pipe, `GITQUIRE_INTERNAL_SECRET_FD`; the process pool always hands it), and `gitquire start` refuses to run without that secret (exit 78), so an editor can no longer be started as a public server. Only an in-process caller of `bootServer` without the secret (the inherited server and app integration suites) gets no gate; making every one of those hundreds of test requests carry the internal headers was out of proportion, and nothing in the image boots a server that way. The front door's stop budget and final push apply to editors it started; the in-process suites keep the old stop timing.
22. **Single-wiki sign-in removed (B4, O4):** the single wiki's GitHub sign-in gate (`createAccessGate`), its settings reader (`resolveGitHubAuthConfig`: `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN`, `GITQUIRE_AUTH`), its agent-token store and access sweep in the editor, its per-wiki people store and mailer (`people/single-wiki.ts`, `createMentionMailer`), the editor's own GitHub App and Forgejo token readers (`resolveGitHubAppConfig`, `resolveForgejoRepoConfig`), the data-folder host record (`host/data-folder.ts`) and the unkeyed OAuth and agent-page addresses are deleted. An editor gets its host token only from the front door. `repo-ref.ts` keeps the three small helpers the rest still uses.
23. **Kept, not part of the single-wiki paths:** the per-wiki `mentions.json` keeps its old email fields and their reader, because the per-person move of #267 still reads them on the test server's volume ("Later"); the drafts' own agent-mode store stays (the front door sends the choice with each call, so it is only a default); `primary` (the first host listed) stays as the default host of the sign-in page and the Add a wiki round, not for the cookie.
24. **One session cookie form (C8):** the front door always writes the per-host form (`v: 2`); a cookie in the old one-account form is not read, so a person signed in only with the first host signs in once more after the upgrade.
25. **Old names (B6, C6, C7):** `OK_*` variables, the `ok` and `open-knowledge` commands and the `.ok/` to `.gitquire/` move are gone; a repository that still has `.ok/` folders is renamed in Git by hand before it is added. The process title, User-Agent and telemetry service names are `gitquire-server`, `gitquire-cli` and `gitquire-app`. The ignore file keeps its name `.okignore`: it lives in people's repositories, and renaming it is a change of the wiki format, not of a leftover name; only its template text no longer says OpenKnowledge. The `.git/ok` shadow folder and the app's `open-knowledge:` browser event names stay (internal, never shown). `GitHubAuthConfigError` is `RepoNameError`.
26. **Environment variables (B6, C5):** `scripts/check-env-docs.mjs` runs in CI: every `GITQUIRE_` name in the source (tests left out) is in DEPLOY.md, refused by `old-settings.ts`, or listed in the script as internal with a reason (set by GitQuire for the processes it starts; developer diagnostics; the evaluation script). Removed: `GITQUIRE_HOSTED_AGENT`, `GITQUIRE_DESKTOP_*`, and passing `GITQUIRE_ASK_AI` and `GITQUIRE_EMBEDDINGS_BASE_URL` to editors. `GITQUIRE_IDLE_SHUTDOWN` stays readable but is listed as unused in the image; `GITQUIRE_PORT` and `GITQUIRE_AUTO_SYNC_MODE` are only named by refusals; `GITQUIRE_FILE_WATCHER_BACKEND` is no longer read anywhere.
27. **Two settings found while writing the docs (B6):** `GITQUIRE_AGENTS_FILE` is read by the editor process that writes `AGENTS.md`, but the front door did not pass it on, so `off` was silently ignored; it is passed now. `GITQUIRE_FILE_WATCHER_BACKEND` only produced a warning inside the editor process, which never receives it; it is refused at start with the other old settings.
28. **DEPLOY.md as one path (B7, C9):** start the container, describe the hosts, add a wiki; then the features; then upgrades (refused settings, a several-wikis volume, a single-wiki volume, old names) and the reference. Section names that messages quote ("Quick start", "Upgrading from a single wiki") are kept. The section on how an editor process is reached replaces "Behind GitQuire's front door" (which described `GITQUIRE_BEHIND_FRONT_DOOR`, gone in B4).
29. **`_FILE` (B7):** DEPLOY.md says what is built: a host's secrets (`_CLIENT_SECRET`, `_TOKEN`, `_APP_PRIVATE_KEY`) can be given as files. `GITQUIRE_SESSION_SECRET_FILE` and `GITQUIRE_SMTP_URL_FILE` do not exist; adding them is a feature, not a doc change, and is left for later (noted in the final pull request).
30. **Docs site (B7):** the inherited "Remote control" section (a server exposed without sign-in behind a tunnel, oauth2-proxy, `GITQUIRE_ALLOW_EXTERNAL`) is deleted; its links now go to Connect AI. `reference/cli.mdx` loses its "Remote Control" part; the rest of the CLI and `config.yml` reference describes the editor inside the image and stays. `deploy/gitquire.env.example` (C4) is GitHub only and has no comments, because a trailing comment is refused and the docs explain every line.
31. **Version (B7):** the last release tag is `v1.0.0` (the packages still say `0.1.0`); the next middle number is `1.1.0`. The version-bump pull request goes into `main` after `one-mode` and is left open.

32. **Whole-branch review (separate agent), what was changed:** `_API_URL` accepts plain `http://` also to a container name without a dot (`http://forgejo:3000/api/v1`), because `main` took it and its DEPLOY.md recommended it (O1); `_URL` stays https or loopback. `.gitquire` and `.ok` at the top of a volume mark a single wiki only without `server/wikis.json`; `.git` and the move marks always do (O1, O2). Every `OK_*` variable is refused with its `GITQUIRE_*` name, and `GITQUIRE_IDLE_SHUTDOWN`, `GITQUIRE_PORT` and `GITQUIRE_MCP_AUTOSTART` with theirs (O3). A host key that has wikis on the volume but is not in `GITQUIRE_HOSTS` is named with their count (since #300 the start stops while such wikis are connected). `deploy/gitquire.env.example` leaves the session secret empty, so a copied file shows the set-up page instead of a known secret. The editor's "EXTERNAL ACCESS ENABLED — no server-side authentication" start warning is gone (the editor is always behind the front door). `GITQUIRE_DRAFTS_DIR` is no longer read anywhere. Docs: the editor's loopback port, the first listed host as the default where no host is named, and the reference pages on `gq start`, `config.yml` and MCP.
33. **Whole-branch review, notes fixed afterwards (the owner asked why they were kept):** the editor's secret now comes over a pipe (fd 3, `GITQUIRE_INTERNAL_SECRET_FD=3` in the environment, never the secret), so another process of the container's user cannot read a wiki's secret from `/proc/<pid>/environ`; editors answer `/healthz` and `/readyz` only with the secret; the unused `isAdminRequest`/`sessionUser`/`agentOwner` of the editor's HTTP hooks (with their allow-all fallback) are gone; connected wikis of a host key that `GITQUIRE_HOSTS` lacks stop the start instead of a warning (disconnected ones only warn, so a host can be retired); `GITQUIRE_SESSION_SECRET_FILE`, `GITQUIRE_SMTP_URL_FILE`, `GITQUIRE_EMBEDDINGS_API_KEY_FILE` and `GITQUIRE_CHAT_WEBHOOK_URL_FILE` exist, and every secret given both inline and as a file stops the start; the front door refuses `GITQUIRE_INTERNAL_SECRET_FD` in its own environment; the single-host sign-out page links the keyed agents page (it linked `/auth/agents`, a 404). Tried and taken back: handing `main`'s owner pins with no wiki left to the host whose allowed owners list them. `main` does not record which host they were for, so a later start could give one host's owner ids to another and refuse its real owner; a dropped pin only means the owner is pinned again when its next wiki is added. The pipe separates wikis from each other, not from the container: every process runs as the same user. Left as they are, on purpose: a checkout at sync mode `follow` (Wiki administration offers the mode per wiki); without a gate an editor admits websocket upgrades and the settings check lets every change through, a state only in-process test suites reach, since `gitquire start` refuses to run without the front door; the first listed host names the unsuffixed state cookie and is the host of the single-host pages, which is correct with one host.
34. **Env example comments (cold DEPLOY walk-through, #386, December 2026):** this changes the env-example part of Assumption 30. `deploy/gitquire.env.example` (C4) now has GitHub active and a Forgejo block commented out, with explanatory comments on lines of their own only, because a trailing comment is refused (C3) while Docker's `env_file` and `--env-file` drop whole comment lines. The comment policy (`no-comments.config.jsonc`) covers source, scripts, shell and YAML, so `deploy/compose.yaml` stays comment-free; the env example and the nginx conf are copy-and-edit samples outside it, and their comments are the operator's steps (changed by the cold DEPLOY walk-through, #386). Reason: newcomers copy the file before reading DEPLOY.md, and the walk-through found them stuck on lines the file did not explain. Owner to confirm when merging #386.

## Release notes for 1.1.0

**Manual step: the settings are renamed, and a single-wiki volume is not taken over.**

- GitQuire now always runs as the front door for several wikis; `GITQUIRE_WIKIS` is gone. Every Git host is listed in `GITQUIRE_HOSTS` and described by `GITQUIRE_HOST_<KEY>_…`; wikis are added in the app with **Add a wiki**.
- Old settings stop the start and name their replacement (DEPLOY.md, "Settings that are refused"). Rename them in `gitquire.env` before upgrading: for a server that ran with `GITQUIRE_WIKIS=on`, that is all; every wiki, token, agent token, per-person file and draft is found again.
- A volume of the single-wiki mode is refused and left unchanged. Let the old image push, publish or discard drafts, then start on a new, empty volume and add the wiki in the app (DEPLOY.md, "Upgrading from a single wiki"). Read marks, mail switches, personal settings, saved AI keys, chats and agent tokens of that volume are not carried over.
- Without a configured host, the server shows a set-up page that names what is missing. Running without sign-in, `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN`, `GITQUIRE_AUTH`, `GITQUIRE_ALLOW_EXTERNAL`, `GITQUIRE_BRANCH`, `GITQUIRE_SYNC_MODE`, `GITQUIRE_DRAFTS_DIR` and `GITQUIRE_FILE_WATCHER_BACKEND` are gone; the second volume for drafts in `deploy/compose.yaml` is no longer used.
- The old OpenKnowledge names (`OK_*`, the `ok` and `open-knowledge` commands, `.ok/`) are no longer read.
- `GITQUIRE_AGENTS_FILE=off` now works with several wikis.

