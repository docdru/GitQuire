import { sharedExtensions } from '@gitquire/core';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { Editor, type JSONContent } from '@tiptap/core';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { JsxComponentHostProvider } from './jsx-host-context.tsx';
import { TOGGLE_FOCUS_TITLE_EVENT, Toggle } from './Toggle.tsx';

const editors: Editor[] = [];

beforeAll(() => {
  const emptyRect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  for (const target of [Element.prototype, Range.prototype] as unknown as Record<
    string,
    unknown
  >[]) {
    target.getClientRects = () => [emptyRect];
    target.getBoundingClientRect = () => emptyRect;
  }
});

afterEach(() => {
  cleanup();
  while (editors.length > 0) editors.pop()?.destroy();
});

function toggleDoc(body: JSONContent[]): JSONContent {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
      {
        type: 'jsxComponent',
        attrs: {
          componentName: 'Toggle',
          kind: 'element',
          attributes: [],
          sourceRaw: '',
          sourceDirty: true,
          props: { title: 'Setup' },
        },
        content: body,
      },
    ],
  };
}

const TOGGLE_POS = 8;

function mountEditor(body: JSONContent[]): Editor {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const editor = new Editor({
    element: host,
    content: toggleDoc(body),
    extensions: [...sharedExtensions],
  });
  editors.push(editor);
  return editor;
}

function isOpen(block: Element | null): boolean {
  return block?.getAttribute('data-open') === 'true';
}

const TOGGLE_PROP_NAMES = ['title', 'defaultOpen', 'icon', 'description', 'id', 'name', 'heading'];
const DETAILS_PROP_NAMES = [
  'title',
  'defaultOpen',
  'id',
  'name',
  'heading',
  'summaryHtml',
  'htmlAttrs',
];

