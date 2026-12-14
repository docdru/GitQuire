import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GateLogger } from './access-gate.ts';
import {
  draftLink,
  pageLink,
  reviewAction,
  reviewAuthorName,
  reviewLink,
} from './mention-mailer.ts';
import type { Mention, MentionIndex } from './mentions.ts';
import { wikiNameFromEnv } from './wiki-name.ts';

type Env = Readonly<Record<string, string | undefined>>;

export type ChatFormat = 'slack' | 'teams' | 'discord' | 'generic';

const FORMATS: readonly ChatFormat[] = ['slack', 'teams', 'discord', 'generic'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const MAX_POSTS_PER_ROUND = 10;
const MAX_POSTS_PER_HOUR = 60;
const POST_TIMEOUT_MS = 10_000;
const MAX_TEXT_CHARS = 300;
const HOUR_MS = 60 * 60 * 1000;
const MAX_BACKOFF_MS = HOUR_MS;

export interface ChatConfig {
  url: string;
  format: ChatFormat;
  externalUrl: string | undefined;
  wiki?: string;
}

export type ChatConfigResult =
  | { kind: 'off' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'on'; config: ChatConfig };

export function isChatFormat(value: unknown): value is ChatFormat {
  return typeof value === 'string' && FORMATS.includes(value as ChatFormat);
}

export function guessChatFormat(url: URL): ChatFormat {
  const host = url.hostname.toLowerCase();
  if (host === 'hooks.slack.com') return 'slack';
  const discord = ['discord.com', 'discordapp.com'];
  if (discord.some((name) => host === name || host.endsWith(`.${name}`))) return 'discord';
  if (
    host.endsWith('.webhook.office.com') ||
    host.endsWith('.logic.azure.com') ||
    host.endsWith('.powerplatform.com')
  ) {
    return 'teams';
  }
  if (url.pathname.includes('/hooks/')) return 'slack';
  return 'generic';
}

export function resolveChatConfig(env: Env): ChatConfigResult {
  const raw = env.GITQUIRE_CHAT_WEBHOOK_URL?.trim() ?? '';
  if (raw === '') return { kind: 'off' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { kind: 'invalid', reason: 'GITQUIRE_CHAT_WEBHOOK_URL is not a valid URL.' };
  }
  const local = LOCAL_HOSTS.has(url.hostname.replace(/^\[|\]$/g, '').toLowerCase());
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    return { kind: 'invalid', reason: 'GITQUIRE_CHAT_WEBHOOK_URL must use https://.' };
  }
  const wanted = env.GITQUIRE_CHAT_FORMAT?.trim().toLowerCase() ?? '';
  if (wanted !== '' && !FORMATS.includes(wanted as ChatFormat)) {
    return {
      kind: 'invalid',
      reason: `GITQUIRE_CHAT_FORMAT must be one of ${FORMATS.join(', ')}.`,
    };
  }
  return {
    kind: 'on',
    config: {
      url: url.toString(),
      format: wanted === '' ? guessChatFormat(url) : (wanted as ChatFormat),
      ...chatMessageContext(env),
    },
  };
}

export function chatMessageContext(env: Env): Pick<ChatConfig, 'externalUrl' | 'wiki'> {
  const externalUrl = env.GITQUIRE_EXTERNAL_URL?.trim().replace(/\/+$/, '');
  const wiki = wikiNameFromEnv(env);
  return {
    externalUrl: externalUrl === undefined || externalUrl === '' ? undefined : externalUrl,
    ...(wiki === undefined ? {} : { wiki }),
  };
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_TEXT_CHARS ? flat : `${flat.slice(0, MAX_TEXT_CHARS - 1)}…`;
}

function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface ChatMessage {
  review?: boolean;
  again?: boolean;
  activity?: string;
  who: string;
  page: string;
  docName: string;
  link: string | undefined;
  mentioned: string[];
  quote: string;
  comment: string;
  wiki?: string;
}

