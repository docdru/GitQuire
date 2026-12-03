import {
  PDF_EMBED_COMPONENT,
  type PdfEmbedMode,
  pdfFileName,
} from '@gitquire/core/gitquire/pdf-embed';
import { useLingui } from '@lingui/react/macro';
import type { Editor } from '@tiptap/core';
import { Download, ExternalLink, FileText, RefreshCw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useJsxComponentHost } from '@/editor/components/jsx-host-context';
import { getEditorDocName } from '@/editor/extensions/doc-context';
import { formatBytes } from '@/lib/gitquire/format-bytes';
import { cn } from '@/lib/utils';
import { PdfViewer } from './PdfViewer';
import {
  type PdfTarget,
  pdfDownloadUrl,
  pdfFactsUrl,
  pdfFileUrl,
  pdfTargetFromSrc,
  pdfThumbnailUrl,
  replacePdf,
} from './pdf-urls';

export interface PdfFacts {
  hash?: string;
  pages: number | null;
  bytes: number;
  thumbnail: boolean;
  failed: string | null;
}

interface PdfEmbedProps {
  src?: string;
  label?: string;
  mode?: string;
  fetchImpl?: typeof fetch;
  builtInViewer?: boolean;
}

export function setPdfEmbedMode(editor: Editor, pos: number, mode: PdfEmbedMode): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (
    node?.type.name !== 'jsxComponent' ||
    node.attrs.kind !== 'element' ||
    node.attrs.componentName !== PDF_EMBED_COMPONENT
  ) {
    return false;
  }
  const props = (node.attrs.props as Record<string, unknown>) ?? {};
  if ((props.mode === 'show' ? 'show' : 'thumbnail') === mode) return false;
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(pos, null, {
      ...node.attrs,
      props: { ...props, mode },
      sourceDirty: true,
    }),
  );
  return true;
}

function isFacts(value: unknown): value is PdfFacts {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.bytes === 'number' && typeof v.thumbnail === 'boolean';
}

