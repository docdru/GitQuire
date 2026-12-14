import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import type { ChatWebhook } from '@/lib/gitquire/chat-webhook-api';
import { ChatWebhookSetting } from './ChatWebhookSetting';

type Handler = (
  method: string,
  path: string,
  body: Record<string, unknown>,
) => Response | Promise<Response> | null;

let hook: ChatWebhook;
let handler: Handler;
const calls: { method: string; path: string; body: Record<string, unknown> }[] = [];

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function make(next: Partial<ChatWebhook>): ChatWebhook {
  return {
    mode: 'server',
    canEdit: true,
    server: { set: true, host: 'hooks.slack.com/…/••••', format: 'slack' },
    ...next,
  };
}

const SAVED_OWN: ChatWebhook['own'] = {
  host: 'hooks.slack.com',
  masked: 'hooks.slack.com/services/T024…/••••',
  format: 'slack',
  setBy: 'docdru',
  setAt: '2026-12-08T10:00:00.000Z',
};

const SLACK_URL = 'https://hooks.slack.com/services/T024BE7LD/B08UQ3K1P/xN4abc';

beforeEach(() => {
  calls.length = 0;
  toastMock.error.mockClear();
  hook = make({});
  handler = () => null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, 'https://wiki.example.com').pathname;
      const method = init?.method ?? 'GET';
      const body =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ method, path, body });
      const custom = handler(method, path, body);
      if (custom !== null) return custom;
      if (path === '/api/gitquire/chat-webhook' && method === 'GET') return json(hook);
      if (path === '/api/gitquire/chat-webhook' && method === 'PUT') {
        if (body.mode === 'own') {
          hook = { ...hook, mode: 'own', own: SAVED_OWN };
        } else {
          hook = { ...hook, mode: body.mode as ChatWebhook['mode'] };
          delete hook.own;
        }
        return json(hook);
      }
      if (path === '/api/gitquire/chat-webhook' && method === 'DELETE') {
        hook = { ...hook, mode: 'server' };
        delete hook.own;
        return json(hook);
      }
      return new Response('{}', { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function radio(name: string): HTMLButtonElement {
  return screen.getByRole('radio', { name }) as HTMLButtonElement;
}

async function renderReady() {
  render(<ChatWebhookSetting />);
  await screen.findByRole('radiogroup');
}

function medium(iso: string, withTime: boolean): string {
  return new Intl.DateTimeFormat(
    'en',
    withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' },
  ).format(new Date(iso));
}

describe('ChatWebhookSetting', () => {
  test('uses the server channel by default and shows where it posts', async () => {
    hook = make({ last: { at: '2026-12-08T09:00:00.000Z', ok: true, text: 'Posted' } });
    await renderReady();
    expect(radio("Use the server's channel").getAttribute('aria-checked')).toBe('true');
    expect(radio("Use this wiki's own channel").getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('chat-webhook-server').textContent).toBe(
      'hooks.slack.com/…/•••• (Slack)',
    );
    expect(screen.getByTestId('chat-webhook-last-post').textContent).toContain('Posted');
    expect(screen.queryByTestId('chat-webhook-form')).toBeNull();
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/gitquire/chat-webhook' });
  });

  test('disables the server choice with a note when the server has no channel', async () => {
    hook = make({ mode: 'off', server: { set: false } });
    await renderReady();
    expect(radio("Use the server's channel").disabled).toBe(true);
    expect(screen.getByTestId('chat-webhook-choice-server').textContent).toContain(
      'This server has no chat channel.',
    );
    expect(radio('Off').getAttribute('aria-checked')).toBe('true');
  });

  test('says when the setting cannot be read', async () => {
    handler = (method) => (method === 'GET' ? json({ error: 'boom' }, 500) : null);
    render(<ChatWebhookSetting />);
    expect(await screen.findByText('The chat setting could not be read.')).toBeTruthy();
  });

  test('an own address shows the guessed service under Automatic', async () => {
    const user = userEvent.setup();
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    const field = screen.getByLabelText('Webhook address');
    expect(screen.getByTestId('chat-webhook-format').textContent).toBe('Automatic');
    await user.type(field, SLACK_URL);
    expect(screen.getByTestId('chat-webhook-format').textContent).toBe('Automatic · Slack');
    await user.clear(field);
    await user.type(field, 'https://prod-12.westeurope.logic.azure.com/workflows/abc');
    expect(screen.getByTestId('chat-webhook-format').textContent).toBe(
      'Automatic · Microsoft Teams',
    );
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  test('sends a test message to the unsaved address and shows success', async () => {
    const user = userEvent.setup();
    handler = (method, path) =>
      method === 'POST' && path === '/api/gitquire/chat-webhook/test'
        ? json({ ok: true, text: 'Posted' })
        : null;
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Send a test message' }));
    expect((await screen.findByTestId('chat-webhook-test-result')).textContent).toBe(
      'Test message sent. Check the channel.',
    );
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: '/api/gitquire/chat-webhook/test',
      body: { url: SLACK_URL },
    });
  });

  test('shows why a test message failed', async () => {
    const user = userEvent.setup();
    handler = (method, path) =>
      method === 'POST' && path === '/api/gitquire/chat-webhook/test'
        ? json({ ok: false, text: 'the chat webhook answered 404' })
        : null;
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Send a test message' }));
    expect((await screen.findByTestId('chat-webhook-test-result')).textContent).toBe(
      'The test message was not posted: the chat webhook answered 404',
    );
  });

  test('saves an own address and then shows it masked with who, when and the last post', async () => {
    const user = userEvent.setup();
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    handler = (method) => {
      if (method !== 'GET') return null;
      return json({
        ...hook,
        last: { at: '2026-12-08T10:05:00.000Z', ok: true, text: 'Anna mentioned @ben' },
      });
    };
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saved = await screen.findByTestId('chat-webhook-saved');
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      mode: 'own',
      url: SLACK_URL,
    });
    expect(saved.textContent).toContain('hooks.slack.com/services/T024…/••••');
    expect(saved.textContent).toContain(
      `Slack · set by @docdru on ${medium(SAVED_OWN?.setAt ?? '', false)}`,
    );
    expect(saved.textContent).not.toContain('B08UQ3K1P');
    expect(screen.queryByTestId('chat-webhook-form')).toBeNull();
    expect(radio("Use this wiki's own channel").getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Replace address…' })).toBeTruthy();
  });

  test('shows the last post of a saved address', async () => {
    hook = make({
      mode: 'own',
      own: SAVED_OWN,
      last: { at: '2026-12-08T10:05:00.000Z', ok: true, text: 'Anna mentioned @ben' },
    });
    await renderReady();
    expect(screen.getByTestId('chat-webhook-last-post').textContent).toBe(
      `Last post on ${medium('2026-12-08T10:05:00.000Z', true)}: Anna mentioned @ben`,
    );
  });

  test('shows failing posts, read-only when the person cannot edit', async () => {
    hook = make({
      mode: 'own',
      canEdit: false,
      own: { ...SAVED_OWN, format: 'teams', masked: 'prod-12.westeurope.logic.azure.com/…/••••' },
      last: {
        at: '2026-12-08T10:14:00.000Z',
        ok: false,
        text: 'the chat webhook answered 404',
        failingSince: '2026-12-08T09:14:00.000Z',
      },
    });
    await renderReady();
    expect(screen.getByTestId('chat-webhook-failing').textContent).toBe(
      `Posts are failing since ${medium('2026-12-08T09:14:00.000Z', true)}: the chat webhook answered 404. GitQuire tries again, at most once an hour.`,
    );
    expect(screen.getByTestId('chat-webhook-saved').textContent).toContain('Microsoft Teams');
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send a test message' })).toBeNull();
    expect(radio('Off').disabled).toBe(true);
  });

  test('says why nothing is posted when the own channel has no readable address', async () => {
    hook = make({
      mode: 'own',
      canEdit: false,
      last: {
        at: '2026-12-08T10:14:00.000Z',
        ok: false,
        text: 'the setting is damaged',
        failingSince: '2026-12-08T09:14:00.000Z',
      },
    });
    await renderReady();
    const box = screen.getByTestId('chat-webhook-own-missing');
    expect(box.textContent).toContain('An own channel is chosen, but no address is saved.');
    expect(screen.getByTestId('chat-webhook-failing').textContent).toContain(
      'the setting is damaged',
    );
  });

  test('removes the own address only after confirming', async () => {
    const user = userEvent.setup();
    hook = make({ mode: 'own', own: SAVED_OWN });
    await renderReady();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByTestId('chat-webhook-remove-confirm');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('chat-webhook-remove-confirm')).toBeNull());
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Remove' }));
    const again = await screen.findByTestId('chat-webhook-remove-confirm');
    expect(again.textContent).toContain("The wiki goes back to the server's channel.");
    await user.click(within(again).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(radio("Use the server's channel").getAttribute('aria-checked')).toBe('true'),
    );
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
    expect(screen.queryByTestId('chat-webhook-saved')).toBeNull();
  });

  test.each([
    ['Off', 'off', 'Turn off', 'This wiki posts nothing to chat'],
    [
      "Use the server's channel",
      'server',
      "Use the server's channel",
      "Posts go to the server's channel",
    ],
  ])('asks before leaving a saved own channel for %s', async (choice, mode, confirm, explains) => {
    const user = userEvent.setup();
    hook = make({ mode: 'own', own: SAVED_OWN });
    await renderReady();
    await user.click(radio(choice));
    const dialog = await screen.findByTestId('chat-webhook-switch-confirm');
    expect(dialog.textContent).toContain(explains);
    expect(dialog.textContent).toContain('the saved address is removed');
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('chat-webhook-switch-confirm')).toBeNull());
    expect(calls.some((call) => call.method === 'PUT')).toBe(false);
    expect(screen.getByTestId('chat-webhook-saved')).toBeTruthy();
    expect(radio("Use this wiki's own channel").getAttribute('aria-checked')).toBe('true');

    await user.click(radio(choice));
    const again = await screen.findByTestId('chat-webhook-switch-confirm');
    await user.click(within(again).getByRole('button', { name: confirm }));
    await waitFor(() => expect(radio(choice).getAttribute('aria-checked')).toBe('true'));
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/gitquire/chat-webhook', body: { mode } },
    ]);
    expect(screen.queryByTestId('chat-webhook-switch-confirm')).toBeNull();
  });

  test('switching to Off saves right away', async () => {
    const user = userEvent.setup();
    await renderReady();
    await user.click(radio('Off'));
    await waitFor(() => expect(radio('Off').getAttribute('aria-checked')).toBe('true'));
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/gitquire/chat-webhook', body: { mode: 'off' } },
    ]);
  });

  test('switching to the server channel saves right away', async () => {
    const user = userEvent.setup();
    hook = make({ mode: 'off' });
    await renderReady();
    await user.click(radio("Use the server's channel"));
    await waitFor(() =>
      expect(radio("Use the server's channel").getAttribute('aria-checked')).toBe('true'),
    );
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/gitquire/chat-webhook', body: { mode: 'server' } },
    ]);
  });

  test('keeps the choices disabled while the own address is saving', async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Response>();
    handler = (method) => (method === 'PUT' ? pending.promise : null);
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(radio('Off').disabled).toBe(true));
    expect(radio("Use the server's channel").disabled).toBe(true);
    await user.click(radio('Off'));
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    hook = { ...hook, mode: 'own', own: SAVED_OWN };
    pending.resolve(json(hook));
    await screen.findByTestId('chat-webhook-saved');
    expect(radio('Off').disabled).toBe(false);
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  test('keeps the choices disabled while an unsaved address is tested', async () => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<Response>();
    handler = (method, path) =>
      method === 'POST' && path === '/api/gitquire/chat-webhook/test' ? pending.promise : null;
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Send a test message' }));
    await waitFor(() => expect(radio('Off').disabled).toBe(true));
    pending.resolve(json({ ok: true, text: 'Posted' }));
    await screen.findByTestId('chat-webhook-test-result');
    expect(radio('Off').disabled).toBe(false);
  });

  test('tests the saved address with an empty body', async () => {
    const user = userEvent.setup();
    hook = make({ mode: 'own', own: SAVED_OWN });
    handler = (method, path) =>
      method === 'POST' && path === '/api/gitquire/chat-webhook/test'
        ? json({ ok: true, text: 'Posted' })
        : null;
    await renderReady();
    await user.click(screen.getByRole('button', { name: 'Send a test message' }));
    expect((await screen.findByTestId('chat-webhook-test-result')).textContent).toBe(
      'Test message sent. Check the channel.',
    );
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      path: '/api/gitquire/chat-webhook/test',
      body: {},
    });
  });

  test('Replace address… can be cancelled and then saved', async () => {
    const user = userEvent.setup();
    hook = make({ mode: 'own', own: SAVED_OWN });
    await renderReady();
    await user.click(screen.getByRole('button', { name: 'Replace address…' }));
    expect(screen.getByTestId('chat-webhook-form')).toBeTruthy();
    expect(screen.queryByTestId('chat-webhook-saved')).toBeNull();
    await user.click(
      within(screen.getByTestId('chat-webhook-form')).getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByTestId('chat-webhook-form')).toBeNull();
    expect(screen.getByTestId('chat-webhook-saved')).toBeTruthy();
    expect(radio("Use this wiki's own channel").getAttribute('aria-checked')).toBe('true');
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Replace address…' }));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByTestId('chat-webhook-saved');
    expect(screen.queryByTestId('chat-webhook-form')).toBeNull();
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([
      { method: 'PUT', path: '/api/gitquire/chat-webhook', body: { mode: 'own', url: SLACK_URL } },
    ]);
  });

  test('tells a person who is not a wiki admin that they cannot change it', async () => {
    const user = userEvent.setup();
    handler = (method) => (method === 'PUT' ? json({ error: 'forbidden' }, 403) : null);
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), SLACK_URL);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByTestId('chat-webhook-problem')).textContent).toBe(
      'Only wiki admins can change this setting.',
    );
  });

  test.each([
    [429, 'rate-limited', 'Too many requests. Wait a minute and try again.'],
    [400, 'invalid-mode', 'That did not work. Try again.'],
    [503, 'locked', 'The server is not ready to save the address yet. Try again in a minute.'],
  ])(
    'a %s %s answer to a switch shows a message and keeps the choice',
    async (status, error, message) => {
      const user = userEvent.setup();
      handler = (method) => (method === 'PUT' ? json({ error }, status) : null);
      await renderReady();
      await user.click(radio('Off'));
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message));
      expect(radio("Use the server's channel").getAttribute('aria-checked')).toBe('true');
      expect(radio('Off').getAttribute('aria-checked')).toBe('false');
    },
  );

  test.each([
    ['invalid-url', 'This is not a web address. Paste the whole webhook address.'],
    ['not-https', 'The address must start with https://.'],
    [
      'private-address',
      'This address points to a private or local network, which a wiki cannot use. A server admin can allow a chat server on the private network with GITQUIRE_CHAT_WEBHOOK_HOSTS.',
    ],
    ['bad-format', 'Choose a format from the list.'],
  ])('explains the %s error in plain words', async (error, message) => {
    const user = userEvent.setup();
    handler = (method) => (method === 'PUT' ? json({ error }, 400) : null);
    await renderReady();
    await user.click(radio("Use this wiki's own channel"));
    await user.type(screen.getByLabelText('Webhook address'), 'https://10.0.0.5/hooks/x');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByTestId('chat-webhook-problem')).textContent).toBe(message);
    expect(screen.getByLabelText('Webhook address').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByTestId('chat-webhook-saved')).toBeNull();
  });
});
