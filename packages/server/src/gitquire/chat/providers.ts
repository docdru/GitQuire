import { createHash, randomUUID } from 'node:crypto';
import type { AiServer } from './ai-server.ts';
import type { ChatMessage, ChatUsage, ToolCall } from './history.ts';
import type { ChatProvider } from './models.ts';

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

interface ProviderTurnRequest {
  model: string;
  system: string;
  messages: readonly ChatMessage[];
  tools: readonly ToolSpec[];
  maxTokens: number;
  signal?: AbortSignal;
  onText?: (delta: string) => void;
  onUnfinishedUsage?: (usage: ChatUsage) => void;
  dropRejectedThinking?: boolean;
}

type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'context_full' | 'other';

export interface ProviderTurn {
  text: string;
  toolCalls: ToolCall[];
  usage: ChatUsage;
  stopReason: StopReason;
  claudeContent?: unknown[];
  thinkingRejection?: string;
}

export type ProviderErrorCode =
  | 'context-too-long'
  | 'invalid-key'
  | 'no-credit'
  | 'spend-limit'
  | 'rate-limited'
  | 'overloaded'
  | 'model-unavailable'
  | 'no-tool-calls'
  | 'bad-request'
  | 'address-not-allowed'
  | 'network'
  | 'unexpected';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status: number | undefined;
  constructor(code: ProviderErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
  }
}

export type Fetch = typeof fetch;

export interface ProviderEndpoints {
  anthropic: string;
  mistral: string;
}

const DEFAULT_ENDPOINTS: ProviderEndpoints = {
  anthropic: 'https://api.anthropic.com',
  mistral: 'https://api.mistral.ai',
};

const ANTHROPIC_VERSION = '2023-06-01';
const THINKING_BINDING_BETA = 'thinking-binding-controls-2026-08-01';
const MAX_ERROR_DETAIL = 600;

function isThinkingRejection(err: unknown): err is ProviderError {
  return (
    err instanceof ProviderError &&
    err.status === 400 &&
    err.message.includes('bound to a different conversation')
  );
}

function pageNote(page: string | undefined): string {
  return page === undefined ? '' : `[I am looking at the page "${page}".]\n\n`;
}

function errorDetail(body: unknown): string {
  if (typeof body !== 'object' || body === null) return '';
  const record = body as Record<string, unknown>;
  const nested = record.error;
  if (typeof nested === 'object' && nested !== null) {
    const message = (nested as Record<string, unknown>).message;
    if (typeof message === 'string') return message.slice(0, MAX_ERROR_DETAIL);
    const description = (nested as Record<string, unknown>).description;
    if (typeof description === 'string') return description.slice(0, MAX_ERROR_DETAIL);
  }
  for (const key of ['message', 'detail', 'error']) {
    const value = record[key];
    if (typeof value === 'string') return value.slice(0, MAX_ERROR_DETAIL);
  }
  return '';
}

export function classifyProviderFailure(status: number, detail: string): ProviderErrorCode {
  const text = detail.toLowerCase();
  if (status === 401) return 'invalid-key';
  if (
    /prompt is too long|context (length|window|size)|too many tokens|maximum context/.test(text) &&
    status >= 400 &&
    status < 500
  ) {
    return 'context-too-long';
  }
  if (text.includes('credit balance') || text.includes('insufficient') || status === 402) {
    return 'no-credit';
  }
  if (
    text.includes('spend limit') ||
    text.includes('spending limit') ||
    text.includes('usage limit')
  ) {
    return 'spend-limit';
  }
  if (status === 429) return 'rate-limited';
  if (status === 529 || status === 503 || status === 502) return 'overloaded';
  if (
    status === 404 ||
    (text.includes('model') && /not found|does not exist|invalid model|unknown model/.test(text))
  ) {
    return 'model-unavailable';
  }
  if (status === 403) return 'invalid-key';
  if (status >= 400 && status < 500) return 'bad-request';
  return 'unexpected';
}

