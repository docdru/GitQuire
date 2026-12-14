import { formatRelativeAge } from '@gitquire/core/utils/relative-time';
import { useLingui } from '@lingui/react/macro';
import { Check, ExternalLink, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { MentionTextarea } from '@/gitquire-people/MentionTextarea';
import { GitQuireApiError } from '@/lib/gitquire/branch-api';
import type {
  NewReviewAnchor,
  ReviewComment,
  ReviewThread,
  SuggestionDecision,
} from '@/lib/gitquire/reviews-api';
import { cn } from '@/lib/utils';
import { ReviewAvatar } from './ReviewAvatar';
import { commentOrigin, ownsComment, syncWaiting, webLink } from './review-model';

export interface ThreadActions {
  me: string;
  canAct: boolean;
  host: string;
  reply: (threadId: string, body: string) => Promise<void>;
  resolve: (threadId: string, resolved: boolean) => Promise<void>;
  edit: (threadId: string, commentId: string, body: string) => Promise<void>;
  remove: (threadId: string, commentId: string) => Promise<void>;
  decide: (threadId: string, decision: SuggestionDecision) => Promise<void>;
}

export function isOutdatedSuggestion(failure: unknown): boolean {
  return failure instanceof GitQuireApiError && failure.code === 'suggestion-outdated';
}

const QUOTE_CLASS =
  'line-clamp-2 border-s-2 border-border ps-2 text-start font-serif text-muted-foreground text-sm';

const TAG_CLASS =
  'inline-flex items-center gap-0.5 rounded-full border px-1.5 text-[0.65rem] leading-4 text-muted-foreground';

function HostTag({ host, url }: { host: string; url: string }) {
  const { t } = useLingui();
  const href = webLink(url);
  if (href === null) {
    return (
      <span className={TAG_CLASS} data-testid="review-host-tag">
        {t`on ${host}`}
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(TAG_CLASS, 'hover:text-foreground')}
      data-testid="review-host-tag"
    >
      {t`on ${host}`}
      <ExternalLink aria-hidden="true" className="size-2.5" />
    </a>
  );
}

function MirrorLink({ host, url }: { host: string; url: string }) {
  const { t } = useLingui();
  const href = webLink(url);
  if (href === null) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-muted-foreground/80 underline-offset-2 hover:text-foreground hover:underline"
      data-testid="review-mirror-link"
    >
      {t`also on ${host}`}
    </a>
  );
}

