import { describe, expect, test } from 'vitest';
import { releaseNotes } from './release-notes.mjs';

const image = 'ghcr.io/team/gitquire:1.2.3';
const imageLine = `Image: \`${image}\`. Upgrade notes: see "Versions and upgrades" in DEPLOY.md.`;
const link = 'https://github.com/team/wiki/pull';
const summary = '**Upgrade:** rename X.\n\n- One\n';
const generated = `## What's Changed\n* Add A by @team in ${link}/1\n* Add B by @alice in ${link}/2\n`;
const cleaned = `## What's Changed\n* Add A in ${link}/1\n* Add B by @alice in ${link}/2`;
const base = { summary, image, owner: 'team', existing: '', generated };

describe('releaseNotes', () => {
  test('puts the summary first, then the image, then the generated list without the owner', () => {
    expect(releaseNotes(base)).toBe(`${summary}\n${imageLine}\n\n${cleaned}\n`);
  });

  test('works without a summary', () => {
    expect(releaseNotes({ ...base, summary: '' })).toBe(`${imageLine}\n\n${cleaned}\n`);
  });

  test('keeps the text of a release published by hand, below the summary', () => {
    expect(releaseNotes({ ...base, existing: 'Mine.\r\n\r\nMore.\r\n' })).toBe(
      `${summary}\n${imageLine}\n\nMine.\n\nMore.\n`,
    );
  });

  test('does not repeat a summary that was pasted by hand', () => {
    const existing = `${summary}\nMore.`.replaceAll('\n', '\r\n');
    expect(releaseNotes({ ...base, existing })).toBe(`${summary}\nMore.\n\n${imageLine}\n`);
  });

  test('changes nothing on a second run, even after the summary was edited on GitHub', () => {
    const existing = releaseNotes(base).replace('- One', '- One, corrected');
    expect(releaseNotes({ ...base, existing })).toBe(existing);
  });
});
