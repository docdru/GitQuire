import { ALL_WIKIS_PAGE, MASCOT, PAGE_BASE_STYLE, REASON_TEXT } from '../front-door/pages.ts';
import { escapeHtml, htmlDocument } from '../http-util.ts';
import {
  ADMIN_STATUS_API,
  ADMIN_STATUS_PAGE,
  ADMIN_STATUS_SLEEP_FORM,
  ADMIN_STATUS_SYNC_FORM,
  type Attention,
  type StatusEvent,
  type StatusReport,
  type WikiStatus,
} from './report.ts';

export interface StatusViewerHost {
  key: string;
  label: string;
  admins: readonly string[];
}

export interface StatusViewer {
  hosts: readonly StatusViewerHost[];
}

export const STATUS_RELOAD_MS = 30_000;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const STATUS_STYLE = `${PAGE_BASE_STYLE}${[
  'main{max-width:64rem;margin:0 auto;padding:8vh 1.5rem 3rem;display:flex;flex-direction:column;gap:2.25rem}',
  'section{min-width:0}',
  '.notices{display:flex;flex-direction:column;gap:.5rem}',
  '.notice.done{border-left-color:var(--blob)}',
  '.notice{display:flex;gap:.75rem;align-items:baseline;padding:.75rem 1rem;border:1px solid var(--border);border-left:3px solid var(--warn);border-radius:.75rem;font-size:.875rem;overflow-wrap:anywhere}',
  '.tiles{display:grid;gap:1rem;grid-template-columns:repeat(12,1fr)}',
  '.tile{grid-column:span 3;padding:1rem 1.25rem;border:1px solid var(--border);border-radius:1rem;background:var(--card);display:flex;flex-direction:column;gap:.25rem}',
  '.tile.wide{grid-column:span 6}.tile.third{grid-column:span 4}',
  '.tlabel{font-size:.75rem;color:var(--muted)}',
  '.big{font-size:1.5rem;font-weight:300;letter-spacing:-.03em;font-variant-numeric:tabular-nums}',
  '.of{font-size:.875rem;color:var(--muted);letter-spacing:0}',
  '.small{font-size:.75rem;color:var(--muted)}',
  '.meter{position:relative;height:8px;border-radius:4px;background:var(--track);margin:.35rem 0 .2rem}',
  '.meter .fill{position:absolute;inset:0 auto 0 0;border-radius:4px;background:var(--blob)}',
  '.meter .line{position:absolute;top:-4px;bottom:-4px;width:2px;background:var(--fg);opacity:.45;border-radius:1px}',
  '.tablewrap{border:1px solid var(--border);border-radius:1rem;overflow-x:auto;background:var(--card)}',
  'table{width:100%;min-width:46rem;border-collapse:collapse;font-size:.85rem}',
  'th{text-align:left;font-weight:500;font-size:.75rem;color:var(--muted);padding:.6rem .9rem;border-bottom:1px solid var(--border)}',
  'td{padding:.6rem .9rem;border-bottom:1px solid var(--border);vertical-align:top}',
  'tr:last-child td{border-bottom:0}',
  '.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}',
  '.owner{color:var(--muted)}',
  '.st{border-radius:999px;padding:0 .5rem;font-size:.75rem;white-space:nowrap}',
  '.st.run{background:var(--pill);color:var(--blob);font-weight:500}',
  '.st.run::before{content:"● ";font-size:.6rem;vertical-align:1px}',
  '.st.sleep{border:1px solid var(--border);color:var(--muted)}',
  '.st.off{border:1px dashed var(--border);color:var(--muted)}',
  '.ok{color:var(--ok)}',
  '.warn{color:var(--warn);background:var(--warn-bg);border-radius:999px;padding:0 .5rem;font-size:.75rem;white-space:nowrap}',
  '.why{font-size:.75rem;color:var(--muted);margin-top:.2rem;max-width:16rem;overflow-wrap:anywhere}',
  'tr.attn td:first-child{box-shadow:inset 3px 0 0 var(--warn)}',
  'tr.offrow td{color:var(--muted)}',
  '.act{text-align:right;white-space:nowrap}',
  '.act form{display:inline;margin:0 0 0 .4rem}',
  'button{font:inherit;font-size:.75rem;padding:.15rem .6rem;border:1px solid var(--border);border-radius:.5rem;background:var(--card);color:inherit;cursor:pointer}',
  'button:disabled{opacity:.45;cursor:default}',
  '.foot{margin:.6rem 0 0}',
  '.events{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:1rem;background:var(--card)}',
  '.events li{display:flex;gap:.75rem;align-items:baseline;padding:.55rem .9rem;border-bottom:1px solid var(--border);font-size:.85rem;overflow-wrap:anywhere}',
  '.events li:last-child{border-bottom:0}',
  '.events time{color:var(--muted);font-variant-numeric:tabular-nums;min-width:6.5rem;font-size:.8rem;flex:none}',
  '.chip{border:1px solid var(--border);border-radius:999px;padding:0 .5rem;font-size:.7rem;color:var(--muted);min-width:3.4rem;text-align:center;flex:none}',
  '.chip.warnchip{color:var(--warn);background:var(--warn-bg);border-color:transparent}',
  '.empty{color:var(--muted);font-size:.85rem;margin:0}',
  '@media (max-width:720px){.tile,.tile.wide,.tile.third{grid-column:span 6}}',
].join('')}`;