function CommentRow({
  thread,
  comment,
  actions,
  suggested,
}: {
  thread: ReviewThread;
  comment: ReviewComment;
  actions: ThreadActions;
  suggested: boolean;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = actions.canAct && ownsComment(comment, actions.me);
  const fromHost = commentOrigin(comment) === 'host';
  const who = comment.name ?? comment.login;

  async function save() {
    if (draft === null || draft.trim() === '' || busy) return;
    setBusy(true);
    await actions.edit(thread.id, comment.id, draft.trim()).then(
      () => setDraft(null),
      () => undefined,
    );
    setBusy(false);
  }

  return (
    <div className="group flex gap-2" data-review-comment={comment.id}>
      <ReviewAvatar login={comment.login} name={comment.name} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs">
          <span className="font-medium text-foreground">{who}</span>
          {comment.agent === true ? (
            <span className={TAG_CLASS} data-testid="review-agent-label">
              {t`assistant`}
            </span>
          ) : null}
          {fromHost ? <HostTag host={actions.host} url={comment.host?.url ?? ''} /> : null}
          <span>
            {suggested ? `${t`suggested a change`} · ` : ''}
            {formatRelativeAge(comment.at)}
          </span>
          {comment.editedAt === undefined ? null : <span>{t`edited`}</span>}
          {!fromHost && comment.host !== undefined ? (
            <MirrorLink host={actions.host} url={comment.host.url} />
          ) : null}
          {mine && draft === null ? (
            <span className="ms-auto flex gap-0.5 opacity-0 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t`Edit this comment`}
                onClick={() => setDraft(comment.body)}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t`Delete comment`}
                onClick={() => void actions.remove(thread.id, comment.id).catch(() => undefined)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </span>
          ) : null}
        </div>
        {draft === null ? (
          <p className="whitespace-pre-wrap break-words text-sm">{comment.body}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <MentionTextarea
              rows={2}
              value={draft}
              autoFocus
              aria-label={t`Edit comment`}
              onValueChange={setDraft}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void save();
              }}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(null)}>
                {t`Cancel`}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy || draft.trim() === ''}
                onClick={() => void save()}
              >
                {t`Save`}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function SuggestionBlock({
  thread,
  actions,
  placed,
}: {
  thread: ReviewThread;
  actions: ThreadActions;
  placed: boolean;
}) {
  const { t } = useLingui();
  const [busy, setBusy] = useState<SuggestionDecision | null>(null);
  const [refused, setRefused] = useState(false);
  const suggestion = thread.suggestion;
  if (suggestion === undefined) return null;
  const outdated = refused || thread.outdated === true || !placed;
  const decider = suggestion.decidedBy;

  async function decide(decision: SuggestionDecision) {
    if (busy !== null) return;
    setBusy(decision);
    await actions.decide(thread.id, decision).catch((failure: unknown) => {
      if (isOutdatedSuggestion(failure)) setRefused(true);
    });
    setBusy(null);
  }

  return (
    <div className="flex flex-col gap-2">
      <div
        className="overflow-hidden rounded-md border font-serif text-sm"
        data-testid="review-suggestion"
      >
        <del className="block whitespace-pre-wrap bg-destructive/15 px-2 py-1 text-foreground decoration-destructive">
          {thread.anchor.quote}
        </del>
        <ins className="block whitespace-pre-wrap bg-success/20 px-2 py-1 text-foreground no-underline">
          {suggestion.replace}
        </ins>
      </div>
      {suggestion.status !== 'open' ? (
        <p className="text-muted-foreground text-xs" data-testid="review-suggestion-status">
          {suggestion.status === 'accepted'
            ? decider === undefined
              ? t`Suggestion accepted`
              : t`Accepted by ${decider}`
            : decider === undefined
              ? t`Suggestion rejected`
              : t`Rejected by ${decider}`}
        </p>
      ) : actions.canAct ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || outdated}
            title={
              outdated
                ? t`The passage changed, so this suggestion can no longer be applied.`
                : undefined
            }
            onClick={() => void decide('accept')}
          >
            {t`Accept`}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void decide('reject')}
          >
            {t`Reject`}
          </Button>
          {outdated ? (
            <span
              className="ms-auto rounded-full bg-muted px-1.5 text-[0.65rem] text-muted-foreground"
              data-testid="review-suggestion-outdated"
            >
              {t`Outdated: the passage changed`}
            </span>
          ) : (
            <span className="ms-auto text-muted-foreground text-xs">
              {t`Changes the draft right away`}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ThreadQuote({ quote, children }: { quote: string; children?: ReactNode }) {
  const { t } = useLingui();
  return (
    <div className="flex flex-col gap-1">
      <p className={QUOTE_CLASS}>{t`“${quote}”`}</p>
      {children}
    </div>
  );
}

export function ReviewThreadCard({
  thread,
  actions,
  active,
  placed,
  onSelect,
}: {
  thread: ReviewThread;
  actions: ThreadActions;
  active: boolean;
  placed: boolean;
  onSelect: () => void;
}) {
  const { t } = useLingui();
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const resolved = thread.resolved !== undefined;
  const resolver = thread.resolved?.by ?? '';
  const host = actions.host;
  const waiting = syncWaiting(thread);

  async function send() {
    const body = reply.trim();
    if (body === '' || busy) return;
    setBusy(true);
    await actions.reply(thread.id, body).then(
      () => setReply(''),
      () => undefined,
    );
    setBusy(false);
  }

  async function toggleResolved() {
    setBusy(true);
    await actions.resolve(thread.id, !resolved).catch(() => undefined);
    setBusy(false);
  }

  return (
    <section
      aria-label={t`Review thread`}
      data-review-thread={thread.id}
      className={cn(
        'flex flex-col gap-3 rounded-lg border bg-background p-3 text-sm shadow-xs',
        active && 'border-primary ring-1 ring-primary/30',
        resolved && 'opacity-80',
      )}
      onPointerDown={onSelect}
      onFocus={onSelect}
    >
      <ThreadQuote quote={thread.anchor.quote}>
        {thread.outdated || !placed ? (
          <span className="w-fit rounded-full bg-muted px-1.5 text-[0.65rem] text-muted-foreground">
            {t`Outdated: this passage is no longer in the draft`}
          </span>
        ) : null}
      </ThreadQuote>
      {thread.suggestion === undefined ? null : (
        <SuggestionBlock thread={thread} actions={actions} placed={placed} />
      )}
      <div className="flex flex-col gap-3">
        {thread.comments.map((comment, index) => (
          <CommentRow
            key={comment.id}
            thread={thread}
            comment={comment}
            actions={actions}
            suggested={index === 0 && thread.suggestion !== undefined}
          />
        ))}
      </div>
      {resolved ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          <Check aria-hidden="true" className="size-3.5" />
          <span className="flex-1">{t`Resolved by ${resolver}`}</span>
          {actions.canAct ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void toggleResolved()}
            >
              <RotateCcw aria-hidden="true" />
              {t`Reopen`}
            </Button>
          ) : null}
        </div>
      ) : actions.canAct ? (
        <div className="flex flex-col gap-2">
          <MentionTextarea
            rows={1}
            value={reply}
            placeholder={thread.host === undefined ? t`Reply` : t`Reply, also posted on ${host}`}
            aria-label={t`Reply`}
            onValueChange={setReply}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send();
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void toggleResolved()}
            >
              {t`Resolve`}
            </Button>
            {reply.trim() === '' ? null : (
              <Button type="button" size="sm" disabled={busy} onClick={() => void send()}>
                {t`Reply`}
              </Button>
            )}
            <SyncNote waiting={waiting} mirrored={thread.host !== undefined} host={host} />
          </div>
        </div>
      ) : (
        <SyncNote waiting={waiting} mirrored={thread.host !== undefined} host={host} />
      )}
    </section>
  );
}