export function chatMessage(
  config: Pick<ChatConfig, 'externalUrl' | 'wiki'>,
  mention: Mention,
): ChatMessage {
  const wiki = config.wiki === undefined ? {} : { wiki: config.wiki };
  if (mention.review !== undefined) {
    return {
      ...wiki,
      activity: reviewAction(mention.review, undefined),
      who: clip(reviewAuthorName(mention)),
      page: clip(mention.review.title),
      docName: mention.review.title,
      link: reviewLink(config.externalUrl, mention.review),
      mentioned: mention.logins.map((login) => `@${login}`),
      quote: mention.review.event === 'verdict' ? '' : clip(mention.quote),
      comment: clip(mention.body),
    };
  }
  if (mention.draft !== undefined) {
    return {
      ...wiki,
      review: true,
      ...(mention.draft.again === true ? { again: true } : {}),
      who: clip(mention.author.name?.trim() || mention.author.login || '') || 'Someone',
      page: clip(mention.draft.title),
      docName: mention.draft.title,
      link: draftLink(config.externalUrl, mention.draft.slug),
      mentioned: mention.logins.map((login) => `@${login}`),
      quote: '',
      comment: clip(mention.body),
    };
  }
  return {
    ...wiki,
    who: clip(mention.author.name?.trim() || mention.author.login || '') || 'Someone',
    page: clip(mention.docName.slice(mention.docName.lastIndexOf('/') + 1)),
    docName: mention.docName,
    link: pageLink(config.externalUrl, mention.docName),
    mentioned: mention.logins.map((login) => `@${login}`),
    quote: clip(mention.quote),
    comment: mention.kind === 'task' ? `☐ ${clip(mention.body)}` : clip(mention.body),
  };
}

function headline(message: ChatMessage): string {
  if (message.activity !== undefined) return `${message.who} ${message.activity}`;
  const verb = message.review === true ? 'asked' : 'mentioned';
  return `${message.who} ${verb} ${message.mentioned.join(', ')}`;
}

function preposition(message: ChatMessage): string {
  if (message.activity !== undefined) return '';
  if (message.review === true) return message.again === true ? 'to look again at' : 'to review';
  return 'in';
}

function lead(message: ChatMessage): string {
  const word = preposition(message);
  return word === '' ? headline(message) : `${headline(message)} ${word}`;
}

function pageLabel(message: ChatMessage): string {
  return message.wiki === undefined ? message.page : `${message.page} (${message.wiki})`;
}

function plainText(message: ChatMessage): string {
  const page = pageLabel(message);
  const where = message.link === undefined ? page : `${page} (${message.link})`;
  const head = `${lead(message)} ${where}`;
  return message.comment === '' ? head : `${head}: "${message.comment}"`;
}

export function chatPayload(format: ChatFormat, message: ChatMessage): unknown {
  if (format === 'slack') {
    const page =
      message.link === undefined
        ? `*${slackEscape(pageLabel(message))}*`
        : `<${message.link}|${slackEscape(pageLabel(message))}>`;
    const lines = [`${slackEscape(lead(message))} ${page}`];
    if (message.comment !== '') lines.push(`> ${slackEscape(message.comment)}`);
    return { text: lines.join('\n') };
  }
  if (format === 'discord') {
    return { content: plainText(message), allowed_mentions: { parse: [] } };
  }
  if (format === 'teams') {
    const body: unknown[] = [
      {
        type: 'TextBlock',
        text: `${lead(message)} ${pageLabel(message)}`,
        weight: 'Bolder',
        wrap: true,
      },
      { type: 'TextBlock', text: message.comment, wrap: true },
      ...(message.quote === ''
        ? []
        : [
            {
              type: 'TextBlock',
              text: `On the text: "${message.quote}"`,
              isSubtle: true,
              wrap: true,
            },
          ]),
    ];
    const open = {
      type: 'Action.OpenUrl',
      title:
        message.activity !== undefined
          ? 'Open review'
          : message.review === true
            ? 'Open draft'
            : 'Open page',
      url: message.link,
    };
    const actions = message.link === undefined ? [] : [open];
    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body,
            actions,
          },
        },
      ],
    };
  }
  return {
    text: plainText(message),
    event:
      message.activity !== undefined
        ? 'review-activity'
        : message.review === true
          ? 'review-request'
          : 'mention',
    author: message.who,
    mentioned: message.mentioned,
    page: message.page,
    ...(message.wiki === undefined ? {} : { wiki: message.wiki }),
    docName: message.docName,
    url: message.link ?? null,
    quote: message.quote,
    comment: message.comment,
  };
}

export class ChatPostError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ChatPostError';
    this.status = status;
  }
}

