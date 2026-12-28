import { describe, expect, test } from 'vitest';
import { createAssetFolders, ownAssetFolders } from './asset-folders';

describe('createAssetFolders', () => {
  test.each<[string | undefined, string, boolean]>([
    [undefined, 'meeting.assets', true],
    [undefined, 'notes/2026/meeting.assets', true],
    [undefined, '.assets', false],
    [undefined, 'assets', false],
    [undefined, 'notes', false],
    ['./assets', 'notes/assets', true],
    ['./assets', 'notes/meeting.assets', true],
    ['/attachments', 'attachments', true],
    ['/attachments', 'notes/attachments', false],
    ['attachments', 'attachments', true],
    ['/files/uploads', 'files', false],
    ['/files/uploads', 'files/uploads', true],
    ['./assets/{{filename}}', 'notes/assets', true],
    ['./{{filename}}/files', 'notes/meeting/files', true],
    ['./{{filename}}', 'notes/meeting', false],
    ['./', 'notes', false],
    ['/', 'notes', false],
    ['../outside', 'outside', false],
  ])('with %s, %s is an asset folder: %s', (setting, folder, expected) => {
    expect(createAssetFolders(setting, []).isAssetFolder(folder)).toBe(expected);
  });

  test('a folder that contains a page at any depth is not an asset folder', () => {
    const folders = createAssetFolders(undefined, ['a.assets/deep/page', 'b']);
    expect(folders.isAssetFolder('a.assets')).toBe(false);
    expect(folders.isWithinAssetFolder('a.assets/photo.png')).toBe(false);
    expect(folders.isAssetFolder('b.assets')).toBe(true);
  });

  test('files anywhere below an asset folder are in it', () => {
    const folders = createAssetFolders(undefined, []);
    expect(folders.isWithinAssetFolder('notes/a.assets/sub/photo.png')).toBe(true);
    expect(folders.isWithinAssetFolder('notes/a.assets')).toBe(true);
    expect(folders.isWithinAssetFolder('photo.png')).toBe(false);
  });

  test('the key changes only when the answer can change', () => {
    const key = createAssetFolders(undefined, ['a']).key;
    expect(createAssetFolders(undefined, ['a', 'b/c']).key).toBe(key);
    expect(createAssetFolders(undefined, ['a', 'a.assets/page']).key).not.toBe(key);
    expect(createAssetFolders('/attachments', ['a']).key).not.toBe(key);
  });
});

describe('ownAssetFolders', () => {
  test.each<[string | undefined, string[]]>([
    [undefined, ['notes/meeting.assets']],
    ['./{{filename}}/files', ['notes/meeting/files', 'notes/meeting.assets']],
    ['/files/{{filename}}', ['files/meeting', 'notes/meeting.assets']],
    ['/attachments', ['notes/meeting.assets']],
  ])('with %s the page owns %j', (setting, expected) => {
    expect(ownAssetFolders(setting, 'notes/meeting')).toEqual(expected);
  });
});
