# PDF files in a wiki

The owner's plan is the project doc `claude/gitquire-plan-pdf-files.md` (written 2026-12-03 without reading the code). This file holds the plan in short, the stage 0 findings from `main` at `fe8dcf8` (1.1.0 plus the arm64 image), the design as built and the choices made on the owner's behalf. Pull requests go into the feature branch `pdf-files`; the owner merges `pdf-files` into `main`.

## The plan in short

A person drops a PDF into a page. It is stored in the wiki's Git repository like any other file, appears in the page either as a **small thumbnail** or as the **shown PDF**, can be switched between the two with one click, is found by search, and can be read by an AI assistant through the MCP.

### Decided by the owner (2026-12-03)

Every PDF in a page has a toggle between "Show PDF" and a small thumbnail.

### Recommended, not yet confirmed (built as written)

| Point | Built as |
| --- | --- |
| Storage | Plain files in the wiki repository, no Git LFS |
| Upload limit | 25 MB per file, `GITQUIRE_UPLOAD_MAX_MB`, for all uploads |
| Default display | Thumbnail |
| Where the choice is kept | In the page's Markdown; a reader can open a thumbnail for themselves without changing the page |
| Thumbnails | Made on the server from page 1 with `pdftoppm` (poppler-utils), kept under `.gitquire/local/pdf/`, never committed |
| Shown PDF | The browser's own PDF viewer in a frame; where the browser has none (most phones), a larger first-page image with an "Open" button |
| Text for search and AI | `pdftotext` on the server into the local search index, never committed |
| Replacing a PDF | "Replace file" overwrites under the same name |
| pdf.js | Removed from the browser bundle |

### Requirements

| # | Requirement |
| --- | --- |
| F1 | A PDF, its thumbnail and its text are reachable only by people and agents who can open that wiki now |
| F2 | Nothing derived from a PDF (thumbnail, text) is committed or pushed |
| F3 | A damaged, encrypted or hostile PDF cannot stall or crash a wiki process: child process, limits, one failure recorded per file hash |
| F4 | The toggle changes only that embed's option; the surrounding Markdown is byte-for-byte the same |
| F5 | Outside GitQuire the embed reads as a link to the file |
| F6 | Renaming or moving a PDF updates every embed and link, in one commit, as for pages |
| F7 | A page with 20 PDF thumbnails loads no PDF and no PDF code in the browser |
| F8 | An upload above the limit or not starting with `%PDF-` leaves nothing behind on disk |
| F9 | Replace keeps the name; the new thumbnail and text appear without a restart |

## Stage 0 findings

### The inherited PDF block and pdf.js

- **Still there.** `packages/app/src/editor/components/Pdf.tsx` (531 lines) and `pdf-layout.ts` render a multi-page viewer with thumbnails, page navigation and zoom on `pdfjs-dist` 6 (`packages/app/package.json`). It is registered as the JSX component `Pdf` in `packages/core/src/registry/built-ins.ts` with the props `src`, `title`, `anchor`, offered in the slash menu ("Multi-page PDF viewer…"), and used a second time by `AssetPreview.tsx`, the viewer for a `.pdf` opened from the file tree.
- **Markup it writes:** `<Pdf src="./page.assets/report.pdf" />`, optionally with `title` and `anchor="page=3&height=600"`.
- **What the hosts show for it:** nothing. GitHub drops the unknown element; the paragraph is empty (probe below).

### What the editor does with a dropped PDF today

- `pickInsertShape` (`packages/app/src/editor/image-upload/index.ts`) sends `pdf` to the `jsx-file` branch, because `pdf` is in `FILE_ATTACHMENT_EXTENSIONS`: the editor inserts the compat component `WikiEmbedFile`, which renders as the `File` row (icon, name, size) and is written as **`![[report.pdf]]`** (`serializeWikiEmbed`). The inherited `Pdf` block is never used for a dropped file.
- An inline `![[x.pdf]]` (`wikiLinkEmbed`) renders as a chip that opens the file.
- Images are written as `<img src="./page.assets/x.png" />`, videos and audio as `<video>`/`<audio>`.