const ERROR_CODE = /\(([A-Z][A-Z0-9_]{1,40})\)\s*$/;
const TIMEOUT_CODES = new Set(['ABORT_ERR', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);

function statusReason(status: number): string {
  if (status >= 300 && status < 400) return 'a redirect, which GitQuire does not follow';
  if (status === 401 || status === 403) return 'the chat service refused the message';
  if (status === 404 || status === 410) return 'the chat service does not know this address';
  if (status === 429) return 'the chat service gets too many messages right now';
  if (status >= 400 && status < 500) return 'the chat service did not accept the message';
  if (status >= 500) return 'the chat service had a problem';
  return 'an unexpected answer';
}

export function chatFailureText(err: unknown, fallback: string): string {
  if (err instanceof ChatPostError && err.status !== undefined) {
    return `The chat webhook answered ${err.status}: ${statusReason(err.status)}.`;
  }
  const code = err instanceof Error ? ERROR_CODE.exec(err.message)?.[1] : undefined;
  if (code === undefined) return fallback;
  if (TIMEOUT_CODES.has(code)) return `The chat webhook did not answer in time (${code}).`;
  return `The chat webhook could not be reached (${code}).`;
}

export type ChatPost = (url: string, payload: unknown) => Promise<void>;

export const postToChat: ChatPost = async (url, payload) => {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      redirect: 'error',
    });
  } catch (err) {
    throw new ChatPostError(networkReason(err));
  }
  if (res.ok) {
    await res.body?.cancel();
    return;
  }
  const detail = (await res.text().catch(() => '')).trim().slice(0, 200);
  const message = `The chat webhook answered ${res.status}${detail === '' ? '' : `: ${detail}`}.`;
  throw new ChatPostError(message, res.status);
};

function networkReason(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? `${err.message} (${code})` : err.message;
}

const WEBHOOK_GONE = new Set([401, 403, 404, 408, 410, 429]);

function isPermanent(err: unknown): boolean {
  return (
    err instanceof ChatPostError &&
    err.status !== undefined &&
    err.status >= 400 &&
    err.status < 500 &&
    !WEBHOOK_GONE.has(err.status)
  );
}

export interface ChatDelivery {
  at: string;
  ok: boolean;
  text: string;
  failingSince?: string;
}

interface ChatState {
  version: 1;
  since: string;
  posted: string[];
  target?: string | null;
  last?: ChatDelivery;
}

export type ChatTargetAnswer =
  | { kind: 'post'; config: ChatConfig; post?: ChatPost }
  | { kind: 'none' }
  | { kind: 'wait'; problem?: string };

export type ChatTargetProvider = () => ChatTargetAnswer;

export const CHAT_DELIVERED_TEXT = 'Posted to the chat.';

export function chatStatePath(projectDir: string): string {
  return join(projectDir, '.gitquire', 'local', 'gitquire', 'chat.json');
}

export function chatTargetId(url: string): string {
  return createHash('sha256').update(url, 'utf8').digest('hex').slice(0, 32);
}

function deliveryOf(value: unknown): ChatDelivery | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const r = value as Record<string, unknown>;
  if (typeof r.at !== 'string' || typeof r.ok !== 'boolean' || typeof r.text !== 'string') {
    return undefined;
  }
  return {
    at: r.at,
    ok: r.ok,
    text: r.text,
    ...(typeof r.failingSince === 'string' ? { failingSince: r.failingSince } : {}),
  };
}

function parseChatState(text: string): ChatState | undefined {
  try {
    const parsed = JSON.parse(text) as Partial<Record<keyof ChatState, unknown>> | null;
    if (typeof parsed?.since !== 'string' || !Array.isArray(parsed.posted)) return undefined;
    const posted = parsed.posted.filter((id): id is string => typeof id === 'string');
    const target =
      typeof parsed.target === 'string' || parsed.target === null ? parsed.target : undefined;
    const last = deliveryOf(parsed.last);
    return {
      version: 1,
      since: parsed.since,
      posted,
      ...(target === undefined ? {} : { target }),
      ...(last === undefined ? {} : { last }),
    };
  } catch {
    return undefined;
  }
}

export function readChatDelivery(file: string): ChatDelivery | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return parseChatState(readFileSync(file, 'utf8'))?.last;
  } catch {
    return undefined;
  }
}

function loadChatState(file: string, log: Pick<GateLogger, 'warn'>): ChatState | undefined {
  if (!existsSync(file)) return undefined;
  let state: ChatState | undefined;
  try {
    state = parseChatState(readFileSync(file, 'utf8'));
  } catch {
    state = undefined;
  }
  if (state === undefined) {
    log.warn({ file }, '[gitquire-chat] the chat state file is damaged; starting again from now');
  }
  return state;
}

function saveChatState(file: string, state: ChatState): void {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  renameSync(temporary, file);
}

