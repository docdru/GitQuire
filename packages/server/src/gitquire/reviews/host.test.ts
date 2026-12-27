import { describe, expect, it } from 'vitest';
import {
  diffLinesByPath,
  hasMarker,
  hostBody,
  linesWithReplacement,
  markersIn,
  plainSuggestion,
  quoteBlock,
  reviewSubject,
  suggestionBlock,
  suggestionIn,
  verdictKeyOf,
  verdictMarker,
  verdictText,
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

describe('page names in a diff from the host', () => {
  it('reads names with spaces, quoted umlauts and quotes', () => {
    const diff = [
      'diff --git a/Meeting Notes.md b/Meeting Notes.md',
      '--- a/Meeting Notes.md\t',
      '+++ b/Meeting Notes.md\t',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git "a/gr\\303\\266\\303\\237e \\"x\\".md" "b/gr\\303\\266\\303\\237e \\"x\\".md"',
      '--- "a/gr\\303\\266\\303\\237e \\"x\\".md"',
      '+++ "b/gr\\303\\266\\303\\237e \\"x\\".md"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n');
    expect([...diffLinesByPath(diff).keys()]).toEqual(['Meeting Notes.md', 'größe "x".md']);
  });
});

describe('suggestions on the host', () => {
  const text = '# Title\n\nOne two\nthree four.\n\nEnd.\n';

  it('rewrites the whole commented lines around the replaced words', () => {
    const start = text.indexOf('three');
    const span = { start, end: start + 'three'.length };
    expect(linesWithReplacement(text, [3, 4], span, 'THREE')).toBe('One two\nTHREE four.');
    expect(linesWithReplacement(text, [4, 4], span, 'THREE')).toBe('THREE four.');
    expect(linesWithReplacement(text, [3, 3], span, 'THREE')).toBeUndefined();
    expect(linesWithReplacement(text, [3, 9], span, 'THREE')).toBeUndefined();
    expect(linesWithReplacement(text, [3, 4], undefined, 'THREE')).toBeUndefined();
  });

  it('writes a suggestion block whose fence is longer than any backticks inside', () => {
    expect(suggestionBlock('New line.')).toBe('```suggestion\nNew line.\n```');
    expect(suggestionBlock('Use ```code``` here.')).toBe(
      '````suggestion\nUse ```code``` here.\n````',
    );
    expect(suggestionBlock('')).toBe('```suggestion\n```');
  });

  it('reads the replacement back from a suggestion block', () => {
    expect(suggestionIn('Try:\n\n```suggestion\nA\nB\n```\nthanks')).toBe('A\nB');
    expect(suggestionIn(suggestionBlock('Use ```code``` here.'))).toBe('Use ```code``` here.');
    expect(suggestionIn('~~~ suggestion\r\nTilde.\r\n~~~')).toBe('Tilde.');
    expect(suggestionIn('```suggestion\n```')).toBe('');
    expect(suggestionIn('```suggestion\nnever closed')).toBeUndefined();
    expect(suggestionIn('```js\ncode\n```')).toBeUndefined();
  });

  it('describes a suggestion in plain words where the host has no suggestion blocks', () => {
    expect(plainSuggestion('old words', 'new words')).toBe(
      'Suggests replacing:\n\n> old words\n\nwith:\n\n> new words',
    );
    expect(plainSuggestion('old words', '')).toBe('Suggests removing:\n\n> old words');
    expect(plainSuggestion(undefined, 'new')).toBe(
      'Suggests replacing the quoted passage with:\n\n> new',
    );
    expect(plainSuggestion(undefined, '')).toBe('Suggests removing the quoted passage.');
  });
});

describe('verdict wording', () => {
  it('keeps the note and names a draft or a pull request made elsewhere', () => {
    expect(reviewSubject({ slug: 'plan' })).toBe('draft');
    expect(reviewSubject({ slug: 'pr-12' })).toBe('pull request');
    expect(reviewSubject({ slug: 'pr-12', adopted: true })).toBe('pull request');
    expect(verdictText('approved', '  Fine.  ', 'draft')).toBe('Approved this draft.\n\nFine.');
    expect(verdictText('comment', '', 'pull request')).toBe('Commented on this pull request.');
    expect(verdictText('changes', 'Fix it', 'pull request')).toBe('Asked for changes.\n\nFix it');
  });
});
