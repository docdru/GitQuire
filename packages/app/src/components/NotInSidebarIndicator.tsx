import { useLingui } from '@lingui/react/macro';
import { EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { setTreeView, useTreeView } from '@/lib/gitquire/tree-view-store';
import { cn } from '@/lib/utils';
import { attributeTreeHiddenAxes } from './file-tree-utils';

interface NotInSidebarIndicatorProps {
  entry: { kind: 'document'; docName: string } | { kind: 'asset'; path: string };
  className?: string;
}

export function NotInSidebarIndicator({ entry, className }: NotInSidebarIndicatorProps) {
  const { t } = useLingui();
  const axes = attributeTreeHiddenAxes(entry, useTreeView());
  if (!axes.hiddenFiles && !axes.otherFiles) return null;

  const flipChipClass =
    'h-5 rounded-sm px-1.5 font-normal text-2xs text-muted-foreground hover:text-foreground';

  return (
    <div
      data-testid="not-in-sidebar-indicator"
      className={cn('flex items-center gap-1.5 text-muted-foreground/70 text-xs', className)}
    >
      <EyeOff aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="whitespace-nowrap">{t`Not in sidebar`}</span>
      {axes.hiddenFiles ? (
        <Button
          variant="outline"
          size="sm"
          className={flipChipClass}
          onClick={() => setTreeView({ showHiddenFiles: true })}
          aria-label={t`Show hidden files`}
          title={t`Show hidden files`}
          data-testid="not-in-sidebar-flip-hidden-files"
        >
          {t`Hidden files`}
        </Button>
      ) : null}
      {axes.otherFiles ? (
        <Button
          variant="outline"
          size="sm"
          className={flipChipClass}
          onClick={() => setTreeView({ showOtherFiles: true })}
          aria-label={t`Show other files`}
          title={t`Show other files`}
          data-testid="not-in-sidebar-flip-other-files"
        >
          {t`Other files`}
        </Button>
      ) : null}
    </div>
  );
}
