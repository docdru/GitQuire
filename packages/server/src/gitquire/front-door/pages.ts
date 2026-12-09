import { MASCOT_EYES, MASCOT_OUTLINE_PATH } from '@gitquire/core/gitquire/mascot';
import type { HostKind } from '../host/types.ts';
import { escapeHtml, htmlDocument } from '../http-util.ts';
import { ADMIN_STATUS_PAGE } from '../status/report.ts';
import { type WikiRecord, wikiName, wikiPrefix } from './wiki-table.ts';

export const ADD_WIKI_PAGE = '/add-wiki';
export const ADD_WIKI_TOKEN_FORM = '/add-wiki/token';
export const REMOVE_WIKI_FORM = '/add-wiki/remove';

export const REASON_TEXT: Record<string, string> = {
  token: "GitQuire's token for this repository was refused.",
  'not-admin': "GitQuire's account is not an administrator of this repository.",
  removed:
    'GitQuire no longer has access to this repository (the app was uninstalled or the bot removed).',
  gone: "The repository cannot be found with GitQuire's access; it may have been deleted.",
  'owner-not-allowed': "The repository's owner is not on this server's list of allowed owners.",
};

export const ALL_WIKIS_PAGE = '/?all';

export interface HomeRow {
  wiki: WikiRecord;
  admin: boolean;
  unread?: number;
  canReplaceToken?: boolean;
  canRemove?: boolean;
}

export interface HomeInput {
  rows: readonly HomeRow[];
  hosts: string;
  signedInAs?: string;
  canReplaceToken: boolean;
  canRemove: boolean;
  statusLink?: boolean;
}

export const PAGE_BASE_STYLE = [
  ':root{color-scheme:light dark;--bg:#fff;--fg:#252525;--muted:#737373;--card:#fff;--border:#e5e5e5;--blob:#3784ff;--link:#2563eb;--pill:#3784ff1a;--warn:#b45309;--warn-bg:#fef3c7;--ok:#15803d;--track:#f0f0f0;--shadow:#0000000f}',
  '@media (prefers-color-scheme:dark){:root{--bg:#1c1c1c;--fg:#fafafa;--muted:#a1a1a1;--card:#262626;--border:#ffffff1a;--blob:#69a3ff;--link:#69a3ff;--pill:#69a3ff26;--warn:#fbbf24;--warn-bg:#fbbf2420;--ok:#4ade80;--track:#ffffff14;--shadow:#0000004d}}',
  '*{box-sizing:border-box}',
  'body{margin:0;background:var(--bg);color:var(--fg);font-family:"Inter Variable",Inter,ui-sans-serif,system-ui,sans-serif;line-height:1.5;-webkit-font-smoothing:antialiased}',
  'a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}',
  'code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.85em}',
  'header{display:flex;align-items:center;gap:1rem}',
  'h1{margin:0;font-size:1.5rem;font-weight:300;letter-spacing:-.05em;line-height:1.2}',
  'header p{margin:.4rem 0 0;font-size:.875rem;color:var(--muted)}',
  '.mascot{flex:none;user-select:none}',
  '.mascot-body{fill:var(--blob);animation:mascot-squish 6s ease-in-out infinite;transform-box:fill-box;transform-origin:center bottom}',
  '.mascot-eye{fill:var(--blob);animation:mascot-blink 6s ease-in-out infinite;transform-box:fill-box;transform-origin:center}',
  '.mascot-eye+.mascot-eye{animation-delay:.04s}',
  '@keyframes mascot-blink{0%,28%,34%,100%{transform:scaleY(1)}30%,32%{transform:scaleY(.05)}}',
  '@keyframes mascot-squish{0%,28%,38%,100%{transform:scale(1,1)}30%{transform:scale(1.02,.97)}33%{transform:scale(.99,1.02)}36%{transform:scale(1,1)}}',
  '@media (prefers-reduced-motion:reduce){.mascot-body,.mascot-eye{animation:none}}',
  '.label{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.7rem;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);margin:0 0 .75rem}',
  'footer{display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:.5rem 1.5rem;font-size:.8rem;color:var(--muted);border-top:1px solid var(--border);padding-top:1rem}',
  'footer p{margin:0}',
].join('');

