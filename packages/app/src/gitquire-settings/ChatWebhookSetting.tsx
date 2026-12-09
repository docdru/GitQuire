import type { MessageDescriptor } from '@lingui/core';
import { msg } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { GitQuireApiError } from '@/lib/gitquire/branch-api';
import {
  type ChatFormat,
  type ChatWebhook,
  type ChatWebhookMode,
  fetchChatWebhook,
  guessChatFormat,
  isChatWebhook,
  removeChatWebhook,
  saveChatWebhook,
  testChatWebhook,
} from '@/lib/gitquire/chat-webhook-api';
import { cn } from '@/lib/utils';

type Translate = (message: MessageDescriptor) => string;

const AUTOMATIC = 'automatic';
const FORMATS: readonly ChatFormat[] = ['slack', 'teams', 'discord', 'generic'];

function formatLabel(format: ChatFormat, t: Translate): string {
  if (format === 'slack') return 'Slack';
  if (format === 'teams') return 'Microsoft Teams';
  if (format === 'discord') return 'Discord';
  return t(msg`Other (plain JSON)`);
}

function formatMark(format: ChatFormat): string {
  if (format === 'slack') return 'S';
  if (format === 'teams') return 'T';
  if (format === 'discord') return 'D';
  return '#';
}

function problemText(err: unknown, t: Translate): string {
  const code = err instanceof GitQuireApiError ? err.code : '';
  const status = err instanceof GitQuireApiError ? err.status : 0;
  if (code === 'invalid-url')
    return t(msg`This is not a web address. Paste the whole webhook address.`);
  if (code === 'not-https') return t(msg`The address must start with https://.`);
  if (code === 'private-address') {
    return t(
      msg`This address points to a private or local network, which a wiki cannot use. A server admin can allow a chat server on the private network with GITQUIRE_CHAT_WEBHOOK_HOSTS.`,
    );
  }
  if (code === 'bad-format') return t(msg`Choose a format from the list.`);
  if (code === 'locked') {
    return t(msg`The server is not ready to save the address yet. Try again in a minute.`);
  }
  if (status === 403) return t(msg`Only wiki admins can change this setting.`);
  if (status === 429) return t(msg`Too many requests. Wait a minute and try again.`);
  return t(msg`That did not work. Try again.`);
}

type Loaded = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ready'; hook: ChatWebhook };

type Outcome = { ok: boolean; text: string } | null;

export function ChatWebhookSetting() {
  const { t } = useLingui();
  const [state, setState] = useState<Loaded>({ kind: 'loading' });

  useEffect(() => {
    let live = true;
    fetchChatWebhook().then(
      (value) => {
        if (live)
          setState(isChatWebhook(value) ? { kind: 'ready', hook: value } : { kind: 'failed' });
      },
      () => {
        if (live) setState({ kind: 'failed' });
      },
    );
    return () => {
      live = false;
    };
  }, []);

  async function written(value: unknown) {
    if (isChatWebhook(value)) {
      setState({ kind: 'ready', hook: value });
      return;
    }
    const fresh = await fetchChatWebhook().catch(() => null);
    setState(isChatWebhook(fresh) ? { kind: 'ready', hook: fresh } : { kind: 'failed' });
  }

  return (
    <section
      aria-labelledby="settings-chat-notifications-title"
      className="space-y-6"
      data-testid="settings-chat-notifications"
    >
      <SettingsSectionHeader
        titleId="settings-chat-notifications-title"
        title={<Trans>Chat notifications</Trans>}
      >
        <Trans>
          Post mentions in comments and action items, and review requests, from this wiki to a team
          chat channel.
        </Trans>
      </SettingsSectionHeader>
      {state.kind === 'loading' && <p className="text-muted-foreground text-sm">{t`Loading…`}</p>}
      {state.kind === 'failed' && (
        <p className="text-muted-foreground text-sm">{t`The chat setting could not be read.`}</p>
      )}
      {state.kind === 'ready' && <ChatWebhookChoices hook={state.hook} onWritten={written} />}
    </section>
  );
}

