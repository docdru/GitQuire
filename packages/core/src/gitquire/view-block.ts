export const VIEW_BLOCK_LANGUAGE = 'gitquire-view';
export const SAVED_VIEW_FOLDER = 'views';

export const VIEW_KINDS = ['table', 'board', 'timeline', 'actions'] as const;
export type ViewKind = (typeof VIEW_KINDS)[number];

export const ACTION_GROUPINGS = ['page', 'due', 'person'] as const;
export type ActionGrouping = (typeof ACTION_GROUPINGS)[number];

export const VIEW_BLOCK_KEYS = [
  'view',
  'filter',
  'search',
  'columns',
  'sort',
  'group',
  'date',
  'person',
  'done',
] as const;
export type ViewBlockKey = (typeof VIEW_BLOCK_KEYS)[number];

export const VIEW_NONE_WORD = '(none)';
export const VIEW_DONE_WORDS = ['show', 'yes', 'true'] as const;
export const VIEW_BLOCK_MAX_LINES = 50;
export const VIEW_BLOCK_MAX_LINE_CHARS = 256;
export const VIEW_BLOCK_MAX_VALUE_CHARS = 200;
export const VIEW_LINE_RE = /^\s*([A-Za-z]+)\s*:\s*(.*?)\s*$/;
export const VIEW_FILTER_RE = /^(.+?)\s*=\s*(.*)$/;
export const VIEW_SORT_RE = /^(.*?)(?:\s+(asc|desc))?$/i;

const KEYS_FOR_KIND: Readonly<Record<ViewKind, ReadonlySet<ViewBlockKey>>> = {
  table: new Set(['view', 'filter', 'search', 'columns', 'sort']),
  board: new Set(['view', 'filter', 'group']),
  timeline: new Set(['view', 'filter', 'search', 'date']),
  actions: new Set(['view', 'search', 'group', 'person', 'done']),
};

const DONE_OFF_WORDS: readonly string[] = ['hide', 'no', 'false'];
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export interface ViewBlockProblem {
  line: number;
  code: string;
  message: string;
}

export interface ViewBlockInPage {
  firstLine: number;
  source: string;
}

function isKey(word: string): word is ViewBlockKey {
  return (VIEW_BLOCK_KEYS as readonly string[]).includes(word);
}

function isKind(word: string): word is ViewKind {
  return (VIEW_KINDS as readonly string[]).includes(word);
}

function list(words: readonly string[]): string {
  return words.map((word) => `\`${word}\``).join(', ');
}

function declaredKind(lines: readonly string[]): ViewKind | 'unknown' {
  let declared: ViewKind | 'unknown' = 'table';
  for (const line of lines) {
    const match = VIEW_LINE_RE.exec(line.slice(0, VIEW_BLOCK_MAX_LINE_CHARS));
    if (match === null || (match[1] as string).toLowerCase() !== 'view') continue;
    const kind = (match[2] as string).slice(0, VIEW_BLOCK_MAX_VALUE_CHARS).toLowerCase();
    declared = isKind(kind) ? kind : 'unknown';
  }
  return declared;
}

function valueProblem(
  kind: ViewKind | 'unknown',
  key: ViewBlockKey,
  value: string,
): string | undefined {
  const lower = value.toLowerCase();
  if (key === 'view') {
    return isKind(lower)
      ? undefined
      : `\`view:\` must be one of ${list(VIEW_KINDS)}, not "${value}".`;
  }
  if (key === 'group' && kind === 'actions') {
    return (ACTION_GROUPINGS as readonly string[]).includes(lower)
      ? undefined
      : `\`group:\` of an actions view must be one of ${list(ACTION_GROUPINGS)}, not "${value}".`;
  }
  if (key === 'filter') {
    const filter = VIEW_FILTER_RE.exec(value);
    const property = (filter === null ? value : (filter[1] as string)).trim();
    return property === '' || property.startsWith('=')
      ? '`filter:` needs a property, as in `filter: type = task`.'
      : undefined;
  }
  if (key === 'done') {
    return [...VIEW_DONE_WORDS, ...DONE_OFF_WORDS].includes(lower)
      ? undefined
      : `\`done:\` takes \`show\`, not "${value}".`;
  }
  if (key === 'person') {
    return lower === 'nobody' || /^@?[a-z0-9][a-z0-9._-]*$/i.test(value)
      ? undefined
      : `\`person:\` takes \`@login\` or \`nobody\`, not "${value}".`;
  }
  if (value === '' && key !== 'search') return `\`${key}:\` has no value.`;
  return undefined;
}

