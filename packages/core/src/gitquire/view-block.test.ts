import { describe, expect, test } from 'vitest';
import {
  viewBlockProblems,
  viewBlockProblemsInMarkdown,
  viewBlocksInMarkdown,
} from './view-block.ts';

function codes(source: string): string[] {
  return viewBlockProblems(source).map((problem) => problem.code);
}

describe('viewBlockProblems', () => {
  test('accepts the documented forms', () => {
    expect(codes('view: board\nfilter: type = task\ngroup: status')).toEqual([]);
    expect(
      codes('view: Table\nfilter: owner = (none)\ncolumns: status, owner\nsort: changed desc'),
    ).toEqual([]);
    expect(codes('view: timeline\nfilter: type = meeting\ndate: date\nsearch: budget')).toEqual([]);
    expect(codes('view: actions\ngroup: due\nperson: @alice\ndone: show')).toEqual([]);
    expect(codes('view: actions\nperson: nobody\n\n')).toEqual([]);
    expect(codes('view: table\nfilter: due')).toEqual([]);
  });

  test('reports a missing view line', () => {
    expect(codes('filter: type = task')).toEqual(['missing-view']);
    expect(codes('')).toEqual(['missing-view']);
  });

  test('reports an unknown kind with the allowed ones', () => {
    const [problem] = viewBlockProblems('view: kanban\ngroup: status');
    expect(problem).toMatchObject({ line: 1, code: 'bad-value' });
    expect(problem?.message).toContain('`board`');
    expect(codes('view: kanban\ngroup: status\nsort: title')).toEqual(['bad-value']);
  });

  test('reports unknown keys and lines that are not settings', () => {
    expect(viewBlockProblems('view: board\ncolumn: status\nby status')).toEqual([
      expect.objectContaining({ line: 2, code: 'unknown-key' }),
      expect.objectContaining({ line: 3, code: 'not-a-setting' }),
    ]);
  });

  test('reports settings the kind does not read', () => {
    expect(viewBlockProblems('view: board\ngroup: status\nsort: title')).toEqual([
      expect.objectContaining({ line: 3, code: 'unused-key' }),
    ]);
    expect(codes('view: table\ngroup: status')).toEqual(['unused-key']);
    expect(codes('view: board\nsearch: x\ngroup: status')).toEqual(['unused-key']);
  });

  test('checks the values of actions views', () => {
    expect(codes('view: actions\ngroup: status')).toEqual(['bad-value']);
    expect(codes('view: actions\ndone: maybe')).toEqual(['bad-value']);
    expect(codes('view: actions\nperson: Alice Smith')).toEqual(['bad-value']);
  });

  test('reports repeated keys and empty values', () => {
    expect(codes('view: board\ngroup: status\ngroup: owner')).toEqual(['repeated-key']);
    expect(codes('view: board\ngroup:')).toEqual(['bad-value']);
    expect(codes('view: table\nfilter: = task')).toEqual(['bad-value']);
  });
});

describe('viewBlocksInMarkdown', () => {
  test('finds view blocks with their first line', () => {
    const page = ['# Open tasks', '', '```gitquire-view', 'view: board', '```', ''].join('\n');
    expect(viewBlocksInMarkdown(page)).toEqual([{ firstLine: 4, source: 'view: board' }]);
  });

  test('skips examples nested in a longer fence and other code', () => {
    const page = [
      '````markdown',
      '```gitquire-view',
      'view: nonsense',
      '```',
      '````',
      '~~~ts',
      'const view = 1;',
      '~~~',
    ].join('\n');
    expect(viewBlocksInMarkdown(page)).toEqual([]);
  });

  test('reads a block that is not closed to the end of the page', () => {
    expect(viewBlocksInMarkdown('~~~gitquire-view\nview: table\n')).toEqual([
      { firstLine: 2, source: 'view: table\n' },
    ]);
  });
});

describe('viewBlockProblemsInMarkdown', () => {
  test('reports page line numbers', () => {
    const page = [
      '---',
      'type: view',
      '---',
      '',
      '```gitquire-view',
      'view: board',
      'sort: title',
      '```',
    ].join('\n');
    expect(viewBlockProblemsInMarkdown(page)).toEqual([
      expect.objectContaining({ line: 7, code: 'unused-key' }),
    ]);
  });

  test('is empty for pages without views', () => {
    expect(viewBlockProblemsInMarkdown('# Notes\n\n```js\nview: 1\n```\n')).toEqual([]);
  });
});