const RELOAD_SCRIPT = `<script>(function(){var since=Date.now();setInterval(function(){if(document.visibilityState==='visible'&&Date.now()-since>=${STATUS_RELOAD_MS})location.replace(location.pathname)},1000)})()</script>`;

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function dayMonth(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

function clock(date: Date): string {
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;
}

function duration(ms: number): string {
  if (ms < MINUTE) return plural(Math.max(0, Math.floor(ms / SECOND)), 'second');
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), 'minute');
  if (ms < DAY) return plural(Math.floor(ms / HOUR), 'hour');
  return plural(Math.floor(ms / DAY), 'day');
}

export function relativeTime(iso: string | null, now: number): string {
  if (iso === null) return '—';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '—';
  const ago = now - at;
  if (ago < 10 * SECOND) return 'just now';
  if (ago < MINUTE) return `${Math.floor(ago / SECOND)} seconds ago`;
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (ago < 2 * DAY) return 'yesterday';
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)} days ago`;
  return dayMonth(new Date(at));
}

function eventTime(iso: string, now: number): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const sameDay = new Date(now).toISOString().slice(0, 10) === at.toISOString().slice(0, 10);
  return sameDay ? clock(at) : `${dayMonth(at)} ${clock(at)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= GIB) {
    const value = bytes / GIB;
    return `${Number.isInteger(value) ? value : value.toFixed(2)} GB`;
  }
  return `${Math.round(bytes / MIB)} MB`;
}

function wikiAnchor(wiki: WikiStatus): string {
  return `wiki-${wiki.key}`;
}

function pushFailing(wiki: WikiStatus): boolean {
  return wiki.sync !== null && wiki.sync.consecutivePushFailures > 0;
}

function needsLook(wiki: WikiStatus): boolean {
  return pushFailing(wiki) || (wiki.sync?.conflictCount ?? 0) > 0 || !wiki.answered;
}

function notices(attention: readonly Attention[], wikis: readonly WikiStatus[]): string {
  if (attention.length === 0) return '';
  const items = attention.map((item) => {
    const wiki = wikis.find((candidate) => candidate.key === item.wiki);
    const link =
      wiki === undefined ? '' : ` <a href="#${escapeHtml(wikiAnchor(wiki))}">Show the wiki</a>`;
    return `<div class="notice"><span class="warn">needs a look</span><span>${escapeHtml(item.text)}${link}</span></div>`;
  });
  return `<section class="notices" aria-label="Needs a look">${items.join('')}</section>`;
}

function tile(kind: string, label: string, big: string, small: string): string {
  const cls = kind === '' ? 'tile' : `tile ${kind}`;
  return `<div class="${cls}"><div class="tlabel">${escapeHtml(label)}</div><div class="big">${big}</div><div class="small">${small}</div></div>`;
}

function memoryTile(report: StatusReport): string {
  const { memory, heapLimitMb } = report.server;
  const perWiki =
    heapLimitMb === null ? '' : ` Each wiki may use up to ${escapeHtml(String(heapLimitMb))} MB.`;
  if (memory === null || memory.limitBytes === 0) {
    return `<div class="tile wide"><div class="tlabel">Memory</div><div class="big">unknown</div><div class="small">GitQuire cannot read the container's memory.${perWiki}</div></div>`;
  }
  const used = Math.round((memory.usedBytes / memory.limitBytes) * 100);
  const tight = Math.round(memory.tightShare * 100);
  const fill = Math.min(100, Math.max(0, used));
  const line = Math.min(100, Math.max(0, tight));
  return `<div class="tile wide"><div class="tlabel">Memory</div><div class="big">${escapeHtml(formatBytes(memory.usedBytes))} <span class="of">of ${escapeHtml(formatBytes(memory.limitBytes))}</span></div><div class="meter" role="img" aria-label="Memory ${used} percent used; idle wikis are put to sleep above ${tight} percent"><span class="fill" style="width:${fill}%"></span><span class="line" style="left:${line}%"></span></div><div class="small">${used}% used. Idle wikis go to sleep above ${tight}%.${perWiki}</div></div>`;
}

