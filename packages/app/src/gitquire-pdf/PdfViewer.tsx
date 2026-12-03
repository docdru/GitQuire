import { useLingui } from '@lingui/react/macro';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import {
  hasBuiltInPdfViewer,
  type PdfTarget,
  pdfDownloadUrl,
  pdfFileUrl,
  pdfThumbnailUrl,
} from './pdf-urls';

interface PdfViewerProps {
  target: PdfTarget;
  title: string;
  fillContainer?: boolean;
  builtInViewer?: boolean;
  className?: string;
}

export function PdfViewer({
  target,
  title,
  fillContainer = false,
  builtInViewer = hasBuiltInPdfViewer(),
  className,
}: PdfViewerProps) {
  const { t } = useLingui();
  const [imageFailed, setImageFailed] = useState(false);

  if (builtInViewer) {
    return (
      <iframe
        src={pdfFileUrl(target)}
        title={title}
        data-testid="pdf-viewer-frame"
        className={cn(
          'block w-full border-0 bg-muted',
          fillContainer ? 'h-full' : 'h-[600px] min-h-48 resize-y overflow-auto',
          className,
        )}
      />
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col items-center gap-3 bg-muted p-3',
        fillContainer && 'h-full overflow-auto',
        className,
      )}
      data-testid="pdf-viewer-fallback"
    >
      {imageFailed ? null : (
        <img
          src={pdfThumbnailUrl(target, 'large')}
          alt={t`First page of ${title}`}
          className="max-w-full bg-white shadow-sm"
          onError={() => setImageFailed(true)}
        />
      )}
      <a
        href={pdfDownloadUrl(target)}
        target="_blank"
        rel="noopener"
        className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
        data-testid="pdf-viewer-open"
      >
        <ExternalLink className="size-4" aria-hidden="true" />
        {t`Open`}
      </a>
    </div>
  );
}
