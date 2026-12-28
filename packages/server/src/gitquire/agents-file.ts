import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NamingRule } from '@gitquire/core/gitquire/naming';
import { agentsFileSections } from './authoring-guide.ts';
import { projectNamingRule } from './naming.ts';

const AGENTS_FILE_NAME = 'AGENTS.md';
export const AGENTS_SECTION_BEGIN =
  '<!-- gitquire:begin — written by GitQuire; edit outside this section -->';
export const AGENTS_SECTION_END = '<!-- gitquire:end -->';

const NAME_RULES: Record<NamingRule, string> = {
  natural: `- A page's file name is its title: the page titled "Meeting Notes 2026" is
  \`Meeting Notes 2026.md\`. Characters that break Windows or wiki links, such
  as \`: / ? # [ ]\`, are replaced or left out of the file name. In a shell,
  put names with spaces in quotes.`,
  slug: `- File and folder names are lowercase words joined by hyphens:
  \`meeting-notes-2026.md\`. The readable title is the \`# Title\` in the page.`,
  off: `- File and folder names are kept exactly as they are given. The readable
  title is the \`# Title\` in the page. In a shell, put names with spaces in
  quotes.`,
};

export function agentsSection(rule: NamingRule): string {
  return `# Working in this wiki

This repository is a team wiki edited with GitQuire. Every page is a Markdown
file. People edit the same files live, so keep changes small and targeted.

## Editing pages
- Change only the passage you were asked to change. Do not reformat, rewrap
  or reorder the rest of the file.
- Edit in place. Never regenerate a whole file from memory.
- Leave the frontmatter at the top alone unless asked; keep unknown fields.
- Leave \`gitquire-view\` blocks and \`<Mirror>\` tags as they are unless
  asked to change them; they are live views and shared content, see below.

## Names and links
${NAME_RULES[rule]}
- Link pages as \`[[Meeting Notes 2026]]\`. Do not rename or move a page by
  hand; links in other pages would break. Ask for it to be done in GitQuire.
- A relation to another page is a frontmatter property or a line
  \`relation:: [[Page]]\`.

## PDFs and other files
- A PDF shown in a page is a link alone in its paragraph whose title is
  \`pdf\` (a small thumbnail) or \`pdf show\` (the PDF shown in the page):
  \`[Quarterly report](notes.assets/report.pdf "pdf")\`. \`#page=3\` after the
  file name opens it at page 3. The same link inside a sentence stays a link.
- To switch a PDF between thumbnail and shown, change only that title.
- Read a PDF with \`exec cat file.pdf\`: you get its text page by page. A
  scanned PDF has no text.
- Files are committed to the repository; do not add large files. GitQuire
  refuses uploads above its limit (25 MB unless the server says otherwise).

## Action items
- \`- [ ] Send draft to Anna 📅 2026-11-20\`. Tick with \`- [x]\`.
- \`@login\` in an action item or comment notifies that person. Only mention
  someone when they need to act.

## Comments
Comments are footnotes whose label starts with \`c-\`.

    The quarterly numbers[^c-7f3a] look good.

    [^c-7f3a]: 💬 on "quarterly numbers"

        - **@alice** · 2026-11-14 10:32 — Where do these come from?

- **Read them first.** A comment on a passage you are about to change may
  be an instruction or an open question about it.
- **Keep the mark.** When you rewrite a sentence, keep its \`[^c-…]\` mark at
  the end of the passage it belongs to. If you delete the passage, delete
  only the mark and leave the thread.
- **Reply** by adding one list line at the end of the thread, indented like
  the others: \`- **@your-name** · YYYY-MM-DD HH:MM — text\` (time in UTC).
  Say what you changed.
- **Do not** edit or delete other people's lines, resolve threads, or
  invent a thread under someone else's name.
- **New comment:** add a mark \`[^c-xxxx]\` with four new random letters or
  digits after the passage, and a thread at the end of the file in the form
  above.
- Real footnotes (labels not starting with \`c-\`) are page content.

## Review threads on drafts
A draft can also have review threads: comments on its changes. They are not
footnotes and are never written into pages. Read and write them with the
\`workspace\` tool (\`review: "list"\`, \`"comment"\`, \`"reply"\`, \`"suggest"\`).

- **Read them first.** Before changing a passage in a draft, list its review
  threads; they may ask for exactly that change.
- **Reply** in the thread saying what you changed.
- **Do not resolve** threads, approve, accept suggestions or publish; people
  do that.

${agentsFileSections()}

## Committing
- Change pages through GitQuire's MCP tools or through Git (clone, commit,
  push). Do not edit the files on the GitQuire server: it does not watch
  them, so open pages would not show the change.
- One commit per request, with a message saying what changed and why.
- Pull before you start and before you push; do not force-push.
- Never touch hidden folders such as \`.gitquire/\`.`;
}

function block(rule: NamingRule): string {
  return `${AGENTS_SECTION_BEGIN}\n${agentsSection(rule)}\n${AGENTS_SECTION_END}`;
}

export function withAgentsSection(existing: string | undefined, rule: NamingRule): string {
  if (existing === undefined || existing.trim() === '') return `${block(rule)}\n`;
  const begin = existing.indexOf(AGENTS_SECTION_BEGIN);
  const end = begin === -1 ? -1 : existing.indexOf(AGENTS_SECTION_END, begin);
  if (begin !== -1 && end !== -1) {
    return `${existing.slice(0, begin)}${block(rule)}${existing.slice(end + AGENTS_SECTION_END.length)}`;
  }
  return `${existing.trimEnd()}\n\n${block(rule)}\n`;
}

export type AgentsFileOutcome = 'created' | 'updated' | 'unchanged' | 'off';

export function ensureAgentsFile(
  dir: string,
  env: { GITQUIRE_AGENTS_FILE?: string; GITQUIRE_NAMING?: string },
): AgentsFileOutcome {
  if ((env.GITQUIRE_AGENTS_FILE ?? '').trim().toLowerCase() === 'off') return 'off';
  const path = join(dir, AGENTS_FILE_NAME);
  const existing = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  const next = withAgentsSection(existing, projectNamingRule(dir, { ...env }));
  if (next === existing) return 'unchanged';
  writeFileSync(path, next);
  return existing === undefined ? 'created' : 'updated';
}