function wikisTile(wikis: readonly WikiStatus[]): string {
  const count = (state: WikiStatus['state']) => wikis.filter((wiki) => wiki.state === state).length;
  const parts = [
    count('starting') > 0 ? `${count('starting')} starting` : '',
    `${count('asleep')} asleep`,
    count('disconnected') > 0 ? `${count('disconnected')} disconnected` : '',
  ].filter((part) => part !== '');
  return tile(
    '',
    'Wikis',
    `${count('running')} <span class="of">running</span>`,
    parts.join(' · '),
  );
}

function draftsTile(wikis: readonly WikiStatus[]): string {
  const withDrafts = wikis.filter((wiki) => (wiki.drafts?.open ?? 0) > 0);
  const running = wikis.reduce((sum, wiki) => sum + (wiki.drafts?.running ?? 0), 0);
  const open = withDrafts.reduce((sum, wiki) => sum + (wiki.drafts?.open ?? 0), 0);
  const small = open === 0 ? 'none open' : `${open} open in ${plural(withDrafts.length, 'wiki')}`;
  return tile('', 'Drafts', `${running} <span class="of">running</span>`, small);
}

function busyTile(report: StatusReport): string {
  const { busy } = report.server;
  const last =
    busy.lastAt === null || Number.isNaN(Date.parse(busy.lastAt))
      ? ''
      : `, last on ${dayMonth(new Date(busy.lastAt))}`;
  return tile(
    'third',
    'Busy answers',
    `${busy.today} <span class="of">today</span>`,
    `${busy.last7Days} in the last 7 days${last}`,
  );
}

function volumeTile(report: StatusReport): string {
  const { volume } = report.server;
  if (volume === null)
    return tile('third', 'Data volume', 'unknown', 'GitQuire cannot read /data.');
  return tile(
    'third',
    'Data volume',
    escapeHtml(formatBytes(volume.usedBytes)),
    `${escapeHtml(formatBytes(volume.freeBytes))} free on /data`,
  );
}

function assistantsTile(report: StatusReport): string {
  const sessions = report.server.mcpSessions;
  if (sessions === null) return tile('third', 'AI assistants', '—', 'not counted');
  return tile(
    'third',
    'AI assistants',
    `${sessions.open} <span class="of">${sessions.open === 1 ? 'session' : 'sessions'}</span>`,
    `of ${sessions.max} allowed`,
  );
}

function stateCell(wiki: WikiStatus): string {
  const pill = {
    running: '<span class="st run">running</span>',
    starting: '<span class="st run">starting</span>',
    asleep: '<span class="st sleep">asleep</span>',
    disconnected: '<span class="st off">disconnected</span>',
  }[wiki.state];
  const noAnswer = wiki.answered ? '' : '<div class="why">No answer from the wiki.</div>';
  return `${pill}${noAnswer}`;
}

function draftsCell(wiki: WikiStatus): string {
  const drafts = wiki.drafts;
  if (drafts === null || (drafts.open === 0 && drafts.running === 0)) return '—';
  const parts = [
    drafts.running > 0 ? `${drafts.running} running` : '',
    drafts.open > 0 ? `${drafts.open} open` : '',
  ].filter((part) => part !== '');
  return parts.join(' · ');
}

function syncCell(wiki: WikiStatus, now: number): string {
  const sync = wiki.sync;
  if (sync === null) return '—';
  const notes: string[] = [];
  if (sync.conflictCount > 0) {
    notes.push(`<span class="warn">${escapeHtml(plural(sync.conflictCount, 'conflict'))}</span>`);
  }
  if (sync.pausedReason !== undefined) {
    notes.push(`<div class="why">Paused: ${escapeHtml(sync.pausedReason)}</div>`);
  }
  if (pushFailing(wiki)) {
    const error = sync.pushError === undefined ? '' : ` ${escapeHtml(sync.pushError)}`;
    const tries = plural(sync.consecutivePushFailures, 'try', 'tries');
    return `<span class="warn">push failing</span><div class="why">Last pushed ${escapeHtml(relativeTime(sync.lastPushOkAt, now))} (${tries}).${error}</div>${notes.join('')}`;
  }
  const ok = sync.lastSyncAt === null ? '' : ' <span class="ok" aria-label="in sync">✓</span>';
  return `${escapeHtml(relativeTime(sync.lastSyncAt, now))}${ok}${notes.join('')}`;
}

