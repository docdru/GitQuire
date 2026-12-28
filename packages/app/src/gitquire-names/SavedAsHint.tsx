import { Trans } from '@lingui/react/macro';
import { type RefObject, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { validateAndCoerceRenameDestination } from '@/components/file-tree-rename-validation';
import { changedName, useNamingRule } from '@/lib/gitquire/naming';

interface TypedName {
  path: string;
  isFolder: boolean;
  left: number;
  top: number;
}

export function SavedAs({ name }: { name: string }) {
  return (
    <Trans>
      Saved as <span className="font-medium text-foreground">{name}</span>
    </Trans>
  );
}

function renameInputIn(event: Event): HTMLInputElement | undefined {
  const [origin] = event.composedPath();
  return origin instanceof HTMLInputElement && origin.hasAttribute('data-item-rename-input')
    ? origin
    : undefined;
}

export function TreeRenameHint({ host }: { host: RefObject<HTMLElement | null> }) {
  const rule = useNamingRule();
  const [typed, setTyped] = useState<TypedName | null>(null);

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const show = (event: Event) => {
      const input = renameInputIn(event);
      if (input === undefined) return;
      const sourcePath = input.closest<HTMLElement>('[data-item-path]')?.dataset.itemPath ?? '';
      const isFolder = sourcePath.endsWith('/');
      const box = input.getBoundingClientRect();
      setTyped({
        path: validateAndCoerceRenameDestination(sourcePath, input.value, isFolder).destinationPath,
        isFolder,
        left: box.left,
        top: box.bottom + 4,
      });
    };
    const hide = () => setTyped(null);
    const hideOnFinish = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === 'Escape') hide();
    };
    element.addEventListener('input', show, true);
    element.addEventListener('keydown', hideOnFinish, true);
    element.addEventListener('focusout', hide, true);
    element.addEventListener('scroll', hide, true);
    return () => {
      element.removeEventListener('input', show, true);
      element.removeEventListener('keydown', hideOnFinish, true);
      element.removeEventListener('focusout', hide, true);
      element.removeEventListener('scroll', hide, true);
    };
  }, [host]);

  const name = typed === null ? undefined : changedName(typed.path, !typed.isFolder, rule);
  if (typed === null || name === undefined) return null;
  return createPortal(
    <div
      role="status"
      data-testid="tree-rename-hint"
      className="pointer-events-none fixed z-50 max-w-80 rounded-md border bg-popover px-2 py-1 text-1sm break-words text-muted-foreground shadow-md"
      style={{ left: typed.left, top: typed.top }}
    >
      <SavedAs name={name} />
    </div>,
    document.body,
  );
}
