import {
  ACTION_GROUPINGS,
  SAVED_VIEW_FOLDER,
  VIEW_BLOCK_LANGUAGE,
  VIEW_KINDS,
  VIEW_NONE_WORD,
} from '@gitquire/core/gitquire/view-block';

export const VIEW_PROBLEM_SOURCE = VIEW_BLOCK_LANGUAGE;

export interface AuthoringForm {
  id: string;
  registryName?: string;
  fallbackDisplayName: string;
  description: string;
  authoring: 'markdown' | 'jsx';
  example: string;
  guidance: string;
  summary: string;
}

function words(list: readonly string[]): string {
  return list.map((word) => `\`${word}\``).join(', ');
}

export const VIEW_SETTINGS: readonly (readonly [string, string])[] = [
  ['view', `${words(VIEW_KINDS)} (required)`],
  [
    'filter',
    `\`property = value\`; \`property = ${VIEW_NONE_WORD}\` for pages without it; only \`property\` for pages that have it (table, board, timeline)`,
  ],
  ['search', 'text the title or values must contain (table, timeline, actions)'],
  ['columns', 'table columns, separated by commas (table)'],
  [
    'sort',
    'up to three properties (a column or not), `title` or `changed`, separated by commas, each optionally followed by `desc` (table)',
  ],
  [
    'group',
    `board: the property whose values become the columns, such as \`status\`; actions: ${words(ACTION_GROUPINGS)}`,
  ],
  ['date', 'the date property to use (timeline)'],
  ['person', '`@login` or `nobody` (actions)'],
  ['done', '`show` to also list finished items (actions)'],
];

const VIEW_FORM: AuthoringForm = {
  id: 'View',
  fallbackDisplayName: 'View',
  description:
    'A live table, board, timeline or action-item list of the pages that have properties, shown inside a page.',
  authoring: 'markdown',
  example: [
    '# Open tasks',
    '',
    `\`\`\`${VIEW_BLOCK_LANGUAGE}`,
    'view: board',
    'filter: type = task',
    'group: status',
    '```',
    '',
    `\`\`\`${VIEW_BLOCK_LANGUAGE}`,
    'view: actions',
    'group: due',
    'person: @alice',
    '```',
  ].join('\n'),
  guidance: [
    `Write a fenced block with the language \`${VIEW_BLOCK_LANGUAGE}\` and one \`key: value\` line per setting:`,
    ...VIEW_SETTINGS.map(([key, meaning]) => `- \`${key}:\` ${meaning}`),
    'Before choosing a filter, group or date, look up which properties and values the pages really use (for example grep the frontmatter), so the view is not empty.',
    `Put the block where the person asks. A view of its own goes into a new page \`${SAVED_VIEW_FOLDER}/<name>.md\` with a \`# Title\` line above the block; the Views menu saves views there too.`,
    `Only add or change a view when asked; otherwise leave \`${VIEW_BLOCK_LANGUAGE}\` blocks as they are. GitQuire’s write and edit tools report problems in a view as \`${VIEW_PROBLEM_SOURCE}\` warnings with a line number: fix them.`,
  ].join('\n'),
  summary: `**View** — a \`\`\`${VIEW_BLOCK_LANGUAGE} fenced block of \`key: value\` lines (\`view:\` ${VIEW_KINDS.join(' | ')}, \`filter: property = value\`, \`group:\`, …) shows pages with properties as a live table, board, timeline or action-item list.`,
};

const PROPERTIES_FORM: AuthoringForm = {
  id: 'Properties',
  fallbackDisplayName: 'Page properties',
  description: 'Frontmatter that makes a page an object views can list, sort and group.',
  authoring: 'markdown',
  example: [
    '---',
    'type: task',
    'status: Doing',
    'owner: alice',
    'due: 2026-12-01',
    'tags: [web, q4]',
    '---',
    '',
    '# Rework the landing page',
  ].join('\n'),
  guidance:
    'YAML frontmatter at the very top of the page. There is no schema: reuse the property names and values similar pages already use (grep them first) so views pick the page up. Dates as YYYY-MM-DD, lists as `[a, b]`. Keep properties you do not change, including unknown ones. A meeting note has `type: meeting`, `date:` and `attendees:`; its decisions are the list under a `## Decisions` heading or lines starting with `Decision:`.',
  summary:
    '**Page properties** — YAML frontmatter (`type: task`, `status: Doing`, `owner: alice`, `due: 2026-12-01`) makes a page an object that views list, sort and group; reuse the names and values the wiki already uses.',
};

const ACTION_ITEM_FORM: AuthoringForm = {
  id: 'ActionItem',
  fallbackDisplayName: 'Action item',
  description: 'A task list item that shows up in the Action items view.',
  authoring: 'markdown',
  example:
    '- [ ] Send the notes to the board @bob due: 2026-12-01\n- [x] Collect screenshots → [[Launch screenshots]]',
  guidance:
    'A task list item anywhere in a page. `@login` makes it that person’s item and notifies them; a due date goes inside the item as `due: YYYY-MM-DD` (a `due` property in the frontmatter does not count for items). Tick it with `- [x]`. To say how a done item was resolved, add ` → ` and the result after the task text (`- [x] Call the gardener → Gardener comes on 2026-01-12`): only the part before the arrow is struck through.',
  summary:
    '**Action item** — `- [ ] text @login due: YYYY-MM-DD`; the mention assigns and notifies the person, `- [x]` marks it done.',
};

const MENTION_FORM: AuthoringForm = {
  id: 'Mention',
  fallbackDisplayName: 'Mention',
  description: 'A reference to a person by their Git host login.',
  authoring: 'markdown',
  example: 'Ask @alice about the budget.',
  guidance:
    '`@login` with the person’s Git host login. In page text a mention notifies nobody and is only listed under Mentions; in an action item or a comment it notifies the person. Only mention people who need to act.',
  summary:
    '**Mention** — `@login`; notifies the person only inside an action item or a comment, never in plain page text.',
};