function usedCell(wiki: WikiStatus, now: number): string {
  if (wiki.connected > 0) return `now · ${plural(wiki.connected, 'person', 'people')}`;
  return escapeHtml(relativeTime(wiki.lastUsedAt, now));
}

function actionForm(
  action: string,
  wiki: WikiStatus,
  text: string,
  disabledTitle?: string,
): string {
  const disabled =
    disabledTitle === undefined ? '' : ` disabled title="${escapeHtml(disabledTitle)}"`;
  return `<form method="post" action="${action}"><input type="hidden" name="wiki" value="${escapeHtml(wiki.key)}"><button type="submit"${disabled}>${text}</button></form>`;
}

function actionsCell(wiki: WikiStatus): string {
  const actions: string[] = [];
  if (wiki.state === 'running') {
    actions.push(actionForm(ADMIN_STATUS_SYNC_FORM, wiki, 'Sync now'));
    actions.push(
      actionForm(
        ADMIN_STATUS_SLEEP_FORM,
        wiki,
        'Put to sleep',
        wiki.connected > 0 ? 'People are editing' : undefined,
      ),
    );
  }
  if (wiki.state === 'disconnected') {
    actions.push(`<a href="${ALL_WIKIS_PAGE}">Your wikis</a>`);
  }
  return actions.join('');
}

function wikiRow(wiki: WikiStatus, now: number): string {
  const classes = [
    needsLook(wiki) ? 'attn' : '',
    wiki.state === 'disconnected' ? 'offrow' : '',
  ].filter((name) => name !== '');
  const cls = classes.length === 0 ? '' : ` class="${classes.join(' ')}"`;
  const reason =
    wiki.state === 'disconnected' && wiki.disconnectReason !== undefined
      ? `<div class="why">${escapeHtml(REASON_TEXT[wiki.disconnectReason] ?? wiki.disconnectReason)}</div>`
      : '';
  const memory = wiki.rssBytes === null ? '—' : escapeHtml(formatBytes(wiki.rssBytes));
  return `<tr id="${escapeHtml(wikiAnchor(wiki))}"${cls}><td><span class="owner">${escapeHtml(`${wiki.hostKey}/${wiki.owner}/`)}</span><b>${escapeHtml(wiki.name)}</b>${reason}</td><td>${stateCell(wiki)}</td><td class="num">${memory}</td><td>${draftsCell(wiki)}</td><td>${syncCell(wiki, now)}</td><td>${usedCell(wiki, now)}</td><td class="act">${actionsCell(wiki)}</td></tr>`;
}

function wikisSection(wikis: readonly WikiStatus[], now: number): string {
  const body =
    wikis.length === 0
      ? '<p class="empty">No wikis on the hosts you administer.</p>'
      : `<div class="tablewrap"><table><thead><tr><th>Wiki</th><th>State</th><th class="num">Memory</th><th>Drafts</th><th>Last sync</th><th>Last used</th><th><span hidden>Actions</span></th></tr></thead><tbody>${wikis.map((wiki) => wikiRow(wiki, now)).join('')}</tbody></table></div>`;
  return `<section aria-labelledby="wikis-label"><p class="label" id="wikis-label">Wikis</p>${body}<p class="small foot">Asleep wikis start again when someone opens them; their last sync is read from disk without waking them. Memory is what each wiki process and its drafts use right now.</p></section>`;
}

const WARN_KINDS = new Set<StatusEvent['kind']>([
  'busy',
  'start-failed',
  'push-failed',
  'disconnected',
]);

const EVENT_CHIP: Record<StatusEvent['kind'], string> = {
  sleep: 'sleep',
  start: 'start',
  'start-failed': 'start failed',
  busy: 'busy',
  'push-failed': 'push',
  disconnected: 'disconnected',
  action: 'action',
};