### Uploads, attachments, limits

- `POST /api/upload` (`packages/server/src/http/file-ops-routes.ts`, `handleUploadAsset`): busboy with `files: 1, fields: 10, fieldSize: 2 KiB`, **no file size limit at all** and no content check; the file streams into a temp file under the project, is hashed, then `AssetService.storeUpload` places it.
- Placement: `content.attachmentFolderPath`, default `./{{filename}}.assets`, so a PDF dropped on `notes.md` lands in `notes.assets/report.pdf`. Same content in the same folder is reused (dedup by hash); a different file with the same name gets a numbered name.
- The MCP `write` tool uploads through the same route (`packages/server/src/mcp/tools/write.ts`), so a limit there applies to agents too.
- The front door forwards the body unchanged; no limit anywhere in front.

### File serving

- Files in the wiki are served at their own path by `sirv` behind `createAssetServeMiddleware` (`packages/server/src/asset-serve-middleware.ts`): `X-Content-Type-Options: nosniff`, `Content-Disposition` `inline` for `INLINE_RENDERABLE_EXTENSIONS` (PDF included), a CSP only for SVG and HTML. `sirv` answers `Range` requests (`206`, `Accept-Ranges: bytes`). Ignored paths and `.gitquire/local` are never served.
- `GET /api/asset?path=` serves the same with `Cache-Control: no-store`, without range support.
- Under the front door, the app reaches its wiki through `/w/<host>/<owner>/<repo>/…`; `withWikiPrefix` (`packages/app/src/lib/gitquire/wiki-prefix.ts`) adds it. The editor's `resolvedSrc` for an upload is `/<path>` without the prefix, and only the front door's `Referer` catch-all makes such addresses work. A link opened with `rel="noreferrer"` in a new tab has no `Referer` and gets "not a wiki": **PDF addresses must carry the prefix**, as the plan says.

### Content-Security-Policy and frames

- The app shell's policy (`packages/core/src/app-shell-csp.ts`) sets `script-src`, `worker-src`, `object-src 'none'`, `base-uri`; **no `frame-src` and no `default-src`**, so a same-origin frame is allowed. No `X-Frame-Options` anywhere.
- **Tried in Chrome 158 (headless, its built-in viewer):** a PDF in a plain `<iframe>` shows; in **any `sandbox`ed iframe** (empty, `allow-scripts`, `allow-scripts allow-same-origin`) Chrome refuses it (grey "blocked" page). A PDF answered with `Content-Security-Policy: frame-ancestors 'self'`, with `sandbox`, or with `sandbox; default-src 'none'; frame-ancestors 'self'` shows.
- Other browsers, from their bug trackers and Redmine's history (not tried here): Safari does not show a PDF answered with a `sandbox` policy (Redmine dropped `sandbox` for PDFs for that reason, Defect #40647); Firefox's viewer had to be fixed twice for policies on the PDF response (Mozilla bugs 889320, 1582115) and does not show PDFs in sandboxed frames (bug 1724924).

### Search and MCP with files that are not Markdown

- Search (`/api/search`, MCP `search`) indexes every file's name and path; **only Markdown bodies are indexed**, other files are name-only (the MCP description says so).
- There is **no MCP read tool**: agents read with `exec` (`cat`, `grep` in a sandboxed shell over the wiki). `exec` refuses binary files, a `.pdf` among them, with "exec returns text only". `.gitquire/local` is hidden from `exec`.

### What GitHub and Forgejo render for the candidate markup

Rendered by GitHub itself (a probe file on the unmerged branch `pdf/probe-render`, read back through the contents API as HTML):

| Candidate | GitHub shows |
| --- | --- |
| A `![[report.pdf]]` | the literal text `![[report.pdf]]` |
| B `![[report.pdf\|show]]` | the literal text |
| C `[report.pdf](docs/report.pdf "pdf")` | a link to the file, tooltip "pdf" |
| D `[report.pdf](docs/report.pdf#page=3 "pdf show")` | a link to the file at page 3, tooltip "pdf show" |
| E `![report.pdf](docs/report.pdf)` | a broken image inside a link to the file |
| F `<Pdf src="docs/report.pdf" />` | nothing |

