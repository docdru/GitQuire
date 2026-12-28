# GitQuire: review a draft inside GitQuire — plan

Written 2026-12-08 against `main` at 1.4.0, before building. Status: **decided, building** (answers in section 7). Previews (light and dark, from `mockup.html`) are in the owner's project files. This file is the in-repo copy of the plan; the Stage 0 findings (section 8 and 9) and the review API contract (section 10) were added by WP0.

This is the README's "Next" item: *"Pull request review: GitHub review comments shown as page threads, or reviewing fully inside GitQuire."* The plan does both: people review a draft fully inside GitQuire, and what reviewers write on the pull request on GitHub or Forgejo shows up in the same place.

## 1. What exists today (checked in the code)

- **Drafts** (`packages/server/src/gitquire/drafts/`): a draft is `draft/<slug>`; "Ready for review" opens a pull request with GitQuire's token (`DraftRemote.openReview`, GitHub App or the Forgejo wiki token); Publish squashes onto the live branch and closes the PR; a 2-minute loop notices drafts closed on the host (`setup.ts`, `FOLLOW_REMOTE_MS`).
- **Verdicts**: Approve / Ask for changes with a note, one per person, stored only in GitQuire's state file (`drafts.json`, `DraftRecord.reviews`). Nothing goes to the host, nothing comes back from it, and a verdict does not notice that the draft changed afterwards.
- **Changes dialog** (`app/.../gitquire-drafts/DraftChangesDialog.tsx`): word-level diff per page, read-only. No way to comment on a change.
- **Comments on a passage** in a draft are ordinary page comments (footnote threads), so they are written into the page and get published with it.
- **Remote kinds**: `github`, `forgejo`, and `git` (plain Git, no pull requests; `openReview` returns nothing).
- No webhooks; GitQuire polls.

What is missing for real review: comments on the *change* (not the page), threads that reviewers on GitHub/Forgejo can join, verdicts that go stale when the draft changes, suggested edits, a publish step that shows where the review stands, and pull requests that were not opened by GitQuire.

## 2. The experience (see previews)

1. **Review view** (`1-review-view`). "Review" in the draft bar (and the link in the review request) opens a full-window view instead of the Changes dialog: changed pages on the left with a "viewed" tick and thread count, the page with its word diff in the middle, review threads on the right next to their passage. Hover a changed paragraph or select words to **Comment** or **Suggest a change**. Threads from GitHub/Forgejo carry an "on GitHub" tag; replies go back there. "Changed since your last look" marks pages that changed after you last viewed them.
2. **Finish review** (`2-finish-review`). Comments are sent at once (no pending batch). Finishing picks Comment only / Approve / Ask for changes plus a note. The verdict is posted to the PR as a comment that names the person.
3. **Suggested change**: the reviewer writes the new wording; anyone in the draft can **Accept** (applies it to the draft, as an edit by the person accepting, with the suggester as co-author) or **Reject**. On GitHub it appears as a `suggestion` block.
4. **Publish with checks** (`3-publish-checks`). Approvals, who asked for changes (and whether the draft changed since), open threads. A per-wiki setting can require N approvals; by default anyone can still publish, with "Publish anyway".
5. **Drafts and reviews** (`4-drafts-and-reviews`): the "All drafts" dialog becomes a page with "Waiting for me", review state on each card, and a column **Proposed on GitHub/Forgejo** for open PRs that change pages but were not made in GitQuire.
6. **Phone** (`5-phone`): one page at a time, threads in a bottom sheet.
7. **Verdicts go stale**: an approval given before the draft changed shows as "approved an earlier version"; the author can ask the reviewer to look again.

## 3. Requirements

| # | Requirement |
| --- | --- |
| V1 | Review threads are never written into page files. Page comments (footnotes) keep working as today, in drafts too |
| V2 | Everything works on a plain-Git remote without pull requests; only the host mirror is missing there |
| V3 | GitHub or Forgejo being down or slow never blocks commenting in GitQuire; changes queue and retry, the thread shows "not yet on GitHub" |
| V4 | GitQuire never makes a host approval that counts toward branch protection on a person's behalf (decision Q4) |
| V5 | Each comment exists once on each side: an echo of GitQuire's own post is never imported again; edits and deletes follow |
| V6 | A thread stays attached when the draft changes later (quote with prefix/suffix, then line remapping); when the passage is gone it shows "outdated" with the old text |
| V7 | Only people who can open the wiki see review content and Proposed PRs, through the same access gate as pages |
| V8 | Agents may read, comment, reply and suggest; they do not resolve, approve or publish |
| V9 | A draft without review activity looks and behaves as today; existing verdicts in `drafts.json` are kept and shown |
| V10 | Fork PRs are read-only in GitQuire: no push to another repository, ever |

## 4. Data and host mapping (draft; confirmed by WP0)

```ts
interface ReviewThread {
  id: string;                 // GitQuire id, 'r-' + 6 hex
  draft: string;              // slug, or 'pr-<number>' for a Proposed PR
  path: string;               // page file
  anchor: { quote: string; prefix: string; suffix: string; side: 'new' | 'old';
            lines?: [number, number]; atSha: string };
  suggestion?: { replace: string; status: 'open' | 'accepted' | 'rejected' };
  comments: { id: string; login: string; at: string; body: string; editedAt?: string;
              host?: { id: number; url: string } }[];
  resolved?: { by: string; at: string };
  host?: { threadId: string; pull: number; synced: 'yes' | 'pending' | 'failed' };
  outdated?: boolean;
}
interface Verdict { login: string; verdict: 'approved' | 'changes' | 'comment'; note: string;
                    at: string; atSha: string; source: 'gitquire' | 'host' }
```

