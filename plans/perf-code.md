# Performance changes from the code analysis (`perf-code`)

Branch `perf-code`, cut from `main` at `fe8dcf8` on 2026-12-02. It carries out items 1, 2, 4, 5 and 6 of the code analysis (`claude/gitquire-analysis-performance-code.md` in the owner's project) and proves each with an A/B run of the load test on GitHub's runners. Item 3 (compile cache, lazy loading, drafts inside the wiki's process) is out of scope, all of it. Only the owner merges `perf-code` into `main`.

## Plan

**Outcome (2026-12-02):** P0 and P3 are merged into `perf-code`. P1 and P2 were built and closed without a measurable gain, P4 was built and closed because it fails its equivalence test, and P5 was not built. See "Results"; the closed branches are kept.

| # | Block | Content | Separate review |
| --- | --- | --- | --- |
| P0 (merged) | Branch and stage 0 | This file, the findings below, the FTS5 check in the Docker jobs | |
| P1 (closed, no measurable gain) | Push cycle (item 4) | Skip the cycle when nothing was saved since the last landed push and no promised paths are pending; one index file per wiki under `.gitquire/local`, `read-tree` only when HEAD moved; one `git add -A` for the content root and one ignored-paths probe | |
| P2 (closed, no measurable gain) | Link graph (item 5) | Cluster, category and tags in the file index entry, filled where the title is filled; the link graph and backlinks read from the index, the file only when the entry lacks them | |
| P3 (merged) | App files from the front door (item 6) | The front door serves the built app: hashed files `immutable` for a year, `index.html` `no-cache`, `.br`/`.gz` written at build time and chosen by `Accept-Encoding`; the Content-Security-Policy unchanged; loading the app neither starts a wiki nor resets its idle time | yes |
| P4 (closed, fails its test) | Page bridge (item 1, option a) | Settle once per event-loop turn instead of once per message, behind `GITQUIRE_BRIDGE_SETTLE` (`turn`, the new default, or `message`, today's behaviour); everything that reads the Markdown text settles first | yes |
| P5 (not built) | Search (item 2) | Small step: no page text in `pageDocCache` or in the index's document store, snippets from the file. Larger step only if the image's Node has FTS5: the full-text index on disk through `node:sqlite` | yes for the larger step |

Requirements Q1–Q7 and the P4 testing list are those of the owner's plan (`claude/gitquire-plan-performance-code.md`): no edit lost or doubled (Q1), nobody reads a Markdown text behind the editor's tree (Q2), everything still reaches the Git host within two minutes (Q3), search finds the same in the same order (Q4), nothing before sign-in names a wiki and the CSP is unchanged (Q5), no bridge test weakened (Q6), earlier plans' requirements still hold (Q7).

## A/B protocol

Load-test workflow, dispatched from `main`, with `baseline_ref` `main` and `image_ref` the block's branch; both images alternate in one job on one runner. A gain is claimed only if it shows in every pair and is larger than the `main`-against-`main` noise below; otherwise the block says "no measurable gain".

## Stage 0 findings

### (1) Noise floor: `main` against `main`

Runs 46961314968 (s1), 46961319154 (s2), 46961324248 (s3), 2026-12-02: the same `main` image as base and test, alternated on one runner, three pairs each. The noise of a value is the largest relative difference between the two runs of a pair, over the three pairs.

| Value (p95 unless named) | s1 at 20 | s1 at 40 | s2 at 25 | s2 at 50 | s3 at 5,000 |
| --- | --- | --- | --- | --- | --- |
| Edit acknowledged | 6 % | 6 % | 35 % | 18 % | 35 % |
| Page open | | | 48 % | 20 % | 24 % |
| Search | | | 382 % | 42 % | 74 % |
| Link graph | | | 17 % | 449 % | 293 % |
| Backlinks | | | 119 % | 16 % | 750 % |
| Page list | | | 109 % | 24 % | 50 % |
| Longest event-loop lag of the wiki (max) | 258 % | 66 % | 205 % | 54 % | 65 % |
| Event-loop lag of the wiki | 34 % | 35 % | 109 % | 156 % | 78 % |
| Container CPU | 0 % | 0 % | 0 % | 20 % | 12 % |
| Wiki CPU | 100 % | 87 % | 100 % | 62 % | 350 % |
| Memory peak | 6 % | 2 % | 3 % | 1 % | 2 % |
| Wiki memory | 6 % | 3 % | 4 % | 2 % | 31 % |
| Rename of the hub page | | | | | 32 % |

**The order matters.** The second run of every pair (the test image) was faster than the first on several values although both images were the same: s3 search −41 %, −51 %, −74 %; s3 page open −24 %, −3 %, −21 %; s1 edit acknowledged −2 % to −6 % at both levels. "Better in every pair" alone would therefore credit any branch with a gain. A gain is claimed only where every pair is better **by more than the noise above** for that value and level. No edit was lost or doubled in any noise run.

### (2) `measure:observer-a-drain` before any change

In the sandbox (2 vCPUs, Node 22.23.5, not the image's Node 24), fixture of 231,218 bytes, 15 keystrokes, one serialize and 1.07 parses per drain:

| Caret | Median per keystroke | Longest |
| --- | --- | --- |
| start | 458.7 ms | 879.9 ms |
| middle | 492.1 ms | 840.9 ms |
| end | 461.1 ms | 789.6 ms |

The script measures one client, one message per turn: P4 cannot change these numbers. P4 adds a burst case (20 clients, one message each in one turn) and runs both.

### (3) FTS5 in the image's Node

`node:sqlite` in the sandbox's Node 22.23.5 (SQLite 3.54.1) has FTS5. The image's Node 24.21.0 is checked on both architectures by a new step in the Docker workflow, `.github/scripts/check-sqlite-fts5.sh` (creates an FTS5 table with the `unicode61 remove_diacritics 2` tokenizer and finds "Café" by "cafe"). **Result (#303): FTS5 is there on both, Node 24.21.0 with SQLite 3.53.4, amd64 and arm64.** P5 could have used it; P5 was not built (see "Results").

### (4) What the search index and `pageDocCache` hold at 5,000 pages

Measured with the search code itself (`createWorkspaceSearchDocument`, `createWorkspaceSearchCorpusInSlices` from `@gitquire/core`) on generated pages, `heapUsed` after two forced collections, sandbox Node 22:

| Pages | Page text | Heap with the texts | With the search documents | With the index | Index build |
| --- | --- | --- | --- | --- | --- |
| 200 | 1 MB | 8 MB | 8 MB | 23 MB | 0.27 s |
| 5,000 | 19 MB | 27 MB | 28 MB | 300 MB | 7.8 s |

The texts are held **once**: the search document and `pageDocCache` share the same string (`stripCommentMarks` returns its input when a page has no comment marks), and the index keeps references to the same objects. What costs memory is the in-memory index itself: **about 270 MB for 19 MB of text at 5,000 pages**, more than the 256 MB heap limit per wiki on its own. The analysis's "held twice" is therefore wrong in the part that matters: P5's small step can save at most the 19 MB of text, and only the on-disk index removes the 270 MB. This is why P5 was not built (see "Results").

### (5) Is `index.html` or any app file different per wiki?

No. The wiki process serves the built app with `sirv` from the CLI's `dist/public` (`boot.ts`), with no transform of `index.html` (its `gzip: true` did nothing on `main`, where no `.gz` files existed; P3's build step creates them, so the shell's CSP header is now computed from the `.html` file a compressed copy was made from, see the whole-branch review on the final pull request); the only per-file header is the Content-Security-Policy, computed from the file's own inline scripts (`createAppShellPolicies` in `core/src/app-shell-csp.ts`), the same for every wiki. The app is built with `base: './'` and routes by the address's hash, so it is always loaded at `/w/<host>/<owner>/<repo>/` and asks for its files below that prefix. Nothing in the app files names a wiki or carries a setting; the wiki's name and settings come from `/api/*` and `/auth/me` after loading.

### (6) Who reads the Markdown text of an open page

On the server, `doc.getText('source')` is read in 27 modules (sorted by kind):

- **Saving and durability:** `persistence.ts` (store, staleness check), `persistence-staleness-watchdog.ts`, `server-factory.ts` (store hooks, unload, the stop path's store-all, durability snapshot), `external-change.ts` (reconcile, replaced-in-memory checks), `config-persistence.ts`, `mermaid-persistence.ts`, `content/generated-artifact.ts`.
- **Agent writes and reads:** `http/agent-write-routes.ts` (write, patch, frontmatter, replace; all call the `preDrain` controller first), `agent-sessions.ts`, `agent-activity.ts`, `api-extension.ts` (MCP reads, `read_document`, live contents for search and links), `http/lint-write-routes.ts`, `bridge-intake.ts` (the paired-write primitives).
- **Other HTTP readers:** `http/document-routes.ts`, `http/lint-routes.ts`, `http/folder-template-routes.ts`, `gitquire/settings-admin.ts`, `suggest-links.ts`, `live-derived-index.ts`.
- **Checkpoints:** `server-observers.ts` itself (`saveInMemoryCheckpoint` of the pre-merge text) and `shadow-repo.ts` through the store path.
- **Browsers in source mode** read the same Y.Text through live editing (`packages/app/src/editor/provider-pool.ts`, `TiptapEditor.tsx`); they get whatever the server's settlement writes, as one more update.

Every server reader goes through the `Y.Text` instance of the page's `Y.Doc` (`toString()`, `length`, `toDelta()`, or a write through `doc.transact`). That shapes P4's design (see "Changed designs").

## Changed designs

- **P4 (built on #308, closed).** Instead of adding a settlement call to each of the dozens of readers above, the bridge settles on access: in `turn` mode the page's `Y.Text` instance settles a pending batch before `toString`, `toJSON`, `toDelta`, `length` and its own writes, and the document settles before every `doc.transact` started by server code, so a reader that the list above missed cannot see a stale text either. Incoming browser updates (`Y.applyUpdate`) do not settle; they are the batch. A read inside a running transaction cannot settle (Yjs would fold the settlement into that transaction) and sees what it sees today inside a transaction. The explicit paths of the plan (save, `preDrain`, checkpoint, unload, SIGTERM) get forced-settlement tests.
- **P5.** See finding (4): the small step is worth at most the page text; the larger step is where the memory is.

## Assumptions

1. "Three repeats" in the A/B protocol means three pairs: the workflow alternates baseline and test runs within its `repeats`, so every A/B run is dispatched with `repeats` 6.
2. The noise runs cover s1, s2 and s3 as the plan says; the noise of a value is the largest relative difference within a pair, and a gain must exceed it in every pair (see finding 1 for why). For scenarios without a noise run (s0, s4, s5, s10), a gain counts only if it shows in every pair and is larger than the largest relative noise measured in P0 for the same kind of value (latency, memory, CPU).
3. Finding (4) is measured on the search code in one process, not on a running server: the server's other memory (file index, link index, open pages) is not part of it.
4. P0's noise runs are dispatched from `main`'s workflow, which has every input the protocol needs (`image_ref`, `baseline_ref`, `levels`, `baseline_env`); no harness change was needed for them.
5. Each pull request into `perf-code` carries the `full-ci` label, as on earlier feature branches, so Docker and the browser suite run on it.
6. P3: the front door answers the shell-first files (`/assets/`, `/excalidraw-assets/`, app icons) before sign-in, at any wiki address and at the root: they are the same bytes for every wiki. `index.html` only after the access check, only while the wiki is connected, and only for a plain load (no query, no open draft's view cookie); otherwise the wiki answers as before. A wiki that cannot start or a busy server now shows on the app's first API call instead of on the page load. `Range` is not honoured for app files. A compressed copy is served only if the build's `precompressed.json` records the hash of the file it was made from and that hash still matches (copying in the image build does not keep file times, so a time check could not be trusted).

## Results

Gains are judged against the noise of finding 1: a value counts only if every pair beats the noise of that value at that level (for s4, without a noise run of its own, the largest noise of the same value in s1–s3, Assumption 2).

| Block | Pull request | A/B or check | Result |
| --- | --- | --- | --- |
| P1 push cycle | #304, closed | s3 at 5,000 (run 46968635389), s4 at 5 and 10 (run 46968640108) | **No measurable gain.** Container and wiki CPU, edit acknowledgement and page open better in every pair in several rows (s4 at 5: CPU p50 −17 to −20 %, edit acknowledged −9 to −25 %), all within the noise. Nothing lost; s4 at 10 doubles edits on both images (known failure of that level on `main`) |
| P2 link graph | #306, closed | s3 at 5,000 (run 46969570055) | **No measurable gain.** Link graph p95 −53 %, +2 %, −69 %; wiki event-loop lag p95 −30 to −65 % (noise 78 %); edit acknowledged −30 to −34 % (noise 35 %) |
| P3 app files | #307 | Playwright in the Docker job, every case of the plan | A second load fetches no hashed file over the network and revalidates `index.html`; hashed files immutable with `br`/`gzip`; CSP unchanged; loading the app leaves a sleeping wiki asleep; signed out, nothing names a wiki; a changed image's `index.html` reaches a browser that cached the old one. The load test's client does not load app files, so no load-test A/B |
| P4 page bridge | #308, closed | equivalence property test, 2,000 seeds | **Does not pass.** Editor-only and agent-write seeds identical; with a source-mode client 307 of 2,000 seeds end differently (239 with other words). Default stays `message` (today's behaviour); the rest of the P4 test list was not run once this failed |
| P5 search | — | finding 4 | **Not built.** The page text is 19 MB and held once; the in-memory index is ~270 MB at 5,000 pages. The small step can save at most the text and would leave stale hits (the index removes a page by its stored text); the on-disk index changes the ranking, which Q4 forbids without the owner |

The final A/B of the whole branch against `main` (all scenarios on tier S, s3 and s4 on tier M) is in the pull request `perf-code` → `main`.