function usePdfFacts(
  target: PdfTarget | null,
  fetchImpl: typeof fetch,
  version: number,
): PdfFacts | 'failed' | null {
  const [facts, setFacts] = useState<PdfFacts | 'failed' | null>(null);
  const path = target?.path ?? null;
  useEffect(() => {
    if (path === null) {
      setFacts('failed');
      return;
    }
    let stale = false;
    setFacts(null);
    const url = pdfFactsUrl({ path, page: null });
    fetchImpl(version === 0 ? url : `${url}&after=${version}`, { credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((value: unknown) => {
        if (!stale) setFacts(isFacts(value) ? value : 'failed');
      })
      .catch(() => {
        if (!stale) setFacts('failed');
      });
    return () => {
      stale = true;
    };
  }, [path, fetchImpl, version]);
  return facts;
}

export function PdfEmbed({ src, label, mode, fetchImpl = fetch, builtInViewer }: PdfEmbedProps) {
  const { t } = useLingui();
  const host = useJsxComponentHost();
  const switchId = useId();
  const target = pdfTargetFromSrc(src);
  const name = label?.trim() || (src ? pdfFileName(src) : '') || t`PDF`;
  const shown: PdfEmbedMode = mode === 'show' ? 'show' : 'thumbnail';
  const [version, setVersion] = useState(0);
  const facts = usePdfFacts(target, fetchImpl, version);
  const fileInput = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState(false);
  const [openForMe, setOpenForMe] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const editable = host?.editor.isEditable === true;

  useEffect(() => {
    if (shown === 'show') setOpenForMe(false);
  }, [shown]);

  const replaceWith = async (file: File | undefined) => {
    if (!file || !host || target === null) return;
    const docName = getEditorDocName(host.editor);
    if (docName === null) return;
    setReplacing(true);
    const outcome = await replacePdf(target, file, `${docName}.md`, fetchImpl);
    setReplacing(false);
    if (outcome.ok) {
      setThumbFailed(false);
      setVersion((v) => v + 1);
      toast.success(t`Replaced ${name}. The old version stays in the history.`);
    } else {
      toast.error(outcome.message ?? t`Couldn't replace the file. Try again.`);
    }
  };

  const changeMode = (checked: boolean) => {
    if (!host) return;
    const pos = host.getPos();
    if (pos === undefined) return;
    setPdfEmbedMode(host.editor, pos, checked ? 'show' : 'thumbnail');
  };

  const details =
    facts !== null && facts !== 'failed'
      ? [
          facts.pages === null ? null : facts.pages === 1 ? t`1 page` : t`${facts.pages} pages`,
          formatBytes(facts.bytes),
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')
      : '';
  const usable = target !== null && facts !== 'failed' && (facts === null || facts.failed === null);
  const known = facts === 'failed' ? null : facts;
  const thumbnailReady = usable && known?.thumbnail === true && !thumbFailed;

  return (
    <div
      className="gq-pdf-embed group relative my-2 rounded-md border bg-background"
      contentEditable={false}
      data-testid="pdf-embed"
      data-mode={shown}
    >
      <div
        role="toolbar"
        aria-label={t`PDF ${name}`}
        className="flex flex-wrap items-center gap-3 border-b px-2 py-1 text-xs opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 data-[keep=true]:opacity-100 [@media(hover:none)]:opacity-100"
        data-keep={shown === 'show' ? 'true' : 'false'}
        data-testid="pdf-embed-bar"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-1.5">
          <Switch
            id={switchId}
            checked={shown === 'show'}
            disabled={!editable || target === null}
            onCheckedChange={changeMode}
            data-testid="pdf-embed-toggle"
          />
          <Label htmlFor={switchId} className="text-xs font-normal">
            {t`Show PDF`}
          </Label>
        </div>
        {target !== null ? (
          <>
            <a
              href={pdfFileUrl(target)}
              target="_blank"
              rel="noopener"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              data-testid="pdf-embed-open"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {t`Open in new tab`}
            </a>
            <a
              href={pdfDownloadUrl(target)}
              download={pdfFileName(target.path)}
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              data-testid="pdf-embed-download"
            >
              <Download className="size-3.5" aria-hidden="true" />
              {t`Download`}
            </a>
            {editable ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto gap-1 px-1 py-0 text-xs font-normal text-muted-foreground"
                  disabled={replacing}
                  onClick={() => fileInput.current?.click()}
                  data-testid="pdf-embed-replace"
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  {t`Replace file`}
                </Button>
                <Input
                  ref={fileInput}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  aria-hidden="true"
                  tabIndex={-1}
                  data-testid="pdf-embed-replace-input"
                  onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    event.target.value = '';
                    void replaceWith(chosen);
                  }}
                />
              </>
            ) : null}
          </>
        ) : null}
      </div>

      {!usable ? (
        <a
          href={target === null ? undefined : pdfFileUrl(target)}
          target="_blank"
          rel="noopener"
          className="flex w-full items-center gap-3 p-2"
          data-testid="pdf-embed-link"
        >
          <span
            className="flex h-[113px] w-20 shrink-0 items-center justify-center rounded border bg-muted"
            data-testid="pdf-embed-icon"
          >
            <FileText className="size-8 text-muted-foreground" aria-hidden="true" />
          </span>
          <span className="min-w-0 space-y-1">
            <span className="block truncate font-medium">{name}</span>
            <span className="block text-xs text-muted-foreground">{t`No preview for this PDF.`}</span>
          </span>
        </a>
      ) : shown === 'show' && target !== null ? (
        <PdfViewer target={target} title={name} builtInViewer={builtInViewer} />
      ) : (
        <>
          <Button
            type="button"
            variant="ghost"
            className="flex h-auto w-full items-center justify-start gap-3 whitespace-normal rounded-none p-2 text-start font-normal"
            aria-expanded={openForMe}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={() => setOpenForMe((open) => !open)}
            data-testid="pdf-embed-thumbnail"
          >
            {thumbnailReady && target !== null ? (
              <img
                src={pdfThumbnailUrl(target, 'small', undefined, known?.hash)}
                alt={t`First page of ${name}`}
                loading="lazy"
                width={160}
                className="w-40 shrink-0 border bg-white"
                onError={() => setThumbFailed(true)}
              />
            ) : (
              <span
                className={cn(
                  'flex h-[113px] w-20 shrink-0 items-center justify-center rounded border bg-muted',
                  facts === null && 'animate-pulse',
                )}
                data-testid="pdf-embed-icon"
              >
                <FileText className="size-8 text-muted-foreground" aria-hidden="true" />
              </span>
            )}
            <span className="min-w-0 space-y-1">
              <span className="block truncate font-medium">{name}</span>
              {details ? (
                <span className="block text-xs text-muted-foreground">{details}</span>
              ) : null}
            </span>
          </Button>
          {openForMe && target !== null ? (
            <PdfViewer target={target} title={name} builtInViewer={builtInViewer} />
          ) : null}
        </>
      )}
    </div>
  );
}
