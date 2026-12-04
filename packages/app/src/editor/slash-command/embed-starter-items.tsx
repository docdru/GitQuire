import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Code } from 'lucide-react';
import type { SlashCommandContext, SlashCommandItem } from './items';

function insertHtmlPreview(chain: SlashCommandContext['chain'], html: string): void {
  chain()
    .insertContent({
      type: 'codeBlock',
      attrs: { language: 'html', meta: 'preview' },
      content: [{ type: 'text', text: html }],
    })
    .run();
}

const BLANK_HTML_BODY = `<div style="padding:20px;font-family:system-ui,sans-serif;color:var(--foreground)">
  <h1 style="margin:0 0 8px;font-size:20px;font-weight:600">Hello, world!</h1>
  <p style="margin:0;color:var(--muted-foreground)">Edit this HTML — the preview updates live.</p>
</div>`;

function getBlankHtmlEmbedItem(): SlashCommandItem {
  return {
    name: 'embed-starter-html',
    label: t`HTML`,
    icon: Code,
    category: 'advanced',
    aliases: ['html', 'embed', 'preview', 'iframe', 'sandbox', 'web', 'snippet'],
    description: t`Sandboxed HTML embed — write HTML, see the rendered preview live.`,
    command: ({ chain }) => insertHtmlPreview(chain, BLANK_HTML_BODY),
    preview: {
      description: t`Custom HTML with a live preview pane (sandboxed iframe).`,
      render: () => (
        <div className="flex h-full w-full flex-col overflow-hidden rounded-md border border-border bg-background">
          <div className="flex items-center gap-1.5 border-b border-border bg-muted/40 px-2 py-1.5">
            <span className="size-1.5 rounded-full bg-muted-foreground/40" />
            <span className="size-1.5 rounded-full bg-muted-foreground/40" />
            <span className="size-1.5 rounded-full bg-muted-foreground/40" />
            <span className="ml-1.5 flex-1 truncate rounded-sm bg-background px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              sandbox
            </span>
          </div>
          <div className="flex flex-1 flex-col justify-center gap-1.5 px-3 py-3">
            <span className="font-semibold text-foreground text-sm">
              <Trans>Hello, world!</Trans>
            </span>
            <span className="text-[10px] text-muted-foreground">
              <Trans>Edit this HTML — the preview updates live.</Trans>
            </span>
          </div>
        </div>
      ),
    },
  };
}

export function getEmbedStarterItems(): SlashCommandItem[] {
  return [getBlankHtmlEmbedItem()];
}
