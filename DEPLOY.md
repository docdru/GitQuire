# Deploying GitQuire

GitQuire ships as one Docker image, `ghcr.io/docdru/gitquire`, with all state in a `/data` volume.
The image is published for `linux/amd64` and `linux/arm64` (for example a Raspberry Pi 4 or 5 with a
64-bit OS, an ARM cloud server, or Docker on an Apple silicon Mac); Docker pulls the right one by itself.
The image is the only supported way to run it: there is no install for running GitQuire directly on
macOS, Windows or a Linux host. For what GitQuire does, see the [README](./README.md).

There is one way to run it: the container is a front door that signs people in with one or more Git
hosts (GitHub, Forgejo) and serves any number of wikis, each one a repository on such a host. People
see a wiki only while they can write to its repository.

1. [Quick start](#quick-start)
2. [Describe your Git hosts](#describe-your-git-hosts): [GitHub](#github), [Forgejo](#forgejo)
3. [Add a wiki](#add-a-wiki)

Then, as needed: [repository sync](#repository-sync), [drafts](#drafts),
[mention emails](#mention-emails), [chat notifications](#chat-notifications),
[AI agents](#ai-agents), [AI chat](#ai-chat), [wiki administration](#wiki-administration),
[server status page](#server-status-page). For upgrades see
[Versions and upgrades](#versions-and-upgrades) and
[Settings that are refused](#settings-that-are-refused); every variable is listed in the
[reference](#environment-variable-reference).

## Quick start

```bash
docker run --rm -p 8080:8080 \
  -v gitquire-data:/data \
  ghcr.io/docdru/gitquire:latest
```

Open http://localhost:8080. Until a Git host is configured, every address shows a set-up page that
names the settings still missing and the callback address to register at the host (`/healthz`
answers, `/readyz` says not ready); no wiki is reachable. The set-up page shows no secret and no
wiki name.

Set it up in this order:

1. **Choose the address people will open.** It becomes `GITQUIRE_EXTERNAL_URL`, and the host's
   sign-in application is registered for it. To try GitQuire on your own computer, use
   `http://localhost:8080`. On a server, use its name, for example `https://wiki.example.org`
   (see [Behind nginx](#behind-nginx)). Always open GitQuire at exactly this address: opened at
   another one (`127.0.0.1` instead of `localhost`, `http` instead of `https`), sign-in ends with
   "Sign-in expired" and forms are refused.
2. **Register GitQuire at the Git host** as described under [GitHub](#github) or
   [Forgejo](#forgejo). You come back with a client ID and secret and, for GitHub, an App ID and a
   private key file; for Forgejo, the bot's token.
3. **Write the settings.** Put [`deploy/compose.yaml`](./deploy/compose.yaml) in a folder with
   `gitquire.env` (start from [`deploy/gitquire.env.example`](./deploy/gitquire.env.example), one
   `NAME=value` per line; it leaves `GITQUIRE_SESSION_SECRET` empty on purpose, so fill in the
   output of `openssl rand -hex 32`). For GitHub, save the App's private key in the same folder as
   `app.pem`. For Forgejo alone, set `GITQUIRE_HOSTS=forgejo`, delete the `GITQUIRE_HOST_GITHUB_…`
   lines (GitQuire refuses settings of a host it does not list), use the Forgejo lines of the
   example instead, and delete the `app.pem` line from `compose.yaml` (otherwise Docker creates an
   empty `app.pem` folder there).
4. **Start it** with `docker compose up -d` and open the address. If a setting is still missing,
   the set-up page names it. If the page does not load at all, a setting was refused: the reason
   is in `docker compose logs gitquire`, and the container keeps restarting until it is fixed.
5. **Sign in and choose Add a wiki** ([Add a wiki](#add-a-wiki)).

`deploy/compose.yaml` publishes the port on `127.0.0.1` only. On a server, reach it through nginx
([Behind nginx](#behind-nginx)), or for a first test from your own computer through an SSH tunnel
(`ssh -L 8080:127.0.0.1:8080 <server>`, then open `http://localhost:8080`, with
`GITQUIRE_EXTERNAL_URL=http://localhost:8080`). Paths in `…_FILE` settings are paths inside the
container: mount each such file, as `compose.yaml` does for `app.pem`.

With `compose.yaml`:

| Task | Command |
| --- | --- |
| Start, or apply a changed `gitquire.env` | `docker compose up -d` |
| Update to the latest image | `docker compose pull && docker compose up -d` |
| Move to a released version | Set `image: ghcr.io/docdru/gitquire:<version>` in `compose.yaml`, then `docker compose pull && docker compose up -d` |
| Follow the log | `docker compose logs -f gitquire` |
| Start the Mailpit test inbox on port 8025 | `docker compose --profile mail-test up -d` |

Put comments in `gitquire.env` on lines of their own: `docker run --env-file` and compose pass a
trailing `# …` as part of the value, and GitQuire refuses such a value.

Every secret can also be given as a file, by adding `_FILE` to its name: a host's `_CLIENT_SECRET`,
`_TOKEN` and `_APP_PRIVATE_KEY`, `GITQUIRE_SESSION_SECRET_FILE`, `GITQUIRE_SMTP_URL_FILE`,
`GITQUIRE_CHAT_WEBHOOK_URL_FILE` and `GITQUIRE_AI_SERVER_KEY_FILE` (for
example `GITQUIRE_HOST_FORGEJO_TOKEN_FILE=/run/secrets/forgejo-bot`). Setting both forms of one
setting, or naming an empty file, stops the start.

| Variable | Default | Meaning |
| --- | --- | --- |
| `GITQUIRE_EXTERNAL_URL` | required | The address people open, without a path, for example `https://wiki.example.org` |
| `GITQUIRE_SESSION_SECRET` | required | At least 32 random characters (`openssl rand -hex 32`); signs the session cookie and seals saved AI keys and each wiki's own chat address; changing it means those keys and addresses must be entered again. Or `GITQUIRE_SESSION_SECRET_FILE` |
| `GITQUIRE_SESSION_DAYS` | `7` | How long a sign-in lasts |
| `GITQUIRE_HOSTS` | required | The Git hosts, see [Describe your Git hosts](#describe-your-git-hosts) |
| `PORT` | `8080` | Listen port |
| `GITQUIRE_BIND` | `0.0.0.0` | Bind address |
| `GITQUIRE_GIT_NAME`, `GITQUIRE_GIT_EMAIL` | `GitQuire`, `gitquire@localhost` | Git identity for commits not made by a signed-in person |
| `GITQUIRE_AGENTS_FILE` | on | `off` stops GitQuire from writing its section of `AGENTS.md` (rules for AI agents) at the root of each wiki |

Run exactly one container per volume. Health checks: `GET /healthz` and `GET /readyz`. What the
server is doing beyond that (memory, running wikis, failed pushes, busy answers) is on the
[server status page](#server-status-page).

### Behind nginx

Start from [`deploy/nginx/sites-available/gitquire.conf`](./deploy/nginx/sites-available/gitquire.conf).
It forwards WebSocket upgrades (live editing needs them) and allows uploads up to 50 MB. Publish the
container port on loopback only (`-p 127.0.0.1:8080:8080`, as `deploy/compose.yaml` does) so nginx
is the only way in, and set `GITQUIRE_EXTERNAL_URL` to the `https://` address people will open, and
register the callback with `https://` at the host. Plain http is only for certbot's check: don't
sign in to GitQuire until certbot has added HTTPS. Certbot needs the name to point
at the server and port 80 open (`apt install certbot python3-certbot-nginx` on Debian and Ubuntu).
The configuration file has its own steps at the top. If something
else already uses port 8080 on the host, change only the left side of the mapping
(`127.0.0.1:8082:8080`) and point nginx's `proxy_pass` at that port.

### Stopping

On `docker stop` each wiki writes open pages to disk, stops its drafts, then commits and pushes what
is not pushed yet, within 50 seconds. Give it time: `deploy/compose.yaml` sets
`stop_grace_period: 60s`; with `docker run`, use `docker stop -t 60`. Edits that could not be pushed
in time stay on the volume and are pushed by the next sync after the restart.

## Describe your Git hosts

`GITQUIRE_HOSTS` lists the keys of every host, separated by commas; each host is described by its
own variables, `GITQUIRE_HOST_<KEY>_…`. There is no first host in the settings: keys, addresses and
data do not depend on the order. Only where a page names no host (the sign-in link of an address
outside any wiki, for example) the first listed host is the default. A key that is `github` or `forgejo` is also the kind:

```env
GITQUIRE_HOSTS=github,forgejo

GITQUIRE_HOST_GITHUB_CLIENT_ID=…
GITQUIRE_HOST_GITHUB_CLIENT_SECRET_FILE=/run/secrets/github-client-secret
GITQUIRE_HOST_GITHUB_APP_ID=123456
GITQUIRE_HOST_GITHUB_APP_PRIVATE_KEY_FILE=/run/secrets/app.pem
GITQUIRE_HOST_GITHUB_ALLOWED_OWNERS=team
GITQUIRE_HOST_GITHUB_ADMINS=alice

GITQUIRE_HOST_FORGEJO_URL=https://git.example.org
GITQUIRE_HOST_FORGEJO_CLIENT_ID=…
GITQUIRE_HOST_FORGEJO_CLIENT_SECRET=…
GITQUIRE_HOST_FORGEJO_TOKEN_FILE=/run/secrets/forgejo-bot
GITQUIRE_HOST_FORGEJO_ALLOWED_OWNERS=team
GITQUIRE_HOST_FORGEJO_ADMINS=alice
```

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_HOSTS` | The keys of the hosts. A key is lower-case letters, digits and dashes, starting with a letter; it appears in addresses (`/w/<key>/…`, `/mcp/<key>`, `/auth/<key>/callback`) and in person ids, so do not change it later. |
| `GITQUIRE_HOST_<KEY>_KIND` | `github` or `forgejo`; may be left out when the key is the kind. |
| `GITQUIRE_HOST_<KEY>_URL`, `_API_URL` | The host's https address (plain http only to `127.0.0.1` or `localhost`). For GitHub the default is `https://github.com` (then the API is `https://api.github.com`, otherwise `<url>/api/v3`); for Forgejo the address is required and the API defaults to `<url>/api/v1`. `_API_URL` may point elsewhere for GitQuire's own API calls, for example over the Docker network: plain `http://` is accepted there also to a container name without a dot (`http://forgejo:3000/api/v1`). |
| `GITQUIRE_HOST_<KEY>_CLIENT_ID`, `_CLIENT_SECRET` | The host's sign-in application. Its callback is `<GITQUIRE_EXTERNAL_URL>/auth/<key>/callback`. |
| GitHub: `GITQUIRE_HOST_<KEY>_APP_ID`, `_APP_PRIVATE_KEY_FILE` (or `_APP_PRIVATE_KEY`) | The GitHub App, see [GitHub](#github). |
| Forgejo: `GITQUIRE_HOST_<KEY>_TOKEN` | The bot's unlimited token, see [Forgejo](#forgejo). |
| `GITQUIRE_HOST_<KEY>_ALLOWED_OWNERS` | Required: the users or organisations on this host whose repositories may become wikis, separated by commas. See [Allowed owners](#allowed-owners). |
| `GITQUIRE_HOST_<KEY>_ADMINS` | Server administrators on this host. They see every disconnected wiki and why, can revoke anyone's agent tokens, and on Forgejo they are the only ones who add a wiki, because they enter its token. They see the [server status page](#server-status-page) for this host's wikis. |
| `GITQUIRE_HOST_<KEY>_LABEL` | Optional: the host's name shown to people. |
| `GITQUIRE_HOST_<KEY>_COMMIT_EMAIL_FORMAT` | Optional: the email address commits are authored with, built from `{login}` and `{id}` of the person's account. GitHub default `{id}+{login}@users.noreply.github.com`, which GitHub links to the account (set it for GitHub Enterprise Server's no-reply domain); Forgejo default `{login}@noreply.<host name>`, which matches Forgejo's default `NO_REPLY_ADDRESS`. |

At start the log has one line per host with its key, kind, address, the callback address to
register, allowed owners and administrators (never a secret), and a warning for an administrator
or allowed owner the host does not know. Two hosts with the same address are refused. A host that
cannot be reached at start is warned about; a host whose settings it refuses (a wrong token, say)
stops the start (exit code 78).

One GitHub and one Forgejo server together are tested (against the real Forgejo 15 and a GitHub
fake; the real GitHub has not been tried with two hosts yet). More hosts may work but are not
promised.

### GitHub

GitQuire uses one GitHub App, for sign-in and for Git. The field names below are GitHub's as of
December 2026; GitHub renames them now and then.

1. Create a GitHub App: profile picture → **Settings** → **Developer settings** → **GitHub Apps** →
   **New GitHub App** (for an app owned by an organization: the organization's **Settings** →
   **Developer settings** → **GitHub Apps**). Fill in:
   - **GitHub App name:** any name not taken on GitHub, for example `GitQuire for Team`. People see
     it when they sign in.
   - **Homepage URL:** your `GITQUIRE_EXTERNAL_URL`.
   - **Callback URL:** `<GITQUIRE_EXTERNAL_URL>/auth/github/callback` (with the host's key in place
     of `github` if it is another), exactly as the set-up page and the start log show it. GitQuire
     always sends this address, so a callback URL only helps when it matches
     `GITQUIRE_EXTERNAL_URL`; with **Add callback URL** you can keep a second one, such as
     `http://localhost:8080/auth/github/callback` for a local test.
   - Leave **Expire user authorization tokens** as it is, and leave **Request user authorization
     (OAuth) during installation** and **Enable Device Flow** unchecked: with the first, GitHub sends
     people back after installing without a sign-in GitQuire started, and they can end up on
     "Sign-in expired".
   - **Setup URL** (optional): `<GITQUIRE_EXTERNAL_URL>/add-wiki`, so that installing the app leads
     back to **Add a wiki**.
   - Under **Webhook**, uncheck **Active**; GitQuire needs no webhook, so the webhook URL and secret
     stay empty.
   - **Permissions → Repository permissions:** Contents **Read and write**, Pull requests **Read and
     write**; Metadata **Read-only** is selected by itself. **Account permissions:** Email addresses
     **Read-only** (for [mention emails](#mention-emails) to the account's address). Nothing else.
   - **Where can this GitHub App be installed?** Choose **Any account** if the app belongs to your
     personal account. A private app can only be authorized by its owner (or, for an app owned by
     an organization, by the organization's members); everyone else gets a 404 page from GitHub
     at sign-in. It can also only be installed on the account that owns it, so an app of your
     personal account must be public to be installed on an organization. "Any account" lets others
     sign in and install the app on their own accounts, but GitQuire still opens only repositories
     they can write to, of the owners you allow. To change it later: the app's settings →
     Advanced → **Make public**.
   - Choose **Create GitHub App**.
2. On the app's settings page, note the **App ID** and the **Client ID** (two different values),
   choose **Generate a new client secret** and copy it at once (GitHub shows it only once), and
   generate a **private key** (under **Private keys**, or **Credentials → Key pairs** on newer
   pages). The browser downloads a `.pem` file; save it as `app.pem` next to `compose.yaml`.
3. Install the app: **Install App** in the app's settings (or its public page → **Install**), pick
   each account whose repositories will become wikis, and choose **All repositories** or **Only
   select repositories**. You can also do this later from **Add a wiki**, which links the
   installation page.
4. Set `GITQUIRE_HOST_GITHUB_CLIENT_ID`, `_CLIENT_SECRET`, `_APP_ID`, `_APP_PRIVATE_KEY_FILE` and
   `_ALLOWED_OWNERS` (the account names as in `github.com/<owner>`), and `_ADMINS` with your own
   GitHub login, as in `deploy/gitquire.env.example`.

Git authenticates with short-lived installation tokens, each limited to one wiki's repository, that
GitQuire mints and refreshes itself. No personal token is used, and the tokens are never persisted:
they are passed to each `git` call through its environment, so don't share the container's process
namespace with untrusted containers.

### Forgejo

GitQuire can use a [Forgejo](https://forgejo.org) server: people sign in with their Forgejo
account, and a person may use a wiki when they can write to its repository. Forgejo 15 or later is
required; Gitea and Codeberg may work but are not tested.

Forgejo has no GitHub App, so GitQuire acts through a **bot account**. Its **unlimited token**
(`GITQUIRE_HOST_<KEY>_TOKEN`, scopes `read:repository` and `read:user`) is used only to ask Forgejo
whether a person still has access. Git and drafts use a **token limited to each wiki's
repository**, which a server administrator enters when adding the wiki
([Add a wiki](#add-a-wiki)). A token limited to one repository cannot ask about other people's
access, which is why there are two kinds. Wiki and draft processes get only the limited token.

Set up once, as a Forgejo administrator (menu names as in Forgejo 15; other versions may word them
differently):

1. Create a user for GitQuire, for example `gitquire-bot`.
2. Sign in as the bot, open **Settings → Applications** and create the unlimited token: repository
   access **All (public, private, and limited)**, and the permissions repository **Read** and user
   **Read** (the scopes `read:repository` and `read:user`). Forgejo creates tokens only for someone
   signed in as the bot, so GitQuire cannot make them itself.
3. Under **Settings → Applications → OAuth2 applications** (of any account, or site-wide as an
   administrator under **Site administration → Integrations → Applications**), create an
   application named GitQuire with the redirect URI
   `<GITQUIRE_EXTERNAL_URL>/auth/forgejo/callback`, and leave **Confidential client** checked.
   Forgejo then shows the client ID and the client secret. GitQuire asks for
   `read:user read:repository` at sign-in, uses the token once to see who signed in and whether
   they may write, and does not keep it.
4. Set `GITQUIRE_HOSTS=forgejo` (or add `forgejo` to the list), `GITQUIRE_HOST_FORGEJO_URL`,
   `_CLIENT_ID`, `_CLIENT_SECRET`, `_TOKEN` (or `_TOKEN_FILE`), `_ALLOWED_OWNERS` and `_ADMINS`, as
   in `deploy/gitquire.env.example` (and `_API_URL` if GitQuire reaches Forgejo over the Docker
   network). `_ADMINS` is your own Forgejo login: on Forgejo only server administrators add wikis,
   so without it nobody can. `_URL` is the server's public address, `https://`
   only (Git sends the token only over https), with a port if it is not 443; a server under a path
   (`https://example.org/git`) is not supported yet.

At start GitQuire checks the Forgejo version and stops with a message saying what to fix (exit
code 78). If Forgejo is unreachable it retries for about five minutes (exit code 75, so a restart
policy can try again). If Forgejo uses a certificate from a private authority, mount the
authority's certificate and set `NODE_EXTRA_CA_CERTS` and `GIT_SSL_CAINFO` to its path.

## Add a wiki

Once a host is configured, people sign in at `/auth/sign-in`. A person who can open exactly one
wiki goes from `/` straight into it, unless a host did not answer in time. Otherwise `/` shows the
wiki list. `/?all` always shows the list (it is where **All wikis** and every "Your wikis" link
go). The list names each wiki `<host>/<owner>/<repo>` and has **Add a wiki**, **Sign out** and the
sentence "This server hosts wikis from …" naming the allowed owners.

**Add a wiki** (`/add-wiki`) asks the host for the person's repositories and lists those under an
allowed owner that the person administers and GitQuire can reach. A repository becomes a wiki only
when one of its administrators chooses **Make this a wiki**; GitQuire writes nothing into any other
repository. The list is kept for 30 minutes. After that the page asks the host again (a new
sign-in, usually without a prompt) and says so; a **Make this a wiki** sent on an expired list,
with the token entered, is kept in memory for ten minutes and carried out after that sign-in. The
log line "Add a wiki asks … again" gives the reason.

**On GitHub** any administrator of such a repository can make it a wiki, as long as the GitHub App
is installed on it. The page links the App's installation page for repositories it cannot reach
yet.

**On Forgejo** a server administrator adds each wiki, because Forgejo lets nobody but the bot
itself create the bot's tokens:

1. Make the bot an **Administrator** collaborator of the repository (the page names the account):
   in the repository, **Settings → Collaborators**, add the bot and set its access to
   **Administrator**. With write access only, Forgejo refuses to tell GitQuire whether someone lost access, and
   GitQuire would never cut anyone off.
2. Sign in to Forgejo as the bot, open **Settings → Applications**, and create a token with
   **Specific repositories** (add only this repository) and the permissions repository **Read and
   write** (`write:repository`) and issue **Read and write** (`write:issue`). `write:issue` lets
   GitQuire edit review comments on pull requests in place; without it, an edit deletes the comment
   on Forgejo and posts it again.
3. Enter it on the Add a wiki page next to the repository and choose **Make this a wiki**.

GitQuire checks that the bot is an administrator of the repository, that the token can push to it,
cannot read a person (a limited token cannot), and is refused on another repository the bot can
reach. **The bot must therefore reach at least one more repository**, even an empty one; with none,
the token cannot be confirmed and is refused. Forgejo does not say whose token it is, so that
cannot be checked. The front door keeps these tokens in `/data/server/repo-tokens.json` (mode
0600). When a wiki's token expires or is revoked, the wiki shows as disconnected with "token
refused", and a server administrator enters a new one in the wiki list.

Each wiki opens at `/w/<host key>/<owner>/<repo>/`, for example `/w/github/team/handbook/`, and
runs in its own editor process, started when someone opens it (a few seconds) and stopped after 30
minutes without use, once it is pushed and clean. To keep wikis running so that they open at once,
set `GITQUIRE_WIKIS_KEPT_AWAKE` (see [Known limits](#known-limits)). Inside a wiki, the repository
name in the header opens a menu of the person's wikis to switch between.

### Allowed owners

Only repositories under an allowed owner can become wikis, and a wiki keeps running only while its
owner is allowed. The front door checks this when a wiki is added, before each start of a wiki's
process and every ten minutes. Once the first wiki under a listed name is added, the owner is
remembered by its id on the host, so a renamed organisation stays allowed and someone who later
takes the old name does not. A wiki whose owner is taken off the list, or whose repository moves to
an owner that is not allowed, is **disconnected** and kept, never deleted; putting the owner back
connects it again at the next check (a restart checks at once).

### Who sees what

Sign-in, the session and the open-draft cookie are the front door's, at `/`. A person sees and
opens a wiki only while they can write to its repository. GitQuire asks the host with the person's
own token at sign-in, once for each wiki, keeps the answer for 5 minutes
(`GITQUIRE_ACCESS_CHECK_SECONDS`), and then asks again with its own token. A person who loses
access is cut off within a few minutes, also in open live editing. While the host cannot be
reached, people already inside stay and nobody new is let in; the log line "cannot be reached to
check a person's access" names the wiki.

A person who cannot open a wiki is told there is no wiki at that address, whether it exists or
not; only its administrators see that it is disconnected. That holds for every address of the
wiki: its pages, files and images (also images that the editor loads from the root, which the front
door sends to the wiki named in the `Referer` only after the same check), live editing, drafts,
AI agents and mention counts. Paths outside `/w/<host key>/…` are not wiki addresses.

When the host refuses GitQuire's own access to a repository (the app was uninstalled, the bot was
removed or is no longer an administrator, the token was revoked), the wiki is **disconnected**: its
administrators see why, nobody can open it, and nothing is deleted. A server administrator can
**remove** a disconnected wiki on the wiki list (**Remove the wiki**, with a box to tick), for
example when its repository was deleted and its name should be free for a new one. GitQuire stops
the wiki's process, moves its folder from `wikis/<key>` to `wikis-removed/<key>-<time>` (unpushed
edits stay there), drops its Forgejo token and removes its record; the log line "a disconnected
wiki was removed" names where the files went. A wiki that is still connected cannot be removed.
Delete the kept folder by hand when it is no longer needed.

**People sign in once per host.** The sign-in page offers each host; a person can be signed in with
several at once, and each account sees the wikis of its own host. Accounts are never linked: the
same login, even the same number, on two hosts is two people, with their own access checks,
mentions, settings and agent tokens. **Sign out…** in the wiki menu (or `/auth/logout`) signs out
of one host or all. The wiki list joins all accounts' wikis, names each `<host>/<owner>/<repo>` and
keeps answering when one host is slow or down (that host's wikis are left out after a few
seconds). Add a wiki asks which host when two are signed in. Server administrators are per host.

### The volume

The volume holds `/data/server/` (the wiki table, the agent tokens, the Forgejo tokens and each
person's data) and one folder per wiki, `/data/wikis/<host key>-<repository id>/`, so a renamed
repository keeps its folder; its old address redirects to the new one. A wiki's drafts are kept
beside it, in `/data/wikis/.gitquire-drafts/<host key>-<repository id>/`.

A volume made by an older single-wiki image (it has `.git`, `.gitquire` or `.ok` at its top, or the
mark of an interrupted move) is refused at start, and nothing on it is changed. See
[Upgrading from a single wiki](#upgrading-from-a-single-wiki).

## Repository sync

Each wiki is a checkout of its repository's default branch. GitQuire pulls every 30 seconds and
pushes edits every 60 seconds; on an empty repository it starts the branch and pushes the first
commit. Commits are authored by the people who made the edits (see
`GITQUIRE_HOST_<KEY>_COMMIT_EMAIL_FORMAT`); changes without a signed-in person are authored as
`GITQUIRE_GIT_NAME` / `GITQUIRE_GIT_EMAIL`. A wiki administrator can change how a wiki syncs under
**Wiki administration → Sync & sharing**.

The front door also asks the host every 10 minutes whether a sleeping wiki's branch moved
(`GITQUIRE_BRANCH_WATCH_SECONDS`) and starts it, so mentions pushed through Git are mailed too.

When each wiki last pulled and pushed, and the host's answer when a push fails, is on the
[server status page](#server-status-page).

## Drafts

People edit the live wiki, or a draft: their own copy that becomes live when someone publishes it
(see [Drafts](https://github.com/docdru/GitQuire/blob/main/docs/content/gitquire/drafts.mdx)). Each
draft is a `draft/<name>` branch and a pull request on the host, so on GitHub the App needs **Pull
requests: read and write** and **Contents: read and write**.

For each draft in use, the wiki starts one more editor process, with its own working copy, and
forwards the people who opened that draft to it over a Unix socket in a private folder under
`/tmp`. A process needs about 230 MB of memory, starts in a few seconds, and stops 10 minutes after
the last person closed the draft (30 minutes when only an AI assistant uses it).

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_DRAFT_IDLE_MINUTES` | How long a draft's process keeps running without use, default 30; once nobody has the draft open, at most 10. |

## Mention emails

In **Settings → Notifications** (the @ panel links there) each person chooses:

- **Email me mentions at <their account's address>:** one switch, off by default, no code. The
  address is the one the Git host reports as the account's primary, verified address, read at every
  sign-in (GitQuire keeps no token between sign-ins, so a change on the host takes effect at the
  next sign-in). No-reply addresses are skipped. If the host cannot be asked at a sign-in, the last
  verified address is kept for at most 30 days.
  - **GitHub:** the GitHub App needs the account permission **Email addresses: read** (GitHub App
    settings → Permissions → Account permissions). People approve it once at their next sign-in.
    Without it everything works, only the account address is not offered.
  - **Forgejo:** the `read:user` scope GitQuire already asks for is enough.
- **Use another address:** with a confirmation mail and a code. Codes are valid for 24 hours and
  allow five tries; a new code can be requested after a minute; at most five confirmation mails go
  out per person and three per address a day, 30 an hour and 100 a day for the whole server.

The setting belongs to the account, not to a wiki: the same in every wiki the person opens with that
account. Once a minute, new mentions the person has not read are mailed, only while the person can
still open that wiki; if the host cannot be asked, nothing is mailed and it is tried again.
Mentions that already existed when mail was switched on, or when a wiki was added later, are not
mailed. Each mail names the wiki and links into it.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_SMTP_URL` | `smtps://user:password@host:465` or `smtp://user:password@host:587`. Without it, email is off. Or `GITQUIRE_SMTP_URL_FILE`, since it holds the password. |
| `GITQUIRE_MAIL_FROM` | Sender address. Required; without a valid one, email stays off and a warning is logged. |
| `GITQUIRE_MAIL_DOMAINS` | Optional comma-separated domains mail may go to, for example `acme.com`, for the account address and another address alike. Without it, any address is accepted. |

With `smtp://`, STARTTLS is required; add `?starttls=off` only for a local relay, and a password is
then only sent to `localhost`. Mailpit from `deploy/compose.yaml` is reachable as
`smtp://mailpit:1025?starttls=off`. Mail is limited to 20 per person per day, five per person a
minute and 100 per hour for the whole server; the counts start over when the server restarts, what
was mailed does not. People who have not opened GitQuire for 30 days get no mail.

**Where it is kept:** per account in `/data/server/people/<host key>-<account id>/` (files readable
only by the server's user): the mail setting and addresses, what was mailed per wiki, personal
settings, AI keys (sealed) and AI token counts. Read state stays per wiki in
`.gitquire/local/gitquire/mentions.json`. All of it is outside Git, and addresses never reach Git,
the logs (only the login) or other people's answers.

### People you can mention

Typing `@` in a comment or a page offers the people who use this wiki: everyone who has signed in
to it and the repository's collaborators with write access (read through the host, cached for ten
minutes; if the host refuses, only those who signed in are offered). Bot accounts are left out:
the Forgejo bot account (the owner of `GITQUIRE_HOST_<KEY>_TOKEN`), GitHub collaborators of type
Bot and any `…[bot]` login. Action items that mention someone (`- [ ] … @alice`) notify them like
comments do.

## Chat notifications

GitQuire posts new mentions in comments and action items, and review requests, to a team chat
channel: Slack, Microsoft Teams (Workflows), Discord, Mattermost or Rocket.Chat through an incoming
webhook; other services get plain JSON. Messages name the wiki. Mentions that exist when a channel is
first set up, or when a wiki moves to another channel, are not posted.

**Per wiki:** a wiki's administrators choose under **Settings → Wiki administration → Chat
notifications**:

- **Use the server's channel**: posts go to `GITQUIRE_CHAT_WEBHOOK_URL`. This is what a wiki does
  until someone chooses, so a server with that variable set behaves as before. Without the variable
  the choice is greyed out and the wiki posts nothing. **Send a test message** then posts into the
  server's channel, so every wiki's administrators can post a test there.
- **Use this wiki's own channel**: paste the webhook address, and optionally pick the format; **Send
  a test message** checks it. After saving, the page shows only the service, the host and a masked
  path, who set it and when, and whether the last post went through. To change it, choose **Replace
  address…** or **Remove** (back to the server's channel). Choosing the server's channel or Off
  also removes the saved address, after a confirmation.
- **Off**: this wiki posts nothing to chat, even when the server has a channel. The inbox and mention
  emails are not affected.

A change applies within a minute, without a restart. Each wiki can send 5 test messages a minute. Everyone else sees the page
read-only, as the rest of [Wiki administration](#wiki-administration).

**Where it is kept:** in the wiki's folder on the volume,
`.gitquire/local/gitquire/chat-webhook.json`, outside Git and readable only by the server's user. The
address is sealed (AES-256-GCM, key derived from `GITQUIRE_SESSION_SECRET`), never shown again in
full, and not written to the log (only its host). It stays with the wiki's folder
(`/data/wikis/<host key>-<repository id>/`), so a renamed repository keeps its channel. A webhook address lets anyone who has it post to the channel, which is
why it is never stored in the repository.

**Which addresses a wiki may use:** only `https://` addresses on the public internet. GitQuire looks
the host up when the address is saved and again at each post, and refuses private, loopback and
link-local addresses (for example `10.x`, `192.168.x`, `127.0.0.1`, `169.254.x`, `::1`, `fc00::/7`).
Redirects are refused. To let wikis use a chat server on your own network, such as a self-hosted
Mattermost or Rocket.Chat, list its host names in `GITQUIRE_CHAT_WEBHOOK_HOSTS`, separated by commas
(`GITQUIRE_CHAT_WEBHOOK_HOSTS=mattermost.internal,rocketchat.corp.lan`): host names only (IP addresses and `localhost` are refused), without
`https://`, a path or a port. A wrong entry stops the start and names the entry. List only chat servers on
your own network: a listed name is no longer checked for private addresses, for every wiki.

**The server's channel:** set `GITQUIRE_CHAT_WEBHOOK_URL` (or `GITQUIRE_CHAT_WEBHOOK_URL_FILE`) to an
incoming webhook. It must use `https://` (`http://localhost` is allowed for tests); being set by the
server admin, it may point to a private address. The format is guessed from the URL, or set
`GITQUIRE_CHAT_FORMAT` to `slack`, `teams`, `discord` or `generic`.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_CHAT_WEBHOOK_URL` | The server's channel, used by every wiki that has not chosen its own or Off. Or `GITQUIRE_CHAT_WEBHOOK_URL_FILE` |
| `GITQUIRE_CHAT_FORMAT` | `slack`, `teams`, `discord` or `generic` for the server's channel; guessed from the URL when unset |
| `GITQUIRE_CHAT_WEBHOOK_HOSTS` | Host names wikis may use for their own channel even on a private network, comma-separated |

## AI agents

Each person connects their own AI agent, with their own Claude, Mistral (or other) account.
Nothing runs on the server on their behalf.

AI agents connect to the front door, not to a wiki: there is **one** address per Git host,
`https://<server>/mcp/<host key>` (for example `/mcp/github`), and one connection or token per
person and host, whichever wikis they use. `/mcp` without a host key answers 404 and lists the
addresses. Inside a wiki, **Settings → Connect AI** shows the address of that wiki's host and walks
people through connecting Claude and Le Chat; there, people can also choose to have their
assistant's edits go into a [draft](#drafts) instead of the live wiki, one choice for all wikis of
the account.

**Claude Code and other clients with a token:** sign in and open `/auth/<host key>/agents`, create
a token (shown once, with the command for Claude Code and the config for the Claude desktop app):

```bash
claude mcp add --transport http gitquire https://wiki.example.org/mcp/github \
  --header "Authorization: Bearer gqa_…"
```

**Claude on the web and on phones, Mistral Le Chat:** with `GITQUIRE_MCP_CONNECTORS=on`,
`/mcp/<host key>` also speaks the sign-in protocol that cloud connectors use (OAuth 2.1 with PKCE,
client metadata documents and dynamic registration; Le Chat registers with a client secret,
`client_secret_basic`). Add a custom connector with the address `https://wiki.example.org/mcp/github`;
a popup opens, the person signs in with the host and approves. The connection comes from the
provider's servers, so the server must be reachable on the public internet over HTTPS. Each
connected app shows up on `/auth/<host key>/agents` and inside a wiki in **Settings → Connect AI**,
where its wikis can be changed and it can be revoked. Its access token lasts an hour and is renewed with a refresh token for up to 90 days of inactivity.

When approving an app or creating a token, the person chooses which wikis it can use: all they can
open, or only some. Image versions before this choice existed ignore it, so after going back to one,
every connection reaches all wikis of its person again.

The agent sees a tool `list_wikis`, which lists the wikis the person can open and allowed it, and the usual wiki
tools, each with a `wiki` argument naming the wiki with its host (`github/team/handbook`); a person
with exactly one wiki may leave it out. On every call the front door checks that the person may
open the named wiki, the same check as for the browser, and passes the call to that wiki's process
as that person; the edits are credited to them. Each wiki tool also takes an optional `workspace`
argument: `live`, `draft` (the draft the person has open, otherwise the assistant's own draft for
them) or `draft:<name>` for one named draft. A named draft that is not open is refused, never sent
to the live wiki.

Tokens are stored hashed in `/data/server/agent-tokens-<host key>.json`, never in a repository. A
token or connector reaches only its host's wikis. Server administrators of a host can revoke
anyone's tokens there. Every ten minutes the front door checks the owners of agent tokens and
revokes a person's tokens only when they can open no wiki on that host any more; while the host
cannot be reached, nothing is revoked. One person can keep at most 10 connections open at a time.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_AGENT_TOKEN_DAYS` | How long a personal agent token stays valid, default 90. |
| `GITQUIRE_MCP_CONNECTORS` | `on` lets Claude on the web, desktop chat and phones, and Le Chat, connect through the host's sign-in. Needs an `https://` `GITQUIRE_EXTERNAL_URL`. |

## AI chat

People can chat with Claude, Mistral or a model of [your own AI server](#your-own-ai-server) in the ✨ pane (⌥⌘., Alt+Shift+. on Windows and Linux) and from the box under each page. The
assistant searches, reads and, when asked, edits or deletes pages through the same tools as `/mcp`, so its
changes appear live, are credited to the person chatting, and follow their **Put my AI assistant's
edits into a draft** setting or the chat's own **Edits go to** switch. It cannot delete whole folders
or attachments, change settings, read hidden folders such as `.gitquire` (where keys and chats are
kept) or run commands.

Claude and Mistral run only for people who add a key. Each person can also add
[an AI server of their own](#ai-servers-people-add-themselves), and you can offer models from
[your own AI server](#your-own-ai-server) to everyone.

- **Each person uses their own API key** from the [Claude Console](https://platform.claude.com) or
  [Mistral La Plateforme](https://console.mistral.ai), entered under **Settings → AI chat**. GitQuire
  checks the key with the provider, then stores it sealed (AES-256-GCM, key derived from
  `GITQUIRE_SESSION_SECRET`) with the person's other data: a key entered once works in every wiki of
  that account. A wiki's process gets a key from the front door only while serving a request of its
  owner; it is never in an environment. Changing `GITQUIRE_SESSION_SECRET` makes saved keys
  unreadable; people then paste them again.
- **Spending is each person's responsibility.** They pay their provider per use and should set a
  monthly spending limit there; the settings page links to it. Each message is capped at 16,000
  output tokens (thinking included) and 12 tool steps, older tool results are shortened in long
  chats, and the chat shows the tokens a conversation has used.
- **Chats are kept per person and wiki** in the wiki's folder, under
  `.gitquire/local/gitquire/chats/`, outside Git, and deleted 90 days after their last message.
  Only their owner sees them in the app; whoever runs the server can read the files. **Save as
  page** writes a chat into the wiki.
- **Token counts** per day and per chat are kept per person for the same 90 days and shown in
  **Settings → AI chat**: the totals of all wikis of the account, and the chats of the wiki it is
  opened in. Tokens only, no prices.
- Answers are **streamed** from the provider. Behind nginx, the chat response already sends
  `X-Accel-Buffering: no`.
- The server calls `api.anthropic.com` and `api.mistral.ai` directly, so the container needs
  outbound HTTPS to them. It also calls your own AI server and the ones people add themselves.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_AI_CHAT` | `off` hides the AI chat for everyone. On by default. |
| `GITQUIRE_ANTHROPIC_BASE_URL`, `GITQUIRE_MISTRAL_BASE_URL` | Send provider calls through a gateway or proxy instead, e.g. `https://ai-gateway.example.com/anthropic`. A gateway may not stream, which still works, only without the gradual display. |

### Your own AI server

The chat can also use any server that speaks the OpenAI chat format (`/chat/completions`): Ollama,
vLLM or llama.cpp on your own hardware, or a hosted service such as Infomaniak. Its models then
appear in the model list beside Claude and Mistral.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_AI_SERVER_URL` | The address before `/chat/completions`, for example `http://ollama:11434/v1`. Turns this on. |
| `GITQUIRE_AI_SERVER_MODELS` | Required with the address: the models people can choose, separated by commas, each optionally with a label: `google/gemma-4-31B-it=Gemma 4, other-model`. The first is the default. |
| `GITQUIRE_AI_SERVER_NAME` | The name people see. Default `Self-hosted AI`. |
| `GITQUIRE_AI_SERVER_KEY` | A key makes the server usable **for everyone who can open a wiki here, at your cost**. `none` does the same for a server that needs no key. Unset, each person enters their own key under **Settings → AI chat**. Or `GITQUIRE_AI_SERVER_KEY_FILE`. |
| `GITQUIRE_AI_SERVER_MAX_TOKENS` | The longest answer to ask for, thinking included. Default 16000. Lower it if the server refuses that many. |

Ollama in the same compose project (people need no key):

```bash
GITQUIRE_AI_SERVER_URL=http://ollama:11434/v1
GITQUIRE_AI_SERVER_MODELS=<model name>=<label>
GITQUIRE_AI_SERVER_KEY=none
```

Infomaniak, with the product id of your AI service in the address:

```bash
GITQUIRE_AI_SERVER_URL=https://api.infomaniak.com/2/ai/<product id>/openai/v1
GITQUIRE_AI_SERVER_MODELS=google/gemma-4-31B-it=Gemma 4 31B
GITQUIRE_AI_SERVER_NAME=Infomaniak
GITQUIRE_AI_SERVER_KEY_FILE=/run/secrets/ai-server-key
```

- **The model must support tool calls**; the assistant reads and edits the wiki through them. On
  vLLM this needs `--enable-auto-tool-choice` and a matching `--tool-call-parser`, on llama.cpp
  `--jinja`. If the server refuses tools, or the model writes a tool call as plain text, the chat
  says that the model cannot use the wiki tools. A model that ignores the tools answers without
  looking anything up, which the chat cannot detect, so try a question about a page first.
- **Give the model enough context.** The instructions and tool descriptions alone take about 6,000
  tokens, so use 32,000 or more. Ollama's default can be much smaller, and it then silently cuts the
  start of the chat; set `OLLAMA_CONTEXT_LENGTH`.
- **Only these settings decide this address**, never a person or a wiki administrator, so private
  addresses and `http://` are accepted. Use `https://` for anything outside your own network: page
  text and the key travel over this connection. GitQuire follows no redirects from this server. A
  wrong setting stops the start with a message.
- The shared key stays in the front door, which hands it to a wiki's process only while that serves
  a signed-in person. It is never shown in the app, and there is no spending limit in GitQuire: set
  one at the provider.

To check a model before offering it, either add it for yourself under **Settings → AI chat**, which
runs the same check, or use a shell with the address, model and key set (leave out the
`Authorization` line when there is no key). The answer must contain `"tool_calls"`:

```bash
curl -N "$AI_URL/chat/completions" \
  -H "Authorization: Bearer $AI_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"'"$AI_MODEL"'","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"Search the wiki for budget"}],"tools":[{"type":"function","function":{"name":"search","description":"Search the wiki","parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}}],"tool_choice":"auto"}'
```

### AI servers people add themselves

Under **Settings → AI chat → Your own AI server**, each person can enter the address, models and key
of a service that speaks the OpenAI chat format. Only that person sees and uses it, in all their
wikis, and needs nothing from you.

- **GitQuire calls only public `https://` addresses for them.** Anyone who can sign in can enter an
  address, and the call comes from your server, so private, loopback and link-local addresses are
  refused, when it is saved and again for every message. The connection goes to the address that was
  checked, and redirects are not followed.
- **To allow a server on your own network**, list its host in `GITQUIRE_AI_SERVER_HOSTS`. Everyone
  who can sign in can then let GitQuire call it, also over `http://`, so list only AI servers.
- The key is sealed like the other keys and tied to its address: a changed address needs the key
  again. The record is `people/<person>/ai-server.json` in the server's data folder.
- Saving sends one small question with a tool to the first model. An unreachable server, a refused
  key or an unknown model stops the saving.

| Variable | Meaning |
| --- | --- |
| `GITQUIRE_AI_SERVER_HOSTS` | Host names on your network that people may use, separated by commas, each optionally with a port: `ollama:11434, ai.internal.example`. Without a port, 443 and 80 are allowed. No IP addresses and no `localhost`. Empty by default. Not needed for `GITQUIRE_AI_SERVER_URL`. |

## Wiki administration

Settings under **User** in the app are personal and kept with the person's other data. Settings
under **Wiki administration** apply to everyone in that wiki: attachments, content rules, sync,
[chat notifications](#chat-notifications), plugins, templates, skills and ignore patterns. Most
are saved in the repository (`.gitquire/config.yml`, `.okignore`, `.gitquire/templates/`); sync
settings are saved in the wiki's folder on the volume, in `.gitquire/local/config.yml`, and chat
notifications beside them, sealed.

A wiki's administrators are the people with the **Admin** or **Maintain** role on its repository
(on Forgejo, repository administrators). Everyone else sees these pages greyed out and read-only,
with a note naming who to ask; the server refuses their changes. Roles are checked with access, so a person who
just became a maintainer is an administrator within a few minutes. Templates and skills are files
in the repository, so anyone who can push to it can still change them there.

| Setting | Meaning |
| --- | --- |
| `GITQUIRE_NAMING` | How new and renamed pages and folders are named as files, in every wiki that has not chosen its own style. `natural` (default) keeps the name as typed and replaces only characters that break Windows or wiki links. `slug` uses lowercase words joined by hyphens. `off` keeps names exactly as typed, without any check. See [Page names](https://github.com/docdru/GitQuire/blob/main/docs/content/gitquire/page-names.mdx). |
| `validation.links: off` | Hide the broken-links button in the header. |

### Files changed directly on the server

GitQuire does not watch the content folder. Pages change through GitQuire: the editor, sync,
drafts and AI agents. If you change files in a wiki's folder yourself, for example with
`docker exec` or a backup restore, choose **Re-read files** under **Wiki administration → Sync &
sharing**, or restart the container.

## Files and uploads

Files dropped into a page (images, PDFs, other attachments) are committed to the wiki's repository
like pages, by default into a folder beside the page (`notes.assets/` for `notes.md`). Every
version of a file stays in the repository's history, so large files make every clone larger.

| Setting | Meaning |
| --- | --- |
| `GITQUIRE_UPLOAD_MAX_MB` | Largest file one upload may have, in MB, 1 to 2048, default 25. Applies to every upload, from the editor, the file tree and AI agents. A larger file is refused before anything is written, with a message that names the limit. GitHub warns about files above 50 MB and refuses files above 100 MB. Keep it below a proxy's own limit (`client_max_body_size 50m` in the nginx example). |

A file named `.pdf` is accepted only if its content starts with `%PDF-`.

**Wiki administration → Preferences → Attachments** shows the repository's size on the volume and its ten largest
files, so a repository that fills up is no surprise.

### PDFs

A PDF in a page shows as a thumbnail of its first page or as the PDF itself (see the docs page
"Files and PDFs"). Search finds words inside PDFs and AI agents read their text through `exec`.
For that the image carries `poppler-utils` (`pdfinfo`, `pdftoppm`, `pdftotext`), which adds about
28 MB to it.

- Thumbnails and extracted text are kept per wiki in `/data/wikis/<wiki>/.gitquire/local/pdf/`,
  named by the file's Git blob hash: `<hash>.json` (page count, any failure), `<hash>.png`
  (320 px wide), `<hash>-large.png` (1200 px, made when a phone asks for it) and `<hash>.txt`.
  They are never committed, are made again when missing, and are removed after 30 days unused.
  Deleting the folder is safe.
- Each tool runs in its own process for at most 10 seconds with 1 GB of memory; text is read from
  the first 500 pages. A PDF that fails (damaged, encrypted with a password, too slow) is recorded
  once and not tried again until its content changes; the page shows it as a link.
- PDFs are served with `Content-Security-Policy: frame-ancestors 'self'`, so only GitQuire's own
  pages can show them in a frame. Behind a proxy, do not strip that header.

## Known limits

For what GitQuire does not do and what has not been tried by hand yet, see
[Known limits](https://github.com/docdru/GitQuire/blob/main/docs/content/gitquire/known-limits.mdx)
in the docs. The points below add details for running the server.

- Accounts on two hosts are not linked, and an AI connection reaches one host.
- Memory: see [Sizing](#sizing).
- All wikis share one browser origin and one container user; the separation is the front door's
  access check and one process, folder and token per wiki.
- On Forgejo, only server administrators add wikis, each needs its own limited token made while
  signed in as the bot, the bot is repository administrator (more than editing needs), and a limited
  token can still read the details (not the files) of other repositories the bot belongs to.
- The front door asks the host once per wiki at sign-in; with many wikis (roughly 50 and more)
  sign-in gets slower.
- Mentions in files a wiki hides from its file tree are still counted and mailed.
- Whether an AI assistant such as Claude uses the `wiki` argument well has not been tried with a
  real connector yet.

| Setting | Meaning |
| --- | --- |
| `GITQUIRE_ACCESS_CHECK_SECONDS` | How long the front door keeps a person's access answer before asking the host again, 1 to 3600, default 300. Open live-editing connections are checked every minute, or at this interval when it is shorter, so a person who loses access is cut off within this time plus a minute. Shorter means more host calls. |
| `GITQUIRE_WIKI_IDLE_MINUTES` | How long a wiki's process keeps running without use, default 30. It stops only once it is pushed and clean, and starts again on the next request. `GITQUIRE_WIKIS_KEPT_AWAKE` exempts wikis from this. |
| `GITQUIRE_WIKIS_KEPT_AWAKE` | How many wikis stay awake however long nobody uses them, so that they open at once; 0 to 1000, default 0. With more wikis than this, the most recently visited ones stay awake. If it covers all your wikis, GitQuire also starts them when the server starts. A kept wiki still sleeps when memory runs short (see [Sizing](#sizing) for what each one needs). For one or two wikis on their own machine, set it to that number. |
| `GITQUIRE_BRANCH_WATCH_SECONDS` | How often the front door asks the host whether a sleeping wiki's branch moved, at least 10, default 600. After a failed check a wiki is asked again after twice the time, up to two hours. |
| `GITQUIRE_PROCESS_HEAP_MB` | Heap limit in MB for each wiki and draft process (Node's `--max-old-space-size`), 64 to 65536, default 256; `0` for no limit. Without a limit each process sizes its heap from the whole machine's memory and keeps garbage it has not collected yet. |

## Sizing

Measured with the load test (`loadtest/`) on 2 vCPU / 4 GB, November 2026:

| Part | Plan for |
| --- | --- |
| Front door | 250 MB |
| Each open wiki | 400 MB with the default heap limit (`GITQUIRE_PROCESS_HEAP_MB=256`), 650 MB at 5,000 pages; about 550 MB without the limit |
| Each draft in use | 230 MB |

Before starting another wiki or draft above 80 % of the container's memory, the front door first
puts the longest-idle one to sleep, and otherwise answers "This server is busy. Try again in a
minute.". While memory stays above 80 %, it also puts wikis nobody has used for a minute to sleep,
every 15 seconds. In 4 GB that is about ten small wikis or 18 drafts. The heap limit keeps running
processes from growing into the container's limit, but on 2 vCPU it costs speed once several
wikis are busy (garbage collection): with five busy wikis, edits reach the server in about 1.5 s
instead of 0.5 s. On 4 vCPU / 8 GB five busy wikis stay well within limits with it (0.2–0.3 s, 0.1 s without), and
without it processes are killed at 20 busy wikis. For one big wiki on a roomy machine,
`GITQUIRE_PROCESS_HEAP_MB=0` is faster.

Whether memory is close to the 80 % line, which wikis are running and how often people got the
busy answer is on the [server status page](#server-status-page).

## Server status page

`/admin/status` shows a server administrator the state of the server, so that "why is it slow, busy
or not pushing?" needs no shell. Server administrators find it as **Server status** in the footer of
the wiki list (`/?all`; someone with a single wiki is taken straight into it from `/`, so open
`/admin/status` directly). Everyone else gets the ordinary "not found" page there.

![The server status page: a notice about a wiki that does not push, tiles for memory, wikis, drafts, busy answers, data volume and AI assistants, the table of wikis and the recent events](./docs/public/screenshots/admin-status.png)

Server administrators are the logins in `GITQUIRE_HOST_<KEY>_ADMINS`. Each sees the wikis of the
hosts they are administrator on, plus the totals for the whole server; someone who is administrator
on every host sees every wiki. The page reloads itself every 30 seconds while it is open; the
numbers are at most 5 seconds old.

**Needs a look** at the top lists what to act on: a wiki that has not pushed for more than 30
minutes, conflicts, memory above 80 %, a disconnected wiki, or a running wiki that did not answer
within 2 seconds.

| Part | Meaning |
| --- | --- |
| Memory | What the container uses now (page cache it can give back is not counted), of its memory limit or, without one, the machine's memory. The line marks 80 %: above it, GitQuire puts wikis nobody has used for a minute to sleep and answers "busy" when it cannot make room (see [Sizing](#sizing)). The heap limit for each wiki and draft is `GITQUIRE_PROCESS_HEAP_MB`. |
| Wikis | How many are **running**, **starting**, **asleep** (stopped after `GITQUIRE_WIKI_IDLE_MINUTES` without use, unless `GITQUIRE_WIKIS_KEPT_AWAKE` keeps them running; they start again when someone opens them) and **disconnected** (GitQuire lost access to the repository, or its owner left the allowed list; the table says why). |
| Drafts | Drafts running now, and drafts open, in how many wikis. |
| Busy answers | How often someone got "This server is busy. Try again in a minute." (an HTTP 503) today and in the last 7 days, and when last: a wiki or draft that could not start for lack of memory, or too many AI assistant sessions. More than a few a week means the server needs more memory or fewer wikis open at once. |
| Data volume | Space used and free on `/data`. |
| AI assistants | Open AI assistant sessions, of the number allowed at once (80 per Git host). |

The table has one row per wiki: its state, the memory its process and its drafts use, its drafts,
its last sync, when it was last used and how many people have it open. The last sync shows when the
wiki last pulled and pushed and, when pushing fails, the host's answer and how many tries failed.
For an asleep wiki the last sync and drafts are read from its folder on the volume; looking never
wakes a wiki.

Two buttons act on one running wiki; an asleep or disconnected wiki has none. Both are written to
the events with the administrator's login.

- **Put to sleep** stops a running wiki now, the same way it stops after being idle. It refuses
  while people have the wiki open or work is not pushed yet.
- **Sync now** asks a running wiki to pull and push right away instead of waiting for the next
  round, for example after you fixed a token. An asleep wiki syncs when someone next opens it.

**Recent events** lists the last 200 events: wikis put to sleep, started or failing to start, busy
answers (the same busy answer to the same person at most once a minute), disconnected wikis and
the buttons above. A failing push shows as a "needs a look"
notice and in the wiki's row instead. They are kept in memory since
GitQuire last started and are gone after a restart. The full log is still
`docker compose logs gitquire`.

The same data is JSON at `/api/front-door/status`, for a signed-in server administrator only, with
the same host boundaries: wikis, notices and events of a host you are not administrator on are left
out, and an item about a wiki is never shown without its wiki. There is no token for monitoring tools. Error texts from Git can contain
a remote address with credentials, so tokens, passwords and `user:password@` in them are replaced by
`[redacted]` before they reach the page, the JSON or the events. The page and the JSON are sent
with `Cache-Control: no-store`, and the page cannot be shown in a frame.

## How a wiki's process is reached

Each wiki's editor process listens on a Unix socket in a private folder and on a port bound to
`127.0.0.1` inside the container, and answers only requests that carry its internal secret, health
checks included. The front door hands the secret over a pipe when it starts the process, never in
its environment, so one wiki's process cannot read another wiki's secret from `/proc`. This
separates the wikis from each other, not from the container: the front door and every wiki run as
the same user, which can read the front door's settings and `/data/server/`, so treat the whole
container as one trust boundary. Started any
other way, `gitquire start` refuses to run (exit code 78). The process takes the person from the
front door and never reads the session cookie, sets no cookies, has no agent tokens or sign-in of
its own, and gets no host credentials: it asks the front door for a token limited to its own
repository and asks again before that token runs out. In the same way it asks for the key that
seals its own chat address (derived from `GITQUIRE_SESSION_SECRET` and the wiki), which the front
door gives only to a wiki that is connected. The front door strips any `x-gitquire-*`
header that comes from a browser and forwards a request with a person only after its own access
check.

## Build the image yourself

```bash
docker build -t gitquire:local .
```

`docker build` makes an image for the machine it runs on, amd64 or arm64.

CI builds and smoke-tests the image on every pull request, for amd64 and for arm64 (each on a native
runner, the browser tests on amd64 only), and publishes both from `main` as one multi-platform image
to `ghcr.io/docdru/gitquire` (see [`.github/workflows/docker.yml`](./.github/workflows/docker.yml)).
Each published commit also has the single-platform tags `sha-<commit>-amd64` and
`sha-<commit>-arm64`, which the multi-platform tags are made from. A release is built and tested again
from its version tag, then signed (see
[`.github/workflows/release.yml`](./.github/workflows/release.yml)); the `release-v<version>` tags
are the builds it was made from, so do not run those.

## Versions and upgrades

The image is published under these tags:

| Tag | What it is | Use it for |
| --- | --- | --- |
| `1.2.0` | One released version; never moves | A server people rely on |
| `1.2` | The newest `1.2.x` release | Taking fixes without reading release notes |
| `latest` | The newest commit on `main`, released or not | A test server |
| `sha-<commit>` | One commit on `main` | Going back to an exact build |

Released versions from 1.10.1 on are signed with [cosign](https://docs.sigstore.dev/); `latest` and
`sha-<commit>` are not. This checks that the release workflow of this repository signed exactly
version `1.10.1`:

```bash
cosign verify ghcr.io/docdru/gitquire:1.10.1 \
  --certificate-identity https://github.com/docdru/GitQuire/.github/workflows/release.yml@refs/tags/v1.10.1 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-github-workflow-repository docdru/GitQuire \
  --certificate-github-workflow-trigger push
```

Each release is listed with its changes on the
[releases page](https://github.com/docdru/GitQuire/releases). When an upgrade needs a manual step
(as from 1.0 to 1.1) or changes files on the volume, the top of the release notes says so; a new last
number never needs a manual step. The image follows some minutes after the release is published, when
it is tested and signed.

To upgrade a server that is pinned to a version:

1. Read the release notes of every version in between.
2. Back up the volume:
   `docker run --rm -v gitquire-data:/data -v "$PWD":/b alpine tar czf /b/gitquire-data.tgz -C /data .`
3. Change the version in the `image:` line of `compose.yaml`.
4. `docker compose pull && docker compose up -d`

To go back, put the old version in the `image:` line and repeat step 4. When the release notes say
an upgrade changes files on the volume, restore the backup as well. Edits that were already pushed
stay on the host.

The server runs as the image's `node` user (uid 1000). The container starts as root only to give
the files in `/data` to that user, and to hand it a copy of key files it could not read, then drops
root. Images before this change ran as root, and Git refuses folders of another user: to go back to
one, first stop the container and give the files back with
`docker run --rm -v gitquire-data:/data alpine chown -R root:root /data`.

If you mount a folder of the machine as `/data` instead of the `gitquire-data` volume, two things
differ:

- **Who owns the files.** While this version runs, the files in that folder belong to whichever
  account has uid 1000 on the machine, often the first one created, so that account can read the
  wiki files and the token files. If it should not, use the named volume, or keep the folder inside
  a parent folder that only root can open; the container does not need access to the parent.
- **Going back.** Put the folder's absolute path in the commands above, for the backup too. For
  example, `docker run --rm -v /srv/gitquire:/data alpine chown -R root:root /data` gives the files
  on the machine back to root, as older images expect.

The Resources menu in a wiki (the question mark at the top right) shows the version, and
`docker compose exec gitquire gitquire --version` prints it on the server. An
image built from `main` between two releases reports the version of the last release.

### Settings that are refused

GitQuire refuses to start, all at once and before it touches the volume, when a setting it no
longer reads is set, even to an empty value, and names the new one (exit code 78):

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
| `GITQUIRE_ALLOWED_USERS`, `GITQUIRE_MCP_TOKEN`, `GITQUIRE_AUTH` | removed: the Git host decides who may open each wiki |
| `GITQUIRE_BRANCH` | removed: a wiki follows its repository's default branch |
| `GITQUIRE_SYNC_MODE`, `GITQUIRE_DRAFTS_DIR`, `GITQUIRE_ALLOW_EXTERNAL` | removed |
| `GITQUIRE_FILE_WATCHER_BACKEND` | removed: GitQuire no longer watches files; use **Re-read files** |
| `GITQUIRE_IDLE_SHUTDOWN`, `GITQUIRE_MCP_AUTOSTART` | removed: the front door puts idle wikis to sleep (`GITQUIRE_WIKI_IDLE_MINUTES`) and starts them for AI agents |
| `GITQUIRE_PORT` | `PORT` |
| Any `OK_*` | `GITQUIRE_*` with the same rest of the name |

The settings of the removed search by meaning (`GITQUIRE_SEMANTIC_SEARCH`, `GITQUIRE_EMBEDDINGS_*`)
do not stop the start: the front door logs a warning naming them. Delete them, and revoke the
embeddings API key.

### From a several-wikis volume

A volume made with `GITQUIRE_WIKIS=on` by an earlier image starts with only the settings renamed
as in the table above: every wiki, Forgejo token, agent token, per-person file and draft is found
again, and nothing on the volume is moved. Keys, addresses and folders stay as they were: the first
host's key is its kind (`github` or `forgejo`), so list it under that key in `GITQUIRE_HOSTS`, and
a further host keeps the key it had. If a key with wikis on the volume is missing from
`GITQUIRE_HOSTS` while its wikis are connected, the start stops (exit code 78) and names the key and
how many wikis it has: add the key rather than adding those repositories again under another one.
Disconnected wikis of an unlisted key are only named in the log. To retire a host, keep it listed
until its wikis are disconnected (take GitQuire's access to their repositories away on the host) or
removed. Owners that `main` pinned while no wiki under them was left are not carried over; they are
pinned again by id when the next wiki under them is added. A volume
that also has `.gitquire` or `.ok` at its top (left by a `gitquire init`) is taken as long as it has
`server/wikis.json` and no `.git`.

### Upgrading from a single wiki

GitQuire no longer runs a single wiki without the front door, and does not move such a volume over.
A volume from the single-wiki mode is refused at start, and nothing on it is changed. The pages,
comments and drafts' branches are in the Git repository:

1. With the old image still running, let it sync, and publish or discard open drafts.
2. Stop it and keep the old volume aside until you are sure.
3. Start GitQuire on a new, empty volume with the settings above, sign in and **Add a wiki**.

What lives only on the volume is not carried over: mention read marks and the mail switch,
personal settings, saved AI keys, AI chats, agent tokens and connector approvals.

### Old names

The `ok` and `open-knowledge` commands and the `.ok/` data folder of OpenKnowledge are no longer
read, and an `OK_*` environment variable stops the start like the other old settings. Rename `OK_*` variables to `GITQUIRE_*`
(`sed -i 's/^OK_/GITQUIRE_/' gitquire.env`), and rename a repository's `.ok/` folders to
`.gitquire/` in Git before you add it as a wiki.

## Environment variable reference

| Variable | Section |
| --- | --- |
| `GITQUIRE_EXTERNAL_URL`, `GITQUIRE_SESSION_SECRET`, `GITQUIRE_SESSION_DAYS`, `PORT`, `GITQUIRE_BIND` | [Quick start](#quick-start) |
| `GITQUIRE_GIT_NAME`, `GITQUIRE_GIT_EMAIL`, `GITQUIRE_AGENTS_FILE` | [Quick start](#quick-start) |
| `GITQUIRE_HOSTS`, `GITQUIRE_HOST_<KEY>_…` | [Describe your Git hosts](#describe-your-git-hosts) |
| `GITQUIRE_SMTP_URL`, `GITQUIRE_MAIL_FROM`, `GITQUIRE_MAIL_DOMAINS` | [Mention emails](#mention-emails) |
| `GITQUIRE_CHAT_WEBHOOK_URL`, `GITQUIRE_CHAT_FORMAT`, `GITQUIRE_CHAT_WEBHOOK_HOSTS` | [Chat notifications](#chat-notifications) |
| `GITQUIRE_AGENT_TOKEN_DAYS`, `GITQUIRE_MCP_CONNECTORS` | [AI agents](#ai-agents) |
| `GITQUIRE_AI_CHAT`, `GITQUIRE_ANTHROPIC_BASE_URL`, `GITQUIRE_MISTRAL_BASE_URL` | [AI chat](#ai-chat) |
| `GITQUIRE_AI_SERVER_URL`, `GITQUIRE_AI_SERVER_MODELS`, `GITQUIRE_AI_SERVER_NAME`, `GITQUIRE_AI_SERVER_KEY`, `GITQUIRE_AI_SERVER_MAX_TOKENS` | [Your own AI server](#your-own-ai-server) |
| `GITQUIRE_AI_SERVER_HOSTS` | [AI servers people add themselves](#ai-servers-people-add-themselves) |
| `GITQUIRE_NAMING` | [Wiki administration](#wiki-administration) |
| `GITQUIRE_ACCESS_CHECK_SECONDS`, `GITQUIRE_WIKI_IDLE_MINUTES`, `GITQUIRE_WIKIS_KEPT_AWAKE`, `GITQUIRE_BRANCH_WATCH_SECONDS`, `GITQUIRE_PROCESS_HEAP_MB` | [Known limits](#known-limits) |
| `GITQUIRE_DRAFT_IDLE_MINUTES` | [Drafts](#drafts) |
| `GITQUIRE_UPLOAD_MAX_MB` | [Files and uploads](#files-and-uploads) |
| `GITQUIRE_LANG`, `GITQUIRE_LOG_LEVEL`, `GITQUIRE_FILE_LEVEL`, `GITQUIRE_LOG_FILE`, `GITQUIRE_GIT_TIMEOUT_MS`, `GITQUIRE_SEARCH_MAX_ENTRIES`, `GITQUIRE_SHOWALL_MAX_ENTRIES` | [Logging and limits](#logging-and-limits) |
| Old settings | [Settings that are refused](#settings-that-are-refused) |

### Logging and limits

- `GITQUIRE_LANG`: the language of server messages (default: the container's locale, then English).
- `GITQUIRE_LOG_LEVEL`: how much the container log shows (`debug`, `info`, `warn`, `error`; default `info`). `GITQUIRE_FILE_LEVEL` does the same for the log files under `/data`, and `GITQUIRE_LOG_FILE` names an extra file for the AI agents' log.
- `GITQUIRE_GIT_TIMEOUT_MS`: how long one Git call inside GitQuire may take before it is stopped.
- `GITQUIRE_SEARCH_MAX_ENTRIES`, `GITQUIRE_SHOWALL_MAX_ENTRIES`: how many files search and "show all files" look at in a very large wiki.

Variables set by GitQuire for the processes it starts, and developer diagnostics, are listed with a reason in `scripts/check-env-docs.mjs`; CI checks that every `GITQUIRE_` variable the code reads is here or there.
