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
- **GitHub** (REST, App with Pull requests: write, already required): comment on lines `POST /pulls/{n}/comments` (`line`, `start_line`, `side`), reply `/comments/{id}/replies`, verdict as an issue comment or `COMMENT` review, resolve via GraphQL `resolveReviewThread` with the installation token, read threads and resolved state via GraphQL `reviewThreads`. Suggested change = a ```` ```suggestion ```` block.
- **Forgejo 15**: `POST /repos/{o}/{r}/pulls/{i}/reviews` with `comments[{path, body, new_position, old_position}]`, list `GET .../reviews` and `.../reviews/{id}/comments`. Replies, resolve and suggestion blocks to be confirmed in WP0; where the API has no answer, GitQuire keeps that state locally and writes a plain reply.
- Paragraph ↔ line: the word diff is built from paragraphs of the Markdown source, so each paragraph has a line range; a selection maps to the lines of its paragraph. A host comment on lines maps to the paragraphs covering them, highlighted by quote where it has none.
- Comments posted by GitQuire start with `**@login** (via GitQuire):` and carry a hidden `<!-- gq:r-xxxxxx -->` marker so echoes are recognised (V5).

## 5. Work packages (one topic per PR, into a feature branch `pr-review`; Daniel merges it into `main`)

| WP | Topic | Area (main files) | Needs | Size |
| --- | --- | --- | --- | --- |
| **WP0** | Host check: what GitHub and Forgejo 15 really do with line comments on `.md` files, replies, resolve, suggestion blocks, `COMMENT` reviews, outdated comments after a new push, rate limits. Forgejo as a `prototypes.yml` job; GitHub on the test repo from Q9. Findings into `plans/pr-review.md` (this plan, moved into the repo) | `.github/prototypes/`, `plans/` | — | S |
| **WP1** | Review model and API: `ReviewThread`/`Verdict` types (in `core` so app and server share them), `reviews.json` store, endpoints (list, comment, reply, edit, delete, resolve, verdict, viewed marks), verdict `atSha` and "changed since", migration of `DraftRecord.reviews`. No host calls | `server/.../drafts/`, new `reviews/`, `core` schemas | — | M |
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

## 7. Questions for Daniel (recommendation in bold)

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

PENDING

## 9. Stage 0 findings: GitHub

Waits for the owner's test repository (Q9 named `test-gitquire`; the GitHub half of WP0 runs there once it is set up for GitQuire's App). Until then WP2 builds the GitHub side from GitHub's documented REST and GraphQL API as written in section 4 and checks it against this repository before the GitHub mirror is switched on.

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
