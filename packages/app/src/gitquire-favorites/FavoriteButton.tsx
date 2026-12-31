import { isMarkdownDocFile } from '@gitquire/core/constants/upload';
import { useLingui } from '@lingui/react/macro';
import { Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { type Favorite, favoriteKey, useFavorites } from '@/lib/gitquire/favorites';
import { cn } from '@/lib/utils';
import { saveFavorites } from './favorite-actions';

export function useIsFavorite(favorite: Favorite | null): boolean | undefined {
  const { enabled, loaded, favorites } = useFavorites();
  if (!enabled || !loaded || favorite === null) return undefined;
  if (favorite.kind === 'page' && !isMarkdownDocFile(favorite.path)) return undefined;
  const key = favoriteKey(favorite);
  return favorites.some((entry) => favoriteKey(entry) === key);
}

export function FavoriteButton({ kind, path, className }: Favorite & { className?: string }) {
  const { t } = useLingui();
  const active = useIsFavorite({ kind, path });
  if (active === undefined) return null;
  const label = active ? t`Remove from favorites` : t`Add to favorites`;
  return (
    <div className={cn('shrink-0', className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            data-testid="favorite-button"
            onClick={() =>
              void saveFavorites({ action: active ? 'remove' : 'add', favorite: { kind, path } })
            }
            className="text-muted-foreground hover:bg-muted-foreground/10"
          >
            <Star
              aria-hidden="true"
              className={cn('size-4', active && 'fill-primary text-primary')}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    </div>
  );
}
