import type { GateLogger, SessionUser } from './access-gate.ts';
import {
  CHAT_DELIVERED_TEXT,
  type ChatDelivery,
  type ChatFormat,
  type ChatPost,
  ChatPostError,
  guessChatFormat,
  isChatFormat,
  postToChat,
  readChatDelivery,
} from './chat-notifier.ts';
import { type ChatWebhooks, DAMAGED_WEBHOOK_TEXT, serverChatInfo } from './chat-webhook-config.ts';
import { ChatWebhookLockedError, type ChatWebhookMode } from './chat-webhook-store.ts';
import { wikiNameFromEnv } from './wiki-name.ts';

type Env = Readonly<Record<string, string | undefined>>;

export const CHAT_WEBHOOK_API = '/api/gitquire/chat-webhook';
export const CHAT_WEBHOOK_TEST_API = `${CHAT_WEBHOOK_API}/test`;

const TESTS_PER_WINDOW = 5;
const TEST_WINDOW_MS = 60_000;

type ChatWebhookError = 'invalid-url' | 'not-https' | 'private-address' | 'bad-format';

export interface ChatWebhookView {
  mode: ChatWebhookMode;
  canEdit: boolean;
  server: { set: boolean; host?: string; format?: ChatFormat };
  own?: { host: string; masked: string; format: ChatFormat; setBy: string; setAt: string };
  last?: ChatDelivery;
}

interface ChatWebhookReply {
  status: number;
  body: unknown;
}

interface ChatWebhookApiDeps {
  webhooks: ChatWebhooks;
  stateFile: string;
  env: Env;
  log: Pick<GateLogger, 'info'>;
  now?: () => Date;
}

interface ChatWebhookApi {
  answer(
    method: string,
    path: string,
    user: SessionUser | undefined,
    body: () => Promise<Record<string, unknown>>,
  ): Promise<ChatWebhookReply>;
}

function fail(status: number, error: string, message: string): ChatWebhookReply {
  return { status, body: { error, message } };
}

const MESSAGES: Record<ChatWebhookError, string> = {
  'invalid-url': 'This is not a web address.',
  'not-https': 'The address must start with https://.',
  'private-address': 'The address points to a private or local network.',
  'bad-format': 'The format must be slack, teams, discord or generic.',
};

function invalid(error: ChatWebhookError): ChatWebhookReply {
  return fail(400, error, MESSAGES[error]);
}

const LOCKED = fail(
  503,
  'locked',
  'The chat address cannot be sealed right now; try again in a moment.',
);

function chatTestPayload(format: ChatFormat, text: string, wiki: string | undefined) {
  if (format === 'slack') return { text };
  if (format === 'discord') return { content: text, allowed_mentions: { parse: [] } };
  if (format === 'teams') {
    return {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [{ type: 'TextBlock', text, weight: 'Bolder', wrap: true }],
            actions: [],
          },
        },
      ],
    };
  }
  return { text, event: 'test', ...(wiki === undefined ? {} : { wiki }) };
}

