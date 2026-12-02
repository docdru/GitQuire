import { sharedExtensions } from '@gitquire/core';
import { getSchema, type JSONContent } from '@tiptap/core';
import { updateYFragment, yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { AGENT_WRITE_ORIGIN } from './agent-sessions.ts';
import { composeAndWriteRawBody } from './bridge-intake.ts';
import { mdManager } from './md-manager.ts';
import {
  type BridgeSettleMode,
  getBridgeSettleController,
  getPreDrainController,
  setupServerObservers,
} from './server-observers.ts';

const schema = getSchema(sharedExtensions);
const SEEDS = Number(process.env.GQ_BRIDGE_EQUIVALENCE_SEEDS ?? '2000');
const GROUPS = 20;
const CONNECTION = { source: 'connection' };
const START =
  '# Notes\n\nFirst paragraph here.\n\nSecond paragraph with **bold** text.\n\n- one\n- two\n';

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Server {
  doc: Y.Doc;
  mode: BridgeSettleMode;
  detach: () => void;
}

function seedState(): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const detach = setupServerObservers({
    doc,
    xmlFragment: doc.getXmlFragment('default'),
    ytext: doc.getText('source'),
    mdManager,
    schema,
    bridgeSettle: 'message',
  });
  doc.transact(() => doc.getText('source').insert(0, START), CONNECTION);
  const state = Y.encodeStateAsUpdate(doc);
  detach();
  return state;
}

function server(state: Uint8Array, mode: BridgeSettleMode): Server {
  const doc = new Y.Doc();
  doc.clientID = 2;
  Y.applyUpdate(doc, state);
  const detach = setupServerObservers({
    doc,
    xmlFragment: doc.getXmlFragment('default'),
    ytext: doc.getText('source'),
    mdManager,
    schema,
    docName: `equivalence-${mode}`,
    bridgeSettle: mode,
  });
  return { doc, mode, detach };
}

interface Client {
  doc: Y.Doc;
  kind: 'editor' | 'source';
  sent: Uint8Array[];
  heard: Map<Client, number>;
  heardServer: number;
}

interface World {
  server: Server;
  serverSent: Uint8Array[];
  clients: Client[];
  delivered: Map<Client, number>;
  outbox: Uint8Array[];
}

function client(state: Uint8Array, id: number, kind: Client['kind']): Client {
  const doc = new Y.Doc();
  doc.clientID = id;
  Y.applyUpdate(doc, state, 'peer');
  const sent: Uint8Array[] = [];
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'peer') sent.push(update);
  });
  return { doc, kind, sent, heard: new Map(), heardServer: 0 };
}

function world(state: Uint8Array, mode: BridgeSettleMode, kinds: Client['kind'][]): World {
  const s = server(state, mode);
  const serverSent: Uint8Array[] = [];
  s.doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== CONNECTION) serverSent.push(update);
  });
  return {
    server: s,
    serverSent,
    clients: kinds.map((kind, i) => client(state, 10 + i, kind)),
    delivered: new Map(),
    outbox: [],
  };
}

function hear(from: Client, to: Client): void {
  const start = to.heard.get(from) ?? 0;
  for (const update of from.sent.slice(start)) Y.applyUpdate(to.doc, update, 'peer');
  to.heard.set(from, from.sent.length);
}

function hearServer(w: World, c: Client): void {
  for (const update of w.serverSent.slice(c.heardServer)) Y.applyUpdate(c.doc, update, 'peer');
  c.heardServer = w.serverSent.length;
}

function collect(w: World): void {
  for (const c of w.clients) {
    const from = w.delivered.get(c) ?? 0;
    w.outbox.push(...c.sent.slice(from));
    w.delivered.set(c, c.sent.length);
  }
}

type Draws = () => number;

function draws(values: number[]): Draws {
  let i = 0;
  return () => values[i++ % values.length] ?? 0;
}

const WORDS = [
  'alpha',
  'beta',
  'gamma',
  'delta',
  'quick',
  'brown',
  'fox',
  'jumps',
  'über',
  'naïve',
];

function words(d: Draws, count: number): string {
  return Array.from({ length: count }, () => WORDS[Math.floor(d() * WORDS.length)]).join(' ');
}

function textNodes(node: JSONContent, found: JSONContent[] = []): JSONContent[] {
  if (typeof node.text === 'string') found.push(node);
  for (const child of node.content ?? []) textNodes(child, found);
  return found;
}

function editTree(c: Client, d: Draws, target?: number): void {
  const fragment = c.doc.getXmlFragment('default');
  const json = yXmlFragmentToProseMirrorRootNode(fragment, schema).toJSON() as JSONContent;
  const blocks = json.content ?? [];
  const pick = d();
  if (target !== undefined || pick < 0.5) {
    const texts = textNodes(blocks[target ?? Math.floor(d() * blocks.length)] ?? json);
    const node = texts[Math.floor(d() * texts.length)];
    if (node?.text !== undefined) {
      const at = Math.floor(d() * (node.text.length + 1));
      node.text = `${node.text.slice(0, at)} ${words(d, 1)}${node.text.slice(at)}`;
    } else {
      blocks.push({ type: 'paragraph', content: [{ type: 'text', text: words(d, 3) }] });
    }
  } else if (pick < 0.75 || blocks.length < 3) {
    const at = Math.floor(d() * (blocks.length + 1));
    blocks.splice(at, 0, { type: 'paragraph', content: [{ type: 'text', text: words(d, 4) }] });
  } else {
    blocks.splice(Math.floor(d() * blocks.length), 1);
  }
  json.content = blocks;
  c.doc.transact(() => {
    updateYFragment(c.doc, fragment, schema.nodeFromJSON(json), {
      mapping: new Map(),
      isOMark: new Map(),
    });
  }, 'local');
}

