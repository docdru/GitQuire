import { afterEach, describe, expect, test } from 'vitest';
import { restoreToggleDetails } from './clipboard-walker.ts';

afterEach(() => {
  document.body.innerHTML = '';
});

function editorToggle(attrs: string, body = '<p>Body</p>'): HTMLElement {
  document.body.innerHTML = `<div class="wrapper"><div class="toggle-block" ${attrs}><div class="toggle-summary"><button type="button" class="toggle-chevron-button"><svg class="toggle-chevron"></svg></button><span class="toggle-title-group"><input class="toggle-title toggle-title-input" value="ignored"></span><select class="toggle-style-select"><option value="none">Text</option></select></div><div class="toggle-body">${body}</div></div></div>`;
  const root = document.body.querySelector<HTMLElement>('.wrapper');
  if (!root) throw new Error('fixture not built');
  return root;
}

describe('restoreToggleDetails — editor toggle markup copies out as <details>', () => {
  test('the title row becomes a <summary> with the title text and no form controls', () => {
    const root = editorToggle(
      'data-open="true" data-toggle-title="Setup" data-toggle-heading="none"',
    );

    restoreToggleDetails(root);

    const details = root.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.hasAttribute('open')).toBe(true);
    expect(details?.querySelector('summary')?.textContent).toBe('Setup');
    expect(details?.querySelector('.toggle-body p')?.textContent).toBe('Body');
    expect(root.querySelector('input, select, button')).toBeNull();
  });

  test('a closed toggle copies without the open attribute', () => {
    const root = editorToggle('data-open="false" data-toggle-title="Later"');

    restoreToggleDetails(root);

    expect(root.querySelector('details')?.hasAttribute('open')).toBe(false);
  });

  test('a heading title is wrapped in the matching heading element', () => {
    const root = editorToggle('data-open="true" data-toggle-title="Big" data-toggle-heading="2"');

    restoreToggleDetails(root);

    expect(root.querySelector('details > summary > h2')?.textContent).toBe('Big');
  });

  test('nested toggles are all converted', () => {
    const inner =
      '<div class="toggle-block" data-open="true" data-toggle-title="Inner"><div class="toggle-summary"><input></div><div class="toggle-body"><p>Deep</p></div></div>';
    const root = editorToggle('data-open="true" data-toggle-title="Outer"', inner);

    restoreToggleDetails(root);

    const summaries = Array.from(root.querySelectorAll('summary')).map((s) => s.textContent);
    expect(summaries).toEqual(['Outer', 'Inner']);
    expect(root.querySelector('input')).toBeNull();
  });
});