function ChatWebhookChoices({
  hook,
  onWritten,
}: {
  hook: ChatWebhook;
  onWritten: (value: unknown) => Promise<void>;
}) {
  const { t, i18n } = useLingui();
  const [choice, setChoice] = useState<ChatWebhookMode>(hook.mode);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState<'server' | 'off' | null>(null);
  const editable = hook.canEdit;

  useEffect(() => {
    setChoice(hook.mode);
    setReplacing(false);
  }, [hook]);

  const when = (iso: string, withTime: boolean) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat(
      i18n.locale || undefined,
      withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' },
    ).format(date);
  };

  async function switchTo(mode: 'server' | 'off') {
    setChoice(mode);
    setBusy(true);
    try {
      await onWritten(await saveChatWebhook({ mode }));
      setConfirmSwitch(null);
    } catch (err) {
      setChoice(hook.mode);
      toast.error(problemText(err, t));
    }
    setBusy(false);
  }

  async function choose(next: string) {
    const mode = next as ChatWebhookMode;
    setOutcome(null);
    if (mode === 'own' || mode === hook.mode) {
      setChoice(mode);
      setReplacing(false);
      return;
    }
    if (hook.mode === 'own' && hook.own !== undefined) {
      setConfirmSwitch(mode);
      return;
    }
    await switchTo(mode);
  }

  async function sendSavedTest() {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome(await testChatWebhook({}));
    } catch (err) {
      setOutcome({ ok: false, text: problemText(err, t) });
    }
    setBusy(false);
  }

  async function remove() {
    setBusy(true);
    try {
      await onWritten(await removeChatWebhook());
      setConfirmRemove(false);
      setOutcome(null);
    } catch (err) {
      toast.error(problemText(err, t));
    }
    setBusy(false);
  }

  const ownSaved = hook.mode === 'own' && hook.own !== undefined ? hook.own : null;
  const showForm = choice === 'own' && editable && (ownSaved === null || replacing);
  const last = hook.last;
  const lastNote =
    last === undefined ? null : last.failingSince !== undefined || !last.ok ? (
      <StatusLine ok={false} testId="chat-webhook-failing">
        {t`Posts are failing since ${when(last.failingSince ?? last.at, true)}: ${last.text}. GitQuire tries again, at most once an hour.`}
      </StatusLine>
    ) : (
      <StatusLine ok testId="chat-webhook-last-post">
        {t`Last post on ${when(last.at, true)}: ${last.text}`}
      </StatusLine>
    );

  return (
    <>
      <RadioGroup
        value={choice}
        onValueChange={(next) => void choose(next)}
        disabled={!editable || busy}
        aria-label={t`Where this wiki posts`}
        className="gap-3"
      >
        <ChoiceCard
          value="server"
          selected={choice === 'server'}
          disabled={!hook.server.set}
          title={t`Use the server's channel`}
          description={
            hook.server.set
              ? t`Set by the server admin. Messages name the wiki.`
              : t`This server has no chat channel. A server admin sets one with GITQUIRE_CHAT_WEBHOOK_URL.`
          }
        >
          {hook.server.set && hook.server.host !== undefined && (
            <p
              className="font-mono text-muted-foreground text-xs"
              data-testid="chat-webhook-server"
            >
              {hook.server.format === undefined
                ? hook.server.host
                : `${hook.server.host} (${formatLabel(hook.server.format, t)})`}
            </p>
          )}
          {hook.mode === 'server' && hook.server.set && lastNote}
        </ChoiceCard>
        <ChoiceCard
          value="own"
          selected={choice === 'own'}
          title={t`Use this wiki's own channel`}
          description={
            ownSaved !== null && choice === 'own'
              ? null
              : t`Slack, Microsoft Teams, Discord, Mattermost or Rocket.Chat incoming webhook.`
          }
        >
          {ownSaved !== null && choice === 'own' && !replacing && (
            <div className="space-y-3">
              <div
                className="flex items-center gap-3 rounded-md border bg-muted/50 px-3 py-2"
                data-testid="chat-webhook-saved"
              >
                <span
                  aria-hidden
                  className="grid size-7 shrink-0 place-items-center rounded-md bg-foreground font-semibold text-background text-sm"
                >
                  {formatMark(ownSaved.format)}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-mono text-sm">{ownSaved.masked}</p>
                  <p className="text-muted-foreground text-xs">
                    {t`${formatLabel(ownSaved.format, t)} · set by @${ownSaved.setBy} on ${when(ownSaved.setAt, false)}`}
                  </p>
                </div>
              </div>
              {lastNote}
              {editable && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void sendSavedTest()}
                  >
                    {t`Send a test message`}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setOutcome(null);
                      setReplacing(true);
                    }}
                  >
                    {t`Replace address…`}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => setConfirmRemove(true)}
                  >
                    {t`Remove`}
                  </Button>
                </div>
              )}
              {outcome !== null && <TestOutcome outcome={outcome} />}
            </div>
          )}
          {hook.mode === 'own' && ownSaved === null && choice === 'own' && (
            <div className="space-y-3" data-testid="chat-webhook-own-missing">
              {!editable && (
                <p className="text-muted-foreground text-sm">{t`An own channel is chosen, but no address is saved.`}</p>
              )}
              {lastNote}
            </div>
          )}
          {showForm && (
            <OwnAddressForm
              busy={busy}
              onBusy={setBusy}
              onWritten={onWritten}
              onCancel={() => {
                setReplacing(false);
                setChoice(hook.mode);
              }}
            />
          )}
        </ChoiceCard>
        <ChoiceCard
          value="off"
          selected={choice === 'off'}
          title={t`Off`}
          description={t`This wiki posts nothing to chat. The inbox and email are not affected.`}
        />
      </RadioGroup>
      <AlertDialog open={confirmRemove} onOpenChange={(open) => !busy && setConfirmRemove(open)}>
        <AlertDialogContent data-testid="chat-webhook-remove-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Remove this wiki's chat address?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {hook.server.set
                ? t`The wiki goes back to the server's channel. To use this address again, paste it again.`
                : t`The wiki posts nothing to chat until someone sets a channel. To use this address again, paste it again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t`Cancel`}</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void remove()}>
              {t`Remove`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog
        open={confirmSwitch !== null}
        onOpenChange={(open) => !busy && !open && setConfirmSwitch(null)}
      >
        <AlertDialogContent data-testid="chat-webhook-switch-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Remove this wiki's chat address?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmSwitch === 'server'
                ? t`Posts go to the server's channel, and the saved address is removed. To use it again, paste it again.`
                : t`This wiki posts nothing to chat, and the saved address is removed. To use it again, paste it again.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t`Cancel`}</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => confirmSwitch !== null && void switchTo(confirmSwitch)}
            >
              {confirmSwitch === 'server' ? t`Use the server's channel` : t`Turn off`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function ChoiceCard({
  value,
  selected,
  disabled = false,
  title,
  description,
  children,
}: {
  value: ChatWebhookMode;
  selected: boolean;
  disabled?: boolean;
  title: string;
  description: string | null;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        'rounded-lg border px-3 py-2.5',
        selected && 'border-primary ring-1 ring-primary',
        disabled && 'opacity-60',
      )}
      data-testid={`chat-webhook-choice-${value}`}
    >
      <div className="flex items-start gap-3">
        <RadioGroupItem
          id={id}
          value={value}
          disabled={disabled}
          className="mt-0.5"
          aria-describedby={description === null ? undefined : `${id}-description`}
        />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <Label htmlFor={id} className="font-medium">
              {title}
            </Label>
            {description !== null && (
              <p id={`${id}-description`} className="text-muted-foreground text-sm">
                {description}
              </p>
            )}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

