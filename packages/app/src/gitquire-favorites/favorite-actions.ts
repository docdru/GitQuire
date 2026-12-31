import { t } from '@lingui/core/macro';
import { toast } from 'sonner';
import { GitQuireApiError } from '@/lib/gitquire/branch-api';
import { changeFavorites, type FavoriteChange } from '@/lib/gitquire/favorites';

export async function saveFavorites(change: FavoriteChange): Promise<boolean> {
  try {
    await changeFavorites(change);
    return true;
  } catch (err) {
    const full = err instanceof GitQuireApiError && err.code === 'too-many-favorites';
    toast.error(t`Could not save your favorites`, {
      description: full ? t`You have too many favorites. Remove one first.` : undefined,
    });
    return false;
  }
}
