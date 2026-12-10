import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { describedTextOf } from '@/components/settings/settings-a11y.test-helper';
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

const { PublishRuleSection, approvalChoices } = await import('./PublishRuleSection');

beforeEach(() => {
  patches = [];
  patchResult = { ok: true };
  projectConfigValue = {};
  projectSyncedValue = true;
  toastError.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('PublishRuleSection', () => {
  test('needs no approvals by default and says what the rule does', () => {
    render(<PublishRuleSection />);
    expect(screen.getByTestId('settings-publish-rule-approvals').textContent).toContain('None');
    const description = describedTextOf('settings-publish-rule-approvals');
    expect(description).toContain('current version');
    expect(description).toContain('Publish anyway');
    expect(description).toContain('assistants never can');
  });

  test('shows the stored number', () => {
    projectConfigValue = { drafts: { requiredApprovals: 2 } };
    render(<PublishRuleSection />);
    expect(screen.getByTestId('settings-publish-rule-approvals').textContent).toBe('2');
  });

  test('choosing a number writes it to the wiki config', async () => {
    render(<PublishRuleSection />);
    fireEvent.click(screen.getByTestId('settings-publish-rule-approvals'));
    fireEvent.click(screen.getByRole('option', { name: '1' }));
    expect(patches).toEqual([{ drafts: { requiredApprovals: 1 } }]);
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  test('cannot be changed while the wiki config is loading', () => {
    projectSyncedValue = false;
    render(<PublishRuleSection />);
    expect(screen.getByTestId('settings-publish-rule-approvals').hasAttribute('disabled')).toBe(
      true,
    );
  });

  test('a refused write is reported', async () => {
    patchResult = { ok: false, error: 'nope' };
    render(<PublishRuleSection />);
    fireEvent.click(screen.getByTestId('settings-publish-rule-approvals'));
    fireEvent.click(screen.getByRole('option', { name: '3' }));
    expect(toastError).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  test('keeps a stored number outside the usual choices', () => {
    expect(approvalChoices(2)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(approvalChoices(8)).toEqual([0, 1, 2, 3, 4, 5, 8]);
  });
});
