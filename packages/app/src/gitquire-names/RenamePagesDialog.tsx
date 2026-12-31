import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { type DraftSummary, fetchDrafts } from '@/lib/gitquire/drafts-api';
import { applyTitleRenames, fetchTitleRenames, type TitleRename } from './title-renames-api';

const DRAFTS_SHOWN = 5;

type Loaded =
  | { kind: 'loading' }
  | { kind: 'failed' }
  | { kind: 'loaded'; renames: TitleRename[]; drafts: DraftSummary[] };

async function openDrafts(): Promise<DraftSummary[]> {
  const { drafts } = await fetchDrafts();
  return drafts.filter(({ status }) => status === 'draft' || status === 'review');
}

function OpenDrafts({ drafts }: { drafts: readonly DraftSummary[] }) {
  if (drafts.length === 0) return null;
  const hidden = drafts.length - DRAFTS_SHOWN;
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2"
      data-testid="rename-pages-drafts"
    >
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p>
          <Trans>
            These drafts are still open. Publish them first: a draft that changes a renamed page can
            end in a conflict.
          </Trans>
        </p>
        <ul className="list-disc ps-4">
          {drafts.slice(0, DRAFTS_SHOWN).map((draft) => (
            <li key={draft.slug} className="break-words">
              {draft.title}
            </li>
          ))}
        </ul>
        {hidden > 0 && (
          <p>
            <Trans>And {hidden} more</Trans>
          </p>
        )}
      </div>
    </div>
  );
}

function RenameRow({
  rename,
  checked,
  disabled,
  onChange,
}: {
  rename: TitleRename;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const newName = rename.to.slice(rename.to.lastIndexOf('/') + 1);
  return (
    <li className="flex items-start gap-3 px-3 py-2 [contain-intrinsic-size:auto_3.25rem] [content-visibility:auto]">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="block break-words font-medium">{newName}</span>
        <span className="block break-words text-muted-foreground text-xs">{rename.from}</span>
      </label>
    </li>
  );
}

function TakenNames({ renames }: { renames: readonly TitleRename[] }) {
  if (renames.length === 0) return null;
  return (
    <section className="space-y-1" data-testid="rename-pages-taken">
      <h3 className="font-medium">
        <Trans>These pages keep their names</Trans>
      </h3>
      <p className="text-muted-foreground">
        <Trans>Another page in the folder has the same name or one that is too alike.</Trans>
      </p>
      <ul className="space-y-1">
        {renames.map((rename) => (
          <li key={rename.from} className="break-words text-muted-foreground text-xs">
            <Trans>
              {rename.from}: “{rename.to}” is taken by {rename.taken}
            </Trans>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RenamePagesDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([fetchTitleRenames(controller.signal), openDrafts().catch(() => [])])
      .then(([renames, drafts]) => {
        if (controller.signal.aborted) return;
        setLeft(new Set(renames.filter(({ differs }) => differs === true).map(({ from }) => from)));
        setLoaded({ kind: 'loaded', renames, drafts });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ kind: 'failed' });
      });
    return () => controller.abort();
  }, []);

  const all = loaded.kind === 'loaded' ? loaded.renames : [];
  const possible = all.filter(({ taken }) => taken === undefined);
  const chosen = possible.filter(({ from }) => !left.has(from));
  const everything = chosen.length === possible.length;

  function choose(from: string, checked: boolean): void {
    const next = new Set(left);
    if (checked) next.delete(from);
    else next.add(from);
    setLeft(next);
  }

  async function rename(): Promise<void> {
    setRenaming(true);
    try {
      const { renamed, skipped } = await applyTitleRenames(chosen);
      toast.success(t`${plural(renamed, { one: 'Renamed # page', other: 'Renamed # pages' })}`);
      if (skipped > 0) {
        toast.info(
          t`${plural(skipped, {
            one: '# page was skipped because it changed in the meantime',
            other: '# pages were skipped because they changed in the meantime',
          })}`,
        );
      }
      onClose();
    } catch {
      setRenaming(false);
      toast.error(t`The pages could not be renamed. Try again in a moment.`);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !renaming) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl" data-testid="rename-pages-dialog">
        <DialogHeader>
          <DialogTitle>
            <Trans>Rename pages to match their titles</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>
              Links are updated and old addresses in the wiki keep working. Links from elsewhere to
              a file on the Git host stop working. Folders keep their names.
            </Trans>
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {loaded.kind === 'loading' && (
            <p role="status" className="text-muted-foreground">
              <Trans>Comparing names and titles</Trans>
            </p>
          )}
          {loaded.kind === 'failed' && (
            <p role="alert">
              <Trans>The list of pages could not be loaded.</Trans>
            </p>
          )}
          {loaded.kind === 'loaded' && all.length === 0 && (
            <p>
              <Trans>Every page is already named like its title.</Trans>
            </p>
          )}
          {loaded.kind === 'loaded' && possible.length > 0 && (
            <>
              <OpenDrafts drafts={loaded.drafts} />
              <div className="rounded-md border">
                <div className="flex items-center gap-3 border-b px-3 py-2">
                  <Checkbox
                    id="rename-pages-all"
                    checked={everything ? true : chosen.length === 0 ? false : 'indeterminate'}
                    disabled={renaming}
                    onCheckedChange={() =>
                      setLeft(everything ? new Set(possible.map(({ from }) => from)) : new Set())
                    }
                  />
                  <label htmlFor="rename-pages-all" className="text-muted-foreground">
                    <Trans>
                      {chosen.length} of {possible.length} selected
                    </Trans>
                  </label>
                </div>
                <ul className="divide-y" data-testid="rename-pages-list">
                  {possible.map((item) => (
                    <RenameRow
                      key={item.from}
                      rename={item}
                      checked={!left.has(item.from)}
                      disabled={renaming}
                      onChange={(checked) => choose(item.from, checked)}
                    />
                  ))}
                </ul>
              </div>
            </>
          )}
          <TakenNames renames={all.filter(({ taken }) => taken !== undefined)} />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={renaming}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            onClick={() => void rename()}
            disabled={renaming || chosen.length === 0}
            data-testid="rename-pages-apply"
          >
            {renaming
              ? t`Renaming…`
              : t`${plural(chosen.length, { one: 'Rename # page', other: 'Rename # pages' })}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
