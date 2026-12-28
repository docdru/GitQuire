# GitQuire plan: page filenames that match their titles

Status: decided 2026-12-27 against `main` 9b6c729 (1.7.0); being built, one pull request per work package.

New pages and folders keep the name people type: "Meeting Notes 2026" is saved as `Meeting Notes 2026.md`. GitQuire replaces only characters that break Windows clones or wiki links, and refuses names that clash with an existing one. The lowercase-hyphen style stays available as a setting.

## The naming rule (`natural`)

Case, spaces, accents, emoji and most punctuation stay as typed. The exceptions:

| Typed | Saved as | Why |
| --- | --- | --- |
| `Q1: Plan?` | `Q1 - Plan.md` | Windows forbids `: ? * " < > \` and the vertical bar. A colon followed by a space becomes a spaced dash; other colons, backslashes and bars become `-`; the rest are dropped. |
| `Issue #12 [draft]` | `Issue 12 (draft).md` | `#`, `^`, `[` and `]` have a meaning inside `[[links]]`. |
| `Notes.` or `Notes ` | `Notes.md` | Windows does not allow a trailing dot or space on folders. Repeated spaces become one. |
| `aux` | `aux page.md` | Windows reserves `CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9` and `LPT1`–`LPT9`, with any extension. |
| `Café` typed on a Mac | `Café.md` | Every name is stored in one Unicode form (NFC). |

- **Clashes are refused.** A new name is refused if a page, folder or file beside it differs only by case or Unicode form, or if one is the hyphenated form of the other (`Meeting Notes` beside `meeting-notes.md`): links that open the old page would silently switch to the new one. A page may still sit beside a folder of the same name.
- **Folders.** Creating `projects/Plan` uses an existing `Projects` folder.
- **Moves keep the name.** Only the folder part of the new path follows the rule.
- **Unchanged.** `/` still means a folder; names starting with `.` or `_` are left alone; uploads keep their own rule.
- **Length.** A name is cut at 200 bytes. A name with nothing left becomes `Untitled`.

## Decisions

| # | Question | Decision |
| --- | --- | --- |
| D1 | How do title and filename stay equal? | Every title edit renames the file automatically |
| D2 | What happens to a forbidden character? | It is replaced, and the resulting name is shown while typing |
| D3 | Who chooses the style? | Each wiki, with `naming.style` in `.gitquire/config.yml`; `GITQUIRE_NAMING` is the server's default |
| D4 | What do existing wikis get on upgrade? | The new style for new names; existing pages keep theirs |
| D5 | A tool that renames existing pages? | Yes, as the last package |

Values: `natural`, `slug` (lowercase words joined by hyphens) and `off` (exactly as typed, no clash check). The default is `natural`. An unknown value of `GITQUIRE_NAMING` means `natural` and logs a warning.

## Title and filename

The title is the `title` property if the page has one, otherwise its first level-1 heading. Other heading levels and code blocks do not count.

- **When.** Once the cursor leaves the title or the editor loses focus, never per key press.
- **What.** The same rename as in the sidebar, links included, with a short message and an Undo button. Renaming in the sidebar updates the title.
- **Clash.** The title stays as typed, the file keeps its name, and a message links to the other page.
- **Forbidden characters** stay in the title: "Q1: Plan?" and `Q1 - Plan.md` count as equal.
- **Never renamed this way.** `README`, `index`, `AGENTS.md`, `log.md`, names starting with `.` or `_`, and pages whose title is empty.
- **Existing pages.** Nothing is renamed on upgrade, only when someone next edits the title.
- **Agents.** A title change renames too, and the tool result reports the new path. Git pushes never rename.
- **Drafts.** The rename stays in the draft until it is published.
- **Other styles.** `slug` renames to the hyphenated form; `off` never renames automatically.
- **Old addresses.** The server already keeps a list of old names (`removed-docs.json`), so an old GitQuire address opens the renamed page.
- **Links.** With `natural`, `[[Old]]` becomes `[[New]]`, so links show the new name. A link with its own text keeps that text.

## Work packages

| Package | What it does | Starts after |
| --- | --- | --- |
| WP1 Drafts and Git names | Read Git output with `-z` in the drafts code (#444) | – |
| WP2 Link matching | Prefer the closest page name: exact path, ignoring case, hyphenated form, folder index, page name in any folder, then the loose match (#445) | – |
| WP3 Rule and setting | `natural` in `core/gitquire/naming.ts`, clash check in create, rename, move and duplicate, setting per wiki | – |
| WP4 App | Resulting name while typing, clash message with link, right title for sidebar pages, `Untitled` and `Untitled 2`, the setting in the wiki's preferences | WP3 |
| WP5 Title and filename | D1 and the list of old names | WP4 |
| WP6 Agents | Rule for new pages from the `write` tool, report the saved name, naming text in `AGENTS.md` follows the setting | WP3 |
| WP7 Names from Git | Unsafe and clashing names listed in the Problems panel; never changed or blocked | WP3 |
| WP8 Switch and docs | `natural` becomes the default; docs and changelog | WP1–WP7 |
| WP9 Rename existing pages | Admin preview, pages can be unticked, links rewritten, one commit; lists open drafts first | WP8 |

## Risks

- Names with spaces need quotes in shells. `AGENTS.md` says so in one sentence.
- Renaming many pages while drafts are open causes conflicts; WP9 asks first.
- `C#` becomes `C`, and is refused if `C` exists.
- Links from outside GitQuire, such as a file address on GitHub, break when a file is renamed.
