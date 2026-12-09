# Media recorder

Demo content and a scripted recorder for GitQuire's screenshots, the README GIF and the app shots of
the explainer video.

`record.mjs` starts a GitHub fake (`.github/prototypes/github-fake.mjs`) with the demo wikis from
`seed/`, starts a front door against it, signs in alice, bob and carla, and runs named scenes in
Playwright. Each scene gets its own folder in `out/` (git-ignored) with one `.webm` video per
browser window and the stills it takes. `convert.sh` turns the videos into MP4 and, for scenes whose
name starts with `gif-`, into a GIF of at most 5 MB and 960 px wide.

## The demo wikis

`seed/wikis.json` names the people (alice, bob, carla), the repository owner `atlas-team` and two
wikis: **project-atlas**, the "Project Atlas" team wiki, and **atlas-design**, a small second wiki
for the wiki picker. Every folder under `seed/` is one wiki's files.

`seed/history.json` lists the commits each wiki gets, oldest first, with author and date. The first
commit holds every file; a later commit's `lines` are left out of the earlier commits and added by
that commit, so the Git history has edits by several people. The page timeline does not show
them yet (see Known limits), so shot P13 needs that fixed first. Everything
is fictional.

| Page | Used for |
| --- | --- |
| `README.md` | Home page with a timeline view of the meetings |
| `project-atlas-overview.md` | `## Timeline` heading, a callout, a toggle, a comment thread footnote |
| `meetings/weekly-sync-2026-11-26.md` | "freight costs rose 4 %", a link to `[[Project Atlas overview#Timeline]]`, action items for @alice, @bob and @carla, commits by all three |
| `meetings/2026-10-05-kick-off.md`, `meetings/weekly-sync-2026-11-19.md` | Two more meetings (`type: meeting`, `date`, `attendees`, a Decisions heading) |
| `tasks/*.md` | Six tasks with `type: task`, `status` (Backlog, Doing, Review, Done), `owner`, `due`; "Pricing page" is in Doing |
| `roadmap.md` | Board and table views of the tasks |
| `decisions.md`, `decisions/*.md` | Typed links: `supersedes`, `related`, `impacts`, as properties and as fields |
| `q4-report.md` | "1.2 M" for the draft shot |
| `budget.md`, `budget.assets/atlas-budget-q4.pdf` | A 4-page PDF with "freight" only on page 3, and a warning callout |
| `launch-plan.md` | Four slides split by `---`; slide 3 says "30 teams onboarded" |
| `views/open-action-items.md` | Action items grouped by person |

Each run builds the repositories again from `seed/`, so every take starts from the same state.

## Run it locally

Build GitQuire once (`pnpm run build`, or, where Turbo cannot spawn tasks, `pnpm run build` in
`packages/core`, `packages/server`, `packages/app` and `packages/cli` in that order). Install
Playwright in a folder of its own:

```bash
mkdir -p /tmp/pw && cd /tmp/pw && npm init -y && npm i playwright@1.63.0
npx playwright install chromium ffmpeg
```

Then, from the repository root:

```bash
MEDIA_PLAYWRIGHT_DIR=/tmp/pw node scripts/media/record.mjs --scenes smoke,stills,gif-loop
scripts/media/convert.sh scripts/media/out
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--scenes` | `smoke` | Scene names separated by commas, or `all` |
| `--size` | `1920x1080` | Window and video size, for example `1280x720` |
| `--theme` | `light` | `light` or `dark` |
| `--out` | `scripts/media/out` | Output folder |
| `--fake-port`, `--door-port` | `3443`, `8090` | Change them when another run uses those ports |
| `--work` | a new temporary folder | Repositories, data, test authority and the logs (`logs/front-door.log`, `logs/github-fake.log`); a given folder must be new, empty or from an earlier run, and is emptied first |

| Variable | Meaning |
| --- | --- |
| `MEDIA_PLAYWRIGHT_DIR` | Folder whose `node_modules` holds `playwright` |
| `MEDIA_CHROME` | A browser binary to use instead of Playwright's Chromium, for example `/usr/bin/google-chrome` |
| `MEDIA_CLI` | The built CLI, default `packages/cli/dist/cli.mjs` |
| `MEDIA_DOOR_IMAGE` | Run the front door from this Docker image instead of the built CLI (CI does this) |

