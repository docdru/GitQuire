import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMutatingParserReservation } from '@gitquire/core';
import { describe, expect, test } from 'vitest';

const OKF_PLUGIN = readFileSync(
  join(import.meta.dir, '../../../docs/content/plugins/okf.mdx'),
  'utf8',
);

function formatCodepoint(codepoint: number): string {
  return `U+${codepoint.toString(16).toUpperCase().padStart(4, '0')}`;
}

function documentedParserReservations(): string[] {
  const clause = /Parser-reserved Private Use Area code points (.+?) are also replaced/.exec(
    OKF_PLUGIN,
  )?.[1];
  if (clause === undefined) throw new Error('OKF parser-reservation disclosure is missing');
  return [...clause.matchAll(/U\+([0-9A-F]{4,6})(?:–U\+([0-9A-F]{4,6}))?/g)].flatMap(
    ([, startHex, endHex]) => {
      const start = Number.parseInt(startHex ?? '', 16);
      const end = Number.parseInt(endHex ?? startHex ?? '', 16);
      return Array.from({ length: end - start + 1 }, (_, offset) =>
        formatCodepoint(start + offset),
      );
    },
  );
}

describe('validation coverage source contract', () => {
  test('OKF documents every parser reservation neutralized by generated indexes', () => {
    const executable = Array.from({ length: 0xf8ff - 0xe000 + 1 }, (_, offset) => 0xe000 + offset)
      .filter((codepoint) => isMutatingParserReservation(String.fromCodePoint(codepoint)))
      .map(formatCodepoint);
    expect(documentedParserReservations()).toEqual(executable);
  });
});
