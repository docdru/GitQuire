import type { ValidationAuditResponse } from '@gitquire/core/markdown/lint';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.doMock('@lingui/react/macro', () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));

const { NameProblems, useNameProblems } = await import('./NameProblems');

function Panel({ audit }: { audit: ValidationAuditResponse }) {
  return <NameProblems problems={useNameProblems(audit)} />;
}

const audit: ValidationAuditResponse = {
  files: [],
  fileCount: 0,
  errorCount: 0,
  warningCount: 0,
  warnings: [],
};

function serve(body: unknown, status = 200) {
  const fetched = vi.fn(async () => Response.json(body, { status }));
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('NameProblems', () => {
  test('lists unsafe and look-alike names with a link to each', async () => {
    serve({
      problems: [
        { path: 'notes/Issue #12.md', folder: false, savedAs: 'Issue 12.md' },
        { path: 'ideas', folder: true, alike: 'Ideas' },
      ],
    });
    render(<Panel audit={audit} />);
    const [page, folder] = await screen.findAllByRole('link');
    expect(page?.textContent).toContain('“Issue #12.md” does not work on Windows');
    expect(page?.getAttribute('href')).toBe('#/notes/Issue%20%2312');
    expect(folder?.textContent).toContain('“ideas” and “Ideas” are too alike');
    expect(folder?.getAttribute('href')).toBe('#/ideas/');
  });

  test('shows at most 50 and counts the rest', async () => {
    const problems = Array.from({ length: 53 }, (_, n) => ({
      path: `a${n}?.md`,
      folder: false,
      savedAs: `a${n}.md`,
    }));
    serve({ problems });
    render(<Panel audit={audit} />);
    expect(await screen.findAllByRole('link')).toHaveLength(50);
    expect(screen.getByText(/And\s*3\s*more/)).toBeTruthy();
  });

  test('shows nothing without problems or when the request fails', async () => {
    const fetched = serve({}, 500);
    const { rerender, container } = render(<Panel audit={audit} />);
    await waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
    serve({ problems: [] });
    rerender(<Panel audit={{ ...audit }} />);
    expect(container.textContent).toBe('');
  });
});