const HOME_STYLE = `${PAGE_BASE_STYLE}${[
  'main{max-width:56rem;margin:0 auto;padding:12vh 1.5rem 3rem;display:flex;flex-direction:column;gap:2.5rem}',
  '.wikis{list-style:none;margin:0;padding:0;display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr))}',
  '.card{height:100%;display:flex;flex-direction:column;gap:.5rem;padding:1.25rem;border:1px solid var(--border);border-radius:1rem;background:var(--card);color:inherit}',
  'a.card{transition:border-color .15s,box-shadow .15s,transform .15s}a.card:hover{text-decoration:none;border-color:var(--muted);box-shadow:0 1px 3px var(--shadow)}a.card:active{transform:translateY(1px)}',
  'a.card:focus-visible{outline:3px solid color-mix(in oklab,var(--blob) 50%,transparent);outline-offset:1px}',
  '.name{font-weight:500;font-size:.95rem;overflow-wrap:anywhere}',
  '.owner{color:var(--muted);font-weight:400}',
  '.meta{display:flex;flex-wrap:wrap;gap:.4rem;font-size:.75rem;color:var(--muted)}',
  '.chip{border:1px solid var(--border);border-radius:999px;padding:0 .5rem}',
  '.unread{background:var(--pill);color:var(--blob);border-radius:999px;padding:0 .55rem;font-weight:500}',
  '.off{background:transparent;border-style:dashed}',
  '.warn{color:var(--warn);background:var(--warn-bg);border-radius:999px;padding:0 .5rem}',
  '.why{font-size:.8rem;color:var(--muted)}',
  '.off details{font-size:.8rem}.off summary{color:var(--link);cursor:pointer}',
  '.off form{display:flex;flex-direction:column;gap:.5rem;margin-top:.5rem}',
  '.off input[type=password]{font:inherit;width:100%;padding:.3rem .5rem;border:1px solid var(--border);border-radius:.5rem;background:var(--bg);color:inherit}',
  'button{font:inherit;align-self:flex-start;padding:.25rem .75rem;border:1px solid var(--border);border-radius:.5rem;background:var(--card);color:inherit;cursor:pointer}',
  '.add{border-style:dashed;align-items:center;justify-content:center;flex-direction:row;color:var(--muted);min-height:6.5rem;font-size:.9rem}',
  '.add span{font-size:1.25rem;line-height:1;margin-right:.4rem}',
].join('')}`;

function mascotEye(cx: number): string {
  return `<ellipse class="mascot-eye" cx="${cx}" cy="${MASCOT_EYES.cy}" rx="${MASCOT_EYES.rx}" ry="${MASCOT_EYES.ry}"/>`;
}

export const MASCOT = `<svg class="mascot" width="64" height="64" viewBox="0 0 30 30" overflow="visible" aria-hidden="true"><path class="mascot-body" d="${MASCOT_OUTLINE_PATH}"/>${mascotEye(MASCOT_EYES.leftCx)}${mascotEye(MASCOT_EYES.rightCx)}</svg>`;

function unreadText(unread: number | undefined): string {
  if (unread === undefined || unread === 0) return '';
  const text = unread === 1 ? '1 unread mention' : `${unread} unread mentions`;
  return `<strong class="unread" data-unread="${unread}">${text}</strong>`;
}

function tokenForm(wiki: WikiRecord): string {
  return `<details><summary>Replace the token</summary><form method="post" action="${ADD_WIKI_TOKEN_FORM}"><input type="hidden" name="key" value="${escapeHtml(wiki.key)}"><label>New token limited to <code>${escapeHtml(wikiName(wiki))}</code> <input type="password" name="token" autocomplete="off" required></label><button type="submit">Save the token</button></form></details>`;
}

