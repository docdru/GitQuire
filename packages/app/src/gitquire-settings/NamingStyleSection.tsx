import { humanFormat } from '@gitquire/core/config/errors';
import { NAMING_RULES, type NamingRule } from '@gitquire/core/gitquire/naming';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { toast } from 'sonner';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { RenamePagesDialog } from '@/gitquire-names/RenamePagesDialog';
import { useConfigContext } from '@/lib/config-provider';
import { setNamingRule, useNamingRule } from '@/lib/gitquire/naming';

export function NamingStyleSection() {
  const { t } = useLingui();
  const { projectConfig, projectSynced, projectBinding } = useConfigContext();
  const [renamingPages, setRenamingPages] = useState(false);
  const inUse = useNamingRule();
  const ready = projectSynced && projectBinding !== null;
  const current = projectConfig?.naming?.style ?? inUse;
  const labels: Record<NamingRule, string> = {
    natural: t`As typed`,
    slug: t`Lowercase with hyphens`,
    off: t`As typed, no checks`,
  };

  function write(next: NamingRule): void {
    if (projectBinding === null) {
      toast.error(t`Page name settings not yet loaded. Try again in a moment.`);
      return;
    }
    const result = projectBinding.patch({ naming: { style: next } });
    if (!result.ok) {
      toast.error(t`Failed to save the page name settings: ${humanFormat(result.error)}`);
      return;
    }
    setNamingRule(next);
  }

  return (
    <section
      aria-labelledby="settings-naming-style-title"
      className="space-y-4"
      data-testid="settings-naming-style"
      data-field="naming.style"
    >
      <SettingsSectionHeader
        titleId="settings-naming-style-title"
        title={<Trans>Page names</Trans>}
        scope="project"
        level="block"
      >
        <Trans>How new and renamed pages and folders are named as files.</Trans>
      </SettingsSectionHeader>
      <div className="rounded-md border">
        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <Label htmlFor="settings-naming-style-choice" className="text-sm font-medium">
              <Trans>File name style</Trans>
            </Label>
            <p
              id="settings-naming-style-choice-description"
              className="text-1sm text-muted-foreground"
            >
              <Trans>
                “As typed” keeps capitals and spaces and replaces only characters that break Windows
                or wiki links. Existing pages keep their names.
              </Trans>
            </p>
          </div>
          <Select
            value={current}
            onValueChange={(next) => write(next as NamingRule)}
            disabled={!ready}
          >
            <SelectTrigger
              id="settings-naming-style-choice"
              aria-describedby="settings-naming-style-choice-description"
              className="w-56 shrink-0"
              data-testid="settings-naming-style-choice"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {NAMING_RULES.map((rule) => (
                <SelectItem key={rule} value={rule}>
                  {labels[rule]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {current !== 'off' && (
          <div className="flex items-center justify-between gap-3 border-t px-3 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium">
                <Trans>Existing pages</Trans>
              </p>
              <p className="text-1sm text-muted-foreground">
                <Trans>
                  Rename pages whose file name does not match their title. You see every new name
                  first.
                </Trans>
              </p>
            </div>
            <Button
              variant="outline"
              className="shrink-0"
              onClick={() => setRenamingPages(true)}
              data-testid="settings-rename-pages"
            >
              <Trans>Rename pages</Trans>
            </Button>
          </div>
        )}
      </div>
      {renamingPages && <RenamePagesDialog onClose={() => setRenamingPages(false)} />}
    </section>
  );
}
