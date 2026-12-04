import type { EditorState } from '@tiptap/pm/state';
import type { Editor } from '@tiptap/react';

export const DATE_PICKER_OPEN_EVENT = 'gq:date-picker-open';

export interface DatePickerOpenDetail {
  editor: Editor;
}

export function openDatePickerForEditor(detail: DatePickerOpenDetail): void {
  if (typeof document === 'undefined') return;
  document.dispatchEvent(new CustomEvent<DatePickerOpenDetail>(DATE_PICKER_OPEN_EVENT, { detail }));
}

export function isInTaskItem(state: EditorState): boolean {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.type.name === 'listItem') return node.attrs.checked !== null;
  }
  return false;
}

export function isoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function nextMonday(date: Date): Date {
  const daysAhead = (8 - date.getDay()) % 7 || 7;
  return addDays(date, daysAhead);
}

export function dateTextFor(state: EditorState, date: string): string {
  if (!isInTaskItem(state)) return date;
  const { $from } = state.selection;
  const before = $from.parent.textBetween(0, $from.parentOffset);
  if (/(?:^|[^\w-])due:?\s*$/i.test(before)) return date;
  const spacer = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  return `${spacer}due: ${date}`;
}