function removeForm(wiki: WikiRecord): string {
  return `<details><summary>Remove…</summary><form method="post" action="${REMOVE_WIKI_FORM}"><input type="hidden" name="key" value="${escapeHtml(wiki.key)}"><label><input type="checkbox" name="confirm" value="yes" required> Remove <code>${escapeHtml(wikiName(wiki))}</code> from GitQuire; its files are kept in <code>wikis-removed/</code></label><button type="submit">Remove the wiki</button></form></details>`;
}

function wikiTitle(wiki: WikiRecord): string {
  const name = wikiName(wiki);
  const cut = name.lastIndexOf('/') + 1;
  return `<span class="name"><span class="owner">${escapeHtml(name.slice(0, cut))}</span>${escapeHtml(name.slice(cut))}</span>`;
}

function chip(text: string): string {
  return `<span class="chip">${escapeHtml(text)}</span>`;
}

function homeRow(row: HomeRow, canReplaceToken: boolean, canRemove: boolean): string {
  const { wiki, admin } = row;
  const role = admin ? chip('admin') : '';
  if (wiki.state === 'on') {
    return `<li data-wiki="${escapeHtml(wiki.key)}"><a class="card" href="${escapeHtml(`${wikiPrefix(wiki)}/`)}">${wikiTitle(wiki)}<span class="meta">${role}${unreadText(row.unread)}</span></a></li>`;
  }
  const why = admin
    ? `<span class="why">${escapeHtml(REASON_TEXT[wiki.reason ?? ''] ?? '')}</span>`
    : '';
  const replace =
    admin && (row.canReplaceToken ?? canReplaceToken) && wiki.reason === 'token'
      ? tokenForm(wiki)
      : '';
  const remove = (row.canRemove ?? canRemove) ? removeForm(wiki) : '';
  return `<li data-wiki="${escapeHtml(wiki.key)}"><div class="card off">${wikiTitle(wiki)}<span class="meta"><span class="warn">disconnected</span>${role}</span>${why}${replace}${remove}</div></li>`;
}

export function homeDocument(input: HomeInput): string {
  const items = input.rows
    .map((row) => homeRow(row, input.canReplaceToken, input.canRemove))
    .join('');
  const subtitle =
    input.rows.length === 0
      ? 'You have no wikis on this server yet.'
      : 'Pick a wiki to open, or add another one.';
  const add = `<li><a class="card add" href="${ADD_WIKI_PAGE}"><span aria-hidden="true">+</span>Add a wiki</a></li>`;
  const who = input.signedInAs === undefined ? '' : `<p>${escapeHtml(input.signedInAs)}</p>`;
  const signOut =
    input.statusLink === true
      ? `<p><a href="${ADMIN_STATUS_PAGE}">Server status</a> · <a href="/auth/logout">Sign out</a></p>`
      : '<a href="/auth/logout">Sign out</a>';
  const body = `<main><header>${MASCOT}<div><h1>Your wikis</h1><p>${subtitle}</p></div></header><section aria-labelledby="wikis-label"><p class="label" id="wikis-label">Wikis</p><ul class="wikis">${items}${add}</ul></section><footer><div>${who}<p>${escapeHtml(input.hosts)}</p></div>${signOut}</footer></main>`;
  return htmlDocument('Your wikis', HOME_STYLE, body);
}

export function singleOpenWiki(rows: readonly HomeRow[]): WikiRecord | undefined {
  const [only] = rows;
  return rows.length === 1 && only?.wiki.state === 'on' ? only.wiki : undefined;
}

export interface AddableRow {
  id: number;
  owner: string;
  name: string;
  blocked?: 'bot-not-admin';
  wiki?: string;
}

export interface AddWikiHelp {
  installUrl?: string;
  botLogin?: string;
}

