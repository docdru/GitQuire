import { Extension } from '@tiptap/core';
import { TOGGLE_FOCUS_TITLE_EVENT } from '../components/Toggle.tsx';

const TOGGLE_NAMES = new Set(['Toggle', 'HtmlDetailsToggle', 'Accordion']);

export const ToggleTitleKeys = Extension.create({
  name: 'toggleTitleKeys',

  addKeyboardShortcuts() {
    return {
      ArrowUp: () => {
        const { selection } = this.editor.state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parentOffset !== 0 || $from.depth < 2) return false;
        const toggle = $from.node($from.depth - 1);
        if (toggle.type.name !== 'jsxComponent') return false;
        if (!TOGGLE_NAMES.has(toggle.attrs.componentName as string)) return false;
        if ($from.index($from.depth - 1) !== 0) return false;
        const dom = this.editor.view.nodeDOM($from.before($from.depth - 1));
        const block =
          dom instanceof HTMLElement ? dom.querySelector<HTMLElement>('.toggle-block') : null;
        const input = block?.querySelector<HTMLInputElement>('.toggle-title-input');
        if (!block || !input) return false;
        block.dispatchEvent(new CustomEvent(TOGGLE_FOCUS_TITLE_EVENT));
        return true;
      },
    };
  },
});