function StatusLine({
  ok,
  testId,
  children,
}: {
  ok: boolean;
  testId: string;
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        'rounded-md px-3 py-1.5 text-sm',
        ok ? 'bg-success/10 text-success' : 'bg-destructive/10 text-destructive',
      )}
      data-testid={testId}
    >
      {children}
    </p>
  );
}

function TestOutcome({ outcome }: { outcome: { ok: boolean; text: string } }) {
  const { t } = useLingui();
  return (
    <p
      role="status"
      className={cn('text-sm', outcome.ok ? 'text-success' : 'text-destructive')}
      data-testid="chat-webhook-test-result"
    >
      {outcome.ok
        ? t`Test message sent. Check the channel.`
        : t`The test message was not posted: ${outcome.text}`}
    </p>
  );
}

function OwnAddressForm({
  busy,
  onBusy,
  onWritten,
  onCancel,
}: {
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onWritten: (value: unknown) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const addressId = useId();
  const formatId = useId();
  const [address, setAddress] = useState('');
  const [format, setFormat] = useState<string>(AUTOMATIC);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const guessed = guessChatFormat(address);
  const chosen = format === AUTOMATIC ? undefined : (format as ChatFormat);
  const trimmed = address.trim();
  const automaticLabel =
    guessed === null ? t`Automatic` : t`Automatic · ${formatLabel(guessed, t)}`;

  async function save() {
    onBusy(true);
    setProblem(null);
    setOutcome(null);
    try {
      await onWritten(
        await saveChatWebhook({
          mode: 'own',
          url: trimmed,
          ...(chosen === undefined ? {} : { format: chosen }),
        }),
      );
    } catch (err) {
      setProblem(problemText(err, t));
    }
    onBusy(false);
  }

  async function test() {
    onBusy(true);
    setProblem(null);
    setOutcome(null);
    try {
      setOutcome(
        await testChatWebhook({
          url: trimmed,
          ...(chosen === undefined ? {} : { format: chosen }),
        }),
      );
    } catch (err) {
      setProblem(problemText(err, t));
    }
    onBusy(false);
  }

  return (
    <form
      className="space-y-3"
      data-testid="chat-webhook-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed !== '') void save();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={addressId}>{t`Webhook address`}</Label>
        <Input
          id={addressId}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
          placeholder="https://"
          value={address}
          disabled={busy}
          aria-invalid={problem !== null}
          aria-describedby={problem === null ? `${addressId}-hint` : `${addressId}-problem`}
          onChange={(event) => {
            setAddress(event.target.value);
            setProblem(null);
            setOutcome(null);
          }}
        />
        {problem !== null && (
          <p
            id={`${addressId}-problem`}
            role="alert"
            className="text-destructive text-sm"
            data-testid="chat-webhook-problem"
          >
            {problem}
          </p>
        )}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={formatId}>{t`Format`}</Label>
        <Select value={format} onValueChange={setFormat} disabled={busy}>
          <SelectTrigger id={formatId} className="w-64" data-testid="chat-webhook-format">
            <SelectValue>
              {chosen === undefined ? automaticLabel : formatLabel(chosen, t)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTOMATIC}>{automaticLabel}</SelectItem>
            {FORMATS.map((option) => (
              <SelectItem key={option} value={option}>
                {formatLabel(option, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p id={`${addressId}-hint`} className="text-muted-foreground text-xs">
        {t`Only public https:// addresses. The address is kept on the server, never in Git, and is not shown again after saving.`}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={busy || trimmed === ''}>
          {t`Save`}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || trimmed === ''}
          onClick={() => void test()}
        >
          {t`Send a test message`}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onCancel}>
          {t`Cancel`}
        </Button>
      </div>
      {outcome !== null && <TestOutcome outcome={outcome} />}
    </form>
  );
}
