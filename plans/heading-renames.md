# GitQuire plan: links follow heading renames from every source

Status: decided 2026-12-08 against `main` b8e1e87 (1.4.0); being built as stacked PRs (WP1 #381, WP2 #390, WP3 #391, WP4 #392, WP7 #393, WP6 #394).
Goes into the repo as `plans/heading-renames.md` with the first PR.

## Why

Since #365, when someone renames a heading in the visual editor, links to it (`[[Page#old]]`,
`[[#old]]`, `[text](page.md#old)`, `[text](#old)`) are rewritten to the new heading, in the page
itself (client) and in every other page (`POST /api/rename-heading` → `_performHeadingRename`).

Every other way of changing a heading leaves the links pointing at a heading that no longer
exists (they only get the wavy warning from #364):

| Source | Where the change enters the server today | Covered? |
|---|---|---|
| Visual editor | client plugin `gitquire-links/heading-rename.ts` → `/api/rename-heading` | yes |
| Source mode (CodeMirror, `SourceEditor.tsx`, bound to Y.Text via `yCollab`) | collab update; the Tiptap plugin sees it as a remote change and ignores it | no |
| Agents through MCP `write` / `edit` (also lint fixes) | `applyAgentMarkdownWrite` in `http/agent-write-routes.ts`, `api-extension.ts`, `http/lint-write-routes.ts` | no |
| Git: pushes pulled by sync, published drafts, `git` run by hand | `endHandedGitMove` in `server-factory.ts` (has `oldHead`, `newHead`, `pathsChangedBetween` with `-M`) then `watcher.recheck` | no |

Drafts are their own instances on their own branch, so a rename inside a draft fixes links inside
the draft, and publishing reaches the live wiki as a Git change (row 4).

## Result in short

- One shared detector in `@gitquire/core`: given a page before and after, it returns the heading
  renames (`fromSlug → toSlug`). Conservative: only headings that stayed in the same place among
  the other headings count as renamed; anything else is a delete plus an add, and links to it get
  the existing missing-heading warning.
- One server entry point that applies renames to other pages **and** to the page itself
  (today the page itself is done only on the client).
- Each source calls them at its natural "settled" moment: an agent write (one call = one change),
  source mode (cursor leaves the heading line, or blur, as in the visual editor), a Git move
  (once per pull, comparing the old and new commit).
- Files edited on disk outside GitQuire are not a source: since the 2026-11-16 decision to remove
  file watching, data-folder files change only through GitQuire, Git or the MCP.
- Agents are told in the tool result which pages had links updated, and which links now point to
  a heading that no longer exists.

## Work packages (one topic per PR)

Order: **WP1 first** (small; it fixes the shared API). Then **WP2, WP3, WP4 run side by side**, and **WP7** stacks on WP4,
each branched from WP1's branch (stacked PRs; update stacks by merging the base in, no
force-push). **WP6** can run side by side with WP2–WP4 from the start, it touches only docs and
agent text; it lands last. (There is no WP5: disk edits were dropped, see below.)

### WP1 — Shared detector and same-page rewrite (foundation)

- `packages/core/src/gitquire/heading-renames.ts`: `detectHeadingRenames(before: string, after: string): HeadingSlugChange[]`.
  - Parse headings with the editor's own Markdown parser (ATX and setext, fenced code skipped, frontmatter stripped; a heading inside an HTML comment counts, as it does in the editor) and slug them with the existing `getHeadingSlug` and its duplicate counter, so `-1`, `-2` suffixes match the client.
  - Align the old and new heading lists by slug (longest common subsequence). Between two matched headings, pair the unmatched old and new headings one-to-one **only if** the gap has the same number of headings on each side and the same levels in the same order. Otherwise no rename.
  - Duplicate slugs that shift (`notes-1` becomes `notes`) come out as a batch, which `_performHeadingRename` already handles.
  - Same limits as the client: slug ≤ 500, text ≤ 1000, empty slug never a source or target.
- The text rewriter (`rewriteHeadingLinks` in `server/src/managed-rename-rewrite.ts`) stays in the server: it shares the link grammar with the backlink index and needs server-only parts, and no client needs it because source mode sends `includeSourcePage`. It gains the **same-page** case (`[[#old]]`, `[[ThisPage#old]]`, `[x](#old)`, `[x](this.md#old)`, in the body and in frontmatter), mirroring `rewriteLinksOnPage` in the client plugin.
- `_performHeadingRename(rename, { includeSourcePage, origin })`: when `includeSourcePage` is set, also rewrite the renamed page itself inside the same serialized run. `origin` (`'editor' | 'source-mode' | 'agent' | 'git'`) goes into the commit subject and telemetry. `/api/rename-heading` accepts an optional `includeSourcePage` (default false, so the visual editor keeps doing the page itself) and an optional `origin` of `editor` or `source-mode` only (400 otherwise); `agent` and `git` come from server code calling `_performHeadingRename` directly.
- Tests: a table of before/after pages (rename, rename + move, two renames in one gap, delete + add, swap, split heading, duplicate shift, heading inside code fence, setext), and a parity test that the core slugs equal the client `headingsOf` slugs.
- Copy this plan to `plans/heading-renames.md`.

### WP2 — Agent writes (MCP `write`, `edit`, lint fixes)

