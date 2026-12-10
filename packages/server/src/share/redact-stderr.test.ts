import { describe, expect, test } from 'vitest';
import { redactShareSubprocessStderr } from './redact-stderr.ts';

describe('redactShareSubprocessStderr', () => {
  test('redacts x-access-token PAT in inline-token URL', () => {
    const stderr =
      'remote: Repository not found.\nfatal: unable to access https://x-access-token:ghp_abc123XYZ@github.com/inkeep/repo.git/';
    const redacted = redactShareSubprocessStderr(stderr);
    expect(redacted).toContain('x-access-token:***@github.com');
    expect(redacted).not.toContain('ghp_abc123XYZ');
  });

  test('redacts bare basic-auth credentials in URLs', () => {
    const stderr = 'curl: (22) https://user:s3cret@github.com/owner/repo';
    const redacted = redactShareSubprocessStderr(stderr);
    expect(redacted).toContain('user:***@github.com');
    expect(redacted).not.toContain('s3cret');
  });

  test('passes through stderr with no credentials unchanged', () => {
    const stderr = 'error: keyring not available\n';
    expect(redactShareSubprocessStderr(stderr)).toBe(stderr);
  });

  test('handles empty input', () => {
    expect(redactShareSubprocessStderr('')).toBe('');
  });

  test('redacts a bare token-as-username URL', () => {
    const tok = `ghp_${'a'.repeat(36)}`;
    const redacted = redactShareSubprocessStderr(
      `fatal: unable to access https://${tok}@github.com/o/r.git/`,
    );
    expect(redacted).not.toContain(tok);
    expect(redacted).toContain('https://***@github.com');
  });

  test('redacts a token username paired with an empty password', () => {
    const tok = `ghs_${'b'.repeat(36)}`;
    expect(redactShareSubprocessStderr(`https://${tok}:@github.com/o/r`)).not.toContain(tok);
  });

  test('redacts a token password with an empty username', () => {
    const tok = `gho_${'c'.repeat(36)}`;
    expect(redactShareSubprocessStderr(`https://:${tok}@github.com/o/r`)).not.toContain(tok);
  });

  test('redacts a fine-grained PAT username', () => {
    const tok = `github_pat_${'d'.repeat(70)}`;
    expect(redactShareSubprocessStderr(`https://${tok}@github.com/o/r`)).not.toContain(tok);
  });

  test('redacts every credentialed URL on a line', () => {
    const redacted = redactShareSubprocessStderr(
      `push https://ghp_${'e'.repeat(36)}@github.com/a/b and https://user:s3cret@github.com/c/d`,
    );
    expect(redacted).not.toContain('ghp_');
    expect(redacted).not.toContain('s3cret');
    expect(redacted).toContain('user:***@github.com');
  });

  test('leaves a plain account-userinfo URL intact', () => {
    const stderr = 'fetch https://alice@github.com/o/r failed';
    expect(redactShareSubprocessStderr(stderr)).toBe(stderr);
  });

  test('a later email on the line is not swallowed into the URL userinfo', () => {
    const stderr = "fatal: 'https://github.com' — contact alice@corp.example";
    expect(redactShareSubprocessStderr(stderr)).toBe(stderr);
  });

  test('a whitespace boundary ends the userinfo span', () => {
    const stderr = 'https://github.com/o/r and then user@host';
    expect(redactShareSubprocessStderr(stderr)).toBe(stderr);
  });

  test('an scp-form remote later on the line is left intact', () => {
    const stderr = 'tried https://github.com/o/r then git@github.com:o/r.git';
    expect(redactShareSubprocessStderr(stderr)).toBe(stderr);
  });

  test('redacts the whole password even when it contains a raw @', () => {
    const redacted = redactShareSubprocessStderr(
      'fatal: unable to access https://alice:p@ss@github.com/o/r',
    );
    expect(redacted).toContain('alice:***@github.com');
    expect(redacted).not.toContain('p@ss');
    expect(redacted).not.toContain('ss@github.com');
  });
});
