import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderLinguiTemplate } from '@/test-utils/lingui-mock';

const linguiMacroMock = {
  t: renderLinguiTemplate,
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: renderLinguiTemplate }),
};
vi.doMock('@lingui/core/macro', () => linguiMacroMock);
vi.doMock('@lingui/react/macro', () => linguiMacroMock);

let patches: unknown[] = [];
let patchResult: { ok: boolean; error?: unknown } = { ok: true };
let projectConfigValue: Record<string, unknown> = {};
let projectSyncedValue = true;
vi.doMock('@/lib/config-provider', () => ({
  useConfigContext: () => ({
    projectConfig: projectConfigValue,
    projectSynced: projectSyncedValue,
    projectBinding: {
      patch: (patch: unknown) => {
        patches.push(patch);
        return patchResult;
      },
    },
  }),
}));

const toastError = vi.fn((_message: string) => {});
vi.doMock('sonner', () => ({ toast: { error: toastError } }));

const { NamingStyleSection } = await import('./NamingStyleSection');

const NEXT = 'settings-naming-style-choice';

beforeEach(() => {
  patches = [];
  patchResult = { ok: true };
  projectConfigValue = {};
  projectSyncedValue = true;
  toastError.mockClear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ rule: 'natural' })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function choose(name: string): Promise<void> {
  fireEvent.click(screen.getByTestId(NEXT));
  fireEvent.click(screen.getByRole('option', { name }));
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('NamingStyleSection', () => {
  test("shows the server's style until the wiki has its own", async () => {
    const { rerender } = render(<NamingStyleSection />);
    await waitFor(() => expect(screen.getByTestId(NEXT).textContent).toBe('As typed'));
    projectConfigValue = { naming: { style: 'slug' } };
    rerender(<NamingStyleSection />);
    expect(screen.getByTestId(NEXT).textContent).toBe('Lowercase with hyphens');
  });

  test('choosing a style writes it to the wiki config', async () => {
    render(<NamingStyleSection />);
    await choose('Lowercase with hyphens');
    expect(patches).toEqual([{ naming: { style: 'slug' } }]);
    expect(toastError).not.toHaveBeenCalled();
  });

  test('cannot be changed while the wiki config is loading', async () => {
    projectSyncedValue = false;
    render(<NamingStyleSection />);
    await waitFor(() => expect(screen.getByTestId(NEXT).hasAttribute('disabled')).toBe(true));
  });

  test('a refused write is reported', async () => {
    patchResult = { ok: false, error: 'nope' };
    render(<NamingStyleSection />);
    await choose('As typed, no checks');
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
