import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  type AgentConnection,
  type AgentConnections,
  type AgentWiki,
  fetchConnections,
  revokeConnection,
  saveConnectionWikis,
} from '@/lib/gitquire/agent-connections';

function missingCount(wikis: readonly AgentWiki[], chosen: readonly string[]): number {
  return chosen.filter((key) => !wikis.some((wiki) => wiki.key === key)).length;
}

function WikisSummary({
  wikis,
  chosen,
}: {
  wikis: readonly AgentWiki[];
  chosen: readonly string[] | null;
}) {
  if (chosen === null) return <Trans>All wikis, including future ones</Trans>;
  const names = wikis.filter((wiki) => chosen.includes(wiki.key)).map((wiki) => wiki.name);
  const missing = missingCount(wikis, chosen);
  return (
    <>
      {names.join(', ')}
      {names.length > 0 && missing > 0 ? ', ' : null}
      {missing > 0 ? (
        <Plural value={missing} one="# not available now" other="# not available now" />
      ) : null}
    </>
  );
}

function WikiChoiceForm({
  connection,
  wikis,
  busy,
  onSave,
  onCancel,
}: {
  connection: AgentConnection;
  wikis: readonly AgentWiki[];
  busy: boolean;
  onSave: (choice: { wikis: string[]; shown: string[] } | 'all') => void;
  onCancel: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const [mode, setMode] = useState(connection.wikis === null ? 'all' : 'only');
  const [ticked, setTicked] = useState<readonly string[]>(connection.wikis ?? []);
  const [shown] = useState(wikis);
  const missing = missingCount(shown, connection.wikis ?? []);
  const visible = shown.map((wiki) => wiki.key).filter((key) => ticked.includes(key));
  const nothing = mode === 'only' && visible.length === 0 && missing === 0;
  return (
    <div className="space-y-3 rounded-md bg-muted/50 p-3" data-testid="agent-connection-wikis">
      <RadioGroup
        value={mode}
        onValueChange={setMode}
        aria-label={t`Which wikis can it use?`}
        className="gap-3"
      >
        <div className="flex items-center gap-2">
          <RadioGroupItem value="all" id={`${id}-all`} />
          <Label htmlFor={`${id}-all`}>
            <Trans>All wikis I can open, including future ones</Trans>
          </Label>
        </div>
        <div className="flex items-center gap-2">
          <RadioGroupItem value="only" id={`${id}-only`} />
          <Label htmlFor={`${id}-only`}>
            <Trans>Only these</Trans>
          </Label>
        </div>
      </RadioGroup>
      {mode === 'only' ? (
        <div className="space-y-3 ps-6">
          {shown.map((wiki) => (
            <div key={wiki.key} className="flex items-center gap-2">
              <Checkbox
                id={`${id}-${wiki.key}`}
                checked={ticked.includes(wiki.key)}
                onCheckedChange={(checked) =>
                  setTicked((before) =>
                    checked === true
                      ? [...before, wiki.key]
                      : before.filter((key) => key !== wiki.key),
                  )
                }
              />
              <Label htmlFor={`${id}-${wiki.key}`} className="min-w-0 break-all">
                {wiki.name}
              </Label>
            </div>
          ))}
          {missing > 0 ? (
            <p className="text-muted-foreground">
              <Plural
                value={missing}
                one="# more wiki is chosen but not available now. It stays chosen."
                other="# more wikis are chosen but not available now. They stay chosen."
              />
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || nothing}
          onClick={() =>
            onSave(mode === 'all' ? 'all' : { wikis: visible, shown: shown.map((w) => w.key) })
          }
        >
          <Trans>Save</Trans>
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </div>
  );
}

function ConnectionRow({
  connection,
  wikis,
  api,
  onChanged,
  reload,
}: {
  connection: AgentConnection;
  wikis: readonly AgentWiki[];
  api: string;
  onChanged: (next: AgentConnections) => void;
  reload: () => void;
}) {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState<'wikis' | 'revoke' | null>(null);
  const [busy, setBusy] = useState(false);
  const label = connection.label;
  const lastUsed =
    connection.lastUsedAt === null
      ? null
      : new Date(connection.lastUsedAt).toLocaleDateString(i18n.locale);

  async function run(work: () => Promise<AgentConnections>, failed: string) {
    setBusy(true);
    try {
      const next = await work();
      setOpen(null);
      onChanged(next);
    } catch {
      toast.error(failed);
      reload();
    }
    setBusy(false);
  }

  return (
    <li className="space-y-3 px-3 py-3" data-testid="agent-connection">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <p className="font-medium break-words">
            {label}
            {connection.address === null ? null : (
              <span className="font-normal text-muted-foreground"> · {connection.address}</span>
            )}
          </p>
          <p className="break-words">
            <WikisSummary wikis={wikis} chosen={connection.wikis} />
          </p>
          <p className="text-muted-foreground">
            {connection.kind === 'personal' ? <Trans>Token</Trans> : <Trans>Connected app</Trans>}
            {' · '}
            {lastUsed === null ? <Trans>never used</Trans> : <Trans>last used {lastUsed}</Trans>}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open === 'wikis'}
            aria-label={t`Change the wikis of ${label}`}
            onClick={() => setOpen(open === 'wikis' ? null : 'wikis')}
          >
            <Trans>Change wikis</Trans>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open === 'revoke'}
            aria-label={t`Revoke ${label}`}
            onClick={() => setOpen(open === 'revoke' ? null : 'revoke')}
          >
            <Trans>Revoke</Trans>
          </Button>
        </div>
      </div>
      {open === 'wikis' ? (
        <WikiChoiceForm
          connection={connection}
          wikis={wikis}
          busy={busy}
          onCancel={() => setOpen(null)}
          onSave={(choice) =>
            void run(
              () => saveConnectionWikis(api, connection.id, choice),
              t`Couldn't change the wikis. Try again.`,
            )
          }
        />
      ) : null}
      {open === 'revoke' ? (
        <div className="space-y-3 rounded-md bg-muted/50 p-3">
          <p>
            <Trans>It can no longer reach your wikis. To use it again, connect it again.</Trans>
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(
                  () => revokeConnection(api, connection.id),
                  t`Couldn't revoke the connection. Try again.`,
                )
              }
            >
              <Trans>Revoke access</Trans>
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(null)}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function AgentConnectionsSetting({ api }: { api: string }) {
  const titleId = useId();
  const [state, setState] = useState<AgentConnections | 'failed' | null>(null);
  const [asked, setAsked] = useState(0);
  const reload = () => setAsked((count) => count + 1);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count asks again
  useEffect(() => {
    let stale = false;
    fetchConnections(api).then(
      (next) => {
        if (!stale) setState(next);
      },
      () => {
        if (!stale) setState((before) => (before === null ? 'failed' : before));
      },
    );
    return () => {
      stale = true;
    };
  }, [api, asked]);

  useEffect(() => {
    const again = () => setAsked((count) => count + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);

  return (
    <section
      aria-labelledby={titleId}
      className="space-y-3 border-t pt-4 text-sm"
      data-testid="agent-connections"
    >
      <div className="space-y-1">
        <h3 id={titleId} className="font-medium">
          <Trans>Your connections</Trans>
        </h3>
        <p className="text-muted-foreground">
          <Trans>
            Each connection uses only the wikis you allow. You choose them when you approve it, and
            a change here applies right away.
          </Trans>
        </p>
      </div>
      {state === 'failed' ? (
        <div className="flex items-center gap-3">
          <p>
            <Trans>Your connections could not be loaded.</Trans>
          </p>
          <Button type="button" variant="outline" size="sm" onClick={reload}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      ) : null}
      {state !== null && state !== 'failed' && state.connections.length === 0 ? (
        <p className="text-muted-foreground">
          <Trans>Nothing is connected yet.</Trans>
        </p>
      ) : null}
      {state !== null && state !== 'failed' && state.connections.length > 0 ? (
        <ul className="divide-y rounded-md border">
          {state.connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              wikis={state.wikis}
              api={api}
              onChanged={setState}
              reload={reload}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
