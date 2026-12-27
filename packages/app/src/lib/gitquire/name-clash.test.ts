import { describe, expect, test, vi } from 'vitest';
import { parseServerResponse } from '@/lib/parse-server-response';
import { existingPageHash } from './name-clash';

vi.mock('@lingui/core/macro', () => ({
  t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
}));

describe('a refused look-alike name', () => {
  test('is explained with the name of the existing page', async () => {
    const response = Response.json(
      { title: 'Server text', existingPath: 'notes/team-plan.md' },
      { status: 409 },
    );
    expect(await parseServerResponse(response, 'Failed')).toEqual({
      ok: false,
      title: '“notes/team-plan” already exists, and the names are too alike to keep both.',
      existingPath: 'notes/team-plan.md',
    });
  });

  test('is explained plainly when the names are the same', async () => {
    const response = Response.json(
      { title: 'Server text', existingPath: 'notes/Plan.md', sameName: true },
      { status: 409 },
    );
    expect(await parseServerResponse(response, 'Failed')).toMatchObject({
      title: '“notes/Plan” already exists.',
      existingPath: 'notes/Plan.md',
    });
  });

  test('links to an existing page, not to a folder or file', () => {
    expect(existingPageHash('notes/Team Plan.md')).toBe('#/notes/Team%20Plan');
    expect(existingPageHash('Archive')).toBeUndefined();
    expect(existingPageHash(undefined)).toBeUndefined();
  });
});
