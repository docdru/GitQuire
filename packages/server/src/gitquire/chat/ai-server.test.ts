import { describe, expect, it } from 'vitest';
import {
  aiServerFromEnv,
  ownAiServerFields,
  ownAiServerFrom,
  privateAiHosts,
  sharedAiKeyFromEnv,
} from './ai-server.ts';
import { checkAiServer, createChatProviders, type Fetch, ProviderError } from './providers.ts';

const SERVER = {
  GITQUIRE_AI_SERVER_URL: 'https://ai.example.org/2/ai/PRODUCT/openai/v1/',
  GITQUIRE_AI_SERVER_MODELS: 'org/big-model=Big model, small:4b',
};

describe('settings of the AI server', () => {
  it('reads the address, the models with optional labels, the name and the answer limit', () => {
    expect(
      aiServerFromEnv({
        ...SERVER,
        GITQUIRE_AI_SERVER_NAME: 'Team AI',
        GITQUIRE_AI_SERVER_MAX_TOKENS: '4000',
      }),
    ).toEqual({
      baseUrl: 'https://ai.example.org/2/ai/PRODUCT/openai/v1',
      label: 'Team AI',
      models: [
        { id: 'org/big-model', label: 'Big model' },
        { id: 'small:4b', label: 'small:4b' },
      ],
      maxTokens: 4000,
    });
  });

  it('is off without an address, and accepts a private one', () => {
    expect(aiServerFromEnv({})).toBeUndefined();
    expect(
      aiServerFromEnv({ ...SERVER, GITQUIRE_AI_SERVER_URL: 'http://ollama:11434/v1' })?.baseUrl,
    ).toBe('http://ollama:11434/v1');
  });

  it.each([
    [{ GITQUIRE_AI_SERVER_KEY: 'k' }, 'GITQUIRE_AI_SERVER_KEY needs GITQUIRE_AI_SERVER_URL'],
    [{ GITQUIRE_AI_SERVER_URL: 'https://ai.example.org/v1' }, 'needs GITQUIRE_AI_SERVER_MODELS'],
    [{ ...SERVER, GITQUIRE_AI_SERVER_URL: 'ai.example.org' }, 'not a valid URL'],
    [{ ...SERVER, GITQUIRE_AI_SERVER_URL: 'file:///etc/passwd' }, 'must start with https://'],
    [{ ...SERVER, GITQUIRE_AI_SERVER_URL: 'https://ai.example.org/v1?key=x' }, 'must not contain'],
    [
      { ...SERVER, GITQUIRE_AI_SERVER_URL: 'https://ai.example.org/v1/chat/completions' },
      'before /chat/completions',
    ],
    [{ ...SERVER, GITQUIRE_AI_SERVER_MODELS: 'two words' }, 'does not fit'],
    [{ ...SERVER, GITQUIRE_AI_SERVER_MODELS: ' , ' }, 'lists no model'],
    [{ ...SERVER, GITQUIRE_AI_SERVER_MAX_TOKENS: '12' }, 'must be a whole number'],
  ])('refuses %j', (env, message) => {
    expect(() => aiServerFromEnv(env)).toThrow(message);
  });

  it('never repeats a password written into the address', () => {
    const env = { ...SERVER, GITQUIRE_AI_SERVER_URL: 'https://me:hunter2@ai.example.org/v1' };
    expect(() => aiServerFromEnv(env)).toThrow(/^(?!.*hunter2).*user name or password/);
  });

  it('tells a shared key, no key and keys of each person apart', () => {
    expect(sharedAiKeyFromEnv({ GITQUIRE_AI_SERVER_KEY: 'abc' })).toEqual({
      kind: 'key',
      key: 'abc',
    });
    expect(sharedAiKeyFromEnv({ GITQUIRE_AI_SERVER_KEY: 'None' })).toEqual({ kind: 'not-needed' });
    expect(sharedAiKeyFromEnv({})).toBeUndefined();
  });
});

const aiServer = { baseUrl: 'http://ollama:11434/v1', label: 'AI', models: [], maxTokens: 50 };
const search = { name: 'search', description: 'Search', inputSchema: { type: 'object' } };
const request = {
  model: 'small:4b',
  system: 'sys',
  messages: [
    { role: 'user' as const, text: 'hi', at: '2027-01-01T09:00:00.000Z' },
    {
      role: 'assistant' as const,
      text: '',
      toolCalls: [{ id: 'functions.search:0', name: 'search', input: {} }],
      at: '2027-01-01T09:00:00.000Z',
    },
    {
      role: 'tool' as const,
      results: [{ id: 'functions.search:0', name: 'search', output: 'x', isError: false }],
      at: '2027-01-01T09:00:00.000Z',
    },
  ],
  tools: [search],
  maxTokens: 100,
};