async function post(
  doFetch: Fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal | undefined,
  redirect: RequestRedirect = 'follow',
): Promise<Response> {
  let response: Response;
  try {
    response = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
      redirect,
    });
  } catch (err) {
    if (signal?.aborted || err instanceof ProviderError) throw err;
    throw new ProviderError('network', 'The AI provider could not be reached.');
  }
  if (!response.ok) {
    const parsed: unknown = await response.json().catch(() => undefined);
    const detail = errorDetail(parsed);
    throw new ProviderError(
      classifyProviderFailure(response.status, detail),
      detail || `The AI provider answered with HTTP ${response.status}.`,
      response.status,
    );
  }
  return response;
}

function isEventStream(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('text/event-stream');
}

interface StreamEvent {
  event: string | undefined;
  data: string;
}

async function* readEventStream(
  response: Response,
  signal: AbortSignal | undefined,
): AsyncGenerator<StreamEvent> {
  const body = response.body;
  if (body === null) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let carry = '';
  let finished = false;
  const parse = (chunk: string): StreamEvent | undefined => {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of chunk.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    return data.length === 0 ? undefined : { event, data: data.join('\n') };
  };
  try {
    while (true) {
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new ProviderError('network', 'The connection to the AI provider was lost.');
      }
      if (read.done) {
        finished = true;
        break;
      }
      let text = carry + decoder.decode(read.value, { stream: true });
      carry = text.endsWith('\r') ? '\r' : '';
      if (carry !== '') text = text.slice(0, -1);
      buffer += text.replace(/\r\n?/g, '\n');
      let split = buffer.indexOf('\n\n');
      while (split !== -1) {
        const parsed = parse(buffer.slice(0, split));
        buffer = buffer.slice(split + 2);
        if (parsed !== undefined) yield parsed;
        split = buffer.indexOf('\n\n');
      }
    }
    const rest = parse(
      `${buffer}${carry === '' ? '' : '\n'}${decoder.decode().replace(/\r\n?/g, '\n')}`,
    );
    if (rest !== undefined) yield rest;
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function endedEarly(): ProviderError {
  return new ProviderError(
    'network',
    'The connection to the AI provider ended before the answer was complete.',
  );
}

function parseData(data: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function streamError(record: Record<string, unknown>): ProviderError {
  const detail = errorDetail(record);
  const nested = (record.error ?? {}) as Record<string, unknown>;
  const type = typeof nested.type === 'string' ? nested.type : '';
  const status =
    type === 'overloaded_error'
      ? 529
      : type === 'rate_limit_error'
        ? 429
        : type === 'api_error'
          ? 500
          : 400;
  return new ProviderError(
    classifyProviderFailure(status, detail),
    detail || 'The AI provider stopped the answer with an error.',
    status,
  );
}

function mergeAdjacent<T extends { role: string; content: unknown[] }>(messages: T[]): T[] {
  const out: T[] = [];
  for (const message of messages) {
    const last = out.at(-1);
    if (last !== undefined && last.role === message.role) {
      last.content.push(...message.content);
    } else {
      out.push({ ...message, content: [...message.content] });
    }
  }
  return out;
}

function withCacheBreakpoint(messages: unknown[]): unknown[] {
  const last = messages.at(-1) as { role: string; content: Record<string, unknown>[] } | undefined;
  if (last === undefined || last.content.length === 0) return messages;
  const blocks = [...last.content];
  const tail = blocks.at(-1) as Record<string, unknown>;
  if (tail.type === 'thinking' || tail.type === 'redacted_thinking') return messages;
  blocks[blocks.length - 1] = { ...tail, cache_control: { type: 'ephemeral' } };
  return [...messages.slice(0, -1), { ...last, content: blocks }];
}

function isThinking(block: unknown): boolean {
  const type = (block as { type?: unknown } | null)?.type;
  return type === 'thinking' || type === 'redacted_thinking';
}

export function toAnthropicMessages(messages: readonly ChatMessage[]): unknown[] {
  const converted: { role: 'user' | 'assistant'; content: unknown[] }[] = [];
  let lastUser = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user') lastUser = index;
  });
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user') {
      converted.push({
        role: 'user',
        content: [{ type: 'text', text: `${pageNote(message.page)}${message.text}` }],
      });
    } else if (message.role === 'assistant') {
      if (message.claudeContent !== undefined && message.claudeContent.length > 0) {
        const content =
          index < lastUser
            ? message.claudeContent.filter((block) => !isThinking(block))
            : [...message.claudeContent];
        if (content.length > 0) converted.push({ role: 'assistant', content });
        continue;
      }
      const content: unknown[] = [];
      if (message.text.trim() !== '') content.push({ type: 'text', text: message.text });
      for (const call of message.toolCalls) {
        content.push({
          type: 'tool_use',
          id: anthropicToolId(call.id),
          name: call.name,
          input: call.input,
        });
      }
      if (content.length > 0) converted.push({ role: 'assistant', content });
    } else {
      converted.push({
        role: 'user',
        content: message.results.map((result) => ({
          type: 'tool_result',
          tool_use_id: anthropicToolId(result.id),
          content: result.output,
          ...(result.isError ? { is_error: true } : {}),
        })),
      });
    }
  }
  return mergeAdjacent(converted);
}

