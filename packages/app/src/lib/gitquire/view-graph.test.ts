import { describe, expect, test } from 'vitest';
import type { GraphData } from '@/components/graph-view-utils';
import type { PageObject, PageTask } from './objects';
import { parseViewBlock } from './view-block';
import { pagesOfView, viewBlockSources, viewGraph, viewMembers } from './view-graph';

function page(docName: string, fields: PageObject['fields'], tasks: PageTask[] = []): PageObject {
  return {
    docName,
    path: `${docName}.md`,
    title: `Title ${docName}`,
    modified: '2026-11-10',
    fields,
    tasks,
  };
}

function task(text: string, line: number, done = false): PageTask {
  return { id: `t${line}`, text, done, line, mentions: [] };
}

const pages = [
  page('tasks/a', { type: 'task', status: 'Doing' }, [task('Open item', 5)]),
  page('tasks/b', { type: 'task', status: 'Done' }, [task('Closed item', 5, true)]),
  page('notes/2026-11-01', { type: 'meeting', date: '2026-11-01' }),
  page('views/tasks', { title: 'Tasks' }),
];

const doc = (id: string) => ({
  kind: 'doc' as const,
  id,
  docName: id,
  label: id,
  anchor: null,
});

describe('view blocks in a page', () => {
  test('finds gitquire-view fences only', () => {
    const markdown = [
      '# Tasks',
      '```gitquire-view',
      'view: table',
      'filter: type = task',
      '```',
      '```js',
      'view: board',
      '```',
      '~~~~ gitquire-view',
      'view: actions',
      '~~~~',
    ].join('\n');
    expect(viewBlockSources(markdown)).toEqual([
      'view: table\nfilter: type = task',
      'view: actions',
    ]);
  });

  test('a page without views has none', () => {
    expect(viewBlockSources('# Plain\n\n[[tasks/a]]\n')).toEqual([]);
  });

  test('an unclosed fence is not a view', () => {
    expect(viewBlockSources('```gitquire-view\nview: table\n')).toEqual([]);
  });
});

describe('pages a view lists', () => {
  test('table uses the filter', () => {
    const listed = pagesOfView(pages, parseViewBlock('view: table\nfilter: type = task'));
    expect(listed.map((p) => p.docName).sort()).toEqual(['tasks/a', 'tasks/b']);
  });

  test('board lists the pages on its columns', () => {
    const spec = parseViewBlock('view: board\nfilter: type = task\ngroup: status');
    const listed = pagesOfView(pages, spec);
    expect(listed.map((p) => p.docName).sort()).toEqual(['tasks/a', 'tasks/b']);
  });

  test('actions list the pages with matching items', () => {
    const listed = pagesOfView(pages, parseViewBlock('view: actions'));
    expect(listed.map((p) => p.docName)).toEqual(['tasks/a']);
  });

  test('timeline lists dated pages', () => {
    const listed = pagesOfView(pages, parseViewBlock('view: timeline\ndate: date'));
    expect(listed.map((p) => p.docName)).toEqual(['notes/2026-11-01']);
  });

  test('the view page itself is not its own member', () => {
    const members = viewMembers('```gitquire-view\nview: table\n```', pages, 'views/tasks');
    expect(members.map((p) => p.docName)).not.toContain('views/tasks');
  });
});

describe('graph of a view page', () => {
  const full: GraphData = {
    nodes: [
      doc('tasks/a'),
      doc('tasks/b'),
      doc('other'),
      {
        kind: 'external',
        id: 'url:https://example.com',
        label: 'example',
        url: 'https://example.com',
      },
    ],
    links: [
      { source: 'tasks/a', target: 'tasks/b' },
      { source: 'tasks/a', target: 'other' },
      { source: 'tasks/b', target: 'url:https://example.com' },
    ],
  };

  const members = [pages[0] as PageObject, pages[1] as PageObject, pages[2] as PageObject];

  const graph = viewGraph({
    viewDocName: 'views/tasks',
    viewTitle: 'Tasks',
    members,
    neighbourhood: { nodes: [], links: [] },
    full,
  });

  test('shows the view page and every listed page, linked ones or not', () => {
    const ids = graph.nodes.map((n) => n.id);
    expect(ids).toEqual(
      expect.arrayContaining(['views/tasks', 'tasks/a', 'tasks/b', 'notes/2026-11-01']),
    );
    const unlinked = graph.nodes.find((n) => n.id === 'notes/2026-11-01');
    expect(unlinked?.label).toBe('Title notes/2026-11-01');
  });

  test('joins the view page to each listed page', () => {
    for (const member of members) {
      expect(graph.links).toContainEqual({ source: 'views/tasks', target: member.docName });
    }
  });

  test('keeps links between listed pages and out to the web, not to other pages', () => {
    expect(graph.links).toContainEqual({ source: 'tasks/a', target: 'tasks/b' });
    expect(graph.links).toContainEqual({ source: 'tasks/b', target: 'url:https://example.com' });
    expect(graph.links).not.toContainEqual({ source: 'tasks/a', target: 'other' });
    expect(graph.nodes.map((n) => n.id)).not.toContain('other');
  });

  test('keeps the usual neighbourhood', () => {
    const withNeighbours = viewGraph({
      viewDocName: 'views/tasks',
      viewTitle: 'Tasks',
      members: [],
      neighbourhood: {
        nodes: [doc('views/tasks'), doc('home')],
        links: [{ source: 'home', target: 'views/tasks' }],
      },
      full,
    });
    expect(withNeighbours.nodes.map((n) => n.id).sort()).toEqual(['home', 'views/tasks']);
    expect(withNeighbours.links).toEqual([{ source: 'home', target: 'views/tasks' }]);
  });
});
