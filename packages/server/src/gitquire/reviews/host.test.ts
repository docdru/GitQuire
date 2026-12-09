import { describe, expect, it } from 'vitest';
import {
  diffLinesByPath,
  hasMarker,
  hostBody,
  markersIn,
  quoteBlock,
  verdictKeyOf,
  verdictMarker,
} from './host.ts';

describe('echo markers', () => {
  it('names the person, keeps the text and hides the GitQuire ids', () => {
    const body = hostBody('anna', 'Why this word?', ['r-0a1b2c', 'rc-123abc']);
    expect(body).toBe(
      '**@anna** (via GitQuire):\n\nWhy this word?\n\n<!-- gq:r-0a1b2c --><!-- gq:rc-123abc -->',
    );
    expect(markersIn(body)).toEqual(['r-0a1b2c', 'rc-123abc']);
    expect(hasMarker('A comment from GitHub')).toBe(false);
  });

  it('reads only the trailing markers and escapes markers in the text', () => {
    const body = hostBody('anna', 'See <!-- gq:rc-000000 --> and <!--gq:r-111111-->', [
      'rc-123abc',
    ]);
    expect(body).toBe(
      '**@anna** (via GitQuire):\n\nSee &lt;!-- gq:rc-000000 --> and &lt;!--gq:r-111111-->\n\n<!-- gq:rc-123abc -->',
    );
    expect(markersIn(body)).toEqual(['rc-123abc']);
    expect(markersIn('<!-- gq:rc-000000 --> then text')).toEqual([]);
  });

  it("labels an assistant's comment as the assistant's, not the person's", () => {
    expect(hostBody('anna', 'Typo here.', ['rc-123abc'], true)).toBe(
      "**@anna**'s assistant (via GitQuire):\n\nTypo here.\n\n<!-- gq:rc-123abc -->",
    );
  });

  it('carries a verdict key in its marker and reads it back', () => {
    const key = 'anna-b|2026-12-08T12:00:00.000Z';
    const marker = verdictMarker(key);
    expect(marker).not.toContain('-');
    expect(marker.startsWith('v:')).toBe(true);
    const body = hostBody('anna-b', 'Approved this draft.', [marker]);
    expect(markersIn(body).map(verdictKeyOf)).toEqual([key]);
    expect(verdictKeyOf('rc-123abc')).toBeUndefined();
  });

  it('quotes a passage line by line', () => {
    expect(quoteBlock('one\n\ntwo')).toBe('> one\n>\n> two');
  });
});

describe('diff lines', () => {
  it('lists the lines a host accepts comments on, per side and file', () => {
    const diff = [
      'diff --git a/notes.md b/notes.md',
      'index 1..2 100644',
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -10,4 +10,5 @@ heading',
      ' context',
      '-old line',
      '+new line',
      '+another',
      ' tail',
      '\\ No newline at end of file',
      'diff --git a/gone.md b/gone.md',
      '--- a/gone.md',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-bye',
      'diff --git a/new.md b/new.md',
      '--- /dev/null',
      '+++ b/new.md',
      '@@ -0,0 +1,2 @@',
      '+hello',
      '+--- not a header',
    ].join('\n');
    const files = diffLinesByPath(diff);
    expect([...(files.get('notes.md')?.new ?? [])]).toEqual([10, 11, 12, 13]);
    expect([...(files.get('notes.md')?.old ?? [])]).toEqual([10, 11, 12]);
    expect([...(files.get('gone.md')?.old ?? [])]).toEqual([1]);
    expect([...(files.get('new.md')?.new ?? [])]).toEqual([1, 2]);
  });
});
