import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { renderHeadingLinkButton } from '../../gitquire-links/heading-link-button';
import { getEditorDocName } from './doc-context';
import { getHeadingSlug } from './wiki-link-helpers';

export const HeadingAnchors = Extension.create({
  name: 'headingAnchors',

  addProseMirrorPlugins() {
    const editor = this.editor;
    const getDocName = () => getEditorDocName(editor);
    return [
      new Plugin({
        props: {
          decorations(state) {
            const decos: Decoration[] = [];
            const slugCounts = new Map<string, number>();

            state.doc.descendants((node, pos) => {
              if (node.type.name === 'heading') {
                const id = getHeadingSlug(node.textContent, slugCounts);
                if (!id) return;

                decos.push(Decoration.node(pos, pos + node.nodeSize, { id }));
                decos.push(
                  Decoration.widget(
                    pos + node.nodeSize - 1,
                    () => renderHeadingLinkButton(id, getDocName),
                    {
                      side: 1,
                      key: `heading-link-${id}`,
                      ignoreSelection: true,
                      stopEvent: () => true,
                    },
                  ),
                );
              }
            });

            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});