function stream(...chunks: unknown[]): Response {
  const text = [...chunks.map((chunk) => JSON.stringify(chunk)), '[DONE]']
    .map((data) => `data: ${data}\n\n`)
    .join('');
  return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
}

const refusal = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function answering(response: () => Response) {
  const calls: { url: string; init: RequestInit; body: Record<string, unknown> }[] = [];
  const doFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: init.body ? JSON.parse(String(init.body)) : {} });
    return response();
  }) as unknown as Fetch;
  return { calls, providers: createChatProviders({ fetch: doFetch, aiServer }) };
}

describe('chatting through the AI server', () => {
  const toolCall = () =>
    stream(
      { choices: [{ index: 0, delta: { role: 'assistant', content: null } }] },
      { choices: [{ index: 0, delta: { reasoning_content: 'Let me see' } }] },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { name: 'search', arguments: '{"q' } }] },
          },
        ],
      },
      {
        choices: [
          {
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { arguments: 'uery":"a"}' } }] },
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
    );

  it('streams tool calls, also when the server gives them no id, and counts tokens', async () => {
    const { calls, providers } = answering(toolCall);
    const turn = await providers.turn('custom', 'k', request);
    expect(turn.toolCalls).toEqual([
      { id: expect.stringMatching(/^.{9}$/), name: 'search', input: { query: 'a' } },
    ]);
    expect(turn).toMatchObject({
      text: '',
      stopReason: 'tool_use',
      usage: { inputTokens: 7, outputTokens: 3 },
    });
    expect(calls[0]?.url).toBe('http://ollama:11434/v1/chat/completions');
    expect(calls[0]?.init.redirect).toBe('error');
    expect(calls[0]?.init.headers).toMatchObject({ authorization: 'Bearer k' });
    expect(calls[0]?.body).toMatchObject({
      model: 'small:4b',
      max_tokens: 50,
      stream_options: { include_usage: true },
      tool_choice: 'auto',
    });
  });

  it('sends no Authorization header when the server needs no key', async () => {
    const { calls, providers } = answering(toolCall);
    await providers.turn('custom', '', request);
    expect(calls[0]?.init.headers).not.toHaveProperty('authorization');
  });

  it('keeps tool call ids, except for Mistral models, which accept only their own form', async () => {
    const { calls, providers } = answering(toolCall);
    await providers.turn('custom', 'k', request);
    await providers.turn('custom', 'k', { ...request, model: 'mistralai/Mistral-Small' });
    const ids = calls.map(
      ({ body }) => (body.messages as { tool_call_id?: string }[]).at(-1)?.tool_call_id,
    );
    expect(ids).toEqual(['functions.search:0', expect.stringMatching(/^[A-Za-z0-9]{9}$/)]);
  });

  it.each([
    [400, { error: { message: 'registry.ollama.ai/library/gemma:2b does not support tools' } }],
    [
      400,
      {
        object: 'error',
        message:
          '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set',
      },
    ],
    [500, { error: { message: 'tools param requires --jinja flag' } }],
  ])('says so when the server refuses tools (%i %j)', async (status, body) => {
    const { providers } = answering(() => refusal(status, body));
    await expect(providers.turn('custom', 'k', request)).rejects.toMatchObject({
      code: 'no-tool-calls',
      message: expect.stringContaining('"small:4b" cannot use the wiki tools'),
    });
  });

  it('says so when the model writes the tool call as text, and still counts the tokens', async () => {
    const { providers } = answering(() =>
      stream(
        {
          choices: [
            {
              index: 0,
              delta: { content: 'Sure.\n<tool_call>{"name":"search"}</tool_call>' },
              finish_reason: 'stop',
            },
          ],
        },
        { choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } },
      ),
    );
    const counted: unknown[] = [];
    const failure = await providers
      .turn('custom', 'k', { ...request, onUnfinishedUsage: (usage) => counted.push(usage) })
      .catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ProviderError);
    expect(failure).toMatchObject({ code: 'no-tool-calls' });
    expect(counted).toEqual([{ inputTokens: 7, outputTokens: 3 }]);
  });

  it('lets an answer explain tool calls in a code block', async () => {
    const text = 'Like this:\n```\n<tool_call>{}</tool_call>\n```\nor `<tool_call>`.';
    const { providers } = answering(() =>
      stream({ choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] }),
    );
    expect((await providers.turn('custom', 'k', request)).text).toBe(text);
  });

  it('shows the reason from an error with a code and a description', async () => {
    const { providers } = answering(() =>
      refusal(401, { result: 'error', error: { code: 'x', description: 'Token expired' } }),
    );
    await expect(providers.turn('custom', 'k', request)).rejects.toMatchObject({
      code: 'invalid-key',
      message: 'Token expired',
    });
  });

  it('checks a key against the model list, and accepts a server without one', async () => {
    const refused = answering(() => refusal(401, {}));
    await expect(refused.providers.checkKey('custom', 'k')).rejects.toMatchObject({
      code: 'invalid-key',
    });
    expect(refused.calls[0]?.url).toBe('http://ollama:11434/v1/models');
    await expect(
      answering(() => refusal(404, {})).providers.checkKey('custom', 'k'),
    ).resolves.toBeUndefined();
  });
});