function anthropicToolId(id: string): string {
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : `t_${shortHash(id, 24)}`;
}

function shortHash(value: string, length: number): string {
  return createHash('sha256')
    .update(value)
    .digest('base64')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, length);
}

export function mistralToolId(id: string): string {
  return /^[A-Za-z0-9]{9}$/.test(id) ? id : shortHash(id, 9);
}

export function toMistralMessages(
  system: string,
  messages: readonly ChatMessage[],
  toolId: (id: string) => string = mistralToolId,
): unknown[] {
  const out: { role: string }[] = [{ role: 'system', content: system } as { role: string }];
  for (const message of messages) {
    if (message.role === 'user') {
      if (out.at(-1)?.role === 'tool')
        out.push({ role: 'assistant', content: '…' } as { role: string });
      out.push({ role: 'user', content: `${pageNote(message.page)}${message.text}` } as {
        role: string;
      });
    } else if (message.role === 'assistant') {
      if (message.text.trim() === '' && message.toolCalls.length === 0) continue;
      out.push({
        role: 'assistant',
        content: message.text,
        ...(message.toolCalls.length > 0
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: toolId(call.id),
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.input) },
              })),
            }
          : {}),
      } as { role: string });
    } else {
      for (const result of message.results) {
        out.push({
          role: 'tool',
          tool_call_id: toolId(result.id),
          name: result.name,
          content: result.isError ? `Error: ${result.output}` : result.output,
        } as { role: string });
      }
    }
  }
  return out;
}

function newToolId(): string {
  return shortHash(randomUUID(), 9);
}

function parseInput(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {}
  }
  return {};
}

const number = (value: unknown) => (typeof value === 'number' ? value : 0);

function anthropicStop(stop: unknown): StopReason {
  return stop === 'tool_use'
    ? 'tool_use'
    : stop === 'max_tokens'
      ? 'max_tokens'
      : stop === 'model_context_window_exceeded'
        ? 'context_full'
        : stop === 'end_turn' || stop === 'stop_sequence'
          ? 'end'
          : 'other';
}

function anthropicFromContent(
  content: readonly Record<string, unknown>[],
  usage: Record<string, unknown>,
  stop: unknown,
): ProviderTurn {
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') text += block.text;
    if (
      block.type === 'tool_use' &&
      typeof block.id === 'string' &&
      typeof block.name === 'string'
    ) {
      toolCalls.push({ id: block.id, name: block.name, input: parseInput(block.input) });
    }
  }
  return {
    text,
    toolCalls,
    claudeContent: [...content],
    usage: {
      inputTokens:
        number(usage.input_tokens) +
        number(usage.cache_creation_input_tokens) +
        number(usage.cache_read_input_tokens),
      outputTokens: number(usage.output_tokens),
    },
    stopReason: anthropicStop(stop),
  };
}

