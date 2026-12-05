import { describe, expect, test } from 'vitest';
import { isMarkdown } from '../clipboard/is-markdown';
import { mirrorTagFor } from './mirror-tag';

describe('mirrorTagFor', () => {
  test('writes a self-closing Mirror for the source page and name', () => {
    expect(mirrorTagFor('sales/pricing', 'pricing-plans')).toBe(
      '<Mirror src="sales/pricing" name="pricing-plans" />',
    );
  });

  test('escapes quotes in attribute values', () => {
    expect(mirrorTagFor('a"b', 'n')).toBe('<Mirror src="a&quot;b" name="n" />');
  });

  test('is pasted as Markdown, so it becomes a live mirror', () => {
    expect(isMarkdown(mirrorTagFor('sales/pricing', 'pricing-plans'))).toBe(true);
  });
});
