import { describe, expect, test } from 'vitest';
import { adjustInheritedKeymap } from './keymap-overrides';

const run = () => true;

describe('adjustInheritedKeymap', () => {
  test('drops the inherited keys that collide with the browser or duplicate ours', () => {
    expect(adjustInheritedKeymap({ 'Mod-Shift-b': run }, 'blockquote', true)).toEqual({});
    expect(adjustInheritedKeymap({ 'Mod-Shift-s': run }, 'strike', false)).toEqual({});
    expect(adjustInheritedKeymap({ 'Mod-Shift-h': run }, 'highlight', true)).toEqual({});
    expect(
      Object.keys(adjustInheritedKeymap({ 'Mod-Alt-c': run, Backspace: run }, 'codeBlock', true)),
    ).toEqual(['Backspace']);
  });

  test('keeps Cmd+Option+digit for headings on macOS', () => {
    expect(Object.keys(adjustInheritedKeymap({ 'Mod-Alt-2': run }, 'heading', true))).toEqual([
      'Mod-Alt-2',
    ]);
  });

  test('moves headings to Ctrl+Shift+digit elsewhere, away from AltGr', () => {
    expect(Object.keys(adjustInheritedKeymap({ 'Mod-Alt-2': run }, 'heading', false))).toEqual([
      'Mod-Shift-2',
    ]);
  });

  test('leaves other extensions alone', () => {
    expect(Object.keys(adjustInheritedKeymap({ 'Mod-b': run }, 'bold', false))).toEqual(['Mod-b']);
  });
});