function formatOf(raw: unknown): ChatFormat | undefined | 'bad' {
  if (raw === undefined || raw === null) return undefined;
  return isChatFormat(raw) ? raw : 'bad';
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

function testFailureText(err: unknown): string {
  if (err instanceof ChatPostError && err.status !== undefined) {
    return `The chat webhook answered ${err.status}: ${statusReason(err.status)}.`;
  }
  const code = err instanceof Error ? ERROR_CODE.exec(err.message)?.[1] : undefined;
  if (code === undefined) return 'The test message could not be posted.';
  if (TIMEOUT_CODES.has(code)) return `The chat webhook did not answer in time (${code}).`;
  return `The chat webhook could not be reached (${code}).`;
}

export function createChatWebhookApi(deps: ChatWebhookApiDeps): ChatWebhookApi {
  const now = deps.now ?? (() => new Date());
  const { webhooks } = deps;
  const wiki = wikiNameFromEnv(deps.env);
  let testTimes: number[] = [];

  function canEdit(user: SessionUser | undefined): boolean {
    return user?.repoAdmin === true;
  }

  function view(user: SessionUser | undefined): ChatWebhookView {
    const read = webhooks.store.read();
    const server = serverChatInfo(webhooks.server);
    const last = readChatDelivery(deps.stateFile);
    const editable = canEdit(user);
    if (read.kind === 'damaged') {
      const at = now().toISOString();
      return {
        mode: 'own',
        canEdit: editable,
        server,
        last: { at, ok: false, text: DAMAGED_WEBHOOK_TEXT, failingSince: last?.failingSince ?? at },
      };
    }
    const setting = read.kind === 'set' ? read.setting : undefined;
    const own =
      setting?.mode === 'own' && setting.own !== undefined
        ? { ...setting.own, setBy: setting.setBy, setAt: setting.setAt }
        : undefined;
    return {
      mode: setting?.mode ?? 'server',
      canEdit: editable,
      server,
      ...(own === undefined ? {} : { own }),
      ...(last === undefined ? {} : { last }),
    };
  }

  function changed(user: SessionUser, mode: ChatWebhookMode, host?: string): void {
    deps.log.info(
      { by: user.login, mode, ...(host === undefined ? {} : { host }) },
      "[gitquire-chat] the wiki's chat setting was changed",
    );
  }

  async function save(user: SessionUser, body: Record<string, unknown>): Promise<ChatWebhookReply> {
    const mode = body.mode;
    if (mode === 'server' || mode === 'off') {
      webhooks.store.setMode(mode, user.login, now());
      changed(user, mode);
      return { status: 200, body: view(user) };
    }
    if (mode !== 'own') {
      return fail(400, 'invalid-mode', 'The mode must be server, own or off.');
    }
    const format = formatOf(body.format);
    if (format === 'bad') return invalid('bad-format');
    const checked = await webhooks.check(body.url);
    if (!checked.ok) {
      return invalid(checked.error === 'unresolvable' ? 'invalid-url' : checked.error);
    }
    if ((await webhooks.key.ready()) === undefined) return LOCKED;
    let setting: ReturnType<ChatWebhooks['store']['setOwn']>;
    try {
      setting = webhooks.store.setOwn(checked.url, format, user.login, now());
    } catch (err) {
      if (err instanceof ChatWebhookLockedError) return LOCKED;
      throw err;
    }
    changed(user, 'own', setting.own?.host);
    return { status: 200, body: view(user) };
  }

  function remove(user: SessionUser): ChatWebhookReply {
    webhooks.store.remove();
    changed(user, 'server');
    return { status: 200, body: view(user) };
  }

  function admitTest(): boolean {
    const at = now().getTime();
    testTimes = testTimes.filter((time) => at - time < TEST_WINDOW_MS);
    if (testTimes.length >= TESTS_PER_WINDOW) return false;
    testTimes.push(at);
    return true;
  }

  async function send(
    post: ChatPost,
    url: string,
    format: ChatFormat,
  ): Promise<{ ok: boolean; text: string }> {
    const text = `Test message from GitQuire for ${wiki ?? 'this wiki'}`;
    try {
      await post(url, chatTestPayload(format, text, wiki));
      return { ok: true, text: CHAT_DELIVERED_TEXT };
    } catch (err) {
      return { ok: false, text: testFailureText(err) };
    }
  }

  async function test(body: Record<string, unknown>): Promise<ChatWebhookReply> {
    if (body.url !== undefined) {
      const format = formatOf(body.format);
      if (format === 'bad') return invalid('bad-format');
      const checked = await webhooks.check(body.url);
      if (!checked.ok) {
        return invalid(checked.error === 'unresolvable' ? 'invalid-url' : checked.error);
      }
      const chosen = format ?? guessChatFormat(new URL(checked.url));
      return { status: 200, body: await send(webhooks.ownPost, checked.url, chosen) };
    }
    const read = webhooks.store.read();
    if (read.kind === 'set' && read.setting.mode === 'own') {
      if ((await webhooks.key.ready()) === undefined) return LOCKED;
    }
    const target = webhooks.target();
    if (target.kind === 'none') {
      return {
        status: 200,
        body: { ok: false, text: 'This wiki does not post to a chat channel.' },
      };
    }
    if (target.kind === 'wait') {
      return {
        status: 200,
        body: { ok: false, text: target.problem ?? 'The chat channel is not ready yet.' },
      };
    }
    const post = target.post ?? postToChat;
    return { status: 200, body: await send(post, target.config.url, target.config.format) };
  }

  return {
    async answer(method, path, user, body) {
      if (user === undefined) {
        return fail(401, 'sign-in-required', 'Sign in to see the chat setting.');
      }
      if (path === CHAT_WEBHOOK_API && method === 'GET') {
        return { status: 200, body: view(user) };
      }
      const known =
        (path === CHAT_WEBHOOK_API && (method === 'PUT' || method === 'DELETE')) ||
        (path === CHAT_WEBHOOK_TEST_API && method === 'POST');
      if (!known) return fail(404, 'not-found', 'Unknown GitQuire endpoint.');
      if (!canEdit(user)) {
        return fail(403, 'not-admin', 'Only wiki admins can change the chat setting.');
      }
      if (path === CHAT_WEBHOOK_TEST_API) {
        if (!admitTest()) {
          return fail(429, 'rate-limited', 'Too many test messages. Wait a minute and try again.');
        }
        return test(await body());
      }
      if (method === 'DELETE') return remove(user);
      return save(user, await body());
    },
  };
}
