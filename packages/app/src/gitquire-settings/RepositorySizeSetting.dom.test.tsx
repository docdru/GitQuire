import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { formatBytes } from '@/lib/gitquire/format-bytes';
import { RepositorySizeSetting } from './RepositorySizeSetting';

afterEach(() => {
  cleanup();
});

function reply(status: number, body: unknown): typeof fetch {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

describe('RepositorySizeSetting', () => {
  test('shows the size and the largest files', async () => {
    const fetchImpl = reply(200, {
      bytes: 3 * 1024 * 1024,
      largest: [
        { path: 'notes.assets/report.pdf', bytes: 2_500_000 },
        { path: 'a.png', bytes: 2048 },
      ],
    });
    render(<RepositorySizeSetting fetchImpl={fetchImpl} />);
    await waitFor(() => expect(screen.getByTestId('repository-largest-files')).toBeTruthy());
    expect(screen.getByTestId('repository-size').textContent).toContain('3.0 MB on the server');
    expect(screen.getByText('notes.assets/report.pdf')).toBeTruthy();
    expect(screen.getByText('2.4 MB')).toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledWith(
      '/api/gitquire/repository/size',
      expect.objectContaining({ credentials: 'same-origin' }),
    );
  });

  test('says when the size cannot be read', async () => {
    render(<RepositorySizeSetting fetchImpl={reply(500, {})} />);
    await waitFor(() =>
      expect(screen.getByText("The repository's size could not be read.")).toBeTruthy(),
    );
  });

  test('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(25 * 1024 * 1024)).toBe('25 MB');
  });
});
