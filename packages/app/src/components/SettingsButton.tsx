import { Trans } from '@lingui/react/macro';
import { Settings } from 'lucide-react';
import { type FC, useEffect, useRef } from 'react';
import { preloadSettingsOnIntent } from '@/components/settings/SettingsDialogBodyLazy';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { HEADER_MENU_ROW_CLASS, useHeaderMenuRow } from '@/gitquire-mobile/header-menu-row';
import { openSettings } from '@/lib/use-settings-route';
import { cn } from '@/lib/utils';

const PREFETCH_INTENT_DELAY_MS = 50;

export const SettingsButton: FC = () => {
  const row = useHeaderMenuRow();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const schedulePreload = () => {
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      preloadSettingsOnIntent();
    }, PREFETCH_INTENT_DELAY_MS);
  };

  const cancelPreload = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleClick = () => {
    cancelPreload();
    row?.closeMenu();
    openSettings();
  };

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    },
    [],
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'size-7 hover:bg-accent text-muted-foreground',
            row && HEADER_MENU_ROW_CLASS,
          )}
          data-testid="header-settings-button"
          onMouseEnter={schedulePreload}
          onMouseLeave={cancelPreload}
          onFocus={schedulePreload}
          onBlur={cancelPreload}
          onClick={handleClick}
        >
          <Settings className="size-4" />
          <span className={row ? undefined : 'sr-only'}>
            <Trans>Settings</Trans>
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        <Trans>Settings</Trans>
      </TooltipContent>
    </Tooltip>
  );
};
