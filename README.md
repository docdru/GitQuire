<div align="center">

<img src="docs/public/gitquire.svg" alt="" width="72">

# GitQuire

**A collaborative, WYSIWYG Markdown wiki for small teams, with GitHub or Forgejo as the backend.**

[![Checks](https://github.com/docdru/GitQuire/actions/workflows/checks.yml/badge.svg)](https://github.com/docdru/GitQuire/actions/workflows/checks.yml)
[![Docs site](https://github.com/docdru/GitQuire/actions/workflows/pages.yml/badge.svg)](https://github.com/docdru/GitQuire/actions/workflows/pages.yml)
[![License: GPL v3+](https://img.shields.io/badge/license-GPL--3.0--or--later-blue.svg)](./LICENSE)
[![ghcr.io](https://img.shields.io/badge/ghcr.io-docdru%2Fgitquire-2496ED?logo=docker&logoColor=white)](https://github.com/docdru/GitQuire/pkgs/container/gitquire)

[Documentation](https://docdru.github.io/GitQuire/docs/gitquire/overview) ·
[Deploy](./DEPLOY.md) ·
[Roadmap](#roadmap) ·
[Contributing](./CONTRIBUTING.md) ·
[Discussions](https://github.com/docdru/GitQuire/discussions)

</div>

<p align="center">
  <img src="docs/public/screenshots/comments.png" alt="The GitQuire editor with a page open and a comment thread in the Comments panel" width="860">
</p>

Write together in a Notion-like editor while every page, link and comment stays a plain Markdown
file in your Git repository on GitHub or Forgejo. No database to back up, no lock-in: if GitQuire disappears
tomorrow, your wiki is still a folder of `.md` files with full history.

**Who it's for:** teams of about 3 to 30 people who run their own server or already live on GitHub
or Forgejo, and who like Obsidian-style `[[links]]` between pages. It is not a good fit for large
organisations, for anyone who needs permissions per page (access is per repository), or for people
who want a hosted service: there is no SaaS, you run the Docker image yourself.

> **Status:** early, but usable. All phases of the [roadmap](#roadmap) are in; what comes next
> depends on feedback. Read the [known limits](./docs/content/gitquire/known-limits.mdx) before you
> rely on it.

## Video Explainer

https://github.com/user-attachments/assets/3d05b1b7-4bb0-49a9-bdce-a96963d5a31a

## Features

### ✍️ Write together

A WYSIWYG editor with live cursors, so a meeting can take notes in one page at the same time.
Between meetings, edits are committed to the repository's default branch automatically after a short
pause, under each person's own name on the Git host. Any page can also be presented as slides in
the browser, and edits made during the meeting show up live. See
[Presentations](./docs/content/features/presentations.mdx).

### 🌿 Plain Markdown in Git

Every page is a `.md` file in a Git repository. Pull it, grep it, edit it in your own editor
or let a script generate it; GitQuire picks up the changes. A page's file name is its title:
*Meeting Notes 2026* is saved as `Meeting Notes 2026.md`.

### 📝 Drafts

Edit the live wiki by default. For something bigger, like a quarterly report, start a draft: your
own copy of the wiki that nobody else sees change until it's published. Mention people to ask for a
review, see the changes word by word, and publish with one click. If the live wiki changed in the
meantime, GitQuire combines the changes and asks only where the same text changed in both places.
Under the hood a draft is a branch and a pull request, so nothing is lost and everything stays in Git.

### 🔍 Review inside GitQuire

Review a draft in a full-window view: the changed pages word by word, threads next to the passage
they are about, and suggested wording that anyone in the draft can accept. Reviewers finish with
Comment only, Approve or Ask for changes; an approval of an earlier version shows as such, and the
author can ask a reviewer to look again. The threads are mirrored with the pull request on GitHub or
Forgejo, so people who review there join the same conversation, and open pull requests made outside
GitQuire can be reviewed too. A wiki can require approvals before publishing. See
[Reviews](./docs/content/gitquire/reviews.mdx).

### 🔗 Links that stay correct

`[[Meeting Notes 2026]]` wiki links, a backlinks panel, and links rewritten automatically when a
page is renamed or moved. Links to a heading (`[[Page#Heading]]`) follow when the heading is
renamed, whether in the editor, in source mode, by an AI agent or in a Git pull. A broken-links list shows every link to a page that doesn't exist and
where it comes from. Typed links (`supersedes:: [[Decision 9]]`, or a property such as
`blocks: "[[Task B]]"`) say how pages relate and show up in links, backlinks and the graph.

### 📎 PDFs in pages

Drop a PDF into a page: it is stored in the repository beside the page and shows as a thumbnail
of its first page, or in full with one click. Search finds words inside PDFs and opens the file at
the right page, and AI assistants can read them. In the Markdown it stays an ordinary link. See
[Files and PDFs](./docs/content/features/files-and-pdfs.mdx).

### 💬 Comments inside the file

Select text and choose **Comment** (or press ⌥⌘Y, Alt+Shift+Y on Windows and Linux) to start a thread. Reply, `@mention` teammates
and resolve when done. Each thread is a plain Markdown footnote: a small mark after the commented passage, and the thread at the end of the page. GitHub,
Obsidian and other Markdown tools show it as a footnote, people and agents can read and write it
without GitQuire, and it travels through branches and pull requests and diffs cleanly:

```markdown
The quarterly numbers[^c-7f3a] look good.

[^c-7f3a]: 💬 on "quarterly numbers"

    - **@alice** · 2026-11-14 10:32 — Where do these come from?
    - **@bob** · 2026-11-14 11:02 — From the Q3 controlling export.
```

Resolving a thread removes its mark and footnote; the Git history keeps both. The full rules are in
[Comment format](./docs/content/gitquire/comment-format.mdx). Pages with the older hidden
`<!-- gitquire-comments v1 … -->` block are still read and switch to footnotes the next time
they are saved.

### 🔔 Mentions that reach people

An **@** inbox in the header lists every comment thread and open action item where someone mentioned
you, and a second tab lists where you are named in the text of a page. Mentions can also
go out by email (after the address is confirmed) or be posted to a Slack, Teams, Discord,
Mattermost or Rocket.Chat channel, which each wiki's admins can choose.

### 🗂️ Pages as objects

Give a page frontmatter and it becomes an object you can list. No schema: a page has whatever
properties you give it.

```markdown
---
type: task
status: Doing
owner: alice
due: 2026-12-01
---

# Rework the landing page

- [ ] Draft the copy @bob
- [x] Collect screenshots
```

The **Views** button shows them as a filterable, sortable **table**, a drag-and-drop **board** grouped by
any property (moving a card commits the change in your name), and an **action items** list of
every checkbox across the wiki, grouped by page, due date or person. Ticking an item there writes
`[x]` into the page, committed in your name, with undo. A due date goes in the item:
`- [ ] Send the notes @bob due: 2026-12-01`.

A **timeline** lists pages with a date property, such as meeting notes, newest first by month, with
attendees, decisions (a list under a "Decisions" heading, or lines starting with `Decision:`) and
open action items. **New meeting note** creates `meeting-notes/<today>.md`.
A **mentions** tab lists every `@mention` in the text of the wiki's pages, for you or anyone.

**Save as page** stores the open view as a page in `views/` with a `gitquire-view` block, which
shows the view live; the block works in any page:

````markdown
```gitquire-view
view: board
filter: type = task
group: status
```
````

On a page with a view, the graph in the side pane shows the pages the view lists, joined to the
page, with the links between them.

### 📱 Phones and tablets

A formatting toolbar above the on-screen keyboard, and installable as a home-screen app.

### ✨ AI chat with your own key

Chat with Claude or Mistral in a side pane: it searches and reads the wiki and, when you ask,
writes, edits or deletes pages as you. Each person adds their own API key and pays the provider
directly, or brings their own AI server; you can also offer one, such as Ollama, to everyone. Chats
stay private to each person for 90 days and can be saved as a page. It knows GitQuire's page features, so it can add a
view, a mirror or typed links when you ask.

### 🤖 Bring your own AI agent

Each person connects their own Claude (or other MCP-capable) agent with a personal token, or
adds GitQuire as a connector in Claude on the web and on phones, or in Mistral's Le Chat. Agent edits show up live and are
committed with that person as the author. Agents also see a page's open comment threads, so
"@claude, tighten this paragraph" in a comment is a request your agent picks up.

### 🔒 Self-hosted and signed in with your Git host

One Docker container with a `/data` volume serves any number of wikis from GitHub, a Forgejo
server, or both. Everyone signs in with their account on the host; whoever can write to a wiki's
repository can use the wiki, and loses access when they lose repository access.
A [server status page](./DEPLOY.md#server-status-page) shows administrators memory, running and
sleeping wikis, drafts, failed pushes and busy answers without a shell.

Load-tested on 2 vCPU / 4 GB (November 2026): 20 people typing in one page, 25 people in one
wiki, a wiki of 1,000 pages and 10 drafts in use, with no edit lost; above about ten open wikis
the server answers "busy" instead of running out of memory. Details and sizing: [DEPLOY.md](./DEPLOY.md#sizing).

## How it compares

| Tool | Data lives in | Git-native | Live editing | Self-host |
| --- | --- | --- | --- | --- |
| **GitQuire** | Your Git repo on GitHub or Forgejo | Yes | Yes | Yes (only) |
| Notion | Notion's cloud | No | Yes | No |
| Confluence Cloud | Atlassian's cloud | No | Yes | No (Data Center no longer sold to new customers) |
| Outline | Outline's cloud or your PostgreSQL | No | Yes | Yes |
| Wiki.js | Your PostgreSQL, optional Git sync | Partly | Yes | Yes |
| BookStack | Your MySQL | No | Unclear | Yes |
| Docmost | Your PostgreSQL | No | Yes | Yes |
| Obsidian + Obsidian Git | Files on each device, synced via Git | Yes | No | No server needed |

As of December 2026. Formats, comments, AI access, prices, licenses, sources and when another tool
fits better: [How GitQuire compares](./docs/content/gitquire/compare.mdx).

## Quick start

```bash
docker run --rm -p 8080:8080 \
  -v gitquire-data:/data \
  ghcr.io/docdru/gitquire:latest
```

Open http://localhost:8080. Until a Git host is configured, it shows a set-up page that names the
settings still missing (`GITQUIRE_EXTERNAL_URL`, `GITQUIRE_SESSION_SECRET`, `GITQUIRE_HOSTS` and the
host's own `GITQUIRE_HOST_<KEY>_…`) and the callback address to register at the host. Register
GitQuire at GitHub or Forgejo as [DEPLOY.md](./DEPLOY.md#quick-start) describes, write the settings
into a `gitquire.env` file (start from
[`deploy/gitquire.env.example`](./deploy/gitquire.env.example)) and start it again with them,
either with [`deploy/compose.yaml`](./deploy/compose.yaml) (`docker compose up -d`) or with
`docker run`:

```bash
docker run --rm -p 127.0.0.1:8080:8080 --stop-timeout 60 --env-file gitquire.env \
  -v "$PWD/app.pem:/run/secrets/app.pem:ro" \
  -v gitquire-data:/data \
  ghcr.io/docdru/gitquire:latest
```

(`app.pem` is the GitHub App's private key; leave that line out for Forgejo.) Then sign in and
choose **Add a wiki**. To try it on your own computer, set
`GITQUIRE_EXTERNAL_URL=http://localhost:8080` and always open exactly that address.

GitQuire runs only in this Docker image (one Linux container, the wikis in the `/data` volume); it
is not installed directly on a computer. Sign-in with the Git host is always on; there is no mode
without it. **[DEPLOY.md](./DEPLOY.md)** covers setting up GitHub and Forgejo, adding wikis,
email and chat notifications, AI agent access and upgrades.

## Roadmap

Done:

1. **Shared server in Docker** with CI and a published image.
2. **GitHub sign-in**, live editing on the default branch, per-user commit authorship.
3. **Drafts**: each person works on the live wiki or in a draft of their own; review requests with
   mentions, word-by-word changes, publish, and merging in live changes (branches and pull requests
   underneath).
4. **Comments stored in the Markdown files**: threads, editing, simultaneous comments, a mention
   inbox, email and chat notifications.
5. **Mobile**: toolbar above the keyboard with a touch link picker, installable as a home-screen
   app.
6. **Linking**: naming rules, rename rewrite, backlinks, a broken-link list, and optional typed
   links (`supersedes:: [[Decision 9]]` or a property) shown in links, backlinks and the graph.
7. **Pages as objects**: table, board and action items from frontmatter and task lists.
8. **More views**: a timeline of dated pages, ticking off action items with due dates, and saved
   views as pages.
9. **Several wikis and Git hosts**: one front door serves any number of wikis from GitHub and a
   Forgejo server, each person sees only the wikis they can write to, and one AI connection per host
   reaches all of them.
10. **Files and PDFs**: PDFs shown in pages, found by search and read by AI assistants.
11. **Pull request review**: drafts reviewed fully inside GitQuire, with threads, suggested changes
    and verdicts mirrored with the pull request on GitHub or Forgejo, and an optional approval rule
    for publishing.

What each release changed is in the [changelog](https://docdru.github.io/GitQuire/docs/gitquire/changelog).

What comes next depends on feedback.

Ideas and bug reports are welcome in [Issues](https://github.com/docdru/GitQuire/issues).

## Development

```bash
pnpm install
pnpm run check
pnpm --filter @gitquire/app run dev
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) and [AGENTS.md](./AGENTS.md) for the repository layout and
conventions.

## Credits and license

GitQuire started as a fork of [OpenKnowledge](https://github.com/inkeep/open-knowledge) by
Inkeep, Inc., keeps its history, and is now developed independently. The original README is in
[UPSTREAM-README.md](./UPSTREAM-README.md). Parts of the GitHub, branch, PR and comment features
are adapted from [GitMarkdown](https://github.com/pooriaarab/gitmarkdown) by Pooria Arab (MIT).

GitQuire is licensed under the [GNU General Public License v3.0 or later](./LICENSE), like
OpenKnowledge. GitQuire is not affiliated with or endorsed by Inkeep.