Forgejo: the "Forgejo tests" workflow's job `forgejo-rows` gets a findings step, `.github/prototypes/pdf_markup.py`, that renders the same text with Forgejo 15 (the `/markdown` API in `gfm` and `file` mode and a real file view) and prints it in the job log. Its result is recorded under "Forgejo's rendering" below once the job has run.

### Other findings

- The editor reads and writes Obsidian wiki links (`[[page]]`) for pages; GitHub shows those as text too, so the plan's "follow the wiki links" would have inherited that. The PDF embed does not follow them (below).
- `.gitquire/local/` is in the wiki's `.gitignore` written by GitQuire and is skipped by the content filter and by `exec`, so derived files there are never committed (F2) or shown.
- poppler-utils is not in the image (`Dockerfile`: `git ca-certificates curl procps lsof`).

## Changed design

Three findings change the plan's design.

1. **Markup (F5).** `![[report.pdf]]` reads as literal text on GitHub, and the image form shows a broken image. The one markup is a **Markdown link whose title names the embed**:

   ```markdown
   [report.pdf](notes.assets/report.pdf "pdf")
   [report.pdf](notes.assets/report.pdf "pdf show")
   [Quarterly report](notes.assets/report.pdf#page=3 "pdf show")
   ```

   - It is an embed only when the link is **alone in its paragraph**, points to a `.pdf` inside the wiki (relative, no scheme) and its title is `pdf` (thumbnail) or `pdf show` (shown PDF), case ignored. Anything else, including the same link inside running text, stays a plain link.
   - The link text is the label (the file name by default). `#page=N` opens at a page and works in every browser's viewer outside GitQuire too.
   - Outside GitQuire it is a plain link to the file with a small tooltip (C and D above).
   - A dropped or inserted PDF is written in this form. `![[report.pdf]]` is still read as the general file row it is today (Obsidian compatibility for all files), and the inherited `<Pdf>` block is removed with no compatibility.

2. **No sandbox on the frame.** Chrome does not show a PDF in a sandboxed frame, and Safari does not show one answered with a `sandbox` policy. The protection is instead: only files that start with `%PDF-` are accepted as PDFs; they are served as `application/pdf` with `nosniff` (never read as HTML), `Content-Disposition: inline` and `Content-Security-Policy: frame-ancestors 'self'`, so only GitQuire's own pages can frame them. The browser's PDF viewer runs PDF content in its own isolated viewer, never with the page's origin.

3. **The MCP "read tool" is `exec`.** `cat`, `head` and the like on a `.pdf` answer its extracted text, page by page, instead of the binary refusal; listing and search include PDFs.

Everything else in the plan stands.

## Assumptions

Choices made where the plan was silent. Change freely.

