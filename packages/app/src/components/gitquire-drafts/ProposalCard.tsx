import { useLingui } from '@lingui/react/macro';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { refreshDrafts } from '@/lib/gitquire/drafts-store';
import { adoptProposal, type ProposalSummary } from '@/lib/gitquire/proposals-api';
import { refreshProposals } from '@/lib/gitquire/proposals-store';
import { useHostLabel } from '@/lib/gitquire/repository';
import { cn } from '@/lib/utils';
import { openReview } from '../gitquire-review/review-view-store';
import { failureCopy, switchView } from './draft-actions';
import { closeDraftDialog } from './draft-dialogs-store';

export function ProposalCard({ proposal }: { proposal: ProposalSummary }) {
  const { t } = useLingui();
  const host = useHostLabel();
  const [adopting, setAdopting] = useState(false);
  const pages = proposal.pages.length === 1 ? t`1 page` : t`${proposal.pages.length} pages`;
  const where = proposal.fork ? t`from a fork` : t`branch ${proposal.branch}`;

  async function adopt() {
    setAdopting(true);
    const draft = await adoptProposal(proposal.slug).catch((failure: unknown) => {
      toast.error(t`Couldn't open it as a draft.`, { description: failureCopy(failure) });
      return null;
    });
    setAdopting(false);
    if (draft === null) return;
    await Promise.all([refreshDrafts(), refreshProposals()]);
    closeDraftDialog();
    await switchView(draft.slug);
  }

  return (
    <article
      data-testid="proposal-card"
      className={cn(
        'flex flex-col gap-1.5 rounded-md border bg-background p-2.5 text-sm shadow-xs',
        proposal.waiting && 'border-primary',
      )}
    >
      <div className="font-medium leading-snug">
        {proposal.title}{' '}
        <span className="font-mono font-normal text-muted-foreground text-xs">
          #{proposal.number}
        </span>
      </div>
      <div className="text-xs text-muted-foreground">
        {proposal.author.login} · {where} · {pages}
      </div>
      {proposal.waiting ? (
        <div className="font-medium text-primary text-xs">{t`your review is requested`}</div>
      ) : null}
      {proposal.fork ? (
        <div className="w-fit rounded-full border px-2 py-0.5 text-muted-foreground text-xs">
          {t`review only: changes come from another repository`}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-1 pt-1">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            closeDraftDialog();
            openReview(proposal.slug);
          }}
        >
          {t`Review`}
        </Button>
        {proposal.fork ? null : (
          <Button size="sm" variant="ghost" disabled={adopting} onClick={() => void adopt()}>
            {t`Open as draft`}
          </Button>
        )}
        <Button size="sm" variant="ghost" asChild>
          <a href={proposal.url} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" />
            {t`On ${host}`}
          </a>
        </Button>
      </div>
    </article>
  );
}
