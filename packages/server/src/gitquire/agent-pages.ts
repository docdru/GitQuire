import type { IncomingMessage, ServerResponse } from 'node:http';
import type { GateLogger, SessionUser } from './access-gate.ts';
import { addressPath } from './agent-address.ts';
import {
  AgentTokenLimitError,
  type AgentTokenRecord,
  type AgentTokenStore,
  cleanLabel,
} from './agent-tokens.ts';
import {
  type AgentWikis,
  type ChoosableWiki,
  NO_WIKI_CHOSEN,
  readWikiChoice,
  wikiChoiceFields,
  wikiChoiceSummary,
} from './agent-wikis.ts';
import {
  escapeHtml,
  isSameOriginRequest,
  pathOf,
  readForm,
  redirect,
  sendHtml,
} from './http-util.ts';

export const AGENTS_PAGE_PATH = '/auth/agents';

export interface AgentPagesDeps {
  host: { label: string; signInPath: string };
  config: { externalUrl: URL; agentTokenDays: number; admins: ReadonlySet<string> };
  store: AgentTokenStore;
  wikis: AgentWikis;
  log: GateLogger;
  sessionUser: (req: IncomingMessage) => SessionUser | undefined;
  connectorsEnabled: boolean;
  pagePath: string;
  mcpPath: string;
  otherHosts?: readonly { label: string; path: string }[];
  now?: () => number;
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function mcpUrl(externalUrl: URL, mcpPath: string): string {
  return new URL(mcpPath, externalUrl).toString();
}

function claudeCodeCommand(externalUrl: URL, token: string, mcpPath: string): string {
  const header = `--header "Authorization: Bearer ${token}"`;
  return `claude mcp add --transport http gitquire ${mcpUrl(externalUrl, mcpPath)} ${header}`;
}

function claudeDesktopConfig(externalUrl: URL, token: string, mcpPath: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        gitquire: {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote',
            mcpUrl(externalUrl, mcpPath),
            '--header',
            `Authorization: Bearer ${token}`,
          ],
        },
      },
    },
    null,
    2,
  );
}