export interface AddWikiInput {
  host: HostKind;
  label: string;
  state: 'listed' | 'refused' | 'unreachable';
  repos: readonly AddableRow[];
  hosts: string;
  canAdd: boolean;
  needsToken: boolean;
  help: AddWikiHelp;
  reload: string;
  keptMinutes: number;
  message?: string;
  notice?: string;
  hostKey?: string;
}

function botName(help: AddWikiHelp): string {
  return help.botLogin === undefined
    ? "GitQuire's account"
    : `GitQuire's account <strong>@${escapeHtml(help.botLogin)}</strong>`;
}

function addAction(repo: AddableRow, input: AddWikiInput): string {
  if (repo.wiki !== undefined) {
    return `<a href="${escapeHtml(repo.wiki)}">Open the wiki</a>`;
  }
  if (repo.blocked === 'bot-not-admin') {
    return `Make ${botName(input.help)} an administrator of this repository first.`;
  }
  if (!input.canAdd) return 'A server administrator can add it.';
  const token = input.needsToken
    ? `<label>Token limited to this repository <input type="password" name="token" autocomplete="off" required></label> `
    : '';
  const host =
    input.hostKey === undefined
      ? ''
      : `<input type="hidden" name="host" value="${escapeHtml(input.hostKey)}">`;
  return `<form method="post" action="${ADD_WIKI_PAGE}">${host}<input type="hidden" name="id" value="${repo.id}">${token}<button type="submit">Make this a wiki</button></form>`;
}

function hostHelp(input: AddWikiInput): string {
  const reload = `<a href="${escapeHtml(input.reload)}">reload this list</a>`;
  const kept = ` GitQuire keeps this list for ${input.keptMinutes} minutes, then asks ${escapeHtml(input.label)} for it again.`;
  if (input.host === 'github') {
    const install =
      input.help.installUrl === undefined
        ? 'Install the GitHub App of this server on it'
        : `<a href="${escapeHtml(input.help.installUrl)}" target="_blank" rel="noreferrer">Install the GitHub App of this server on it</a>`;
    return `<p class="muted">Listed are the repositories you administer that GitQuire can reach. Missing one? ${install}, then ${reload}.${kept}</p>`;
  }
  const bot = botName(input.help);
  const who = input.canAdd
    ? ''
    : ' On this server only server administrators add wikis; ask one of them.';
  return `<p class="muted">Listed are the repositories you administer that ${bot} can reach. To add one, make that account an administrator of the repository. Then a server administrator signs in to ${escapeHtml(input.label)} as that account, creates a token limited to the repository with the <code>write:repository</code> permission, and enters it here.${who} Then ${reload}.${kept}</p>`;
}

export function addWikiBody(input: AddWikiInput): string {
  const message =
    input.message === undefined
      ? ''
      : `<p role="alert"><strong>${escapeHtml(input.message)}</strong></p>`;
  const notice =
    input.notice === undefined
      ? ''
      : `<p role="status" class="muted">${escapeHtml(input.notice)}</p>`;
  let list: string;
  if (input.state === 'refused') {
    list = `<p>${escapeHtml(input.label)} did not give GitQuire the list of your repositories. <a href="${escapeHtml(input.reload)}">Try again</a>.</p>`;
  } else if (input.state === 'unreachable') {
    list = `<p>${escapeHtml(input.label)} cannot be reached right now. <a href="${escapeHtml(input.reload)}">Try again</a> in a moment.</p>`;
  } else if (input.repos.length === 0) {
    list = '<p>None of the repositories you administer can become a wiki here.</p>';
  } else {
    const rows = input.repos
      .map(
        (repo) =>
          `<tr data-repo="${repo.id}"><td><code>${escapeHtml(`${repo.owner}/${repo.name}`)}</code></td><td>${addAction(repo, input)}</td></tr>`,
      )
      .join('');
    list = `<table><tbody>${rows}</tbody></table>`;
  }
  return `${notice}${message}${list}${hostHelp(input)}<p class="muted">${escapeHtml(input.hosts)}</p><p><a href="${ALL_WIKIS_PAGE}">Your wikis</a></p>`;
}
