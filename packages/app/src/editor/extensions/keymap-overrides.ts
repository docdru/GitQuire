import { type AnyExtension, isMacOS, type KeyboardShortcutCommand } from '@tiptap/core';

type Keymap = Record<string, KeyboardShortcutCommand>;

const DROPPED_KEYS: Readonly<Record<string, readonly string[]>> = {
  blockquote: ['Mod-Shift-b'],
  strike: ['Mod-Shift-s'],
  highlight: ['Mod-Shift-h'],
  codeBlock: ['Mod-Alt-c'],
};

const HEADING_KEY = /^Mod-Alt-([1-6])$/;

export function adjustInheritedKeymap(keymap: Keymap, extensionName: string, mac: boolean): Keymap {
  const dropped = DROPPED_KEYS[extensionName] ?? [];
  const result: Keymap = {};
  for (const [key, command] of Object.entries(keymap)) {
    if (dropped.includes(key)) continue;
    const heading = extensionName === 'heading' && !mac ? HEADING_KEY.exec(key) : null;
    result[heading ? `Mod-Shift-${heading[1]}` : key] = command;
  }
  return result;
}

export function withAdjustedKeymap<T extends AnyExtension>(ext: T): T {
  if (ext.name !== 'heading' && !(ext.name in DROPPED_KEYS)) return ext;
  return ext.extend({
    addKeyboardShortcuts() {
      return adjustInheritedKeymap(this.parent?.() ?? {}, ext.name, isMacOS());
    },
  }) as T;
}
