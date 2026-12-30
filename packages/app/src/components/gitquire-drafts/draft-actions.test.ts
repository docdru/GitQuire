import { i18n } from '@lingui/core';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { DraftSummary } from '@/lib/gitquire/drafts-api';

const publishDraft = vi.fn();
const success = vi.fn();

vi.mock('sonner', () => ({ toast: { success, error: vi.fn() } }));
vi.mock('@/lib/gitquire/drafts-api', async (original) => ({
  ...(await original<typeof import('@/lib/gitquire/drafts-api')>()),
  publishDraft,
}));
vi.mock('@/lib/gitquire/drafts-store', async (original) => ({
  ...(await original<typeof import('@/lib/gitquire/drafts-store')>()),
  refreshDrafts: vi.fn(async () => undefined),
}));

const { publishAndLeave } = await import('./draft-actions');

const draft: DraftSummary = {
  slug: 'plan',
  branch: 'draft/plan',
  title: 'Plan',
  status: 'draft',
  author: { id: 1, login: 'alice' },
  createdAt: '',
  updatedAt: '',
  base: 'main',
  pullUrl: null,
  reviews: [],
  requests: [],
  pages: [],
  agent: false,
  closedAt: null,
  closedBy: null,
};

beforeEach(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });
  success.mockClear();
});

describe('publishing a draft', () => {
  test('says that the draft is live', async () => {
    publishDraft.mockResolvedValue({ ...draft, status: 'published' });
    expect(await publishAndLeave(draft)).toEqual({ kind: 'closed' });
    expect(success).toHaveBeenCalledWith('"Plan" is live.');
  });

  test('says that it is live when only its folder is left', async () => {
    publishDraft.mockResolvedValue({ ...draft, status: 'published', folderLeft: true });
    expect(await publishAndLeave(draft)).toEqual({ kind: 'closed' });
    expect(success).toHaveBeenCalledWith(
      '"Plan" is live. The draft\'s folder could not be removed. GitQuire tries again the next time it starts.',
    );
  });
});