1. The embed's option lives in the link title (`pdf`, `pdf show`), not in the link text or the address, so the address stays the file's real address and the text stays the reader's label.
2. A PDF link with the embed title inside running text is a plain link; the title is kept as written.
3. Thumbnail and text files are named by the Git blob hash of the PDF's bytes (`git hash-object`), computed by the server, so a file that is not committed yet (a draft, a fresh upload) has the same name it will have once committed.
4. The probe branch `pdf/probe-render` is not merged and can be deleted.
5. The limit is checked in the wiki process, not in the front door: the front door streams bodies without parsing multipart, and the wiki process already owns the temp file. A refused upload is read to its end (busboy discards the rest), so the browser gets the 413 instead of a dropped connection.
6. A file of exactly the limit is accepted; one byte more is refused.
7. The `%PDF-` check applies to names ending in `.pdf` (any case), the name that decides how the file is served. A file that starts with `%PDF-` under another name is not treated as a PDF.
8. Repository size is shown to everyone who can open the wiki, not only administrators: anyone who can open the wiki can clone the repository and see the same. It counts Git's objects (`git count-objects -v`, packed and loose); the largest files are those of the current commit (`git ls-tree -r -l HEAD`).
9. The upload limit lives in the environment only (`GITQUIRE_UPLOAD_MAX_MB`), one value for every wiki on the server, like the other server limits.
10. Two thumbnail sizes: small, 320 px wide (shown at about 160 CSS px, sharp on high-density screens), made with the record; large, 1200 px wide, made on first request (the phone fallback and "Show PDF" without a viewer).
11. Each tool runs alone per wiki process, with 10 s, 1 GB of address space and 32 MB of output. Text is taken from the first 500 pages with the same 10 s.
12. After a pull, thumbnails are made on first request and text when search takes the file in (P6), rather than by walking the pulled commits.
13. A failed `pdfinfo` or `pdftoppm` is recorded in `<hash>.json` and never retried for that hash, except a timeout or a missing tool: those are kept in memory only and tried again after 10 minutes (review of #326); a failed text extraction and a failed large image are recorded separately, so a PDF whose text fails still shows its thumbnail.
14. The thumbnail address is by path, not by hash; it carries `ETag: "<hash>-<size>"` and `Cache-Control: private, no-cache`, so a replaced PDF shows its new thumbnail at once and an unchanged one costs a 304.
15. Facts and thumbnails are reachable by everyone who can open the wiki (the wiki process's routes are behind the front door's access check for every request, F1). A file the wiki hides (ignore patterns) and anything under `.git` or `.gitquire` is refused.
16. The block is a JSX component in the editor (`PdfEmbed`) whose `serialize` writes the Markdown link, so the existing machinery (bridge, Y documents, clipboard, slash menu, source mode) carries it without a new node type.
17. A link whose text has formatting (`[**Report**](r.pdf "pdf")`) stays a link: the block's label is plain text.
18. The link's own bytes are kept from the source; a toggle swaps only the title word, keeping escapes, spacing, quotes and the word's case (`'PDF'` → `'PDF show'`). When the address or the label was changed in the editor, the link is written anew from the props.
19. The bar shows on hover and when anything in the block has focus; on touch screens (no hover) it is always shown, instead of appearing on a tap.
20. A browser counts as having its own viewer when `navigator.pdfViewerEnabled` is true and it is not a touch-only device (`(hover: none) and (pointer: coarse)`): iOS reports a viewer but shows only the first page in a frame.
21. The shown PDF is 600 px high and can be resized by dragging (`resize: vertical`), not saved.
22. `![[report.pdf]]` is still read as the file row it was (it is Obsidian's general file embed); only new PDFs are written in the link form.
23. "Frames only from GitQuire's own address" is enforced on the PDF response (`frame-ancestors 'self'`): only GitQuire's pages can frame a wiki's PDFs. The app shell's policy gets no `frame-src 'self'`, because the **Embed** block frames other sites (YouTube, Loom, Vimeo) on purpose.
24. A file named `.pdf` already in the repository (pushed through Git) is served as `application/pdf` with `nosniff` even if it does not start with `%PDF-`: a browser will not run it as a page, and the block shows "No preview" for it.
25. Replace goes through `/api/upload` with a `replace` field instead of a new route, so it inherits the limit, the `%PDF-` check, the temp-file handling, the draft routing and the commit of an upload. It replaces only a `.pdf` that exists in the wiki, with a file that is a PDF.
26. After a replace the block asks for the facts again and the thumbnail's address carries the new hash (`&v=`), so the browser cannot show the old picture from its memory. Another person with the page open sees the new thumbnail on their next load.
27. The asset rename writes a renamed address percent-encoded (`q3%20report.pdf`), as it does for images; the block reads both forms.
28. A PDF in search is still a `file` result (it opens in the file viewer, not as a page), now with its text as content. Its text is joined page by page with form feeds, so the page of a match is the number of form feeds before it plus one.
29. The PDF block's own label is no longer page text (it is a component's prop), so a word that occurs only in an embed's link text is found through the PDF's name, not in the page.
30. The MCP has no read tool; `exec` is how agents read files, so `exec` answers PDFs with their text. `grep -r` over a folder reads each PDF's text (made once, then cached by hash).
31. A search hit opens the PDF at its page in the file viewer; the page is handed over in memory for that one opening, not in the address.

## Tests per requirement

| # | Where |
| --- | --- |
| F1 | `pdf-routes.test.ts` (paths outside the wiki, under `.git`/`.gitquire`, hidden, not a PDF); the routes live in the wiki process, behind the front door's access check like every wiki request; `pdf-serving.test.ts` (draft routing) |
| F2 | `pdf-derived.test.ts` (everything under `.gitquire/local/pdf/`, which the wiki's `.gitignore` leaves out); tried locally: `git status` after drops shows only the PDFs and the page |
| F3 | `pdf-derived.test.ts` (a timeout or missing tool kept in memory and retried, a damaged file saved, single flight, damaged and encrypted samples); `pdf-tools.ts` limits |
| F4 | `pdf-embed.test.ts` (the toggle changes only the title; the page around it byte for byte; escapes, quotes, spacing and case kept) |
| F5 | GitHub probe (`pdf/probe-render`) and the Forgejo findings step; `pdf-embed.test.ts` (the written form is a Markdown link) |
| F6 | `api-file-ops.test.ts` "renames a PDF and rewrites its embeds" |
| F7 | `PdfEmbed.dom.test.tsx` (no frame in thumbnail mode, lazy image); `pdf.e2e.mjs` (no `.pdf` or pdf.js request); the app build contains no pdf.js |
| F8 | `upload-limit.integration.test.ts`; `pdf.e2e.mjs` (30 MB refused) |
| F9 | `pdf-replace.integration.test.ts`; `PdfEmbed.dom.test.tsx` (new thumbnail address after a replace) |

## Image size

`poppler-utils` with its libraries adds 27.7 MB to the amd64 image and 28.1 MB to the arm64 image (`apt-get install --no-install-recommends poppler-utils` on `node:24.21.0-bookworm-slim` after the image's other packages, measured by the PDF smoke step in #325).

## Tried in a browser

In CI (#325), Playwright's Chromium in the Docker job on amd64 and arm64: the three PDF browser tests pass with the rest of the suite (9 of 9). In this session, Chrome 158 headless (its own PDF viewer present, `navigator.pdfViewerEnabled` true) against a local front door built from the branch, with the GitHub fake: the three browser tests of `pdf.e2e.mjs` pass; screenshots checked by eye for the thumbnail, the shown PDF (Chrome's viewer with its page strip) and the two broken PDFs as links.

**Not tried:** a real phone (the fallback is covered by DOM tests only), Firefox and Safari (no browser available; their PDF viewers in a same-origin frame are expected to work without a sandbox, from their bug trackers), a real GitHub or Forgejo wiki, an AI assistant through the connector (the `exec` and `search` paths are covered by tests), a pull bringing new PDFs.

## Forgejo's rendering

From the `forgejo-rows` job of #318 (Forgejo 15.0.12+gitea-1.22.0):

| Candidate | Forgejo file view shows |
| --- | --- |
| A `![[report.pdf]]` | "!" followed by a link to `report.pdf` (Forgejo reads wiki links in files) |
| B `![[report.pdf\|show]]` | "!" followed by a link to a file named `show` |
| C `[report.pdf](docs/report.pdf "pdf")` | a link to the file, tooltip "pdf" |
| D `[report.pdf](docs/report.pdf#page=3 "pdf show")` | a link to the file at page 3, tooltip "pdf show" |
| E `![report.pdf](docs/report.pdf)` | a broken image inside a link to the file |
| F `<Pdf src="docs/report.pdf" />` | nothing |

The `/markdown` API in `file` mode leaves A and B as text; in `gfm` mode it renders them like the file view. C and D read as plain links on both hosts, so the changed design holds.

## Built

| Block | Pull request | Content |
| --- | --- | --- |
| P0 | #318 | This file, the Forgejo findings step |
| P1 | #319 | `GITQUIRE_UPLOAD_MAX_MB` (default 25, refused at start when invalid, passed to every wiki process), busboy's `fileSize` limit with the temp file removed, `%PDF-` check for `.pdf` names (415), the refusal's title names the limit and reaches the editor's and file tree's toast; repository size and ten largest files under Wiki administration → Preferences → Attachments (`GET /api/gitquire/repository/size`, open to everyone who can open the wiki); `DEPLOY.md` "Files and uploads" |
| P2 | #320 | `poppler-utils` in the image (both architectures; a smoke step runs `pdfinfo`, `pdftoppm`, `pdftotext` in the built image and prints its size); `packages/server/src/gitquire/pdf/`: tools in a child process (`/bin/sh -c 'ulimit -v …; exec …'`, 10 s, 1 GB, 32 MB output), cache by Git blob hash under `.gitquire/local/pdf/` (`<hash>.json`, `.png`, `-large.png`, `.txt`), one failure record per hash, single-flight per hash and one tool at a time per wiki process, 30-day sweep; `GET /api/gitquire/pdf/facts` and `/thumbnail` (wiki process, behind the front door's access check); made at upload |
| P3 | #321 | The one markup (`packages/core/src/gitquire/pdf-embed.ts`): a link alone in its paragraph with the title `pdf`/`pdf show` is parsed into the component `PdfEmbed`, written back byte for byte (the link's source is kept and only its title is swapped on a toggle, F4); the block (`packages/app/src/gitquire-pdf/`): thumbnail with name, pages and size, the bar (switch **Show PDF**, Open in new tab, Download), per-reader open, the browser's viewer in an unsandboxed frame or the large first page with **Open** where there is none; drop and slash menu insert a thumbnail; the inherited `Pdf` block, `pdf-layout`, `utils/pdf-anchor` and `pdfjs-dist` (with `@napi-rs/canvas`) removed; the file viewer for a `.pdf` uses the same viewer; docs reference page `pdf-embed` |
| P4 | #322 | PDF responses carry `Content-Security-Policy: frame-ancestors 'self'` besides `application/pdf`, `inline` and `nosniff` (both the file path and `/api/asset`); range requests answer 206 and pass the front door uncompressed; in a draft the file, its facts and thumbnail come from the draft's working copy (`servedByLive` is false for them); every PDF address in the app carries the wiki prefix (tested) |
| P5 | #323 | Rename and move of a PDF rewrite its embeds and links through the existing asset rename (text level, also in open pages; tested with both modes, angle brackets and a space in the new name, F6); **Replace file** in the bar uploads a PDF over the same path (`/api/upload` with `replace=<path>`, same limit and `%PDF-` check, refused for anything that is not a PDF in the wiki), the derived files follow the new blob hash, and the block shows the new thumbnail at once (F9) |
| P6 | #324 | Search indexes a PDF's text (from the cache, extracted on first sight, the index refreshed when a text is ready); a PDF hit carries a snippet and the page of the match (`page`), the palette shows "Page N" and opens the PDF at that page; the MCP `search` passes `page` and says PDFs are searched by text; MCP `exec` reads a `.pdf` as its text, page by page under `[Page N]` lines (`cat`, `head`, `grep` work on it), and says so for a scanned or unreadable PDF; nothing derived goes into Git, and each wiki's process keeps its own cache |
| P7 | #325 | Browser tests in the Docker job (`.github/e2e/pdf.e2e.mjs`): drop a PDF, thumbnail with page count and no PDF or PDF code fetched, Show PDF, saved in the file, kept after a reload, seen in a second window, found by search with its page, served with a range and `frame-ancestors`; a damaged and an encrypted PDF as links; a 30 MB PDF refused with the limit named and nothing written. The PDF smoke step also measures what `poppler-utils` adds to the image. Docs: "Files and PDFs" on the docs site, `DEPLOY.md` (PDFs, `.gitquire/local/pdf/`), the wikis' `AGENTS.md` section on PDFs |
| Final | #326 | `pdf-files` → `main`, open for the owner; this row and the image size in #327 |