const LINK_FORM: AuthoringForm = {
  id: 'TypedLink',
  fallbackDisplayName: 'Links and typed links',
  description: 'Links between pages, optionally saying how the pages relate.',
  authoring: 'markdown',
  example: [
    '---',
    'supersedes: "[[Decision 9]]"',
    'related:',
    '  - "[[Budget 2027]]"',
    '---',
    '',
    'See [[Project Atlas]].',
    '',
    'blocks:: [[Task B]]',
    '',
    'We agreed on the new layout [supersedes:: [[Decision 9]]] in the meeting.',
  ].join('\n'),
  guidance:
    'Link pages with `[[Page title]]`. Link to a heading with `[[Page title#heading-slug]]`, or `[[#heading-slug]]` for a heading on the same page; the slug is the heading text in lowercase with accents on Latin, Greek, Cyrillic, Arabic and Hebrew letters removed, each run of other characters turned into one hyphen and hyphens at either end dropped; a second heading with the same text gets `-1`, a third `-2`. Renaming a heading in place (same position and level) updates links to it in all pages automatically, so do not edit those links by hand; when you move, split or remove a heading, fix the links to it yourself. A typed link adds how the pages relate: a frontmatter property whose value is a quoted `"[[Page]]"` (or a list of them), or a `relation:: [[Page]]` field in the text, wrapped as `[relation:: [[Page]]]` inside a sentence. There is no fixed list of relations; reuse the words the wiki already uses. Never rename or move a page by editing text: links in other pages would break.',
  summary:
    '**Links** — `[[Page title]]`; a typed link is a frontmatter property `supersedes: "[[Decision 9]]"` or a field `blocks:: [[Task B]]` in the text.',
};

export const COMMENT_THREAD_FORM: AuthoringForm = {
  id: 'CommentThread',
  fallbackDisplayName: 'Comment thread',
  description: 'A GitQuire comment: a mark in the text and a thread at the end of the page.',
  authoring: 'markdown',
  example: [
    'The quarterly numbers[^c-7f3a] look good.',
    '',
    '[^c-7f3a]: 💬 on "quarterly numbers"',
    '',
    '    - **@alice** · 2026-11-14 10:32 — Where do these come from?',
  ].join('\n'),
  guidance:
    'Comments are footnotes whose label starts with `c-`. Read them before changing a passage. When you rewrite a passage keep its `[^c-…]` mark at its end; reply by adding one list line at the end of the thread, indented like the others, `- **@login** · YYYY-MM-DD HH:MM — text` (UTC). A new comment is a new mark with four random letters or digits plus a thread at the end of the page. Never edit other people’s lines or resolve threads. Real footnotes (labels not starting with `c-`) are page content.',
  summary:
    '**Comment thread** — a footnote whose label starts with `c-` (`text[^c-7f3a]` plus the thread at the end of the page); keep the mark when rewriting, reply with one list line.',
};

const MIRROR_FORM: AuthoringForm = {
  id: 'Mirror',
  registryName: 'Mirror',
  fallbackDisplayName: 'Mirror',
  description:
    'A read-only copy of a `<MirrorSource>` block from another page, so the same content stays in sync across pages.',
  authoring: 'jsx',
  example: [
    'In the page `sales/pricing.md`:',
    '',
    '<MirrorSource name="pricing-plans">',
    '  The plans and prices, written once.',
    '</MirrorSource>',
    '',
    'In any other page:',
    '',
    '<Mirror src="sales/pricing" name="pricing-plans" />',
  ].join('\n'),
  guidance:
    '`<MirrorSource name="…">` wraps the one place the content lives; `<Mirror src="…" name="…" />` shows it, read-only, in another page. `src` is the source page’s path without `.md`; `name` must equal the source’s name, a lowercase-hyphen slug unique within its page. Change the content only at the source, never copy it into the mirror, and do not rename a source that mirrors use. To find sources, grep for `<MirrorSource`.',
  summary:
    '**Mirror** — `<MirrorSource name="pricing-plans">…</MirrorSource>` marks shared content once; `<Mirror src="sales/pricing" name="pricing-plans" />` shows it read-only in other pages.',
};

export const PAGE_FEATURE_FORMS: readonly AuthoringForm[] = [
  PROPERTIES_FORM,
  VIEW_FORM,
  ACTION_ITEM_FORM,
  MENTION_FORM,
  LINK_FORM,
  COMMENT_THREAD_FORM,
  MIRROR_FORM,
];

export const AGENTS_FILE_FORMS: readonly AuthoringForm[] = [
  LINK_FORM,
  PROPERTIES_FORM,
  VIEW_FORM,
  ACTION_ITEM_FORM,
  MENTION_FORM,
  MIRROR_FORM,
];

export const PALETTE_POINTER =
  'Call `palette` for the full rules and copy-ready examples before writing one of these, or another rich block (callouts, diagrams, math, tabs, embeds).';

export function authoringSummary(): string {
  return [
    'GitQuire pages are Markdown with these additions:',
    ...PAGE_FEATURE_FORMS.map((form) => `- ${form.summary}`),
    PALETTE_POINTER,
  ].join('\n');
}

const EXAMPLE_FENCE = '````';

export function fencedExample(text: string): string {
  return `${EXAMPLE_FENCE}markdown\n${text}\n${EXAMPLE_FENCE}`;
}

export function agentsFileSections(): string {
  return AGENTS_FILE_FORMS.map((form) =>
    [`## ${form.fallbackDisplayName}`, form.guidance, '', fencedExample(form.example)].join('\n'),
  ).join('\n\n');
}
