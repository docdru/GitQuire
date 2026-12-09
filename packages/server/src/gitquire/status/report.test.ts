import { describe, expect, test } from 'vitest';
import { redactSecrets, StatusReportSchema, WikiProcessStatusSchema } from './report.ts';
import { statusReportFixture, wikiProcessStatusFixture } from './report-fixture.ts';

describe('status report shape', () => {
  test('the fixtures parse', () => {
    expect(StatusReportSchema.parse(statusReportFixture())).toEqual(statusReportFixture());
    expect(WikiProcessStatusSchema.parse(wikiProcessStatusFixture())).toEqual(
      wikiProcessStatusFixture(),
    );
  });

  test('an unknown wiki state is refused', () => {
    const report = statusReportFixture();
    const broken = { ...report, wikis: [{ ...report.wikis[0], state: 'sleeping' }] };
    expect(StatusReportSchema.safeParse(broken).success).toBe(false);
  });
});

describe('redactSecrets', () => {
  test.each([
    [
      "fatal: unable to access 'https://x-access-token:ghs_abcdefghijklmnop1234@github.com/a/b.git/': The requested URL returned error: 403",
      "fatal: unable to access 'https://[redacted]@github.com/a/b.git/': The requested URL returned error: 403",
    ],
    [
      'remote: Forgejo: push refused for https://daniel:s3cretpass@git.example.org/docdru/family.git',
      'remote: Forgejo: push refused for https://[redacted]@git.example.org/docdru/family.git',
    ],
    ['Authorization: Bearer abcdef1234567890', 'Authorization: [redacted]'],
    ['token ghp_ABCDEFGHIJKLMNOPQRSTUV', 'token [redacted]'],
    [
      'GET /api/v1/repos?access_token=abc123&page=2',
      'GET /api/v1/repos?access_token=[redacted]&page=2',
    ],
    ['leaked github_pat_11ABCDEFG0123456789_xyz here', 'leaked [redacted] here'],
    ['secret 0123456789abcdef0123456789abcdef01234567 in text', 'secret [redacted] in text'],
  ])('%s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  test('ordinary errors stay readable', () => {
    const text = "error: failed to push some refs to 'origin'; hint: Updates were rejected";
    expect(redactSecrets(text)).toBe(text);
  });
});
