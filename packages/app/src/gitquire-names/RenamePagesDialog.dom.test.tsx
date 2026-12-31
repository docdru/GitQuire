import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  plural: (count: number, forms: { one: string; other: string }) =>
    (count === 1 ? forms.one : forms.other).replace('#', String(count)),
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);
const toast = { success: vi.fn(), info: vi.fn(), error: vi.fn() };
vi.doMock('sonner', () => ({ toast }));

const { RenamePagesDialog } = await import('./RenamePagesDialog');

let renames: unknown[] = [];
let drafts: unknown[] = [];
let applyAnswer: () => Response = () => Response.json({ renamed: [], skipped: [] });
let sent: unknown[] = [];

beforeEach(() => {
  renames = [
    { from: 'notes/plan-b.md', to: 'notes/Plan B.md' },
    { from: 'roadmap.md', to: 'Roadmap.md' },
    { from: 'old.md', to: 'Roadmap.md', taken: 'roadmap.md' },
  ];
  drafts = [];
  sent = [];
  for (const mock of Object.values(toast)) mock.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/title-renames/apply')) {
        sent.push(JSON.parse(String(init?.body)));
        return applyAnswer();
      }
      if (url.endsWith('/api/title-renames')) return Response.json({ renames });
      return Response.json({ enabled: true, me: 'alice', viewing: null, drafts });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('RenamePagesDialog', () => {
  test('renames only the pages that stay ticked', async () => {
    applyAnswer = () => Response.json({ renamed: [{}], skipped: ['x.md'] });
    const onClose = vi.fn();
    render(<RenamePagesDialog onClose={onClose} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Roadmap\.md/ }));
    expect(screen.getByTestId('rename-pages-taken').textContent).toContain('old.md');
    fireEvent.click(screen.getByRole('button', { name: 'Rename 1 page' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent).toEqual([{ renames: [{ from: 'notes/plan-b.md', to: 'notes/Plan B.md' }] }]);
    expect(toast.success).toHaveBeenCalledWith('Renamed 1 page');
    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  test('a page whose heading says something else than its name starts unticked', async () => {
    renames = [
      { from: 'notes/plan-b.md', to: 'notes/Plan B.md' },
      { from: 'Daily/2026-12-30.md', to: 'Daily/Tasks.md', differs: true },
    ];
    render(<RenamePagesDialog onClose={() => {}} />);
    const differing = await screen.findByRole('checkbox', { name: /Tasks\.md/ });
    expect(differing.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('button', { name: 'Rename 1 page' })).toBeTruthy();
    fireEvent.click(differing);
    expect(screen.getByRole('button', { name: 'Rename 2 pages' })).toBeTruthy();
  });

  test('the box at the top unticks and ticks every page', async () => {
    render(<RenamePagesDialog onClose={() => {}} />);
    const all = await screen.findByRole('checkbox', { name: /selected/ });
    fireEvent.click(all);
    expect(screen.getByTestId('rename-pages-apply').hasAttribute('disabled')).toBe(true);
    fireEvent.click(all);
    expect(screen.getByRole('button', { name: 'Rename 2 pages' })).toBeTruthy();
  });

  test('names the open drafts, not the closed ones', async () => {
    drafts = [
      { slug: 'a', title: 'Spring plan', status: 'review' },
      { slug: 'b', title: 'Old news', status: 'published' },
    ];
    render(<RenamePagesDialog onClose={() => {}} />);
    const warning = await screen.findByTestId('rename-pages-drafts');
    expect(warning.textContent).toContain('Spring plan');
    expect(warning.textContent).not.toContain('Old news');
  });

  test('says when there is nothing to rename, and stays open when renaming fails', async () => {
    const onClose = vi.fn();
    applyAnswer = () => new Response('{}', { status: 409 });
    render(<RenamePagesDialog onClose={onClose} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Rename 2 pages' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    renames = [];
    render(<RenamePagesDialog onClose={onClose} />);
    expect(await screen.findByText(/already named like its title/)).toBeTruthy();
  });
});