async function anthropicFromStream(
  response: Response,
  request: ProviderTurnRequest,
): Promise<ProviderTurn> {
  const blocks: Record<string, unknown>[] = [];
  const partialJson = new Map<number, string>();
  const usage: Record<string, unknown> = {};
  let stop: unknown;
  let complete = false;
  try {
    for await (const { data } of readEventStream(response, request.signal)) {
      const record = parseData(data);
      if (record === undefined) continue;
      switch (record.type) {
        case 'message_start': {
          const message = (record.message ?? {}) as Record<string, unknown>;
          Object.assign(usage, (message.usage ?? {}) as Record<string, unknown>);
          break;
        }
        case 'content_block_start': {
          const index = number(record.index);
          const block = { ...((record.content_block ?? {}) as Record<string, unknown>) };
          if (block.type === 'tool_use') block.input = {};
          blocks[index] = block;
          break;
        }
        case 'content_block_delta': {
          const index = number(record.index);
          const block = blocks[index];
          const delta = (record.delta ?? {}) as Record<string, unknown>;
          if (block === undefined) break;
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            block.text = `${typeof block.text === 'string' ? block.text : ''}${delta.text}`;
            if (delta.text !== '') request.onText?.(delta.text);
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            partialJson.set(index, `${partialJson.get(index) ?? ''}${delta.partial_json}`);
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            block.thinking = `${typeof block.thinking === 'string' ? block.thinking : ''}${delta.thinking}`;
          } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
            block.signature = delta.signature;
          }
          break;
        }
        case 'content_block_stop': {
          const index = number(record.index);
          const block = blocks[index];
          const json = partialJson.get(index);
          if (block !== undefined && json !== undefined)
            block.input = parseInput(json === '' ? '{}' : json);
          break;
        }
        case 'message_delta': {
          const delta = (record.delta ?? {}) as Record<string, unknown>;
          if (delta.stop_reason !== undefined) stop = delta.stop_reason;
          const more = (record.usage ?? {}) as Record<string, unknown>;
          for (const [key, value] of Object.entries(more)) {
            if (typeof value === 'number') usage[key] = value;
          }
          break;
        }
        case 'message_stop':
          complete = true;
          break;
        case 'error':
          throw streamError(record);
      }
    }
    if (!complete) throw endedEarly();
  } catch (err) {
    request.onUnfinishedUsage?.(anthropicFromContent([], usage, stop).usage);
    throw err;
  }
  return anthropicFromContent(
    blocks.filter((block) => block !== undefined),
    usage,
    stop,
  );
}

async function anthropicTurn(
  doFetch: Fetch,
  base: string,
  apiKey: string,
  request: ProviderTurnRequest,
): Promise<ProviderTurn> {
  const tools = request.tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
    ...(index === request.tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
  }));
  const send = (dropRejectedThinking: boolean) =>
    post(
      doFetch,
      `${base}/v1/messages`,
      {
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        ...(dropRejectedThinking ? { 'anthropic-beta': THINKING_BINDING_BETA } : {}),
      },
      {
        model: request.model,
        max_tokens: request.maxTokens,
        stream: true,
        ...(dropRejectedThinking
          ? {
              thinking: {
                type: 'adaptive',
                block_binding: { prefix_mismatch_behavior: 'drop_block' },
              },
            }
          : {}),
        system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
        messages: withCacheBreakpoint(toAnthropicMessages(request.messages)),
        ...(tools.length > 0 ? { tools } : {}),
      },
      request.signal,
    );
  let thinkingRejection: string | undefined;
  let response: Response;
  try {
    response = await send(request.dropRejectedThinking === true);
  } catch (err) {
    if (request.dropRejectedThinking === true || !isThinkingRejection(err)) throw err;
    thinkingRejection = err.message;
    response = await send(true);
  }
  const turn = await anthropicTurnFrom(response, request);
  return thinkingRejection === undefined ? turn : { ...turn, thinkingRejection };
}

async function anthropicTurnFrom(
  response: Response,
  request: ProviderTurnRequest,
): Promise<ProviderTurn> {
  if (isEventStream(response)) return anthropicFromStream(response, request);
  const record = ((await response.json().catch(() => undefined)) ?? {}) as Record<string, unknown>;
  const content = (Array.isArray(record.content) ? record.content : []) as Record<
    string,
    unknown
  >[];
  const turn = anthropicFromContent(
    content,
    (record.usage ?? {}) as Record<string, unknown>,
    record.stop_reason,
  );
  if (turn.text !== '') request.onText?.(turn.text);
  return turn;
}

