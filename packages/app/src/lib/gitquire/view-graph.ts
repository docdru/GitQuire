import { DocumentReadSuccessSchema, LinkGraphSuccessSchema } from '@gitquire/core/schemas/api';
import type { GraphData, GraphLink, GraphNode } from '@/components/graph-view-utils';
import { actionItems, buildBoard, filterActionItems } from './board';
import { fetchObjects, filterPages, matchesFilter, type PageObject } from './objects';
import { buildTimeline } from './timeline';
import {
  actionFilterOf,
  boardViewOf,
  parseViewBlock,
  tableViewOf,
  timelineViewOf,
  VIEW_BLOCK_LANGUAGE,
  type ViewSpec,
} from './view-block';

const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;

/**
 * The bodies of the `gitquire-view` fenced blocks in a page, in order. Only
 * top-level fences count, the way the editor reads them.
 */
export function viewBlockSources(markdown: string): string[] {
  const lines = markdown.split('\n');
  const sources: string[] = [];
  let open: { fence: string; isView: boolean; body: string[] } | null = null;
  for (const line of lines) {
    if (open === null) {
      const match = OPEN_FENCE_RE.exec(line);
      if (match === null) continue;
      const fence = match[1] as string;
      const language = (match[2] ?? '').toLowerCase();
      open = { fence, isView: language === VIEW_BLOCK_LANGUAGE, body: [] };
      continue;
    }
    const trimmed = line.trim();
    const char = open.fence[0] as string;
    if (
      trimmed.length >= open.fence.length &&
      [...trimmed].every((c) => c === char) &&
      /^ {0,3}\S/.test(line)
    ) {
      if (open.isView) sources.push(open.body.join('\n'));
      open = null;
      continue;
    }
    open.body.push(line);
  }
  return sources;
}

/** The pages a view lists, in the same way its embed decides them. */
export function pagesOfView(pages: readonly PageObject[], spec: ViewSpec): PageObject[] {
  if (spec.view === 'table') return filterPages(pages, tableViewOf(spec));
  if (spec.view === 'board') {
    const view = boardViewOf(spec);
    const board = buildBoard(pages, view);
    if (board === null) return [];
    return board.columns.flatMap((column) => column.pages);
  }
  if (spec.view === 'timeline') {
    return buildTimeline(pages, timelineViewOf(spec)).flatMap((month) =>
      month.entries.map((entry) => entry.page),
    );
  }
  const scoped = pages.filter((page) => matchesFilter(page, spec.filterKey, spec.filterValue));
  const items = filterActionItems(actionItems(scoped), actionFilterOf(spec));
  const wanted = new Set(items.map((item) => item.docName));
  return scoped.filter((page) => wanted.has(page.docName));
}

/** All pages listed by the view blocks in a page's Markdown, without the page itself. */
export function viewMembers(
  markdown: string,
  pages: readonly PageObject[],
  viewDocName: string,
): PageObject[] {
  const members = new Map<string, PageObject>();
  for (const source of viewBlockSources(markdown)) {
    for (const page of pagesOfView(pages, parseViewBlock(source))) {
      if (page.docName !== viewDocName) members.set(page.docName, page);
    }
  }
  return [...members.values()];
}

function docNode(page: { docName: string; title: string }): GraphNode {
  return {
    kind: 'doc',
    id: page.docName,
    docName: page.docName,
    label: page.title,
    anchor: null,
    cluster: null,
    category: null,
    tags: null,
  };
}

function linkKey(link: GraphLink): string {
  return `${link.source}\u0000${link.target}`;
}

/**
 * The graph of a page with views: its usual neighbourhood, plus every page its
 * views list, joined to it, plus the links between those pages and their
 * links out to the web. Listed pages that link nowhere still show.
 */
export function viewGraph({
  viewDocName,
  viewTitle,
  members,
  neighbourhood,
  full,
}: {
  viewDocName: string;
  viewTitle: string;
  members: readonly PageObject[];
  neighbourhood: GraphData;
  full: GraphData;
}): GraphData {
  const nodes = new Map<string, GraphNode>();
  const links = new Map<string, GraphLink>();
  for (const node of neighbourhood.nodes) nodes.set(node.id, node);
  for (const link of neighbourhood.links) links.set(linkKey(link), link);

  const fullNodes = new Map(full.nodes.map((node) => [node.id, node]));
  const inView = new Set([viewDocName, ...members.map((page) => page.docName)]);
  for (const page of members) {
    if (!nodes.has(page.docName)) {
      nodes.set(page.docName, fullNodes.get(page.docName) ?? docNode(page));
    }
  }
  if (!nodes.has(viewDocName)) {
    const self = fullNodes.get(viewDocName) ?? docNode({ docName: viewDocName, title: viewTitle });
    nodes.set(viewDocName, self);
  }

  for (const link of full.links) {
    if (!inView.has(link.source)) continue;
    const target = fullNodes.get(link.target);
    const toMember = inView.has(link.target);
    const toWeb = target?.kind === 'external';
    if (!toMember && !toWeb) continue;
    if (toWeb && target !== undefined && !nodes.has(target.id)) nodes.set(target.id, target);
    links.set(linkKey(link), link);
  }

  for (const page of members) {
    const link = { source: viewDocName, target: page.docName };
    links.set(linkKey(link), link);
  }

  return { nodes: [...nodes.values()], links: [...links.values()] };
}

async function readJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} failed: ${res.status}`);
  return res.json();
}

function baseName(docName: string): string {
  return docName.slice(docName.lastIndexOf('/') + 1);
}

/**
 * The graph for a page that holds views, or `null` when the page has no view
 * block (the caller keeps its usual neighbourhood then). Any failure on the way
 * also gives `null`, so a broken view never breaks the graph.
 */
export async function loadViewGraph(
  viewDocName: string,
  neighbourhood: GraphData,
): Promise<GraphData | null> {
  try {
    const document = DocumentReadSuccessSchema.parse(
      await readJson(`/api/document?docName=${encodeURIComponent(viewDocName)}`),
    );
    if (!document.content.includes(VIEW_BLOCK_LANGUAGE)) return null;
    if (viewBlockSources(document.content).length === 0) return null;
    const [objects, graph] = await Promise.all([fetchObjects(), readJson('/api/link-graph')]);
    const parsed = LinkGraphSuccessSchema.parse(graph);
    const full: GraphData = {
      nodes: parsed.nodes as GraphNode[],
      links: parsed.links as GraphLink[],
    };
    const members = viewMembers(document.content, objects.pages, viewDocName);
    const self = objects.pages.find((page) => page.docName === viewDocName);
    return viewGraph({
      viewDocName,
      viewTitle: self?.title ?? baseName(viewDocName),
      members,
      neighbourhood,
      full,
    });
  } catch {
    return null;
  }
}