export interface ChatNotifierDeps {
  index: MentionIndex;
  config: ChatTargetProvider;
  stateFile: string;
  post?: ChatPost;
  log: Pick<GateLogger, 'warn' | 'info'>;
  now?: () => number;
}

export interface ChatNotifier {
  round: () => Promise<number>;
}

export function createChatNotifier(deps: ChatNotifierDeps): ChatNotifier {
  const now = deps.now ?? Date.now;
  let state = loadChatState(deps.stateFile, deps.log);
  let running = false;
  let sentTimes: number[] = [];
  let failures = 0;
  let retryAt = 0;

  function save(next: ChatState): void {
    state = next;
    saveChatState(deps.stateFile, next);
  }

  function remember(ids: readonly string[], live?: ReadonlySet<string>): void {
    if (state === undefined) return;
    const kept = state.posted.filter((id) => live === undefined || live.has(id));
    save({ ...state, posted: [...new Set([...kept, ...ids])] });
  }

  function record(ok: boolean, text: string): void {
    if (state === undefined) return;
    const at = new Date(now()).toISOString();
    const before = state.last;
    const failingSince = ok
      ? undefined
      : before !== undefined && !before.ok
        ? (before.failingSince ?? before.at)
        : at;
    save({
      ...state,
      last: { at, ok, text, ...(failingSince === undefined ? {} : { failingSince }) },
    });
  }

  function startFromNow(target: string | null, ids: readonly string[]): void {
    save({ version: 1, since: new Date(now()).toISOString(), posted: [...ids], target });
    sentTimes = [];
    failures = 0;
    retryAt = 0;
  }

  async function postOne(target: ChatConfig, post: ChatPost, mention: Mention): Promise<boolean> {
    const payload = chatPayload(target.format, chatMessage(target, mention));
    try {
      await post(target.url, payload);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      record(false, chatFailureText(err, 'A mention could not be posted.'));
      if (isPermanent(err)) {
        deps.log.warn({ reason }, '[gitquire-chat] the chat webhook refused a mention');
        remember([mention.id]);
        return false;
      }
      failures += 1;
      retryAt = now() + Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** failures);
      deps.log.warn({ reason }, '[gitquire-chat] could not post a mention');
      throw err;
    }
    failures = 0;
    sentTimes.push(now());
    remember([mention.id]);
    record(true, CHAT_DELIVERED_TEXT);
    return true;
  }

  async function round(): Promise<number> {
    if (running) return 0;
    running = true;
    let sent = 0;
    try {
      const answer = deps.config();
      if (answer.kind === 'wait') {
        const problem = answer.problem;
        if (
          problem !== undefined &&
          (state?.last === undefined || state.last.ok || state.last.text !== problem)
        ) {
          record(false, problem);
        }
        return 0;
      }
      const target = answer.kind === 'post' ? chatTargetId(answer.config.url) : null;
      if (target === null && state?.target === null) return 0;
      if (target === null && (state === undefined || state.target !== undefined)) {
        startFromNow(null, []);
        return 0;
      }
      const all = deps.index.all();
      if (state === undefined || (state.target !== undefined && state.target !== target)) {
        startFromNow(
          target,
          all.map((mention) => mention.id),
        );
        if (target !== null) {
          deps.log.info(
            { existing: all.length },
            '[gitquire-chat] posting new mentions from now on',
          );
        }
        return 0;
      }
      if (state.target === undefined) save({ ...state, target });
      if (answer.kind !== 'post' || now() < retryAt) return 0;
      const post = answer.post ?? deps.post ?? postToChat;
      const live = new Set(all.map((mention) => mention.id));
      if (state.posted.some((id) => !live.has(id))) remember([], live);
      const since = Date.parse(state.since);
      const posted = new Set(state.posted);
      const due = all
        .filter((mention) => !(Date.parse(mention.at) < since) && !posted.has(mention.id))
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
        .slice(0, MAX_POSTS_PER_ROUND);
      for (const mention of due) {
        sentTimes = sentTimes.filter((time) => now() - time < HOUR_MS);
        if (sentTimes.length >= MAX_POSTS_PER_HOUR) break;
        if (await postOne(answer.config, post, mention)) sent += 1;
      }
    } catch (err) {
      if (!(err instanceof ChatPostError)) {
        const reason = err instanceof Error ? err.message : String(err);
        deps.log.warn({ reason }, '[gitquire-chat] a chat round failed');
      }
      return sent;
    } finally {
      running = false;
    }
    return sent;
  }

  return { round };
}