function mistralText(content: unknown): string {
  if (typeof content === 'string') return content;
  let text = '';
  if (Array.isArray(content)) {
    for (const part of content as Record<string, unknown>[]) {
      if (part.type === 'text' && typeof part.text === 'string') text += part.text;
    }
  }
  return text;
}

function mistralStop(finish: unknown, toolCalls: readonly ToolCall[]): StopReason {
  return toolCalls.length > 0 || finish === 'tool_calls'
    ? 'tool_use'
    : finish === 'length'
      ? 'max_tokens'
      : finish === 'stop'
        ? 'end'
        : 'other';
}

function mistralUsage(usage: Record<string, unknown>): ProviderTurn['usage'] {
  return {
    inputTokens: number(usage.prompt_tokens),
    outputTokens: number(usage.completion_tokens),
  };
}

function mistralCallIndex(
  calls: ReadonlyMap<number, { id: string }>,
  raw: Record<string, unknown>,
  position: number,
): number {
  if (typeof raw.index === 'number') return raw.index;
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (id === '') return calls.size === 0 ? position : Math.max(...calls.keys());
  for (const [index, call] of calls) {
    if (call.id === id) return index;
  }
  return calls.size === 0 ? position : Math.max(...calls.keys()) + 1;
}

async function mistralFromStream(
  response: Response,
  request: ProviderTurnRequest,
): Promise<ProviderTurn> {
  let text = '';
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let usage: Record<string, unknown> = {};
  let finish: unknown;
  let sawDone = false;
  try {
    for await (const { data } of readEventStream(response, request.signal)) {
      if (data.trim() === '[DONE]') {
        sawDone = true;
        break;
      }
      const record = parseData(data);
      if (record === undefined) continue;
      if (
        record.object === 'error' ||
        (record.error !== undefined && record.choices === undefined)
      ) {
        throw streamError(record);
      }
      if (typeof record.usage === 'object' && record.usage !== null) {
        usage = record.usage as Record<string, unknown>;
      }
      const choice = (Array.isArray(record.choices) ? record.choices[0] : undefined) as
        | Record<string, unknown>
        | undefined;
      if (choice === undefined) continue;
      if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
        finish = choice.finish_reason;
      }
      const delta = (choice.delta ?? {}) as Record<string, unknown>;
      const piece = mistralText(delta.content);
      if (piece !== '') {
        text += piece;
        request.onText?.(piece);
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const [position, raw] of (delta.tool_calls as Record<string, unknown>[]).entries()) {
          const index = mistralCallIndex(calls, raw, position);
          const fn = (raw.function ?? {}) as Record<string, unknown>;
          const current = calls.get(index) ?? { id: '', name: '', args: '' };
          if (typeof raw.id === 'string' && raw.id !== '') current.id = raw.id;
          if (typeof fn.name === 'string' && fn.name !== '') current.name = fn.name;
          if (typeof fn.arguments === 'string') current.args += fn.arguments;
          else if (typeof fn.arguments === 'object' && fn.arguments !== null) {
            current.args = JSON.stringify(fn.arguments);
          }
          calls.set(index, current);
        }
      }
    }
    if (!sawDone && (finish === undefined || finish === null)) throw endedEarly();
  } catch (err) {
    request.onUnfinishedUsage?.(mistralUsage(usage));
    throw err;
  }
  const toolCalls: ToolCall[] = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => call)
    .filter((call) => call.name !== '')
    .map((call) => ({ id: call.id || newToolId(), name: call.name, input: parseInput(call.args) }));
  return {
    text,
    toolCalls,
    usage: mistralUsage(usage),
    stopReason: mistralStop(finish, toolCalls),
  };
}

interface CompletionsDialect {
  redirect?: RequestRedirect;
  streamOptions?: { include_usage: boolean };
  toolId?: (id: string) => string;
}

