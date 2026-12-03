import { describe, expect, test } from 'vitest';
import { rememberPdfPage, takePdfPage } from './pdf-page-intent';

describe('the page a search hit opens', () => {
  test('is taken once, for that file only', () => {
    rememberPdfPage('a.pdf', 4);
    expect(takePdfPage('b.pdf')).toBeNull();
    expect(takePdfPage('a.pdf')).toBe(4);
    expect(takePdfPage('a.pdf')).toBeNull();
  });
});