function eventsSection(report: StatusReport, now: number): string {
  const items = [...report.events]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .map((event) => {
      const chip = WARN_KINDS.has(event.kind) ? 'chip warnchip' : 'chip';
      return `<li><time datetime="${escapeHtml(event.at)}">${escapeHtml(eventTime(event.at, now))}</time><span class="${chip}">${escapeHtml(EVENT_CHIP[event.kind])}</span><span>${escapeHtml(event.text)}</span></li>`;
    });
  const list =
    items.length === 0
      ? '<p class="empty">Nothing has happened since GitQuire started.</p>'
      : `<ul class="events">${items.join('')}</ul>`;
  const since = duration(now - Date.parse(report.server.startedAt));
  return `<section aria-labelledby="events-label"><p class="label" id="events-label">Recent events</p>${list}<p class="small foot">Events since GitQuire last started, ${escapeHtml(since)} ago; times in UTC. Full logs: <code>docker compose logs gitquire</code>.</p></section>`;
}

function adminsSentence(viewer: StatusViewer): string {
  const parts = viewer.hosts.flatMap((host) =>
    [...host.admins].sort().map((login) => `${login} (${host.label})`),
  );
  return parts.length === 0
    ? 'Only server administrators see this page.'
    : `Only server administrators see this page: ${parts.join(', ')}.`;
}

const ACTION_NOTICES: Readonly<Record<string, string>> = {
  slept: 'The wiki was put to sleep.',
  refused: 'The wiki was not put to sleep: people are connected or its work is not pushed yet.',
  'not-running': 'The wiki was already asleep.',
  synced: 'The wiki started a sync.',
  'sync-refused': 'The wiki did not start a sync: one may already be running, or sync is paused.',
  asleep: 'The wiki is asleep, so it was not synced. It syncs when someone opens it.',
  starting: 'The wiki is still starting. Try again in a moment.',
  failed: 'The action did not work. Try again in a moment.',
};

function actionNotice(done: string | undefined): string {
  const text =
    done === undefined || !Object.hasOwn(ACTION_NOTICES, done) ? undefined : ACTION_NOTICES[done];
  return text === undefined
    ? ''
    : `<div class="notice done" role="status"><span>${escapeHtml(text)}</span></div>`;
}

export function renderStatusPage(
  report: StatusReport,
  viewer: StatusViewer,
  now: number = Date.now(),
  done?: string,
): string {
  const running = duration(now - Date.parse(report.server.startedAt));
  const updated = relativeTime(report.generatedAt, now);
  const subtitle = `GitQuire ${escapeHtml(report.server.version)} · running for ${escapeHtml(running)} · updated ${escapeHtml(updated)} · <a href="${ADMIN_STATUS_PAGE}">Refresh</a>`;
  const header = `<header>${MASCOT}<div><h1>Server status</h1><p>${subtitle}</p></div></header>`;
  const server = `<section aria-labelledby="server-label"><p class="label" id="server-label">Server</p><div class="tiles">${memoryTile(report)}${wikisTile(report.wikis)}${draftsTile(report.wikis)}${busyTile(report)}${volumeTile(report)}${assistantsTile(report)}</div></section>`;
  const footer = `<footer><p>${escapeHtml(adminsSentence(viewer))}</p><p><a href="${ALL_WIKIS_PAGE}">Your wikis</a> · <a href="${ADMIN_STATUS_API}">As JSON</a></p></footer>`;
  const body = `<main>${header}${actionNotice(done)}${notices(report.attention, report.wikis)}${server}${wikisSection(report.wikis, now)}${eventsSection(report, now)}${footer}</main>${RELOAD_SCRIPT}`;
  return htmlDocument('Server status', STATUS_STYLE, body);
}

const SERVER_LEVEL_EVENTS: ReadonlySet<string> = new Set(['busy']);
const SERVER_LEVEL_ATTENTION: ReadonlySet<string> = new Set(['memory-tight']);

export function reportForViewer(
  report: StatusReport,
  adminHostKeys: ReadonlySet<string> | readonly string[],
): StatusReport {
  const allowed = new Set(adminHostKeys);
  const wikis = report.wikis.filter((wiki) => allowed.has(wiki.hostKey));
  const visible = new Set(wikis.map((wiki) => wiki.key));
  const keep =
    (serverLevel: ReadonlySet<string>) =>
    (item: { kind: string; wiki?: string | undefined }): boolean =>
      item.wiki === undefined ? serverLevel.has(item.kind) : visible.has(item.wiki);
  return {
    ...report,
    wikis,
    events: report.events.filter(keep(SERVER_LEVEL_EVENTS)),
    attention: report.attention.filter(keep(SERVER_LEVEL_ATTENTION)),
  };
}
