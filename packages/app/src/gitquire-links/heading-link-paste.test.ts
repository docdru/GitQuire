import { describe, expect, test } from 'vitest';
import { headingLinkFromPastedUrl } from './heading-link-paste';

const here = { origin: 'https://wiki.example.org', pathname: '/w/github/acme/handbook/' };
const base = `${here.origin}${here.pathname}`;

describe('headingLinkFromPastedUrl', () => {
  test('a heading link to the open page becomes a same-page link', () => {
    expect(headingLinkFromPastedUrl(`${base}#/Guides/Setup#install`, 'Guides/Setup', here)).toEqual(
      { target: '', alias: null, anchor: 'install' },
    );
  });

  test('a heading link to another page keeps the page', () => {
    expect(headingLinkFromPastedUrl(`${base}#/Guides/Setup#install`, 'Home', here)).toEqual({
      target: 'Guides/Setup',
      alias: null,
      anchor: 'install',
    });
  });

  test('decodes encoded page names and slugs and trims padding', () => {
    expect(
      headingLinkFromPastedUrl(`  ${base}#/Team%20notes/M%C3%A4rz#caf%C3%A9-plan\n`, 'Home', here),
    ).toEqual({ target: 'Team notes/März', alias: null, anchor: 'café-plan' });
  });

  test('keeps the query string out of the comparison', () => {
    expect(headingLinkFromPastedUrl(`${base}?x=1#/Home#intro`, 'Home', here)).toEqual({
      target: '',
      alias: null,
      anchor: 'intro',
    });
  });

  test.each([
    ['another wiki on the same server', `${here.origin}/w/github/acme/other/#/Home#intro`],
    ['another server', `https://other.example.org${here.pathname}#/Home#intro`],
    ['a page link without a heading', `${base}#/Home`],
    ['a folder link', `${base}#/Guides/#intro`],
    ['a mirror source link', `${base}#/Home#source:pricing`],
    ['an asset link', `${base}#/__asset__/files/a.pdf`],
    ['text around the link', `see ${base}#/Home#intro`],
    ['not a URL', 'Home#intro'],
  ])('leaves %s alone', (_label, raw) => {
    expect(headingLinkFromPastedUrl(raw, 'Home', here)).toBeNull();
  });
});