export function createAgentPages(deps: AgentPagesDeps) {
  const now = deps.now ?? Date.now;
  const isAdmin = (user: SessionUser) => deps.config.admins.has(user.login.toLowerCase());
  const pagePath = deps.pagePath;
  const mcpPath = deps.mcpPath;
  const hostLabel = deps.host.label;
  const wikisPath = `${pagePath}/wikis`;

  function wikisCell(record: AgentTokenRecord, mine: readonly ChoosableWiki[] | undefined): string {
    if (mine === undefined) {
      const count = record.wikis?.length;
      return count === undefined ? 'All wikis' : `${count} chosen`;
    }
    return `${escapeHtml(wikiChoiceSummary(mine, record.wikis))}<br><a href="${wikisPath}?id=${escapeHtml(record.id)}">Change</a>`;
  }

  function row(record: AgentTokenRecord, mine: readonly ChoosableWiki[] | undefined): string {
    const address = record.address === undefined ? '' : ` · ${escapeHtml(record.address)}`;
    const kind = record.kind === 'connector' ? `Connector${address}` : 'Token';
    const lastUsed = record.lastUsedAt === undefined ? 'never' : day(record.lastUsedAt);
    const owner = mine === undefined ? `<td>@${escapeHtml(record.owner.login)}</td>` : '';
    return `<tr>${owner}<td>${escapeHtml(record.label)}<br><span class="muted">${kind}</span></td><td>${wikisCell(record, mine)}</td><td>${day(record.createdAt)}</td><td>${lastUsed}</td><td>${day(record.expiresAt)}</td><td><form method="post" action="${pagePath}/revoke"><input type="hidden" name="id" value="${escapeHtml(record.id)}"><button type="submit">Revoke</button></form></td></tr>`;
  }

  function table(
    records: AgentTokenRecord[],
    mine: readonly ChoosableWiki[] | undefined,
    empty: string,
  ): string {
    if (records.length === 0) return `<p class="muted">${empty}</p>`;
    const ownerHead = mine === undefined ? '<th>Person</th>' : '';
    const head = `<tr>${ownerHead}<th>Name</th><th>Wikis</th><th>Created</th><th>Last used</th><th>Expires</th><th></th></tr>`;
    const body = records.map((r) => row(r, mine)).join('');
    return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  async function page(
    res: ServerResponse,
    user: SessionUser,
    notice: string,
    status = 200,
    retryLabel?: string,
  ): Promise<void> {
    const wikis = await deps.wikis.openTo(user);
    const mine = deps.store.list(user.id);
    const others = isAdmin(user)
      ? deps.store.list().filter((record) => record.owner.id !== user.id)
      : [];
    const connectorHelp = deps.connectorsEnabled
      ? `<h2>Claude on the web and on your phone</h2><p>In Claude's settings, add a custom connector with this address, then sign in with ${hostLabel} when asked:</p><pre>${escapeHtml(mcpUrl(deps.config.externalUrl, mcpPath))}</pre><p class="muted">No token is needed there: leave the request headers empty. You choose its wikis when you approve it. Connectors you authorize show up in the list above, where you can change their wikis or revoke them.</p><p><strong>Different wikis for different chats:</strong> add another connector with a name of your choice at the end of the address, then turn on the one you need in each chat:</p><pre>${escapeHtml(mcpUrl(deps.config.externalUrl, addressPath(mcpPath, 'work')))}</pre>`
      : `<h2>Claude on the web and on your phone</h2><p class="muted">Not turned on for this server, and an agent token does not work there: Claude's connectors sign in on their own. ${isAdmin(user) ? 'To turn them on, set <code>GITQUIRE_MCP_CONNECTORS=on</code> and restart GitQuire.' : 'An administrator of this server can turn them on.'}</p>`;
    const otherHosts = deps.otherHosts ?? [];
    const onHost = otherHosts.length > 0 ? ` on ${escapeHtml(hostLabel)}` : '';
    const otherHostsNote =
      otherHosts.length > 0
        ? `<p class="muted">Wikis on another host have their own address and tokens: ${otherHosts.map((other) => `<a href="${escapeHtml(other.path)}">${escapeHtml(other.label)}</a>`).join(', ')}.</p>`
        : '';
    const adminSection = isAdmin(user)
      ? `<h2>Everyone's agent access</h2><p class="muted">You are an admin, so you can revoke anyone's tokens.</p>${table(others, undefined, 'Nobody else has agent access.')}`
      : '';
    sendHtml(
      res,
      status,
      'AI agent access',
      `<p>Signed in as <strong>@${escapeHtml(user.login)}</strong>${onHost}. <a href="/?all">Your wikis</a></p>
<p>An agent token lets your own AI agent, such as Claude Code or the Claude desktop app, read and edit your wikis as you. Its edits are credited to you, and each token can be revoked on its own. One address and one token reach all the wikis you allow${otherHosts.length > 0 ? ` on ${escapeHtml(hostLabel)}` : ''}; the agent names the wiki in each call.</p>
${otherHostsNote}
${notice}
<h2>Create a token</h2>
<form method="post" action="${pagePath}">
<p><label for="label">What is it for?</label><br><input type="text" id="label" name="label" maxlength="80" placeholder="Claude Code on my laptop" value="${escapeHtml(retryLabel ?? '')}" required></p>
${wikiChoiceFields(wikis, undefined, retryLabel !== undefined)}
<p><button type="submit">Create token</button> <span class="muted">Valid for ${deps.config.agentTokenDays} days.</span></p>
</form>
<h2>Your agents</h2>
${table(mine, wikis, 'You have no agent tokens yet.')}
${connectorHelp}
${adminSection}`,
    );
  }

  async function wikisPage(
    res: ServerResponse,
    user: SessionUser,
    record: AgentTokenRecord,
    problem?: string,
  ): Promise<void> {
    const wikis = await deps.wikis.openTo(user);
    sendHtml(
      res,
      problem === undefined ? 200 : 400,
      'Choose wikis',
      `${problem === undefined ? '' : `<p><strong>${escapeHtml(problem)}</strong></p>`}<p>For <strong>${escapeHtml(record.label)}</strong>. A change applies from its next call.</p>
<form method="post" action="${wikisPath}"><input type="hidden" name="id" value="${escapeHtml(record.id)}">
${wikiChoiceFields(wikis, record.wikis, problem !== undefined || record.wikis !== undefined)}
<p><button type="submit">Save</button> <a href="${pagePath}">Cancel</a></p></form>`,
    );
  }

  function ownRecord(user: SessionUser, id: string | null): AgentTokenRecord | undefined {
    return deps.store.list(user.id).find((record) => record.id === id);
  }

  async function saveWikis(
    res: ServerResponse,
    user: SessionUser,
    form: URLSearchParams,
  ): Promise<void> {
    const record = ownRecord(user, form.get('id'));
    if (record === undefined) {
      await page(res, user, '<p><strong>Nothing changed.</strong> That agent is gone.</p>', 404);
      return;
    }
    const read = readWikiChoice(form, record.wikis, deps.wikis.exists);
    if (read === 'none-chosen') {
      await wikisPage(res, user, record, NO_WIKI_CHOSEN);
      return;
    }
    deps.store.setWikis(record.id, user.id, read.choice);
    redirect(res, pagePath);
  }

  function createdNotice(token: string): string {
    const url = deps.config.externalUrl;
    return `<div style="border:2px solid #1a7f37;border-radius:8px;padding:0 1rem;margin:1rem 0">
<p><strong>Your new token.</strong> Copy it now: it is shown only once.</p>
<pre>${escapeHtml(token)}</pre>
<p><strong>Claude Code:</strong> run this in a terminal.</p>
<pre>${escapeHtml(claudeCodeCommand(url, token, mcpPath))}</pre>
<p><strong>Claude desktop app (chat):</strong> open Settings → Developer → Edit Config, add this, then restart the app.</p>
<pre>${escapeHtml(claudeDesktopConfig(url, token, mcpPath))}</pre>
<p class="muted">Other agents: use the MCP address <code>${escapeHtml(mcpUrl(url, mcpPath))}</code> with the header <code>Authorization: Bearer &lt;token&gt;</code>.</p>
</div>`;
  }

  async function handlePost(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    user: SessionUser,
  ): Promise<void> {
    if (!isSameOriginRequest(req, deps.config.externalUrl)) {
      sendHtml(res, 403, 'Not allowed', '<p>This form must be sent from the wiki itself.</p>');
      return;
    }
    const form = await readForm(req);
    if (path === wikisPath) {
      await saveWikis(res, user, form);
      return;
    }
    if (path === `${pagePath}/revoke`) {
      const id = form.get('id') ?? '';
      const ok = deps.store.revoke(id, isAdmin(user) ? 'admin' : { ownerId: user.id });
      await page(
        res,
        user,
        ok
          ? `<p><strong>Revoked.</strong> That agent can no longer reach your wikis.</p>`
          : '<p><strong>Nothing revoked.</strong> The token was already gone.</p>',
      );
      return;
    }
    const read = readWikiChoice(form, undefined, deps.wikis.exists);
    if (read === 'none-chosen') {
      await page(
        res,
        user,
        `<p><strong>${NO_WIKI_CHOSEN}</strong></p>`,
        400,
        form.get('label') ?? '',
      );
      return;
    }
    try {
      const { token } = deps.store.createPersonal(
        { id: user.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl },
        cleanLabel(form.get('label'), `Agent token ${day(now())}`),
        deps.config.agentTokenDays,
        read.choice,
      );
      await page(res, user, createdNotice(token));
    } catch (err) {
      if (err instanceof AgentTokenLimitError) {
        await page(res, user, `<p><strong>${escapeHtml(err.message)}</strong></p>`, 409);
        return;
      }
      throw err;
    }
  }

  async function handleGet(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    user: SessionUser,
  ): Promise<void> {
    const record =
      path === wikisPath
        ? ownRecord(user, new URLSearchParams(pathOf(req).search).get('id'))
        : undefined;
    if (record !== undefined) await wikisPage(res, user, record);
    else if (path === pagePath) await page(res, user, '');
    else redirect(res, pagePath);
  }

  function handle(req: IncomingMessage, res: ServerResponse, path: string): boolean {
    if (path !== pagePath && path !== `${pagePath}/revoke` && path !== wikisPath) return false;
    const user = deps.sessionUser(req);
    if (user === undefined) {
      redirect(res, `${deps.host.signInPath}?next=${encodeURIComponent(pagePath)}`);
      return true;
    }
    const work =
      req.method === 'POST' ? handlePost(req, res, path, user) : handleGet(req, res, path, user);
    work.catch((err: unknown) => {
      deps.log.error({ err }, '[gitquire-agents] agent page request failed');
      if (!res.headersSent) {
        sendHtml(res, 500, 'Something went wrong', '<p>Try again in a moment.</p>');
      } else if (!res.writableEnded) {
        res.end();
      }
    });
    return true;
  }

  return { handle };
}