function SyncNote({
  waiting,
  mirrored,
  host,
}: {
  waiting: boolean;
  mirrored: boolean;
  host: string;
}) {
  const { t } = useLingui();
  if (waiting) {
    return (
      <span className="ms-auto text-warning text-xs" data-testid="review-sync-waiting">
        {t`Not yet on ${host}`}
      </span>
    );
  }
  if (!mirrored) return null;
  return (
    <span className="ms-auto text-muted-foreground text-xs">{t`Also on the pull request`}</span>
  );
}

export function ReviewComposer({
  anchor,
  body,
  suggestion,
  busy,
  onBodyChange,
  onSuggestionChange,
  onCancel,
  onSubmit,
}: {
  anchor: NewReviewAnchor;
  body: string;
  suggestion?: string;
  busy: boolean;
  onBodyChange: (body: string) => void;
  onSuggestionChange?: (replace: string) => void;
  onCancel: () => void;
  onSubmit: (body: string) => void;
}) {
  const { t } = useLingui();
  const suggesting = suggestion !== undefined;
  const ready = suggesting
    ? suggestion.trim() !== '' && suggestion !== anchor.quote
    : body.trim() !== '';
  const send = () => {
    if (ready && !busy) onSubmit(body.trim());
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send();
    if (event.key === 'Escape') onCancel();
  };
  return (
    <section
      aria-label={suggesting ? t`New suggested change` : t`New review comment`}
      data-testid="review-composer"
      className="flex flex-col gap-3 rounded-lg border border-primary bg-background p-3 text-sm shadow-sm"
    >
      <ThreadQuote quote={anchor.quote} />
      {suggesting ? (
        <Textarea
          rows={3}
          value={suggestion}
          autoFocus
          className="font-serif"
          aria-label={t`Suggested wording`}
          onChange={(event) => onSuggestionChange?.(event.target.value)}
          onKeyDown={keys}
        />
      ) : null}
      <MentionTextarea
        rows={suggesting ? 2 : 3}
        value={body}
        autoFocus={!suggesting}
        placeholder={
          suggesting ? t`Add a note (optional).` : t`Write a comment. Type @ to mention someone.`
        }
        aria-label={suggesting ? t`Note` : t`Comment`}
        onValueChange={onBodyChange}
        onKeyDown={keys}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t`Cancel`}
        </Button>
        <Button type="button" size="sm" disabled={busy || !ready} onClick={send}>
          {suggesting ? t`Suggest` : t`Comment`}
        </Button>
      </div>
    </section>
  );
}
