import { describe, expect, test } from 'vitest';
import { PALETTE_COMMANDS, type PaletteCommandContext } from './command-palette-commands';

function offersPresent(activeDocName: string | null): boolean {
  const ctx = {
    bridge: null,
    activeDocName,
    viewMenuState: {},
    contextualTargetKind: 'none',
  } as unknown as PaletteCommandContext;
  const command = PALETTE_COMMANDS.find((candidate) => candidate.id === 'present-page');
  return command?.available(ctx) ?? false;
}

describe('Present page palette command', () => {
  test.each([
    ['docs/notes', true],
    ['docs/Page.md', true],
    ['assets/flow.mmd', false],
    ['src/util.ts', false],
    ['drawing.excalidraw', false],
    [null, false],
  ] as const)('for %s it is offered: %s', (docName, offered) => {
    expect(offersPresent(docName)).toBe(offered);
  });
});
