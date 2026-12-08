import { describe, expect, test } from 'vitest';
import { collectImageFiles } from './attachment-files.ts';

function makeFile(bytes: Uint8Array, name: string, type: string): File {
  return new File([bytes], name, { type });
}

describe('collectImageFiles', () => {
  function dataTransfer(files: File[], asItems = false): DataTransfer {
    if (asItems) {
      return {
        items: files.map((file) => ({
          kind: 'file' as const,
          type: file.type,
          getAsFile: () => file,
        })),
        files: [] as unknown as FileList,
      } as unknown as DataTransfer;
    }
    return {
      items: null as unknown as DataTransferItemList,
      files: {
        length: files.length,
        item: (i: number) => files[i] ?? null,
        [Symbol.iterator]: files[Symbol.iterator].bind(files),
        ...Object.fromEntries(files.map((f, i) => [i, f])),
      } as unknown as FileList,
    } as unknown as DataTransfer;
  }

  test('returns image files from `items` (paste path)', () => {
    const png = makeFile(new Uint8Array([1]), 'a.png', 'image/png');
    const jpg = makeFile(new Uint8Array([1]), 'b.jpg', 'image/jpeg');
    const out = collectImageFiles(dataTransfer([png, jpg], true));
    expect(out.map((f) => f.name)).toEqual(['a.png', 'b.jpg']);
  });

  test('skips non-image files (a text drop next to a picture)', () => {
    const png = makeFile(new Uint8Array([1]), 'a.png', 'image/png');
    const txt = makeFile(new Uint8Array([1]), 'a.txt', 'text/plain');
    const out = collectImageFiles(dataTransfer([png, txt], true));
    expect(out.map((f) => f.name)).toEqual(['a.png']);
  });

  function pastedOnBothAccessors(fromItems: File, fromFiles: File): DataTransfer {
    return {
      items: [{ kind: 'file' as const, type: fromItems.type, getAsFile: () => fromItems }],
      files: {
        length: 1,
        item: (i: number) => (i === 0 ? fromFiles : null),
        0: fromFiles,
      } as unknown as FileList,
    } as unknown as DataTransfer;
  }

  test('reads one payload once: items wins and the files mirror is not consulted', () => {
    const at = (lastModified: number) =>
      new File([new Uint8Array([1])], 'a.png', { type: 'image/png', lastModified });
    const fromItems = at(1_700_000_000_000);
    const fromFiles = at(1_700_000_000_000);
    const out = collectImageFiles(pastedOnBothAccessors(fromItems, fromFiles));
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(fromItems);
  });

  test('one payload stays one file even when the two reads disagree on lastModified', () => {
    const at = (lastModified: number) =>
      new File([new Uint8Array([1])], 'image.png', { type: 'image/png', lastModified });
    const fromItems = at(1_787_337_196_630);
    const out = collectImageFiles(pastedOnBothAccessors(fromItems, at(1_787_337_196_629)));
    expect(out).toHaveLength(1);
    expect(out[0]).toBe(fromItems);
  });

  test('falls back to files when items yields nothing', () => {
    const png = makeFile(new Uint8Array([1]), 'a.png', 'image/png');
    expect(collectImageFiles(dataTransfer([png])).map((f) => f.name)).toEqual(['a.png']);
  });

  test('falls back to files when every items entry yields a null File', () => {
    const png = makeFile(new Uint8Array([1]), 'a.png', 'image/png');
    const dt = {
      items: [{ kind: 'file' as const, type: 'image/png', getAsFile: () => null }],
      files: {
        length: 1,
        item: (i: number) => (i === 0 ? png : null),
        0: png,
      } as unknown as FileList,
    } as unknown as DataTransfer;
    expect(collectImageFiles(dt).map((f) => f.name)).toEqual(['a.png']);
  });

  test('does not top up from files when only some items entries yield null', () => {
    const good = makeFile(new Uint8Array([1]), 'good.png', 'image/png');
    const mirrored = makeFile(new Uint8Array([2]), 'mirrored.png', 'image/png');
    const dt = {
      items: [
        { kind: 'string' as const, type: 'text/html', getAsFile: () => null },
        { kind: 'file' as const, type: 'image/png', getAsFile: () => null },
        { kind: 'file' as const, type: 'image/png', getAsFile: () => good },
      ],
      files: {
        length: 2,
        item: (i: number) => [mirrored, good][i] ?? null,
        0: mirrored,
        1: good,
      } as unknown as FileList,
    } as unknown as DataTransfer;
    expect(collectImageFiles(dt).map((f) => f.name)).toEqual(['good.png']);
  });

  test('null DataTransfer returns []', () => {
    expect(collectImageFiles(null)).toEqual([]);
  });
});
