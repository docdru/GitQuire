import { t } from '@lingui/core/macro';
import {
  AtSign,
  CalendarDays,
  CalendarPlus,
  GanttChart,
  KanbanSquare,
  ListChecks,
  ListTodo,
  ListTree,
  Table,
} from 'lucide-react';
import { dateTextFor, isInTaskItem, isoDate, openDatePickerForEditor } from './date-picker-event';
import type { SlashCommandContext, SlashCommandItem } from './items';

type ViewKind = 'table' | 'board' | 'timeline' | 'actions';

export const VIEW_STARTERS: Readonly<Record<ViewKind, string>> = {
  table: 'view: table\ncolumns: status, owner, due',
  board: 'view: board\ngroup: status',
  timeline: 'view: timeline\ndate: due',
  actions: 'view: actions\ngroup: person',
};

function insertViewBlock(kind: ViewKind) {
  return ({ chain, editor, afterCommit }: SlashCommandContext) => {
    chain()
      .insertContent({
        type: 'codeBlock',
        attrs: { language: 'gitquire-view' },
        content: [{ type: 'text', text: VIEW_STARTERS[kind] }],
      })
      .run();
    afterCommit(() => {
      const { $from } = editor.state.selection;
      for (let depth = $from.depth; depth >= 0; depth--) {
        const node = $from.node(depth);
        if (node.type.name === 'codeBlock') {
          editor.commands.setTextSelection($from.end(depth));
          return;
        }
      }
    });
  };
}

function textBeforeCaret(ctx: SlashCommandContext): string {
  const { $from } = ctx.state.selection;
  return $from.parent.textBetween(0, $from.parentOffset);
}

function insertMentionTrigger(ctx: SlashCommandContext): void {
  const before = textBeforeCaret(ctx);
  const text = before.length > 0 && !/\s$/.test(before) ? ' @' : '@';
  ctx.chain().insertContent({ type: 'text', text }).run();
}

function insertTableOfContents({ chain }: SlashCommandContext): void {
  chain()
    .insertContent({
      type: 'commentBlock',
      attrs: { sourceForm: 'html', sourceLayout: 'inline' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'toc' }] }],
    })
    .run();
}

export function getObjectItems(): SlashCommandItem[] {
  return [
    {
      name: 'tableOfContents',
      label: t`Table of contents`,
      icon: ListTree,
      category: 'structure',
      aliases: ['toc', 'contents', 'outline', 'headings'],
      description: t`A live list of this page's headings. Saved as <!-- toc -->, which GitHub hides.`,
      command: insertTableOfContents,
    },
    {
      name: 'actionItem',
      label: t`Action item`,
      icon: ListChecks,
      category: 'lists',
      aliases: ['action', 'todo', 'assign', 'task'],
      description: t`A task for a person: pick who, then write what. It shows in their Action items view.`,
      command: (ctx) => {
        if (!isInTaskItem(ctx.state)) ctx.chain().toggleTaskList().run();
        ctx.afterCommit(() => {
          ctx.editor.chain().focus().insertContent({ type: 'text', text: '@' }).run();
        });
      },
    },
    {
      name: 'mention',
      label: t`Mention a person`,
      icon: AtSign,
      category: 'pages',
      aliases: ['@', 'person', 'people', 'user', 'mention'],
      description: t`Insert an @mention. In an action item or a comment it notifies the person.`,
      command: insertMentionTrigger,
    },
    {
      name: 'date',
      label: t`Date`,
      icon: CalendarDays,
      category: 'pages',
      aliases: ['date', 'day', 'due', 'calendar', 'deadline'],
      description: t`Pick a date. In an action item it becomes the due date.`,
      command: ({ editor, afterCommit }) => {
        afterCommit(() => openDatePickerForEditor({ editor }));
      },
    },
    {
      name: 'today',
      label: t`Today`,
      icon: CalendarPlus,
      category: 'pages',
      aliases: ['today', 'now', 'date'],
      description: t`Insert today's date. In an action item it becomes the due date.`,
      command: ({ chain, state }) => {
        chain()
          .insertContent({ type: 'text', text: dateTextFor(state, isoDate(new Date())) })
          .run();
      },
    },
    {
      name: 'view-table',
      label: t`Table view`,
      icon: Table,
      category: 'pages',
      aliases: ['view', 'table view', 'database', 'list pages'],
      description: t`A live table of the pages that have properties.`,
      command: insertViewBlock('table'),
    },
    {
      name: 'view-board',
      label: t`Board view`,
      icon: KanbanSquare,
      category: 'pages',
      aliases: ['view', 'board', 'kanban'],
      description: t`Pages as cards in columns, by status or another property.`,
      command: insertViewBlock('board'),
    },
    {
      name: 'view-timeline',
      label: t`Timeline view`,
      icon: GanttChart,
      category: 'pages',
      aliases: ['view', 'timeline', 'calendar', 'gantt'],
      description: t`Pages along a date property.`,
      command: insertViewBlock('timeline'),
    },
    {
      name: 'view-actions',
      label: t`Action items view`,
      icon: ListTodo,
      category: 'pages',
      aliases: ['view', 'actions', 'action items', 'tasks', 'todos'],
      description: t`Every open action item in the wiki, by person.`,
      command: insertViewBlock('actions'),
    },
  ];
}
