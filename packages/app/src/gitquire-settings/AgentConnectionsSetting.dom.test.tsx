import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AgentConnections } from '@/lib/gitquire/agent-connections';
import { AgentConnectionsSetting } from './AgentConnectionsSetting';

const API = '/api/front-door/agents/github';
const calls: { method: string; path: string; body: unknown }[] = [];
let state: AgentConnections;
let status: number;

beforeEach(() => {
  calls.length = 0;
  status = 200;
  state = {
    wikis: [
      { key: 'github-1', name: 'github/team/handbook' },
      { key: 'github-2', name: 'github/team/product' },
    ],
    connections: [
      {
        id: 'c1',
        kind: 'connector',
        label: 'Claude',
        address: 'work',
        wikis: ['github-1', 'github-9'],
        createdAt: 1,
        lastUsedAt: null,
        expiresAt: 2,
      },
    ],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      if (method === 'DELETE') state = { ...state, connections: [] };
      if (method === 'PUT') {
        state = {
          ...state,
          connections: state.connections.map((one) => ({ ...one, wikis: body.wikis })),
        };
      }
      return new Response(JSON.stringify(state), { status });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('AgentConnectionsSetting', () => {
  test('shows each connection with its name and wikis, also those not available', async () => {
    render(<AgentConnectionsSetting api={API} />);
    const row = await screen.findByTestId('agent-connection');
    expect(row.textContent).toContain('Claude · work');
    expect(row.textContent).toContain('github/team/handbook, 1 not available now');
    expect(row.textContent).toContain('never used');
  });

  test('changes the wikis and sends which ones it showed', async () => {
    const user = userEvent.setup();
    render(<AgentConnectionsSetting api={API} />);
    await user.click(await screen.findByRole('button', { name: 'Change the wikis of Claude' }));
    const form = within(screen.getByTestId('agent-connection-wikis'));
    expect(form.getByLabelText('github/team/handbook').getAttribute('aria-checked')).toBe('true');
    await user.click(form.getByLabelText('github/team/handbook'));
    await user.click(form.getByLabelText('github/team/product'));
    await user.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByTestId('agent-connection-wikis')).toBeNull());
    expect(calls.at(-1)).toEqual({
      method: 'PUT',
      path: `${API}/c1`,
      body: { wikis: ['github-2'], shown: ['github-1', 'github-2'] },
    });
    expect(screen.getByTestId('agent-connection').textContent).toContain('github/team/product');
  });

  test('does not save "Only these" without a wiki, and can allow all', async () => {
    state.connections = state.connections.map((one) => ({ ...one, wikis: null }));
    const user = userEvent.setup();
    render(<AgentConnectionsSetting api={API} />);
    await user.click(await screen.findByRole('button', { name: 'Change the wikis of Claude' }));
    await user.click(screen.getByLabelText('Only these'));
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await user.click(screen.getByLabelText('All wikis I can open, including future ones'));
    await user.click(save);
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ wikis: null }));
  });

  test('revokes only after a second click', async () => {
    const user = userEvent.setup();
    render(<AgentConnectionsSetting api={API} />);
    await user.click(await screen.findByRole('button', { name: 'Revoke Claude' }));
    expect(calls.map((call) => call.method)).not.toContain('DELETE');
    await user.click(screen.getByRole('button', { name: 'Revoke access' }));
    expect(await screen.findByText('Nothing is connected yet.')).toBeTruthy();
  });

  test('says when the connections cannot be loaded and tries again', async () => {
    status = 500;
    const user = userEvent.setup();
    render(<AgentConnectionsSetting api={API} />);
    const again = await screen.findByRole('button', { name: 'Try again' });
    status = 200;
    await user.click(again);
    expect(await screen.findByTestId('agent-connection')).toBeTruthy();
  });
});
