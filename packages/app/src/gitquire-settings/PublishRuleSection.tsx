import { humanFormat } from '@gitquire/core/config/errors';
import { Trans, useLingui } from '@lingui/react/macro';
import { toast } from 'sonner';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useConfigContext } from '@/lib/config-provider';

const CHOICES = [0, 1, 2, 3, 4, 5];

export function approvalChoices(current: number): number[] {
  return CHOICES.includes(current) ? CHOICES : [...CHOICES, current].sort((a, b) => a - b);
}

export function PublishRuleSection() {
  const { t } = useLingui();
  const { projectConfig, projectSynced, projectBinding } = useConfigContext();
  const ready = projectSynced && projectBinding !== null;
  const current = projectConfig?.drafts?.requiredApprovals ?? 0;

  function write(next: number): void {
    if (projectBinding === null) {
      toast.error(t`Publishing settings not yet loaded. Try again in a moment.`);
      return;
    }
    const result = projectBinding.patch({ drafts: { requiredApprovals: next } });
    if (!result.ok) {
      toast.error(t`Failed to save the publishing settings: ${humanFormat(result.error)}`);
    }
  }

  return (
    <section
      aria-labelledby="settings-publish-rule-title"
      className="space-y-4"
      data-testid="settings-publish-rule"
      data-field="drafts.requiredApprovals"
    >
      <SettingsSectionHeader
        titleId="settings-publish-rule-title"
        title={<Trans>Publishing</Trans>}
        scope="project"
        level="block"
      >
        <Trans>What a draft needs before it goes live.</Trans>
      </SettingsSectionHeader>
      <div className="rounded-md border">
        <div className="flex items-center justify-between gap-3 px-3 py-3">
          <div className="min-w-0">
            <Label htmlFor="settings-publish-rule-approvals" className="text-sm font-medium">
              <Trans>Approvals needed before publishing</Trans>
            </Label>
            <p
              id="settings-publish-rule-approvals-description"
              className="text-1sm text-muted-foreground"
            >
              <Trans>
                Only approvals of the draft's current version count. With fewer, publishing is
                refused unless the person publishing chooses Publish anyway; assistants never can.
                With none needed, the publish dialog only warns.
              </Trans>
            </p>
          </div>
          <Select
            value={String(current)}
            onValueChange={(next) => write(Number(next))}
            disabled={!ready}
          >
            <SelectTrigger
              id="settings-publish-rule-approvals"
              aria-describedby="settings-publish-rule-approvals-description"
              className="w-36 shrink-0"
              data-testid="settings-publish-rule-approvals"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {approvalChoices(current).map((choice) => (
                <SelectItem key={choice} value={String(choice)}>
                  {choice === 0 ? t`None` : String(choice)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </section>
  );
}