- Stored per wiki in GitQuire's local state (`.gitquire/local/gitquire/reviews.json`, one file, versioned), next to `drafts.json`. The host PR is the long-term record after publishing (Q2).
- **GitHub** (REST, App with Pull requests: write, already required): comment on lines `POST /pulls/{n}/comments` (`line`, `start_line`, `side`), reply `/comments/{id}/replies`, verdict as an issue comment or `COMMENT` review, resolve via GraphQL `resolveReviewThread` with the installation token, read threads and resolved state via GraphQL `reviewThreads`. Suggested change = a ```` ```suggestion ```` block. Confirmed by WP0 (section 9) with an app installation token; only lines in the diff can be commented (else a file comment), and GitHub reports outdated threads and remaps moved ones itself.
- **Forgejo 15**: `POST /repos/{o}/{r}/pulls/{i}/reviews` with `comments[{path, body, new_position, old_position}]`, list `GET .../reviews` and `.../reviews/{id}/comments`. Confirmed by WP0 (section 8): replies via `POST .../reviews/{id}/comments`; no resolve and no suggestion support in the API, so GitQuire keeps that state locally and writes a plain reply; edits need `write:issue`.
- Paragraph ↔ line: the word diff is built from paragraphs of the Markdown source, so each paragraph has a line range; a selection maps to the lines of its paragraph. A host comment on lines maps to the paragraphs covering them, highlighted by quote where it has none.
- Comments posted by GitQuire start with `**@login** (via GitQuire):` and carry a hidden `<!-- gq:r-xxxxxx -->` marker so echoes are recognised (V5).

## 5. Work packages (one topic per PR, into a feature branch `pr-review`; the maintainer merges it into `main`)

| WP | Topic | Area (main files) | Needs | Size |
| --- | --- | --- | --- | --- |
| **WP0** | Host check: what GitHub and Forgejo 15 really do with line comments on `.md` files, replies, resolve, suggestion blocks, `COMMENT` reviews, outdated comments after a new push, rate limits. Forgejo as a `prototypes.yml` job; GitHub on the test repo from Q9. Findings into `plans/pr-review.md` (this plan, moved into the repo) | `.github/prototypes/`, `plans/` | — | S |
| **WP1** | Review model and API: `ReviewThread`/`Verdict` types in `server/.../reviews/`, mirrored by the app in `reviews-api.ts` (see the contract, section 10), `reviews.json` store, endpoints (list, comment, reply, edit, delete, resolve, verdict, viewed marks), verdict `atSha` and "changed since", migration of `DraftRecord.reviews`. No host calls | `server/.../drafts/`, new `reviews/` | — | M |
| **WP2** | Host mirror: `DraftRemote` gains review methods for GitHub and Forgejo (from WP0), sync loop (piggybacks on the 2-minute follow loop, plus right after each action), queue and retry (V3), echo marker (V5), anchor remapping on new draft commits (V6); `git` remote is a no-op | `drafts/remote.ts`, `github-pulls.ts`, `forgejo-pulls.ts`, new `reviews/sync.ts` | WP0, WP1 | L |
| **WP3** | Review view: full-window view from the draft bar and review links (`?review=<slug>`), page list with viewed ticks, word diff reused from `draft-diff`, threads column, comment composer on paragraph or selection, phone layout with bottom sheet. Replaces the Changes dialog | `app/.../gitquire-review/` (new), `DraftBar.tsx` (button only) | WP1 types (can start on fixtures) | L |
| **WP4** | Verdicts and notifications: Finish review dialog, stale verdicts, "Ask to look again", draft bar and overview show review state; inbox, email and chat for new review comments, replies and verdicts (reusing `review-mentions.ts`, `mention-mailer.ts`, `chat-notifier.ts`) | `DraftDialogs.tsx`, `DraftBar.tsx`, `mentions.ts`, `review-mentions.ts` | WP1 | M |
| **WP5** | Suggested changes: create from a selection, Accept applies the text to the draft through the draft's editor process (same path as an agent edit, so open editors update), co-author line, Reject; host `suggestion` blocks both ways (where WP0 says the host supports them) | `reviews/`, draft internal edit API, `gitquire-review/` | WP1, WP3; host part after WP2 | M |
| **WP6** | Publish checks and the approval rule: publish dialog with checks, per-wiki setting "Approvals needed before publishing" (0 = as today), enforced on the server's publish endpoint too; final PR comment summarising the review | `drafts/service.ts` (publish), `settings-admin.ts`, `DraftDialogs.tsx` | WP1, WP4 | S |
| **WP7** | Agents: review threads on `/mcp` (read, comment, reply, suggest; V8) folded into the existing `workspace`/comment tools rather than a new tool (fits the pruning work); `AGENTS.md` section and the comment rules | `server/.../mcp` tools, `agents-file.ts` | WP1 | S |
| **WP8** | Proposed PRs from the host: list open PRs that change pages and are not `draft/*` (fork or same repo), review them in the review view, "Open as draft" adopts a same-repo branch; forks stay review-only (V10); publish of an adopted PR merges through the host | `drafts/remote.ts`, `drafts/service.ts`, `DraftsOverviewDialog.tsx` → page | WP2, WP3 | L |
| **WP9** | Docs and end-to-end: docs page "Reviews", `drafts.mdx`, `forgejo.mdx` (scopes), README "Next" → features, a Forgejo end-to-end row in `h5_forgejo.py` (comment in GitQuire → on Forgejo → reply on Forgejo → back in GitQuire), release notes draft | `docs/`, `README.md`, `.github/prototypes/` | all | S |

### What runs side by side

| Wave | In parallel | Why it can |
| --- | --- | --- |
| A (at "go") | **WP0, WP1, WP3** | WP0 only touches prototypes; WP1 is server and core; WP3 is a new app folder built on the types in section 4 with fixtures. Contract: the section 4 types, frozen by WP1's first commit |
| B (WP1 in the feature branch) | **WP2** (also needs WP0), **WP4, WP7** | Different modules: host remote, dialogs and notifications, MCP tools. WP4 and WP3 both touch `DraftBar.tsx`: WP3 adds only the Review button, WP4 owns the rest |
| C | **WP5, WP6** | Suggestions vs. publish; both on top of WP1–WP4 |
| D | **WP8, WP9** | Proposed PRs need sync and the view; docs last |

Up to three agents at once in each wave, nine PRs in total. Long runs on GitHub checks from the pushed branch; no force-pushes (merge the base in); each PR with "Context for the reviewer"; agents do not merge.

## 6. Out of scope (for now)

- Review of non-page files (images, PDFs): listed as "changed", no line comments.
- Per-folder "always via draft" rule (from the drafts concepts, still not built).
- A button that asks an AI to review a draft; the MCP access in WP7 lets any assistant do it on request.
- Webhooks instead of polling.

## 7. Questions for the maintainer (recommendation in bold)

Answered 2026-12-08: **Q9** test repo `test-gitquire` (throwaway branch and PR, closed afterwards). **Q10** full-window review view, as previewed. **Q1–Q8** as recommended (bold options). Plan is final; waiting for the go.

1. **Reading**: review drafts fully inside GitQuire *and* mirror threads with the PR on GitHub/Forgejo. **Yes, both** / only inside GitQuire / only show GitHub comments as page threads.
2. **Where review threads live**: **GitQuire's state plus the host PR as the lasting record** / as footnote threads in the draft's pages, removed at publish (everything in Git, but noisy in the diff and lost after squash) / GitQuire only.
3. **Who posts on GitHub/Forgejo**: **GitQuire's app or bot, starting with "@anna (via GitQuire):"** / each person's own account (GitQuire would have to keep each person's token, which it deliberately does not do today).
4. **Approve on the host**: **posted as a comment, never as a real approval** (so a bot cannot satisfy branch protection) / a real approval by the app.
5. **Publish rule**: **per-wiki setting, default 0 approvals, warnings with "Publish anyway"** / always at least one approval / hard block while threads are open.
6. **Suggested changes**: **include; anyone in the draft can accept** / include, only the draft's author accepts / leave out.
7. **PRs not made in GitQuire** (WP8): **include, as the last wave; forks review-only** / leave out.
8. **Agents**: **may comment, reply and suggest on reviews; never resolve or approve** / read only.
9. **Host check (WP0) on GitHub** needs a real pull request with line comments. **A throwaway branch and PR in a test wiki repo you name, closed afterwards** / in `docdru/GitQuire` itself.
10. **Previews**: is the review view direction right (full window, threads on the right), or should review happen inside the normal editor with the diff shown inline?

## 8. Stage 0 findings: Forgejo 15

Observed in GitHub Actions, job `forgejo-review` of `.github/workflows/prototypes.yml` (script `.github/prototypes/review_rows.py`), against `codeberg.org/forgejo/forgejo:15`, which reported **15.0.12+gitea-1.22.0**. Setup: private repository `team/notes` with three Markdown pages, a draft branch pushed and the pull request opened by `gitquire-bot` with a token limited to that repository and scoped `write:repository` only (as a wiki's token is today), a human reviewer `bob`, and a second pull request opened by `alice`. Every row below ran on that limited token unless it says otherwise. The job is not part of `ci-ok`; its step summary repeats the raw rows.

### What the API offers

- Endpoints for reviews: `GET,POST pulls/{n}/reviews`; `GET,POST,DELETE pulls/{n}/reviews/{id}`; `GET,POST pulls/{n}/reviews/{id}/comments`; `GET,DELETE pulls/{n}/reviews/{id}/comments/{cid}`; `POST .../dismissals`, `.../undismissals`; `requested_reviewers`. Nothing for resolve, threads, conversations or suggestions.
- `CreatePullReviewComment` has only `path`, `body`, `new_position`, `old_position`. `PullReviewComment` returns `id, body, user, path, position, original_position, commit_id, original_commit_id, diff_hunk, html_url, pull_request_review_id, pull_request_url, resolver, created_at, updated_at`. There is no conversation id, no side field, no line range, no `outdated`/`invalidated` field. `PullReview` returns `id, state, body, user, commit_id, official, stale, dismissed, comments_count, html_url, submitted_at, updated_at, team`.

### Rows

| Row | Checked | Result | What WP2 must do |
| --- | --- | --- | --- |
| RV1 | `COMMENT` review with one line comment on a changed new line (`new_position: 5`) | 200. Read back: `path`, `position: 5`, `original_position: 0`, `user` = bot, `html_url` `…/pulls/1#issuecomment-<id>`, `pull_request_review_id` | Post each GitQuire thread as its own `COMMENT` review with one comment; store `pull_request_review_id` (the thread) and the comment `id`. `html_url` is the link to show |
| RV2 | Line comment on a removed line (`old_position: 7`, `new_position: 0`) | 200; read back `position: 0`, `original_position: 7` | Side is not a field: `position > 0` = new side, `position == 0 && original_position > 0` = old side |
| RV3 | Context line, a line outside every hunk, GitHub range fields, both positions, a file not in the PR, an added file, empty bodies | All 200: context line kept; a line **outside every hunk** (`new_position: 30`) is accepted but reads back as `position: 32` (the old-file line number, 2 lines were removed above it); `start_line`/`line`/`side` are silently ignored, **no multi-line ranges**; with both `new_position` and `old_position` set, the old side wins; a comment on **`c.md`, which the PR does not change, is accepted**; added file fine; a review with neither body nor comments is refused (422), but a line comment with an empty body is accepted | Anchor host comments to one line only, the last line of the paragraph's range, new side unless the paragraph was removed; send only lines inside the diff's hunks and only for changed files (Forgejo does not check); never send both positions; never trust a host `position` for a line outside the hunks; keep `ReviewAnchor.lines` and the quote in GitQuire only |
| RV4 | Review events by the bot | On the PR the bot opened itself (every GitQuire draft PR): `COMMENT` 200, `REQUEST_CHANGES` **422 "reject your own pull is not allowed"**, `APPROVED` **422 "approve your own pull is not allowed"**. On alice's PR: `COMMENT` 200 (`official: false`), `REQUEST_CHANGES` 200 (`official: true`) | Post verdicts only as `COMMENT` reviews (or issue comments, see RV11), never as `APPROVED`/`REQUEST_CHANGES` (decision Q4, and on GitQuire's own PRs they are refused anyway). Map host `APPROVED`/`REQUEST_CHANGES`/`COMMENT` reviews by people to `Verdict` with `source: 'host'` |
| RV5 | Reading back | `GET reviews`, `GET reviews/{id}`, `GET reviews/{id}/comments` all 200 on the limited token. `GET issues/{n}/comments` and `GET issues/{n}/timeline` are **403** on the limited token (issue scope); with `write:issue` the issue comments list does **not** contain line comments, the timeline only `review` and `pull_push` entries. `commit_id` of a line comment is **the commit that last changed that line** (blame), not the PR head: unchanged lines carry the base commit, changed lines the head at the time; `original_commit_id` is always empty | Sync reads `GET reviews` and then `reviews/{id}/comments` for each review (one call per review; cache reviews whose `updated_at` did not change). Do not use `commit_id` as "the head this was written against"; take the head sha from the PR at posting time and keep it in `anchor.atSha` |
| RV6 | Replying into a conversation | **A conversation is (review, path, line).** `POST reviews/{id}/comments` with `{body, path, new_position|old_position}` of the first comment adds a reply that the web shows inside that conversation (checked in the files view); works on the bot's own review and on **a review a person started** (bob's review 14), all with the limited token. A new review on the same path and line (bob, API) makes a **separate** conversation next to it. The web reply form also adds to the first comment's review. `POST reviews/{id}/comments` with only a body is accepted and stored with `path: ""`, `position: 0` (not shown in the diff) | Reply = `POST reviews/{thread's review id}/comments` repeating the thread's path and position (never body-only). Import: group host comments by `(pull_request_review_id, path, position, original_position)`; that tuple is `host.threadId`. A person's second review on the same line is a new thread |
| RV7 | Resolve / unresolve | No API endpoint (none in the API description; a guessed `.../resolve` is 405). The web route `POST /{o}/{r}/issues/resolve_conversation` refuses a token (303 to sign-in) and works only with a browser session. After bob resolves in the web, the API shows `resolver: bob` **on the first comment of the conversation only**; after unresolve, `resolver: null` | Read resolved state from the first comment's `resolver` (host → GitQuire). GitQuire → host: cannot resolve on Forgejo; keep `resolved` locally and post a plain reply ("Resolved in GitQuire by @login") so people on Forgejo see it. Do not use the web route |
| RV8 | Edit and delete | Edit: only `PATCH /repos/{o}/{r}/issues/comments/{id}`, which needs **`write:issue`** (limited token: 403 "token does not have at least one of required scope(s): [write:issue]"); with `write:issue` 200, `updated_at` changes, `GET reviews/{id}/comments` shows the new body. A repository-limited token with `write:repository` + `write:issue` can be made and works. Delete: `DELETE pulls/{n}/reviews/{id}/comments/{cid}` works with the limited token (204); `DELETE pulls/{n}/reviews/{id}` deletes a whole `COMMENT` review (204). The bot as a writer **may edit and delete other people's comments** (200/204) | Edits need the wiki token to also carry `write:issue` (see RV11); without it, fall back to deleting and re-posting the comment (reply position is kept by RV6) and mark it edited. Detect host edits by `updated_at > created_at`. GitQuire must itself restrict edit/delete to the comment's own author (the contract's "own comments only"), Forgejo will not |
| RV9 | ```` ```suggestion ```` block in a comment | Stored byte for byte; rendered as an ordinary code block (`language-suggestion`), no apply button, no API to apply | Forgejo has no suggestion support: WP5 posts the block for readers and keeps accept/reject in GitQuire only; host `suggestion` blocks can still be imported as suggestions by parsing the body |
| RV10 | A new commit changes a commented line | After the push: the comment on the changed line keeps `position: 5` and its old `commit_id`; **no outdated flag in the API**; it disappears from the web files view (also with `?show-outdated=true`/`?show_outdated=true`), still shown on the Conversation tab. A comment on an unchanged line whose line moved (b.md line 5 → 6, a line was inserted above) **keeps `position: 5` and is shown at the wrong line**. All earlier reviews read `stale: true`. A new comment after the push gets the new head as `commit_id` | GitQuire computes outdated itself (V6): remap anchors by quote/prefix/suffix against the new head, never trust the host position after a push. Use review `stale` only as a hint. When a thread's paragraph moved, its replies still go to the old review and position (RV6), which is what Forgejo groups by |
| RV11 | Token scopes (limited to one repository, `write:repository` only) | Works: push branch, open PR, list files, create reviews and line comments, reply into reviews (own and others'), list reviews and comments, delete comments and reviews, approve someone else's PR. Fails 403 for `write:issue` routes: issue comments on the PR (a verdict as a comment), `GET issues/{n}/comments`, `GET issues/{n}/timeline`, `GET/PATCH issues/comments/{id}` (edit). Other repositories: 404. A token limited to the repository with `write:repository` + `write:issue` can be created and both edit and issue comments then work | Ask administrators for `write:repository` **and `write:issue`** on the per-wiki token (WP9 updates `forgejo.mdx`); detect a missing `write:issue` by the 403 message and degrade: verdicts as `COMMENT` reviews instead of issue comments, edits as delete + re-post |
| RV12 | Does a bot approval count | Branch protection on `main` with 1 approval and no allow-list: merge without approval 405 "Does not have enough approvals"; bot `APPROVED` on alice's PR with the limited token → 200, `official: true`; the merge then succeeds | Confirms V4: an `APPROVED` review by the bot satisfies branch protection, so GitQuire must never send `APPROVED` on someone's behalf |
| RV13 | Echo marker | `<!-- gq:r-xxxxxx -->` kept byte for byte in the API body and hidden in the rendered HTML | Use the marker as planned (V5); match it in the body of every imported comment |

Not measured: rate limits (no call in the run was refused for its rate; a default Forgejo was used), and pending reviews (`event: PENDING` then submit), which GitQuire does not need because comments are sent at once.

## 9. Stage 0 findings: GitHub

Observed on 2026-12-08 in the owner's private test wiki `docdru/test-gitquire` (Q9), with a throwaway GitHub Actions workflow on a branch `check/pr-review-runner` (Python, standard library only). The token was the workflow's `GITHUB_TOKEN` with `permissions: contents: write, pull-requests: write` and nothing else: an installation token of the `github-actions` GitHub App, the closest stand-in for GitQuire's App installation token (same REST and GraphQL rules for apps; GraphQL works with it). The workflow pushed a branch `check/pr-review-change` with two commits (`rabbit-story.md` modified: line 12 replaced, lines 33-35 replaced; `check-pr-review-page.md` added, copied from `newmeeting.md`), ran the rows on the pull request, pushed a third commit, then closed the pull request and deleted the branch. `main` was not touched (checked before and after).

The repository keeps the default setting "Allow GitHub Actions to create and approve pull requests" off, so the workflow could not open the pull request (403 "GitHub Actions is not permitted to create or approve pull requests"). The throwaway PR #6 was therefore opened by `docdru` (a person) and every other row ran on the app token. That setting applies to `github-actions` only, not to other GitHub Apps; on GitQuire's real App the PR is opened by the App itself (its own PR).

### Rows

| Row | Checked | Result | What WP2 must do |
| --- | --- | --- | --- |
| RG1 | Line comment on a changed new line, `POST pulls/{n}/comments {commit_id, path, line: 12, side: RIGHT}` | 201. Read back: `line: 12`, `original_line: 12`, `side: RIGHT`, `position: 5` (diff position), `subject_type: line`, `commit_id` = head, `html_url` `…/pull/6#discussion_r<id>`, and a **new `pull_request_review_id` per comment** (each single comment is its own `COMMENTED` review) | Post a GitQuire thread's first comment with `line`/`side` (never `position`, which is deprecated); store the comment `id` (REST) and the thread's GraphQL node id (RG13). The review id carries no meaning |
| RG2 | Removed line, `line: 12, side: LEFT` | 201; `side: LEFT`, `line`/`original_line` are old-file line numbers | `anchor.side: 'old'` maps to `side: LEFT` with the old line number. A side field exists, unlike Forgejo |
| RG3 | Multi-line range `start_line: 33, line: 35, start_side: RIGHT` | 201; `start_line: 33`, `line: 35`, `start_side: RIGHT`; GraphQL `startLine: 33, line: 35` | Send a paragraph's line range as `start_line`..`line` (V3). Single-line comments read back `start_line: null` in REST but `startLine` = `line` in GraphQL |
| RG3b | Range spanning two hunks (`start_line: 12, line: 35`) | **201, accepted in this run** (GitHub Actions token; lines 12 and 35 were in two separate hunks). GitHub's REST docs say `start_line` must be in the same hunk as `line`, so this is unconfirmed for GitQuire's App and may change | WP2 keeps ranges inside one contiguous run of diff lines, and on a 422 for a range falls back to a single-line comment, then to a quoted file comment |
| RG4 | `subject_type: file` on the added page, no line | 201; reads back `subject_type: file`, `line: 1`, `position: 1`; GraphQL `subjectType: FILE`, `startLine: null` | A thread on a whole page (no anchor lines) maps to `subject_type: file`; on import, `subjectType: FILE` means "page comment", ignore its `line` |
| RG5 | Line 60 outside every hunk; `test.md`, not in the PR; unchanged context line 10 inside a hunk | Outside hunk: **422** Validation Failed (`pull_request_review_thread.line`). File not in PR: **422** (`pull_request_review_thread.path`, `invalid`). Context line: 201 | Only lines that are in the diff (changed or context, about 3 lines around each change) can be commented. A paragraph outside the hunks must fall back to a `subject_type: file` comment that quotes the passage. Forgejo accepted all of these (RV3) |
| RG6 | Reply, `POST pulls/{n}/comments/{id}/replies {body}` | 201; the reply carries `in_reply_to_id` = root, the root's `path`, `line`, `side`, and again its own new `pull_request_review_id` | Replies go to `/comments/{rootId}/replies`; the thread is the root comment (`in_reply_to_id` absent) plus every comment whose `in_reply_to_id` is the root |
| RG7 | Reply to a reply; `POST pulls/{n}/comments {body, in_reply_to}` | Reply to a reply: 201, but **`in_reply_to_id` is the root**, not the reply (threads are flat). `in_reply_to` on the plain create route: 201, also a reply to the root | Always reply to the root id; group by `in_reply_to_id ?? id` |
| RG8 | Edit `PATCH pulls/comments/{id}`, delete `DELETE pulls/comments/{id}` | Edit 200, `updated_at` > `created_at`, new body. Delete 204, then GET 404. No extra permission needed (`pull-requests: write` covers both) | Edits and deletes work with the App's existing permission; detect host edits by `updated_at > created_at`. GitHub, like Forgejo, does not stop an App from editing other people's comments: GitQuire restricts edit/delete to the comment's own author |
| RG8b | Delete the first comment of a thread that has a reply | 204; the reply survives and **loses `in_reply_to_id`**; GraphQL still shows one thread (same line range) with only the reply in it | Group threads by the GraphQL thread, not only by `in_reply_to_id`; a GitQuire thread whose root was deleted on the host keeps living with the remaining comments |
| RG9 | `POST pulls/{n}/reviews {event: COMMENT, body, comments: [{path, line, side, body}]}` | 200, `state: COMMENTED`, the line comment belongs to that review. A `COMMENT` review with an empty body and no comments: **422** | Verdict `comment` with a note = `COMMENT` review with the note as body; never send it empty |
| RG10 | `APPROVE` and `REQUEST_CHANGES` by the app token on a PR opened by a person | `APPROVE`: **422 "GitHub Actions is not permitted to approve pull requests."** (the repository setting above; a GitHub App that is not `github-actions` is not covered by it). `REQUEST_CHANGES`: **200, `CHANGES_REQUESTED`** by `github-actions[bot]` | An App can post blocking verdicts on someone else's PR; GitHub's documented rule (not checkable here, see below) refuses both on the App's own PR. GitQuire sends verdicts only as `COMMENT` reviews or issue comments (Q4/V4), never `APPROVE`/`REQUEST_CHANGES` on someone's behalf |
| RG11 | ```` ```suggestion ```` block in a line comment | Stored byte for byte; `body_html` (`Accept: application/vnd.github.full+json`) contains GitHub's suggested-change block (`js-suggested-changes-blob`), so people get "Commit suggestion" in the web | WP5 posts suggestions as ```` ```suggestion ```` blocks on the exact lines to replace (single line or `start_line`..`line`); host suggestions are imported by parsing the body. Applying one in the web makes a commit on the branch, which GitQuire sees as a new head (RG15) |
| RG12 | Echo marker `<!-- gq:r-aaaaaa -->` | Kept in `body`, not in `body_html` (hidden) | Use the marker as planned (V5) |
| RG13 | GraphQL `pullRequest.reviewThreads { id isResolved isOutdated isCollapsed path line originalLine startLine originalStartLine diffSide startDiffSide subjectType resolvedBy comments { databaseId replyTo pullRequestReview } }` | Works on the installation token; one thread per root comment, comments listed with REST ids as `databaseId`. **`viewerCanResolve` read `false` for every thread, yet resolve worked (RG14)** | Sync reads threads in one GraphQL query per PR (cost 1) and maps REST comment ids via `databaseId`; store the thread node id in `host.threadId`. Do not gate the resolve button on `viewerCanResolve` |
| RG14 | `resolveReviewThread` / `unresolveReviewThread` with the thread id | Resolve: `isResolved: true`, `resolvedBy: github-actions[bot]`. A reply on a resolved thread: 201 and the thread **stays resolved**. Unresolve: `isResolved: false`, `resolvedBy: null` | Resolve and reopen are real host actions on GitHub, in both directions (V8); `resolvedBy` is the App, so GitQuire keeps "resolved by @login" itself and may add a reply. Replying does not reopen |
| RG15 | New commit: line 12 (commented) changed again, two lines inserted above line 10 | The comment on the changed line: REST `line: null`, `original_line: 12`, `position: 1`, `commit_id` stays the old head; GraphQL `isOutdated: true`, `line: null`, `originalLine: 12`. Comments on unchanged lines **are remapped**: line 10 → 12 and line 34 → 36, `commit_id` = new head, `isOutdated: false`. The LEFT comment stays at old line 12 (base did not change). The file comment stays. Reviews keep their `commit_id` | Use GitHub's `isOutdated`/`line: null` as the outdated flag (V6) and its remapped `line` for threads that moved; GitQuire's own quote re-anchoring is needed only for outdated threads and for Forgejo |
| RG16 | Reply on an outdated thread; new comment with the old `commit_id` | Reply 201 (stays outdated, `line: null`). A new comment sent with the **old** `commit_id` and `line: 34` is accepted and remapped to `line: 36` on the new head | Replies keep working after a push. New comments should send the current head as `commit_id` with lines computed on it; a stale `commit_id` is remapped by GitHub, which can be used when GitQuire's view is one push behind |
| RG17 | Issue comment on the PR (`POST issues/{n}/comments`), edit it, `GET issues/{n}/timeline` | 201, 200, 200 with only `pull-requests: write` (no `issues` permission) | A verdict note as an issue comment needs no extra App permission (unlike Forgejo's `write:issue`, RV11) |
| RG18 | Rate limits | REST: `x-ratelimit-resource: core`, `limit 5000`, about 56 calls used by the run. GraphQL `rateLimit`: `limit 5000`, `cost 1` for the thread query | The thread query costs 1 point; polling it per open PR is cheap. Read `x-ratelimit-remaining` and back off on 403/429 with `retry-after` (secondary limits on content creation were not hit with ~25 writes in a minute) |

Not checked: verdicts on the App's **own** PR (the test PR was opened by a person, because `github-actions` may not open PRs here; GitHub documents that an author cannot approve or request changes on their own PR, so on GitQuire's draft PRs `APPROVE`/`REQUEST_CHANGES` are expected to fail as on Forgejo), whether an App approval counts toward branch protection (no protection on the test repository), and pending reviews. GitQuire's real App was not used: it has no way to run code here; the App should be checked once more by WP2 against `test-gitquire` before the GitHub mirror is switched on.

### GitHub compared with Forgejo 15

| Topic | GitHub | Forgejo 15 |
| --- | --- | --- |
| Thread | Root comment + replies (`in_reply_to_id`), GraphQL thread with a node id | (review, path, line); no thread object |
| Reply | `POST comments/{id}/replies`, always to the root | `POST reviews/{id}/comments` with the same path and position |
| Sides and ranges | `side` LEFT/RIGHT, `start_line`..`line`, `subject_type: file` | Sign of the position only; single lines; no file comments |
| Lines outside the diff, files not in the PR | 422 | Accepted |
| Resolve | GraphQL resolve/unresolve, `isResolved`, `resolvedBy` | No API; resolver read-only on the first comment |
| Suggestion | Real suggested change, apply in the web | Plain code block |
| Outdated | `isOutdated`, `line: null`; unchanged lines remapped by GitHub | No flag; positions not remapped (wrong lines after a push) |
| Edit, delete, issue comments | `pull-requests: write` is enough | Edit and issue comments need `write:issue` |
| Bot verdicts | `REQUEST_CHANGES` on someone else's PR works; `APPROVE` blocked only for `github-actions` by a repository setting | Own PR: refused; someone else's PR: counts toward branch protection |

So WP2 keeps one host interface with two adapters: on GitHub the host is the source of truth for threads, resolved state and outdated (GitQuire only maps), on Forgejo GitQuire computes resolved and outdated itself. GitQuire must check before posting on GitHub that the lines are in the diff and fall back to a file comment with a quote otherwise.

## 10. Review API contract (frozen for wave A)

WP1 (server) and WP3 (app) both build to this. Following the existing drafts convention, the server keeps its types in `packages/server/src/gitquire/reviews/` and the app mirrors them in `packages/app/src/lib/gitquire/reviews-api.ts` (as `drafts-api.ts` mirrors `drafts/model.ts`). A change to this contract is made here first and announced to the other work packages.

All paths are relative to the wiki's address and start with `/api/gitquire/drafts`, so the live process serves them (`servedByLive`). Errors use the same shape as the drafts endpoints.

### Types

```ts
type ReviewSide = 'new' | 'old';

interface ReviewAnchor {
  quote: string;
  prefix: string;
  suffix: string;
  side: ReviewSide;
  lines?: [number, number];
  atSha: string;
}

interface ReviewComment {
  id: string;
  login: string;
  name?: string;
  at: string;
  body: string;
  editedAt?: string;
  host?: { id: number; url: string };
}

interface ReviewSuggestion {
  replace: string;
  status: 'open' | 'accepted' | 'rejected';
  decidedBy?: string;
  decidedAt?: string;
}

interface ReviewThread {
  id: string;
  draft: string;
  path: string;
  anchor: ReviewAnchor;
  suggestion?: ReviewSuggestion;
  comments: ReviewComment[];
  resolved?: { by: string; at: string };
  host?: { threadId: string; pull: number; synced: 'yes' | 'pending' | 'failed' };
  outdated?: boolean;
}

interface Verdict {
  login: string;
  name?: string;
  verdict: 'approved' | 'changes' | 'comment';
  note: string;
  at: string;
  atSha?: string;
  source: 'gitquire' | 'host';
  stale: boolean;
}

interface ReviewState {
  slug: string;
  headSha: string;
  threads: ReviewThread[];
  verdicts: Verdict[];
  viewed: Record<string, string>;
  changedSinceViewed: string[];
}
```

- Thread ids are `r-` plus 6 hex digits; comment ids `rc-` plus 6 hex digits.
- `viewed` maps page path to the draft head sha at which the signed-in person ticked it; `changedSinceViewed` lists paths ticked earlier whose content differs at `headSha`. Both are per person.
- `stale` is true when the verdict's `atSha` differs from `headSha` and the pages changed between them. Verdicts stored before this feature have no `atSha` and are not stale.

### Endpoints

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /api/gitquire/drafts/<slug>/review-state` | | `ReviewState` |
| `POST /api/gitquire/drafts/<slug>/threads` | `{ path, anchor: Omit<ReviewAnchor,'atSha'>, body, suggestion?: { replace } }` | `ReviewThread` |
| `POST /api/gitquire/drafts/<slug>/threads/<id>/comments` | `{ body }` | `ReviewThread` |
| `PATCH /api/gitquire/drafts/<slug>/threads/<id>/comments/<cid>` | `{ body }` (own comments only) | `ReviewThread` |
| `DELETE /api/gitquire/drafts/<slug>/threads/<id>/comments/<cid>` | (own comments only; deleting the last comment deletes the thread) | `{ ok: true }` |
| `POST /api/gitquire/drafts/<slug>/threads/<id>/resolve` | `{ resolved: boolean }` | `ReviewThread` |
| `POST /api/gitquire/drafts/<slug>/review` | existing; `verdict` now also accepts `'comment'` | as today, plus `verdicts: Verdict[]` |
| `POST /api/gitquire/drafts/<slug>/viewed` | `{ path, viewed: boolean }` | `{ viewed, changedSinceViewed }` |

Accepting and rejecting suggestions (`POST .../threads/<id>/suggestion` with `{ decision: 'accept' | 'reject' }`) is WP5 and not part of wave A. WP3 shows the buttons disabled until then.

Agents (requests from `/mcp`) may create threads and comments but get 403 on `resolve` and on `review` (V8).

## 11. Release notes draft

Written by WP9 for the release that brings `pr-review` to `main`, in the form of a section of `docs/content/gitquire/changelog.mdx` (on `main`; it is not on this branch). At release time: put it at the top of the changelog with the version and date, and paste the same text at the top of the GitHub release's generated notes (CONTRIBUTING.md, "Making a release"). The version assumes the next feature release after 1.4.0.

```mdx
## 1.5.0

<date> · [Full release notes](https://github.com/docdru/GitQuire/releases/tag/v1.5.0)

**Review drafts inside GitQuire.** No required upgrade steps. On Forgejo, give each wiki's token
`write:issue` as well as `write:repository`, so GitQuire can edit review comments in place (see
[Forgejo](./forgejo.mdx#reviews-on-forgejo)).

- **Review view.** **Review** in the draft bar opens a full-window view: the changed pages with a
  "viewed" tick, the changes word by word, and review threads next to their passage. Pages that
  changed after you ticked them are marked. On a phone, one page at a time with the threads in a
  sheet.
- **Comments on the change.** Comment on a paragraph or on selected words, reply, edit, resolve.
  Review threads are never written into the pages; threads whose passage changed are marked
  outdated.
- **Suggested changes.** Propose new wording; anyone in the draft accepts it (the suggester becomes
  co-author) or rejects it.
- **Verdicts.** **Finish review** with Comment only, Approve or Ask for changes. An approval given
  before the draft changed shows as "approved an earlier version", and the author can **Ask to look
  again**. Review threads, replies and verdicts reach people in the mention inbox, by email and in
  team chat.
- **GitHub and Forgejo.** Threads, replies and verdicts are mirrored with the draft's pull request,
  posted by GitQuire's app or bot in the person's name ("@anna (via GitQuire):"); comments written on
  the host come back into the same threads. A verdict is never a real approval on the host.
- **Pull requests proposed on the host.** **Drafts and reviews** lists what waits for you and open
  pull requests made outside GitQuire. Review them in the same view; **Open as draft** adopts one
  from the same repository, and pull requests from forks stay review only.
- **Publish checks.** Publish shows approvals, requests for changes and open threads first. A wiki
  can require approvals of the current version (**Approvals needed before publishing**, default 0);
  **Publish anyway** overrides it, and a summary of the review is posted on the pull request.
- **AI assistants** can list review threads, comment, reply and suggest through the `workspace`
  tool, never resolve, approve, accept or publish.

See [Reviews](./reviews.mdx) for the details.
```
