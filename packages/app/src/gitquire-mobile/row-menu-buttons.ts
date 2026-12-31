import { t } from '@lingui/core/macro';

const ROW_MENU_SELECTOR = '[data-item-section="action"]';

export function rowMenuButtonFromEvent(event: Event): HTMLElement | null {
  for (const entry of event.composedPath()) {
    if (entry instanceof HTMLElement && entry.matches(ROW_MENU_SELECTOR)) return entry;
  }
  return null;
}

export function applyRowMenuButtons(root: ParentNode): void {
  for (const row of root.querySelectorAll<HTMLElement>('[data-type="item"][data-item-path]')) {
    const button = row.querySelector<HTMLElement>(ROW_MENU_SELECTOR);
    if (button === null) continue;
    const name = row.dataset.itemPath?.replace(/\/$/, '').split('/').pop() ?? '';
    const label = t`Options for ${name}`;
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
    if (button.getAttribute('role') === 'button') continue;
    button.setAttribute('role', 'button');
    button.setAttribute('aria-haspopup', 'menu');
    button.tabIndex = -1;
    button.onkeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) button.click();
    };
  }
}

export function openRowMenu(row: HTMLElement, button: HTMLElement): void {
  const rect = button.getBoundingClientRect();
  row.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
}
