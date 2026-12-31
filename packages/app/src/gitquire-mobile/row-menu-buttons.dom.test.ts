import { i18n } from '@lingui/core';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { applyRowMenuButtons, openRowMenu } from './row-menu-buttons';

beforeAll(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} });
});

beforeEach(() => {
  document.body.innerHTML = `
    <button type="button" data-type="item" data-item-path="Kitchen/Recipes/" aria-label="Recipes">
      <div data-item-section="action"><span aria-hidden="true">…</span></div>
    </button>`;
});

const row = () => document.querySelector('[data-type="item"]') as HTMLElement;
const button = () => document.querySelector('[data-item-section="action"]') as HTMLElement;

describe('row menu buttons', () => {
  test('are focusable buttons named after their row', () => {
    applyRowMenuButtons(document);
    expect(button().getAttribute('role')).toBe('button');
    expect(button().getAttribute('aria-haspopup')).toBe('menu');
    expect(button().getAttribute('aria-label')).toBe('Options for Recipes');
    button().focus();
    expect(document.activeElement).toBe(button());
  });

  test('follow the row when it is reused for another path', () => {
    applyRowMenuButtons(document);
    row().dataset.itemPath = 'Kitchen/Bread.md';
    applyRowMenuButtons(document);
    expect(button().getAttribute('aria-label')).toBe('Options for Bread.md');
  });

  test.each(['Enter', ' '])('are pressed once with %j and keep the key from the tree', (key) => {
    applyRowMenuButtons(document);
    const pressed = vi.fn();
    const treeKey = vi.fn();
    button().addEventListener('click', pressed);
    row().addEventListener('keydown', treeKey);
    button().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    button().dispatchEvent(
      new KeyboardEvent('keydown', { key, repeat: true, bubbles: true, cancelable: true }),
    );
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(treeKey).not.toHaveBeenCalled();
  });

  test('open the menu at the button, also without pointer coordinates', () => {
    button().getBoundingClientRect = () => new DOMRect(300, 80, 40, 40);
    const opened = vi.fn();
    row().addEventListener('contextmenu', opened);
    openRowMenu(row(), button());
    expect(opened.mock.calls[0][0]).toMatchObject({ clientX: 320, clientY: 100 });
  });
});
