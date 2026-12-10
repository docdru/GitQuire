import { useLingui } from '@lingui/react/macro';
import type { ProposalSummary } from '@/lib/gitquire/proposals-api';
import { useHostLabel } from '@/lib/gitquire/repository';

export function ProposalNotice({ proposal }: { proposal: ProposalSummary }) {
  const { t } = useLingui();
  const host = useHostLabel();
  return (
    <p
      role="status"
      data-testid="proposal-notice"
      className="border-b bg-muted/40 px-4 py-2 text-muted-foreground text-sm"
    >
      {proposal.fork
        ? t`Proposed on ${host} from another repository. You can comment and give a verdict here; the changes stay review only.`
        : t`Proposed on ${host}. You can comment and give a verdict here; open it as a draft to change or publish it.`}
    </p>
  );
}