function renderEditable(
  props: Parameters<typeof Toggle>[0],
  editor: Editor = mountEditor([{ type: 'paragraph' }]),
  propNames: readonly string[] = TOGGLE_PROP_NAMES,
) {
  const setProp = vi.fn();
  const hasProp = (name: string) => propNames.includes(name);
  const view = render(
    <JsxComponentHostProvider
      value={{ editor, getPos: () => TOGGLE_POS, addChild: null, setProp, hasProp }}
    >
      <Toggle {...props}>
        <p>body</p>
      </Toggle>
    </JsxComponentHostProvider>,
  );
  return { ...view, setProp, editor };
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

describe('Toggle in the editor', () => {
  test('the title is an input that writes the title prop as you type', () => {
    const { container, setProp } = renderEditable({ title: 'Setup' });
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!input) throw new Error('no title input');
    expect(input.value).toBe('Setup');

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'Setup steps' } });

    expect(setProp).toHaveBeenCalledWith('title', 'Setup steps');
    expect(input.value).toBe('Setup steps');
  });

  test('clearing the title removes the prop instead of writing an empty one', () => {
    const { container, setProp } = renderEditable({ title: 'Setup' });
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!input) throw new Error('no title input');

    fireEvent.change(input, { target: { value: '' } });

    expect(setProp).toHaveBeenCalledWith('title', undefined);
  });

  test('the editor renders no <summary>, so no form control sits inside one', () => {
    const { container } = renderEditable({ title: 'Setup' });
    expect(container.querySelector('summary')).toBeNull();
    expect(container.querySelector('details')).toBeNull();
  });

  test('clicking the title does not collapse or expand the block', () => {
    const { container } = renderEditable({ title: 'Setup' });
    const block = container.querySelector('.toggle-block');
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!block || !input) throw new Error('toggle not rendered');
    expect(isOpen(block)).toBe(false);

    fireEvent.click(input);

    expect(isOpen(block)).toBe(false);
  });

  test('the chevron button opens and closes the block and reports its state', () => {
    const { container } = renderEditable({ title: 'Setup' });
    const block = container.querySelector('.toggle-block');
    const button = container.querySelector<HTMLButtonElement>('button.toggle-chevron-button');
    if (!block || !button) throw new Error('toggle not rendered');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button);
    expect(isOpen(block)).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(button);
    expect(isOpen(block)).toBe(false);
  });

  test('the style select writes the heading prop and drops it again for plain text', () => {
    const { container, setProp } = renderEditable({ title: 'Setup' });
    const select = container.querySelector<HTMLSelectElement>('select.toggle-style-select');
    if (!select) throw new Error('no style select');
    expect(select.value).toBe('none');

    fireEvent.change(select, { target: { value: '2' } });
    expect(setProp).toHaveBeenLastCalledWith('heading', '2');

    fireEvent.change(select, { target: { value: 'none' } });
    expect(setProp).toHaveBeenLastCalledWith('heading', undefined);
  });

  test('a <details> block can save a heading, so it has a style select', () => {
    const editor = mountEditor([{ type: 'paragraph' }]);
    const { container } = renderEditable({ title: 'Hi' }, editor, DETAILS_PROP_NAMES);
    expect(container.querySelector('select.toggle-style-select')).not.toBeNull();
    expect(container.querySelector('input.toggle-title-input')).not.toBeNull();
  });

  test('a <details> summary holding HTML is shown as text, with no input or style select', () => {
    const editor = mountEditor([{ type: 'paragraph' }]);
    const { container } = renderEditable(
      { title: 'Bold title', summaryHtml: '<strong>Bold</strong> title' },
      editor,
      DETAILS_PROP_NAMES,
    );
    expect(container.querySelector('input.toggle-title-input')).toBeNull();
    expect(container.querySelector('select.toggle-style-select')).toBeNull();
    expect(container.querySelector('.toggle-title')?.textContent).toBe('Bold title');
  });

  test('a Toggle title with & stays editable', () => {
    const { container } = renderEditable({ title: 'A & B' });
    expect(container.querySelector<HTMLInputElement>('input.toggle-title-input')?.value).toBe(
      'A & B',
    );
  });

  test('Escape leaves the title with a caret, not a selection of the whole block', () => {
    const { container, editor } = renderEditable({ title: 'Setup' });
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!input) throw new Error('no title input');
    act(() => {
      editor.commands.setNodeSelection(TOGGLE_POS);
    });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.constructor.name).toBe('TextSelection');
  });

  test('a heading title carries its level for styling', () => {
    const { container } = renderEditable({ title: 'Setup', heading: '1' });
    const block = container.querySelector('.toggle-block');
    const select = container.querySelector<HTMLSelectElement>('select.toggle-style-select');
    expect(block?.getAttribute('data-toggle-heading')).toBe('1');
    expect(select?.value).toBe('1');
  });

  test('Enter in the title opens the block and puts the caret in its body', async () => {
    const { container, editor } = renderEditable({ title: 'Setup' });
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    const block = container.querySelector('.toggle-block');
    if (!input || !block) throw new Error('toggle not rendered');

    fireEvent.keyDown(input, { key: 'Enter' });
    await nextFrame();

    expect(isOpen(block)).toBe(true);
    expect(editor.state.selection.from).toBe(TOGGLE_POS + 2);
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph');
  });

  test('Enter in the title of a toggle with no body adds an empty paragraph to type in', async () => {
    const editor = mountEditor([]);
    const { container } = renderEditable({ title: 'Setup' }, editor);
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!input) throw new Error('no title input');

    fireEvent.keyDown(input, { key: 'Enter' });
    await nextFrame();

    const toggle = editor.state.doc.nodeAt(TOGGLE_POS);
    expect(toggle?.childCount).toBe(1);
    expect(toggle?.firstChild?.type.name).toBe('paragraph');
    expect(editor.state.selection.from).toBe(TOGGLE_POS + 2);
  });

  test('the focus-title event opens the block and focuses the title', () => {
    const { container } = renderEditable({ title: '' });
    const block = container.querySelector('.toggle-block');
    const input = container.querySelector<HTMLInputElement>('input.toggle-title-input');
    if (!block || !input) throw new Error('toggle not rendered');

    act(() => {
      block.dispatchEvent(new CustomEvent(TOGGLE_FOCUS_TITLE_EVENT));
    });

    expect(isOpen(block)).toBe(true);
    expect(document.activeElement).toBe(input);
  });
});

describe('Toggle outside the editor', () => {
  test('renders the title as text with no input or style select', () => {
    const { container } = render(
      <Toggle title="Read only" heading="2">
        <p>body</p>
      </Toggle>,
    );
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('select')).toBeNull();
    expect(container.querySelector('.toggle-title')?.textContent).toBe('Read only');
    expect(container.querySelector('details > summary')).not.toBeNull();
  });

  test('clicking the summary opens and closes the native details', () => {
    const { container } = render(
      <Toggle title="Read only">
        <p>body</p>
      </Toggle>,
    );
    const details = container.querySelector('details');
    const summary = container.querySelector('summary');
    if (!details || !summary) throw new Error('toggle not rendered');

    fireEvent.click(summary);
    expect(details.open).toBe(true);

    fireEvent.click(summary);
    expect(details.open).toBe(false);
  });
});
