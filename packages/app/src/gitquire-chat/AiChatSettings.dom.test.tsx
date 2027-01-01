import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ChatOverview, ChatUsageReport } from '@/lib/gitquire/chat-api';
import { AiChatSettings } from './AiChatSettings';

const overview: ChatOverview = {
  available: true,
  retentionDays: 90,
  ownServer: null,
  providers: [
    {
      id: 'claude',
      label: 'Claude (Anthropic)',
      models: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'balanced' }],
      defaultModel: 'claude-sonnet-5-5',
      keyUrl: 'https://example.com/keys',
      limitsUrl: 'https://example.com/limits',
      key: { configured: true, hint: '…1234', savedAt: null },
    },
  ],
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function stub(usage: ChatUsageReport, shown: ChatOverview = overview) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/gitquire/chat') return json(shown);
      if (url === '/api/gitquire/chat/usage') return json(usage);
      return new Response('{}', { status: 404 });
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the AI server of this wiki server', () => {
  const noUsage = {
    retentionDays: 90,
    total: { inputTokens: 0, outputTokens: 0 },
    days: [],
    chats: [],
  };
  const custom = (key: ChatOverview['providers'][number]['key']): ChatOverview => ({
    ...overview,
    providers: [
      {
        id: 'custom',
        label: 'Team AI',
        models: [{ id: 'small', label: 'Small' }],
        defaultModel: 'small',
        key,
      },
    ],
  });

  test('asks for no key when the server provides it', async () => {
    stub(noUsage, custom({ configured: true, hint: null, savedAt: null, shared: true }));
    render(<AiChatSettings />);
    expect(await screen.findByText('Ready to use')).toBeTruthy();
    expect(screen.queryByLabelText('API key')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Get an API key' })).toBeNull();
  });

  test('takes a key otherwise, and says who to ask for it', async () => {
    stub(noUsage, custom({ configured: false, hint: null, savedAt: null }));
    render(<AiChatSettings />);
    expect(await screen.findByLabelText('API key')).toBeTruthy();
    expect(screen.getByText(/Ask them for a key/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Get an API key' })).toBeNull();
  });
});

describe('a person’s own AI server', () => {
  const usage = {
    retentionDays: 90,
    total: { inputTokens: 0, outputTokens: 0 },
    days: [],
    chats: [],
  };
  const saved = {
    url: 'https://ai.example.org/v1',
    models: 'small=Small',
    name: 'Mine',
    maxTokens: null,
    key: { configured: true, hint: '…1234', savedAt: null },
  };

  function serve(shown: ChatOverview, answer: () => Response) {
    const sent: { method: string | undefined; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (url === '/api/gitquire/chat') return json(shown);
        if (url === '/api/gitquire/chat/usage') return json(usage);
        sent.push({ method: init.method, body: init.body ? JSON.parse(String(init.body)) : null });
        return answer();
      }),
    );
    return sent;
  }

  test('is checked and saved, and the key is not kept in the field', async () => {
    const sent = serve(overview, () => json({ ownServer: saved, check: 'no-tool-calls' }));
    render(<AiChatSettings />);
    const card = within(await screen.findByTestId('ai-chat-own-server'));
    expect(card.getByText('Not set up')).toBeTruthy();
    const type = (label: string, value: string) =>
      fireEvent.change(card.getByLabelText(label), { target: { value } });
    type('Address', saved.url);
    type('Models', saved.models);
    type('API key (if the server needs one)', 'own-key-1234');
    fireEvent.click(card.getByRole('button', { name: 'Check and save' }));
    expect((await card.findByRole('status')).textContent).toContain('did not use a tool');
    expect(sent).toEqual([
      {
        method: 'PUT',
        body: { ...saved, key: 'own-key-1234', name: '', maxTokens: '' },
      },
    ]);
    expect((card.getByLabelText('Replace the API key') as HTMLInputElement).value).toBe('');
    expect(card.getByText('Ready to use')).toBeTruthy();
  });

  test('shows why it was not saved, and can be removed', async () => {
    let refuse = true;
    const sent = serve({ ...overview, ownServer: saved }, () =>
      refuse
        ? new Response(JSON.stringify({ error: 'network', message: 'Not reached.' }), {
            status: 400,
          })
        : json({ ownServer: null }),
    );
    render(<AiChatSettings />);
    const card = within(await screen.findByTestId('ai-chat-own-server'));
    expect((card.getByLabelText('Address') as HTMLInputElement).value).toBe(saved.url);
    fireEvent.click(card.getByRole('button', { name: 'Check and save' }));
    expect((await card.findByRole('alert')).textContent).toBe('Not reached.');
    refuse = false;
    fireEvent.click(card.getByRole('button', { name: 'Remove' }));
    expect(await card.findByText('Not set up')).toBeTruthy();
    expect(sent.at(-1)?.method).toBe('DELETE');
  });
});

describe('token usage in Settings → AI chat', () => {
  test('shows the total, the days and the chats', async () => {
    stub({
      retentionDays: 90,
      total: { inputTokens: 125_000, outputTokens: 2_300 },
      days: [
        { day: '2026-11-16', inputTokens: 25_000, outputTokens: 300 },
        { day: '2026-11-15', inputTokens: 100_000, outputTokens: 2_000 },
      ],
      chats: [
        {
          chatId: 'aaaaaaaaaaaaaaaa',
          title: 'Plan the offsite',
          provider: 'claude',
          model: 'claude-sonnet-5-5',
          lastDay: '2026-11-16',
          inputTokens: 125_000,
          outputTokens: 2_300,
        },
      ],
    });
    render(<AiChatSettings />);
    const total = await screen.findByTestId('ai-chat-usage-total');
    expect(total.textContent).toContain('Last 90 days: 125k tokens in, 2.3k out.');
    const days = screen.getByRole('table', { name: 'Day' });
    expect(within(days).getAllByRole('row')).toHaveLength(3);
    expect(within(days).getByText('2026-11-15')).toBeTruthy();
    const chats = screen.getByRole('table', { name: 'Chat' });
    expect(within(chats).getByText('Plan the offsite')).toBeTruthy();
    expect(within(chats).getByText('claude-sonnet-5-5 · 2026-11-16')).toBeTruthy();
  });

  test('says so when nothing was used', async () => {
    stub({ retentionDays: 90, total: { inputTokens: 0, outputTokens: 0 }, days: [], chats: [] });
    render(<AiChatSettings />);
    expect(await screen.findByText('No tokens used in the last 90 days.')).toBeTruthy();
  });
});
