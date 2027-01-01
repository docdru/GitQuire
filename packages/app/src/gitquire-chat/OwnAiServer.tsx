import { Trans, useLingui } from '@lingui/react/macro';
import { Server } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ChatApiError,
  type OwnAiServerCheck,
  type OwnAiServer as OwnAiServerInfo,
  removeOwnAiServer,
  saveOwnAiServer,
} from '@/lib/gitquire/chat-api';
import { notifyChatKeysChanged } from './chat-keys-events';

const EMPTY = { url: '', models: '', name: '', maxTokens: '', key: '' };

function fieldsOf(server: OwnAiServerInfo | null) {
  if (server === null) return EMPTY;
  return {
    url: server.url,
    models: server.models,
    name: server.name,
    maxTokens: server.maxTokens === null ? '' : String(server.maxTokens),
    key: '',
  };
}

function Field({
  label,
  help,
  children,
}: {
  label: string;
  help?: ReactNode;
  children: (ids: { id: string; 'aria-describedby': string | undefined }) => ReactNode;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      {children({ id, 'aria-describedby': help === undefined ? undefined : helpId })}
      {help === undefined ? null : (
        <p id={helpId} className="text-muted-foreground text-xs">
          {help}
        </p>
      )}
    </div>
  );
}

export function OwnAiServer({
  server,
  onChange,
}: {
  server: OwnAiServerInfo | null;
  onChange: (server: OwnAiServerInfo | null) => void;
}) {
  const { t } = useLingui();
  const [fields, setFields] = useState(() => fieldsOf(server));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<OwnAiServerCheck | null>(null);
  const hint = server?.key.hint ?? null;
  const unreadable = server?.key.unreadable === true;

  const input = (name: keyof typeof EMPTY) => ({
    value: fields[name],
    onChange: (event: { target: { value: string } }) =>
      setFields((current) => ({ ...current, [name]: event.target.value })),
    disabled: busy,
    autoComplete: 'off',
    spellCheck: false,
  });

  async function save() {
    setBusy(true);
    setError(null);
    setCheck(null);
    const outcome = await saveOwnAiServer(fields).then(
      (saved) => ({ saved, failure: null }),
      (err: unknown) => ({ saved: null, failure: err }),
    );
    setBusy(false);
    if (outcome.saved === null) {
      setError(
        outcome.failure instanceof ChatApiError
          ? outcome.failure.message
          : t`The AI server could not be saved.`,
      );
      return;
    }
    const { ownServer } = outcome.saved;
    setFields(fieldsOf(ownServer));
    setCheck(outcome.saved.check);
    onChange(ownServer);
    notifyChatKeysChanged();
    toast.success(t`${ownServer.name} saved.`);
  }

  async function remove() {
    setBusy(true);
    setError(null);
    setCheck(null);
    const removed = await removeOwnAiServer().then(
      () => true,
      () => false,
    );
    setBusy(false);
    if (!removed) {
      toast.error(t`The AI server could not be removed. Try again.`);
      return;
    }
    setFields(EMPTY);
    onChange(null);
    notifyChatKeysChanged();
    toast.success(t`AI server removed.`);
  }

  return (
    <div className="space-y-3 rounded-lg border p-4" data-testid="ai-chat-own-server">
      <div className="flex flex-wrap items-center gap-2">
        <Server aria-hidden="true" className="size-4 text-muted-foreground" />
        <span className="font-medium text-sm">{t`Your own AI server`}</span>
        {unreadable ? (
          <Badge variant="destructive">{t`Enter the key again`}</Badge>
        ) : server === null ? (
          <Badge variant="outline">{t`Not set up`}</Badge>
        ) : (
          <Badge variant="secondary">{t`Ready to use`}</Badge>
        )}
      </div>
      <p className="text-muted-foreground text-sm">
        <Trans>
          Use any service that speaks the OpenAI chat format, such as Infomaniak, vLLM or Ollama.
          Only you see and use it, in every wiki you open with this account. The wiki server calls
          the address, not your browser, so a model that runs only on your own computer cannot be
          reached.
        </Trans>
      </p>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field
          label={t`Address`}
          help={<Trans>The part before /chat/completions. It must start with https://.</Trans>}
        >
          {(ids) => (
            <Input {...ids} {...input('url')} required placeholder="https://ai.example.org/v1" />
          )}
        </Field>
        <Field
          label={t`Models`}
          help={
            <Trans>
              Separate several with commas. The first one is the default. Add a label with =, as in
              org/model-4b=Small.
            </Trans>
          }
        >
          {(ids) => <Input {...ids} {...input('models')} required placeholder="org/model-4b" />}
        </Field>
        <Field
          label={hint === null ? t`API key (if the server needs one)` : t`Replace the API key`}
          help={
            hint === null ? undefined : unreadable ? (
              <Trans>The saved key can no longer be read. Paste it again.</Trans>
            ) : (
              <Trans>
                Saved: {hint}. Leave this empty to keep it. A new address needs the key again.
              </Trans>
            )
          }
        >
          {(ids) => <Input {...ids} {...input('key')} type="password" />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t`Name (optional)`}>
            {(ids) => <Input {...ids} {...input('name')} maxLength={60} />}
          </Field>
          <Field
            label={t`Longest answer in tokens (optional)`}
            help={<Trans>16000 if empty. Lower it if the server refuses that many.</Trans>}
          >
            {(ids) => <Input {...ids} {...input('maxTokens')} inputMode="numeric" />}
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            size="sm"
            disabled={busy || fields.url.trim() === '' || fields.models.trim() === ''}
          >
            {busy ? t`Checking…` : t`Check and save`}
          </Button>
          {server === null ? null : (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={remove}>
              {t`Remove`}
            </Button>
          )}
        </div>
      </form>
      {error === null ? null : (
        <p role="alert" className="break-words text-destructive text-sm">
          {error}
        </p>
      )}
      {check === null ? null : (
        <p role="status" className="text-muted-foreground text-sm">
          {check === 'ok' ? (
            <Trans>The first model answered and can use the wiki tools.</Trans>
          ) : check === 'no-tool-calls' ? (
            <Trans>
              Saved, but the first model did not use a tool in the check. It may not be able to read
              or change pages. Try a question about a page, or choose another model.
            </Trans>
          ) : (
            <Trans>
              Saved, but the check could not finish, for example because the server is busy or the
              account has no credit. Try a question about a page.
            </Trans>
          )}
        </p>
      )}
    </div>
  );
}