async function completionsTurn(
  doFetch: Fetch,
  url: string,
  headers: Record<string, string>,
  request: ProviderTurnRequest,
  dialect: CompletionsDialect = {},
): Promise<ProviderTurn> {
  const response = await post(
    doFetch,
    url,
    headers,
    {
      model: request.model,
      max_tokens: request.maxTokens,
      stream: true,
      ...(dialect.streamOptions === undefined ? {} : { stream_options: dialect.streamOptions }),
      messages: toMistralMessages(request.system, request.messages, dialect.toolId),
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: 'function',
              function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema,
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
    },
    request.signal,
    dialect.redirect,
  );
  if (isEventStream(response)) return mistralFromStream(response, request);
  const record = ((await response.json().catch(() => undefined)) ?? {}) as Record<string, unknown>;
  const choice = (Array.isArray(record.choices) ? record.choices[0] : undefined) as
    | Record<string, unknown>
    | undefined;
  const message = (choice?.message ?? {}) as Record<string, unknown>;
  const text = mistralText(message.content);
  const toolCalls: ToolCall[] = [];
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls as Record<string, unknown>[]) {
      const fn = (call.function ?? {}) as Record<string, unknown>;
      if (typeof fn.name !== 'string') continue;
      const id = typeof call.id === 'string' && call.id !== '' ? call.id : newToolId();
      toolCalls.push({ id, name: fn.name, input: parseInput(fn.arguments) });
    }
  }
  if (text !== '') request.onText?.(text);
  return {
    text,
    toolCalls,
    usage: mistralUsage((record.usage ?? {}) as Record<string, unknown>),
    stopReason: mistralStop(choice?.finish_reason, toolCalls),
  };
}

function bearer(apiKey: string): Record<string, string> {
  return apiKey === '' ? {} : { authorization: `Bearer ${apiKey}` };
}

const TOOLS_REFUSED_RE =
  /does not support (tools|tool|function)|tools? (calls?|calling|use|choice)?\s*(is|are) not supported|support tool use|enable-auto-tool-choice|tool-call-parser|requires --jinja/i;
const WRITTEN_TOOL_CALL_RE =
  /^\s*(<\|?tool_calls?(_begin|_start|s_section_begin)?\|?>|<function=|\[TOOL_CALLS\]|<\|python_tag\|>)/m;
const MISTRAL_MODEL_RE = /mistral|ministral|magistral|codestral|devstral|mixtral/i;

function noToolCalls(model: string, detail: string): ProviderError {
  return new ProviderError(
    'no-tool-calls',
    `"${model}" cannot use the wiki tools on this AI server: ${detail}`,
  );
}

function writesToolCallAsText(text: string): boolean {
  return WRITTEN_TOOL_CALL_RE.test(text.replace(/```[\s\S]*?(```|$)/g, ''));
}

async function aiServerTurn(
  doFetch: Fetch,
  server: AiServer,
  apiKey: string,
  request: ProviderTurnRequest,
): Promise<ProviderTurn> {
  const withTools = request.tools.length > 0;
  let turn: ProviderTurn;
  try {
    turn = await completionsTurn(
      doFetch,
      `${server.baseUrl}/chat/completions`,
      bearer(apiKey),
      { ...request, maxTokens: server.maxTokens ?? request.maxTokens },
      {
        redirect: 'error',
        streamOptions: { include_usage: true },
        toolId: MISTRAL_MODEL_RE.test(request.model) ? mistralToolId : (id) => id,
      },
    );
  } catch (err) {
    if (withTools && err instanceof ProviderError && TOOLS_REFUSED_RE.test(err.message)) {
      throw noToolCalls(request.model, err.message);
    }
    throw err;
  }
  if (withTools && turn.toolCalls.length === 0 && writesToolCallAsText(turn.text)) {
    request.onUnfinishedUsage?.(turn.usage);
    throw noToolCalls(request.model, 'it wrote a tool call as text instead of making it.');
  }
  return turn;
}

