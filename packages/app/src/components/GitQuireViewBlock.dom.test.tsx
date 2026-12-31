import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { PageObject } from '@/lib/gitquire/objects';

const TODO_COUNT = 23;

function task(name: string, status: string): PageObject {
  return {
    docName: `tasks/${name}`,
    path: `tasks/${name}.md`,
    title: name,
    modified: '2026-12-01',
    fields: { type: 'task', status },
    tasks: [],
  };
}

vi.mock('@/lib/gitquire/objects', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/gitquire/objects')>()),
  fetchObjects: async () => ({
    pages: [
      ...Array.from({ length: TODO_COUNT }, (_, index) => task(`Task ${index + 1}`, 'To do')),
      task('Finished', 'Done'),
    ],
    truncated: false,
  }),
}));

const { GitQuireViewBlock } = await import('./GitQuireViewBlock');

afterEach(cleanup);

describe('board in a page', () => {
  test('unfolds a long column and folds it again', async () => {
    render(
      <GitQuireViewBlock
        source={'view: board\ngroup: status'}
        codeShown={false}
        editable={false}
      />,
    );
    const heading = await screen.findByRole('heading', { name: /To do/ });
    const column = within(heading.parentElement as HTMLElement);
    expect(column.getAllByRole('link')).toHaveLength(20);
    expect(screen.getAllByRole('button')).toHaveLength(1);

    const more = column.getByRole('button', { name: '3 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(column.getAllByRole('link')).toHaveLength(TODO_COUNT);

    const fewer = column.getByRole('button', { name: 'Show fewer' });
    expect(fewer.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(fewer);
    expect(column.getAllByRole('link')).toHaveLength(20);
  });
});
