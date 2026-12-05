import { describe, expect, test } from 'vitest';
import {
  formatShortcut,
  formatShortcutBindingLabel,
  formatShortcutLabel,
  isEditableShortcutTarget,
  KEYBOARD_SHORTCUTS,
  type KeyboardShortcutId,
  matchesKeyboardShortcut,
} from './keyboard-shortcuts';

describe('keyboard shortcut registry', () => {
  test('uses unique shortcut ids', () => {
    const ids = KEYBOARD_SHORTCUTS.map((shortcut) => shortcut.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('formats spoken shortcut labels for accessible names', () => {
    expect(formatShortcutLabel('toggle-files-sidebar', 'mac')).toBe('Option Command S');
    expect(formatShortcutLabel('toggle-files-sidebar', 'windowsLinux')).toBe('Alt Shift S');
    expect(formatShortcutLabel('toggle-agent-panel', 'mac')).toBe('Option Command Period');
    expect(
      formatShortcutBindingLabel(
        { mac: '⌥⌘ ↑ / ⌥⌘ ↓', windowsLinux: 'Ctrl Alt ↑ / Ctrl Alt ↓' },
        'mac',
      ),
    ).toBe('Option Command Up Arrow or Option Command Down Arrow');
    expect(formatShortcutLabel('source-folding', 'mac')).toBe(
      'Option Command Left Bracket or Option Command Right Bracket',
    );
    expect(formatShortcutLabel('source-folding', 'windowsLinux')).toBe(
      'Control Shift Left Bracket or Control Shift Right Bracket',
    );
  });

  test('matches settings shortcut exactly and excludes Alt combinations', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: ',' },
        'settings',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: ',' },
        'settings',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: ',' },
        'settings',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, key: ',' },
        'settings',
        'mac',
      ),
    ).toBe(false);
  });

  test('pane shortcuts use Cmd+Option on macOS and Alt+Shift elsewhere, never Ctrl+Alt', () => {
    const panes = [
      { id: 'toggle-files-sidebar', code: 'KeyS', key: 's' },
      { id: 'toggle-document-panel', code: 'KeyO', key: 'o' },
      { id: 'toggle-editor-mode', code: 'KeyX', key: 'x' },
      { id: 'toggle-agent-panel', code: 'Period', key: '.' },
      { id: 'new-item', code: 'Equal', key: '=' },
      { id: 'add-comment', code: 'KeyY', key: 'y' },
      { id: 'present-page', code: 'Enter', key: 'Enter' },
    ] as const;
    for (const pane of panes) {
      const mac = { metaKey: true, ctrlKey: false, altKey: true, shiftKey: false, ...pane };
      const other = { metaKey: false, ctrlKey: false, altKey: true, shiftKey: true, ...pane };
      const ctrlAlt = { metaKey: false, ctrlKey: true, altKey: true, shiftKey: false, ...pane };
      for (const shortcut of KEYBOARD_SHORTCUTS) {
        const id = shortcut.id as KeyboardShortcutId;
        expect(matchesKeyboardShortcut(mac, id, 'mac')).toBe(id === pane.id);
        expect(matchesKeyboardShortcut(other, id, 'windowsLinux')).toBe(id === pane.id);
        expect(matchesKeyboardShortcut(ctrlAlt, id, 'windowsLinux')).toBe(false);
        expect(matchesKeyboardShortcut(other, id, 'mac')).toBe(false);
      }
    }
  });

  test('leaves Cmd/Ctrl+N and Cmd+Option+N to the browser', () => {
    expect(formatShortcut('new-item', 'mac')).toBe('⌥⌘ =');
    expect(formatShortcut('new-item', 'windowsLinux')).toBe('Alt Shift =');
    for (const altKey of [false, true]) {
      expect(
        matchesKeyboardShortcut(
          { metaKey: true, ctrlKey: false, altKey, key: 'n', code: 'KeyN' },
          'new-item',
          'mac',
        ),
      ).toBe(false);
      expect(
        matchesKeyboardShortcut(
          { metaKey: false, ctrlKey: true, altKey, key: 'n', code: 'KeyN' },
          'new-item',
          'windowsLinux',
        ),
      ).toBe(false);
    }
  });

  test('formats the toggle-agent-panel shortcut like the other panel toggles', () => {
    expect(formatShortcut('toggle-agent-panel', 'mac')).toBe('⌥⌘ .');
    expect(formatShortcut('toggle-agent-panel', 'windowsLinux')).toBe('Alt Shift .');
  });

  test('matches toggle-agent-panel by key position and leaves Cmd/Ctrl+L to the browser', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: '≥', code: 'Period' },
        'toggle-agent-panel',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: '.', code: 'Period' },
        'toggle-agent-panel',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: 'l', code: 'KeyL' },
        'toggle-agent-panel',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'l', code: 'KeyL' },
        'toggle-agent-panel',
        'windowsLinux',
      ),
    ).toBe(false);
  });

  test('ignores AltGr keystrokes, which Windows reports as Ctrl+Alt', () => {
    const altGraphHeld = (key: string) => key === 'AltGraph';
    for (const shortcut of KEYBOARD_SHORTCUTS) {
      const id = shortcut.id as KeyboardShortcutId;
      expect(
        matchesKeyboardShortcut(
          {
            metaKey: false,
            ctrlKey: true,
            altKey: true,
            shiftKey: true,
            key: 'Ś',
            code: 'KeyS',
            getModifierState: altGraphHeld,
          },
          id,
          'windowsLinux',
        ),
      ).toBe(false);
    }
  });

  test('matches command palette on exact Cmd/Ctrl+K only', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: 'k' },
        'command-palette',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'k' },
        'command-palette',
        'windowsLinux',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'k' },
        'command-palette',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: 'k' },
        'command-palette',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, key: 'k' },
        'command-palette',
        'mac',
      ),
    ).toBe(false);
  });

  test('add-link shares the exact ⌘K chord with the palette and excludes extra modifiers', () => {
    expect(formatShortcut('add-link', 'mac')).toBe('⌘ K');
    expect(formatShortcut('add-link', 'windowsLinux')).toBe('Ctrl K');
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: 'k' },
        'add-link',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'k' },
        'add-link',
        'windowsLinux',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'k' },
        'add-link',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'k' },
        'add-link',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: 'k' },
        'add-link',
        'mac',
      ),
    ).toBe(false);
    const exactCmdK = { metaKey: true, ctrlKey: false, altKey: false, key: 'k' };
    expect(matchesKeyboardShortcut(exactCmdK, 'add-link', 'mac')).toBe(true);
    expect(matchesKeyboardShortcut(exactCmdK, 'command-palette', 'mac')).toBe(true);
  });

  test('leaves Cmd+Option+P to the browser', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: 'π', code: 'KeyP' },
        'command-palette',
        'mac',
      ),
    ).toBe(false);
  });

  test('leaves Cmd/Ctrl+P to the browser for printing', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: 'p' },
        'command-palette',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'p' },
        'command-palette',
        'windowsLinux',
      ),
    ).toBe(false);
  });

  test('keeps Cmd+K as the displayed command-palette chord', () => {
    expect(formatShortcut('command-palette', 'mac')).toBe('⌘ K');
    expect(formatShortcut('command-palette', 'windowsLinux')).toBe('Ctrl K');
  });

  test('matches source-aware replace shortcuts per platform', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'f' },
        'replace',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: true, key: 'ƒ', code: 'KeyF' },
        'replace',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: true, altKey: false, key: 'h' },
        'replace',
        'windowsLinux',
      ),
    ).toBe(true);
  });

  test('matches find-next and find-previous with strict shift handling', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, key: 'g' },
        'find-next',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'g' },
        'find-next',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'g' },
        'find-previous',
        'mac',
      ),
    ).toBe(true);
  });

  test('matches F3 find navigation alternates with strict shift handling', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, key: 'F3' },
        'find-next',
        'mac',
      ),
    ).toBe(true);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, shiftKey: true, key: 'F3' },
        'find-next',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, shiftKey: true, key: 'F3' },
        'find-previous',
        'mac',
      ),
    ).toBe(true);
  });

  test('find leaves Shift+Cmd+F to replace', () => {
    const shiftCmdF = { metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, key: 'f' };
    expect(matchesKeyboardShortcut(shiftCmdF, 'find', 'mac')).toBe(false);
    expect(matchesKeyboardShortcut(shiftCmdF, 'replace', 'mac')).toBe(true);
  });

  test('detects editable shortcut targets', () => {
    expect(isEditableShortcutTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableShortcutTarget({ isContentEditable: true })).toBe(true);
    expect(isEditableShortcutTarget({ tagName: 'BUTTON' })).toBe(false);
  });

  test('formats the mode-switch shortcut per platform', () => {
    expect(formatShortcut('toggle-editor-mode', 'mac')).toBe('⌥⌘ X');
    expect(formatShortcut('toggle-editor-mode', 'windowsLinux')).toBe('Alt Shift X');
  });

  test('registers the mode-switch command in the general category', () => {
    const byId = new Map(KEYBOARD_SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));
    expect(byId.get('toggle-editor-mode')?.category).toBe('general');
  });

  test('the mode toggle requires its Option modifier so it never steals Cmd+X', () => {
    expect(
      matchesKeyboardShortcut(
        { metaKey: true, ctrlKey: false, altKey: false, key: 'x', code: 'KeyX' },
        'toggle-editor-mode',
        'mac',
      ),
    ).toBe(false);
    expect(
      matchesKeyboardShortcut(
        { metaKey: false, ctrlKey: false, altKey: false, key: 'x', code: 'KeyX' },
        'toggle-editor-mode',
        'mac',
      ),
    ).toBe(false);
  });
});
