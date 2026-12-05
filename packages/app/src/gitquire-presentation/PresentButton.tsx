import { useLingui } from '@lingui/react/macro';
import { Presentation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openPresentation } from '@/gitquire-presentation/presentation-route';
import { formatShortcut, formatShortcutLabel } from '@/lib/keyboard-shortcuts';

export function PresentButton({ docName }: { docName: string }) {
  const { t } = useLingui();
  const name = t`Present`;
  return (
    <div className="shrink-0 rounded-[10px] bg-muted p-0.5">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={name}
            data-testid="present-button"
            onClick={() => openPresentation(docName)}
            className="text-muted-foreground hover:bg-muted-foreground/10"
          >
            <Presentation aria-hidden="true" className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <span>{name}</span>{' '}
          <Kbd aria-label={formatShortcutLabel('present-page')}>
            {formatShortcut('present-page')}
          </Kbd>
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
