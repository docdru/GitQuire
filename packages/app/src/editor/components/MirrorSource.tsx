import { Trans, useLingui } from '@lingui/react/macro';
import { Copy, CopyPlus } from 'lucide-react';
import { toast } from 'sonner';
import { getEditorDocName } from '../extensions/doc-context';
import { authoredText } from '../utils/authored-text.ts';
import { useJsxComponentHost } from './jsx-host-context.tsx';
import { mirrorTagFor } from './mirror-tag.ts';

interface MirrorSourceProps {
  name?: unknown;
  children?: React.ReactNode;
}

export function MirrorSource(props: MirrorSourceProps) {
  const { t } = useLingui();
  const name = authoredText(props.name);
  const label = name || t`(no name)`;
  const host = useJsxComponentHost();
  const docName = host ? getEditorDocName(host.editor) : null;

  const copyAsMirror = () => {
    if (!docName || !name) return;
    if (!navigator.clipboard?.writeText) {
      toast.error(t`Could not copy to the clipboard.`);
      return;
    }
    navigator.clipboard.writeText(mirrorTagFor(docName, name)).then(
      () => toast.success(t`Mirror copied. Paste it into another page to show this content there.`),
      () => toast.error(t`Could not copy to the clipboard.`),
    );
  };
  return (
    <div
      className='ok-mirror-source relative -mx-3 rounded-md border border-dashed border-transparent px-3 py-1 transition-colors [.jsx-component-wrapper:hover_&]:border-border/50 [.jsx-component-wrapper[data-selected="true"]_&]:border-border/50'
      data-mirror-source-name={name}
    >
      <div className='ok-mirror-source-badge pointer-events-none absolute -top-2.5 left-2 flex items-center gap-1 rounded-md bg-background px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity [.jsx-component-wrapper:hover_&]:opacity-100 [.jsx-component-wrapper[data-selected="true"]_&]:opacity-100'>
        <CopyPlus className="size-3" aria-hidden="true" />
        <span>
          <Trans>
            Mirror source <code className="font-mono">{label}</code>
          </Trans>
        </span>
      </div>
      {docName && name ? (
        <button
          type="button"
          contentEditable={false}
          data-testid="copy-as-mirror"
          className='absolute -top-2.5 right-2 flex items-center gap-1 rounded-md bg-background px-1.5 text-xs text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 [.jsx-component-wrapper:hover_&]:opacity-100 [.jsx-component-wrapper[data-selected="true"]_&]:opacity-100'
          onMouseDown={(event) => event.preventDefault()}
          onClick={copyAsMirror}
        >
          <Copy className="size-3" aria-hidden="true" />
          <Trans>Copy as mirror</Trans>
        </button>
      ) : null}
      <div>{props.children}</div>
    </div>
  );
}
