const ARROW_RE = /(?<=^|\s)(?:-->|->|→)(?=[ \t ]+\S)/u;
const MENTION_RE = /(?<![\w@])@[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?![\w-])/g;

export type DoneTaskPartKind = 'done' | 'mention' | 'arrow' | 'resolution';

export interface DoneTaskPart {
  kind: DoneTaskPartKind;
  from: number;
  to: number;
}

export function resolutionArrow(text: string): { from: number; to: number } | null {
  const match = ARROW_RE.exec(text);
  if (match === null) return null;
  return { from: match.index, to: match.index + match[0].length };
}

function doneAndMentions(text: string, from: number, to: number): DoneTaskPart[] {
  const parts: DoneTaskPart[] = [];
  let at = from;
  for (const match of text.slice(from, to).matchAll(MENTION_RE)) {
    const start = from + (match.index ?? 0);
    const end = start + match[0].length;
    if (start > at) parts.push({ kind: 'done', from: at, to: start });
    parts.push({ kind: 'mention', from: start, to: end });
    at = end;
  }
  if (to > at) parts.push({ kind: 'done', from: at, to });
  return parts;
}

export function doneTaskParts(text: string): DoneTaskPart[] {
  const arrow = resolutionArrow(text);
  if (arrow === null) return doneAndMentions(text, 0, text.length);
  const taskEnd = text.slice(0, arrow.from).trimEnd().length;
  return [
    ...doneAndMentions(text, 0, taskEnd),
    { kind: 'arrow', from: taskEnd, to: arrow.to },
    { kind: 'resolution', from: arrow.to, to: text.length },
  ];
}

export interface OpenTaskPart {
  mention: boolean;
  from: number;
  to: number;
}

export function openTaskParts(text: string): OpenTaskPart[] {
  return doneAndMentions(text, 0, text.length).map((part) => ({
    mention: part.kind === 'mention',
    from: part.from,
    to: part.to,
  }));
}