function editText(c: Client, d: Draws): void {
  const ytext = c.doc.getText('source');
  const text = ytext.toString();
  const pick = d();
  c.doc.transact(() => {
    if (pick < 0.2) {
      if (text.startsWith('---\n')) ytext.insert(4, `k${Math.floor(d() * 100)}: ${words(d, 1)}\n`);
      else ytext.insert(0, `---\ntitle: ${words(d, 2)}\n---\n`);
    } else if (pick < 0.65 || text.length < 20) {
      const at = Math.floor(d() * (text.length + 1));
      ytext.insert(at, d() < 0.3 ? `\n\n${words(d, 3)}\n` : ` ${words(d, 1)}`);
    } else {
      const from = Math.floor(d() * text.length);
      ytext.delete(from, Math.min(text.length - from, 1 + Math.floor(d() * 12)));
    }
  }, 'local');
}

function agentWrite(s: Server, text: string): void {
  const ytext = s.doc.getText('source');
  getPreDrainController(s.doc)?.preDrain({ kind: 'agent-write', writeKind: 'append' });
  const current = ytext.toString();
  s.doc.transact(() => {
    composeAndWriteRawBody(s.doc, `${current.replace(/\n*$/, '\n')}\n${text}\n`, 'agent');
  }, AGENT_WRITE_ORIGIN);
}

function settledTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function finalState(s: Server): { markdown: string; tree: string } {
  return {
    markdown: s.doc.getText('source').toString(),
    tree: JSON.stringify(
      yXmlFragmentToProseMirrorRootNode(s.doc.getXmlFragment('default'), schema).toJSON(),
    ),
  };
}

async function deliver(base: World, batched: World, count: number): Promise<void> {
  for (const update of base.outbox.splice(0, count))
    Y.applyUpdate(base.server.doc, update, CONNECTION);
  const updates = batched.outbox.splice(0, count);
  const controller = getBridgeSettleController(batched.server.doc);
  for (const update of updates) {
    controller?.beforeIncomingUpdate(update);
    Y.applyUpdate(batched.server.doc, update, CONNECTION);
  }
  await settledTurn();
}

function compare(seed: number, step: string, base: World, batched: World): void {
  const expected = finalState(base.server);
  const actual = finalState(batched.server);
  if (actual.markdown !== expected.markdown || actual.tree !== expected.tree) {
    throw new Error(
      `seed ${seed} (${step}): settling per turn differs from settling per message\n--- per message\n${expected.markdown}\n--- per turn\n${actual.markdown}`,
    );
  }
}

async function runSeed(seed: number, state: Uint8Array): Promise<void> {
  const next = random(seed);
  const withSource = next() < 0.6;
  const kinds: Client['kind'][] = withSource
    ? ['editor', 'editor', 'source']
    : ['editor', 'editor'];
  const base = world(state, 'message', kinds);
  const batched = world(state, 'turn', kinds);
  const both = [base, batched];
  try {
    const steps = 12 + Math.floor(next() * 14);
    for (let step = 0; step < steps; step++) {
      vi.setSystemTime(Date.UTC(2026, 11, 2) + seed * 1000 + step * 50);
      const values = Array.from({ length: 16 }, next);
      const pick = next();
      if (pick < 0.08) {
        await deliver(base, batched, base.outbox.length);
        for (const w of both) agentWrite(w.server, `Agent paragraph ${seed}-${step}.`);
      } else if (pick < 0.16) {
        const paragraph = Math.floor(next() * 2);
        for (const w of both) {
          editTree(w.clients[0] as Client, draws(values), paragraph);
          editTree(w.clients[1] as Client, draws(values.slice(8)), paragraph);
        }
      } else if (pick < 0.3) {
        const from = Math.floor(next() * kinds.length);
        const to = Math.floor(next() * kinds.length);
        if (from !== to)
          for (const w of both) hear(w.clients[from] as Client, w.clients[to] as Client);
      } else {
        const index = Math.floor(next() * kinds.length);
        for (const w of both) {
          const c = w.clients[index] as Client;
          if (c.kind === 'source') editText(c, draws(values));
          else editTree(c, draws(values));
        }
      }
      for (const w of both) collect(w);
      if (base.outbox.length !== batched.outbox.length) {
        throw new Error(`seed ${seed}: the two worlds sent different numbers of updates`);
      }
      if (base.outbox.length > 0 && next() < 0.45) {
        await deliver(base, batched, 1 + Math.floor(next() * base.outbox.length));
        compare(seed, `step ${step}`, base, batched);
        if (next() < 0.5) {
          const index = Math.floor(next() * kinds.length);
          for (const w of both) hearServer(w, w.clients[index] as Client);
        }
      }
    }
    for (const w of both) collect(w);
    await deliver(base, batched, base.outbox.length);
    compare(seed, 'end', base, batched);
  } finally {
    base.server.detach();
    batched.server.detach();
  }
}

describe('settling once per turn gives the same page as settling once per message', () => {
  let state: Uint8Array;
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    state = seedState();
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const perGroup = Math.ceil(SEEDS / GROUPS);
  for (let group = 0; group < GROUPS; group++) {
    const first = group * perGroup;
    const last = Math.min(SEEDS, first + perGroup);
    if (first >= last) continue;
    test(`seeds ${first} to ${last - 1}`, { timeout: 600_000 }, async () => {
      const failures: string[] = [];
      for (let seed = first; seed < last; seed++) {
        try {
          await runSeed(seed, state);
        } catch (err) {
          failures.push(err instanceof Error ? err.message : String(err));
          if (failures.length >= 3) break;
        }
      }
      expect(failures).toEqual([]);
    });
  }
});