const CHECK_TIMEOUT_MS = 45_000;
const CHECK_MAX_TOKENS = 1024;
const CHECK_TOOL: ToolSpec = {
  name: 'search',
  description: 'Search the wiki',
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' } },
    required: ['query'],
  },
};
const PASSING_TROUBLE: ReadonlySet<ProviderErrorCode> = new Set([
  'rate-limited',
  'no-credit',
  'spend-limit',
  'overloaded',
]);

export type AiServerCheck = 'ok' | 'no-tool-calls' | 'unchecked';

export async function checkAiServer(
  doFetch: Fetch,
  server: AiServer,
  apiKey: string,
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<AiServerCheck> {
  const signal = AbortSignal.timeout(timeoutMs);
  let turn: ProviderTurn;
  try {
    turn = await aiServerTurn(
      doFetch,
      { ...server, maxTokens: Math.min(server.maxTokens ?? CHECK_MAX_TOKENS, CHECK_MAX_TOKENS) },
      apiKey,
      {
        model: server.models[0]?.id ?? '',
        system: 'You look things up in a wiki. Always use the tools.',
        messages: [{ role: 'user', text: 'Search the wiki for budget.', at: '' }],
        tools: [CHECK_TOOL],
        maxTokens: CHECK_MAX_TOKENS,
        signal,
      },
    );
  } catch (err) {
    if (signal.aborted) {
      throw new ProviderError('network', 'The AI server did not answer in time.');
    }
    if (err instanceof ProviderError) {
      if (err.code === 'no-tool-calls') return 'no-tool-calls';
      if (PASSING_TROUBLE.has(err.code)) return 'unchecked';
    }
    throw err;
  }
  if (turn.toolCalls.length > 0) return 'ok';
  if (turn.stopReason === 'max_tokens') return 'unchecked';
  if (turn.text === '' && turn.stopReason === 'other') {
    throw new ProviderError(
      'unexpected',
      'The address did not answer like an OpenAI-compatible server. It usually ends in /v1.',
    );
  }
  return 'no-tool-calls';
}

export interface ChatProviders {
  turn(provider: ChatProvider, apiKey: string, request: ProviderTurnRequest): Promise<ProviderTurn>;
  checkKey(provider: ChatProvider, apiKey: string): Promise<void>;
}

export function createChatProviders(
  options: { fetch?: Fetch; endpoints?: Partial<ProviderEndpoints>; aiServer?: AiServer } = {},
): ChatProviders {
  const doFetch = options.fetch ?? fetch;
  const endpoints = { ...DEFAULT_ENDPOINTS, ...options.endpoints };
  const aiServer = (): AiServer => {
    if (options.aiServer === undefined) {
      throw new ProviderError('model-unavailable', 'This server has no AI server of its own.');
    }
    return options.aiServer;
  };
  return {
    async turn(provider, apiKey, request) {
      if (provider === 'custom' || provider === 'own')
        return aiServerTurn(doFetch, aiServer(), apiKey, request);
      return provider === 'claude'
        ? anthropicTurn(doFetch, endpoints.anthropic, apiKey, request)
        : completionsTurn(
            doFetch,
            `${endpoints.mistral}/v1/chat/completions`,
            bearer(apiKey),
            request,
          );
    },
    async checkKey(provider, apiKey) {
      const url =
        provider === 'custom'
          ? `${aiServer().baseUrl}/models`
          : provider === 'claude'
            ? `${endpoints.anthropic}/v1/models`
            : `${endpoints.mistral}/v1/models`;
      const headers: Record<string, string> =
        provider === 'claude'
          ? { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION }
          : bearer(apiKey);
      let response: Response;
      try {
        response = await doFetch(url, {
          headers,
          ...(provider === 'custom' ? { redirect: 'error' as const } : {}),
        });
      } catch {
        throw new ProviderError('network', 'The AI provider could not be reached.');
      }
      if (response.ok) return;
      if (provider === 'custom' && (response.status === 404 || response.status === 405)) return;
      const detail = errorDetail(await response.json().catch(() => undefined));
      throw new ProviderError(
        classifyProviderFailure(response.status, detail),
        detail || `The AI provider answered with HTTP ${response.status}.`,
        response.status,
      );
    },
  };
}