- In the three `applyAgentMarkdownWrite` call sites: read the body before the write, after a successful write run `detectHeadingRenames(before, after)`; when non-empty call `_performHeadingRename(..., { includeSourcePage: true, origin: 'agent' })` after the write commits (outside the doc transaction, same serialized queue).
- One agent call that both renames a heading and fixes the links itself must give the same end result (rewrites are idempotent; test it).
- Tool result: one line `Updated links to renamed headings in: a.md, b.md` (cap the list, say "and N more"). Second line from the derived index: links in other pages that point to a heading this write **removed** (`3 links in 2 pages point to #setup, which no longer exists`), using `advisory-warnings.ts`.
- Works the same in a draft instance (rewrites stay in the draft).
- Tests in `api-agent-write-*` style, plus the MCP parity test that local and HTTP dispatch agree.

### WP3 — Source mode

- CodeMirror extension next to `source-mode-setup.ts`: track heading lines touched by **local** transactions (ignore `yCollab` remote/annotation changes, map positions through each `ChangeSet`), settle when the cursor leaves the heading line or on blur, exactly like the visual editor's rule.
- On settle, run `detectHeadingRenames` on the page text from when tracking started to now, and send the result to `/api/rename-heading` with `includeSourcePage: true`. Same toast texts as the visual editor (reuse the existing strings).
- Make sure the Tiptap plugin, if mounted behind source mode, still ignores these changes (it does today; keep a test).
- DOM tests in the style of `heading-rename.dom.test.ts`.

### WP4 — Git changes (pulls, published drafts, Git run by hand)

- In `endHandedGitMove`, for `batchKind === 'within-branch'` with `oldHead !== newHead`: for each changed Markdown page (use `-M` so a page renamed and edited in the same push keeps its pairs), read the old blob and the new blob, run the detector, collect the renames.
- After the re-read of the batch has finished, run `_performHeadingRename(..., { includeSourcePage: true, origin: 'git' })` for each page, then one history (shadow) commit as the generator writer whose subject names the rename (`Renamed page#old → #new in Git` for one rename, `Update links to renamed headings` for several). The rewritten files reach the project branch in the normal auto-save commit, which the next push carries back. In a draft instance the same happens on the draft branch.
- Skip pages in conflict (the existing `assertRewriteTargetsNotConflicted` path) and skip the whole step for branch switches.
- Sync mode `follow` (pull only): skip the step (D2).
- Compare only incoming changes: when the sync engine wrote its `Auto-save: interim before merge` commit of local edits during the move, compare from that commit, not from `oldHead`, so a heading renamed in the editor is not taken for a Git rename. The step is queued after the move is released, so the sync cycle that made the move does not wait for it; the next Git move (a sync pull, a push retry or a hand-run move) waits for it before it starts, so its snapshot of local edits holds the rewritten pages. On stop it starts nothing new and stops between pages.
- Performance: cap the number of pages compared per pull (e.g. 500) and log when the cap cuts in; reading blobs uses one `git cat-file --batch`.
- Tests with the sync-engine test repos: push a rename from a second clone, pull, check links and the follow-up commit; push that already fixes the links gives no extra commit.

### WP7 — Pages renamed or moved by Git

- Stacks on WP4 and uses the same hook. From the `-M` rename pairs in `oldHead..newHead`, collect pages whose path changed (`R` status) and run the existing page-rename link rewrite (the managed-rename code `/api/rename-path` uses) for `[[Old title]]`, `[[Old title#heading]]` and Markdown links, then the same single follow-up commit as WP4.
- Skip pairs where links already point to the new path (push fixed them itself) and folder moves larger than the WP4 cap.
- Tests: `git mv` a page in a second clone, push, pull; links in other pages follow; a push that already fixed links gives no extra commit.

### WP6 — Docs and agent text

- Docs site: `features/editor.mdx` (heading links section) and `features/git/sync.mdx`: say that links follow heading renames from every source, what counts as a rename, and what happens in pull-only mode.
- `authoring-guide.ts` and the MCP `edit`/`write` descriptions: one sentence that renaming a heading updates the links automatically, so agents must not "fix" links by hand. Keep it short (feature inventory wants fewer, shorter tool texts).
- Release notes entry for the next version.

## Decisions (owner, 2026-12-08)

- **D1 Matching rule:** conservative. A heading counts as renamed only if it kept its place and level among the other headings. When no heading of the page keeps its text, a heading counts as renamed only if the content below it is unchanged, so a page whose headings were all replaced leaves its links broken.
- **D2 Pull-only wikis (sync mode `follow`):** no rewrite; links show the missing-heading warning.
- **D3 After a push:** one GitQuire follow-up commit per pull that fixes the links, pushed back.
  - *As built:* the generator writer makes one history (shadow) commit that carries the subject. The fixed files reach the branch in the normal auto-save commit that the next push carries (in Manual mode, the next manual push).
- **Scope:** WP7 (pages renamed by Git) is in. Disk edits (old WP5) dropped, since disk edits outside GitQuire are not supported (2026-11-16).

## Not in this plan

- No UI beyond the toasts the visual editor already shows; no preview needed.
- No new MCP tool or parameter (the feature inventory is pruning tools).
- Links from outside the wiki (other repos, bookmarks) cannot be fixed.

## How to work

- Each WP is one PR with a "Context for the reviewer" section, base = WP1's branch (WP1 base = `main`).
- Short targeted tests locally; full suite on GitHub checks from the pushed branch.
- No force-push; agents do not merge.
