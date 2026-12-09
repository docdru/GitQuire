import { describe, expect, test } from 'vitest';
import { redactedStderrDetail, stderrDetailSuffix } from './stderr-detail.ts';

describe('redactedStderrDetail', () => {
  test('x-access-token PAT in URL is redacted', () => {
    const detail = redactedStderrDetail(
      "fatal: unable to access 'https://x-access-token:ghp_abc123XYZ@github.com/acme/x.git/': 404",
    );
    expect(detail).not.toContain('ghp_abc123XYZ');
    expect(detail).toContain('https://[REDACTED]@github.com');
  });

  test('bare basic-auth credentials in URL are redacted', () => {
    const detail = redactedStderrDetail(
      "fatal: unable to access 'https://alice:s3cret@github.com/x.git/': 403",
    );
    expect(detail).not.toContain('s3cret');
    expect(detail).not.toContain('alice');
    expect(detail).toContain('https://[REDACTED]@github.com');
  });

  test('a bare PAT outside a URL is redacted', () => {
    const token = `ghp_${'e'.repeat(36)}`;
    const detail = redactedStderrDetail(
      `[auth] Failed to parse auth.yml: bad indentation at line 2:\n  token: ${token}`,
    );
    expect(detail).not.toContain(token);
    expect(detail).toContain('[REDACTED-GH-PAT]');
  });

  test('a bare fine-grained PAT outside a URL is redacted', () => {
    const token = `github_pat_${'F'.repeat(24)}`;
    const detail = redactedStderrDetail(`fatal: bad credentials: ${token}`);
    expect(detail).not.toContain(token);
    expect(detail).toContain('[REDACTED-GH-PAT]');
  });

  test('long stderr is cut to 500 characters from the start', () => {
    const detail = redactedStderrDetail(`fatal: ${'x'.repeat(10_000)}`);
    expect(detail.length).toBe(500);
    expect(detail.startsWith('fatal: ')).toBe(true);
  });

  test('whitespace-only stderr gives an empty detail', () => {
    expect(redactedStderrDetail('   \n  \t  ')).toBe('');
  });
});

describe('stderrDetailSuffix', () => {
  test('removes the named secrets before redacting', () => {
    expect(stderrDetailSuffix('bad token opaque-secret-value', ['opaque-secret-value'])).toBe(
      ' — bad token [REDACTED]',
    );
  });

  test('is empty for empty stderr', () => {
    expect(stderrDetailSuffix('')).toBe('');
  });
});