export function viewBlockProblems(source: string): ViewBlockProblem[] {
  const lines = source.split('\n');
  const kind = declaredKind(lines.slice(0, VIEW_BLOCK_MAX_LINES));
  const problems: ViewBlockProblem[] = [];
  const seen = new Set<ViewBlockKey>();
  let sawView = false;
  lines.forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === '') return;
    if (index >= VIEW_BLOCK_MAX_LINES) {
      if (index === VIEW_BLOCK_MAX_LINES) {
        problems.push({
          line,
          code: 'too-many-lines',
          message: `Only the first ${VIEW_BLOCK_MAX_LINES} lines of a view are read.`,
        });
      }
      return;
    }
    if (raw.length > VIEW_BLOCK_MAX_LINE_CHARS) {
      problems.push({
        line,
        code: 'line-too-long',
        message: `Lines longer than ${VIEW_BLOCK_MAX_LINE_CHARS} characters are cut.`,
      });
    }
    const match = VIEW_LINE_RE.exec(raw.slice(0, VIEW_BLOCK_MAX_LINE_CHARS));
    if (match === null) {
      problems.push({
        line,
        code: 'not-a-setting',
        message: `"${raw.trim()}" is not a \`key: value\` line; GitQuire ignores it.`,
      });
      return;
    }
    const key = (match[1] as string).toLowerCase();
    const value = (match[2] as string).slice(0, VIEW_BLOCK_MAX_VALUE_CHARS);
    if (!isKey(key)) {
      problems.push({
        line,
        code: 'unknown-key',
        message: `\`${key}:\` is not a view setting; use ${list(VIEW_BLOCK_KEYS)}.`,
      });
      return;
    }
    if (key === 'view') sawView = true;
    if (seen.has(key)) {
      problems.push({
        line,
        code: 'repeated-key',
        message: `\`${key}:\` appears more than once; the last one wins.`,
      });
    }
    seen.add(key);
    const valueMessage = valueProblem(kind, key, value);
    if (valueMessage !== undefined) {
      problems.push({ line, code: 'bad-value', message: valueMessage });
      return;
    }
    if (kind !== 'unknown' && !KEYS_FOR_KIND[kind].has(key)) {
      problems.push({
        line,
        code: 'unused-key',
        message: `\`${key}:\` does nothing in a ${kind} view; a ${kind} view reads ${list([...KEYS_FOR_KIND[kind]])}.`,
      });
    }
  });
  if (!sawView) {
    problems.unshift({
      line: 1,
      code: 'missing-view',
      message: `The view has no \`view:\` line, so it shows as a table; start with \`view:\` and one of ${list(VIEW_KINDS)}.`,
    });
  }
  return problems;
}

export function viewBlocksInMarkdown(markdown: string): ViewBlockInPage[] {
  const lines = markdown.split('\n');
  const blocks: ViewBlockInPage[] = [];
  let index = 0;
  while (index < lines.length) {
    const open = FENCE_OPEN_RE.exec(lines[index] as string);
    if (open === null) {
      index += 1;
      continue;
    }
    const fence = open[1] as string;
    const info = (open[2] as string).trim();
    if (fence[0] === '`' && info.includes('`')) {
      index += 1;
      continue;
    }
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    let end = index + 1;
    while (end < lines.length && !close.test(lines[end] as string)) end += 1;
    if (info.split(/\s+/)[0]?.toLowerCase() === VIEW_BLOCK_LANGUAGE) {
      blocks.push({
        firstLine: index + 2,
        source: lines.slice(index + 1, end).join('\n'),
      });
    }
    index = end + 1;
  }
  return blocks;
}

export function viewBlockProblemsInMarkdown(markdown: string): ViewBlockProblem[] {
  return viewBlocksInMarkdown(markdown).flatMap((block) =>
    viewBlockProblems(block.source).map((problem) => ({
      ...problem,
      line: block.firstLine + problem.line - 1,
    })),
  );
}