describe('an AI server a person enters', () => {
  const given = { url: ' https://ai.example.org/v1/ ', models: 'org/small:4b=Small, big' };

  it('reads the fields and gives them back for editing', () => {
    const server = ownAiServerFrom({ ...given, maxTokens: '4000' });
    expect(server).toEqual({
      baseUrl: 'https://ai.example.org/v1',
      label: 'My AI server',
      models: [
        { id: 'org/small:4b', label: 'Small' },
        { id: 'big', label: 'big' },
      ],
      maxTokens: 4000,
    });
    expect(ownAiServerFrom(ownAiServerFields(server))).toEqual(server);
  });

  it.each([
    [{ models: 'a' }, 'Enter the address'],
    [{ url: given.url }, 'at least one model'],
    [{ ...given, url: 'https://u:hunter2@ai.example.org' }, 'user name or password'],
    [{ ...given, url: 'file:///etc/passwd' }, 'must start with'],
    [{ ...given, maxTokens: '3' }, 'whole number'],
    [{ ...given, models: Array.from({ length: 21 }, (_, i) => `m${i}`).join() }, 'at most 20'],
  ])('refuses %j without naming a server setting', (fields, message) => {
    expect(() => ownAiServerFrom(fields)).toThrow(message);
    expect(() => ownAiServerFrom(fields)).toThrow(/^(?!.*GITQUIRE_)(?!.*hunter2)/);
  });
});

describe('GITQUIRE_AI_SERVER_HOSTS', () => {
  it('ties a host to its port, or to 443 and 80', () => {
    const hosts = privateAiHosts({
      GITQUIRE_AI_SERVER_HOSTS: 'Ollama:11434, ai.internal.example,',
    });
    expect([...hosts]).toEqual([
      'ollama:11434',
      'ai.internal.example:443',
      'ai.internal.example:80',
    ]);
    expect(privateAiHosts({}).size).toBe(0);
  });

  it.each(['10.0.0.5', 'localhost:11434', 'http://ollama', 'ollama:0', 'ollama:99999', '[::1]:80'])(
    'refuses %s',
    (entry) => {
      expect(() => privateAiHosts({ GITQUIRE_AI_SERVER_HOSTS: entry })).toThrow('host names');
    },
  );
});

describe('the check before saving', () => {
  const server = {
    baseUrl: 'https://ai.example.org/v1',
    label: 'Mine',
    models: [{ id: 'small', label: 'Small' }],
  };
  const check = (response: () => Response) =>
    checkAiServer((async () => response()) as unknown as Fetch, server, 'k');
  const choice = (delta: unknown, finish_reason: string) => ({
    choices: [{ delta, finish_reason }],
  });

  it('tells whether the model calls tools', async () => {
    const call = { index: 0, id: 'a', function: { name: 'search', arguments: '{}' } };
    expect(await check(() => stream(choice({ tool_calls: [call] }, 'tool_calls')))).toBe('ok');
    expect(await check(() => stream(choice({ content: 'Hi' }, 'stop')))).toBe('no-tool-calls');
    expect(await check(() => stream(choice({ content: 'Hm' }, 'length')))).toBe('unchecked');
  });

  it('lets passing trouble through, but not a wrong key, model or address', async () => {
    expect(await check(() => refusal(429, {}))).toBe('unchecked');
    await expect(check(() => refusal(401, {}))).rejects.toMatchObject({ code: 'invalid-key' });
    await expect(check(() => refusal(404, {}))).rejects.toMatchObject({
      code: 'model-unavailable',
    });
    await expect(check(() => new Response('<html></html>'))).rejects.toThrow('/v1');
  });
});