Without `--work`, the temporary folder is removed when the run succeeds and kept when it fails, so
its logs can be read; the run prints its path. Use a new `--work` folder for every run: a wiki
process left over from a crashed run keeps its folder locked.

## Run it in CI

**Actions → Media → Run workflow** (`.github/workflows/media.yml`, manual only). It builds the
Docker image like the browser tests do, records the scenes given in `scenes`, converts them and
uploads everything as the run's `media` artifact.

| Output | Where it lives |
| --- | --- |
| Stills (`.png`) and GIFs | The run's `media` artifact, and committed to the orphan branch `media-results` in `runs/<date>-<time>-<commit>/<scene>/`, with a line in `history.md` |
| MP4s | Only the run's `media` artifact, kept for 90 days; they are not committed, so clones stay small |

The run's summary links to the folder on `media-results`. Fetch the stills and GIFs with:

```bash
git fetch origin media-results && git checkout FETCH_HEAD -- runs/<folder>
```

## Scenes

| Scene | What it records |
| --- | --- |
| `smoke` | Home page and two pages as alice, one page as bob: checks that sign-in, the wikis and video work |
| `stills` | Stills only, light theme: the editor with the comments pane and an open thread, a meeting with action items, the roadmap board and table, typed links, a slide |
| `gif-loop` | About 12 s for the README: type a heading and a line, select text, add a comment, open the page's timeline and point at the new revision. Recorded with a 1280 px wide layout scaled up to `--size` (1.5× at 1920×1080), so the 960 px GIF stays readable |

## Add a scene

Add `scenes/<name>.mjs` that exports one async function as default. It gets a `studio`:

```js
export default async function draftReview(studio) {
  const alice = await studio.open('alice', 'q4-report');
  const bob = await studio.open('bob', 'q4-report', { label: 'bob-window' });
  studio.cut();
  await studio.click(alice, studio.editor(alice).getByText('1.2 M'));
  await studio.type(alice, ' (draft)');
  await studio.still(bob, 'bob-sees-it');
}
```

| Member | What it does |
| --- | --- |
| `open(login, path, options)` | A new browser window signed in as `login` (or signed out with `undefined`) at a page of `project-atlas`; `options.wiki` picks another wiki, `video: false` skips the video, `label` names the video file, other options go to `browser.newContext` (for example a Playwright device, `viewport`, `deviceScaleFactor`) |
| `context(login, options)` | The same window without opening a page |
| `url(path, wiki)` | A page's address |
| `editor(page)` | The page editor |
| `type(page, text, { wpm })` | Types like a person, with uneven delays; `\n` presses Enter |
| `click(page, locator, { x, y })`, `moveTo(…)` | Moves the drawn mouse pointer there smoothly, then clicks |
| `selectText(page, locator, text)` | Selects text by dragging the mouse |
| `press(page, key)`, `pause(ms)`, `settle(page)` | Key press with a short pause; waiting |
| `hideAskBox(page)` | Hides the AI ask box under the page |
| `cut()` | Marks where the videos should start; `convert.sh` drops what came before (page loading) |
| `still(page, name)` | Saves `<name>.png`, with the pointer moved out of the way unless `restMouse: false` |
| `size`, `users`, `wikis`, `door` | The run's size, people, wiki addresses and front door |

Videos record the whole window at `--size`; a scene that wants a bigger or smaller layout passes
`viewport` and `deviceScaleFactor` so that `viewport × deviceScaleFactor` equals the size. A scene
whose name starts with `gif-` also becomes a GIF. The pages and texts the scenes show are in
`seed/`.

## Known limits

- The wiki picker shows the repositories as `atlas-team/project-atlas` and
  `atlas-team/atlas-design`, not as "Project Atlas" and "Atlas Design".
- The page timeline shows the seed commits as one "Upstream sync" entry, not as edits by alice, bob
  and carla; edits made in a scene show with their author.
- GitQuire adds an `AGENTS.md` page to each wiki; its example `<Mirror>` counts as one broken link
  in the header.
- The AI chat shot needs an API key, which the recorder does not set.
