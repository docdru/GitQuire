import { describe, expect, test } from 'vitest';
import { formatBytes, relativeTime, renderStatusPage, reportForViewer } from './page.ts';
import { ADMIN_STATUS_SLEEP_FORM, ADMIN_STATUS_SYNC_FORM, StatusReportSchema } from './report.ts';
import { statusReportFixture } from './report-fixture.ts';

const NOW = Date.parse('2026-12-08T21:00:12.000Z');
const viewer = {
  hosts: [
    { key: 'github', label: 'GitHub', admins: ['docdru'] },
    { key: 'forgejo', label: 'Forgejo', admins: ['daniel'] },
  ],
};

describe('renderStatusPage', () => {
  test('shows the server, the wikis, the notices and the events of the fixture', () => {
    const page = renderStatusPage(statusReportFixture(), viewer, NOW);
    expect(page).toContain('<h1>Server status</h1>');
    expect(page).toContain('GitQuire 1.4.0 · running for 6 days · updated 12 seconds ago');
    expect(page).toContain('needs a look');
    expect(page).toContain('<a href="#wiki-forgejo-7">Show the wiki</a>');
    expect(page).toContain('1.41 GB <span class="of">of 2 GB</span>');
    expect(page).toContain('style="left:80%"');
    expect(page).toContain(
      '71% used. Idle wikis go to sleep above 80%. Each wiki may use up to 256 MB.',
    );
    expect(page).toContain('<span class="owner">github/attentionlab/</span><b>handbook</b>');
    expect(page).toContain('now · 3 people');
    expect(page).toContain('2 min ago <span class="ok"');
    expect(page).toContain('<span class="warn">push failing</span>');
    expect(page).toContain('Answered &quot;server busy&quot; to bob');
    expect(page).toContain('<time datetime="2026-12-08T20:41:00.000Z">20:41</time>');
    expect(page).toContain('<time datetime="2026-12-03T09:14:00.000Z">3 Dec 09:14</time>');
    expect(page).toContain(
      'Only server administrators see this page: docdru (GitHub), daniel (Forgejo).',
    );
    expect(page).toContain('<a href="/api/front-door/status">As JSON</a>');
    expect(page).toContain('overflow-x:auto');
    expect(page).toContain('prefers-color-scheme:dark');
  });

  test('a running wiki can be synced, and not put to sleep while people are in it; an asleep wiki has no buttons', () => {
    const page = renderStatusPage(statusReportFixture(), viewer, NOW);
    expect(page).toContain(
      `<form method="post" action="${ADMIN_STATUS_SLEEP_FORM}"><input type="hidden" name="wiki" value="github-101"><button type="submit" disabled title="People are editing">Put to sleep</button></form>`,
    );
    expect(page).toContain(
      `<form method="post" action="${ADMIN_STATUS_SYNC_FORM}"><input type="hidden" name="wiki" value="github-101"><button type="submit">Sync now</button></form>`,
    );
    expect(page).not.toContain('name="wiki" value="forgejo-7"');
    const idle = statusReportFixture();
    const handbook = idle.wikis[0];
    if (handbook === undefined) throw new Error('fixture changed');
    handbook.connected = 0;
    expect(renderStatusPage(idle, viewer, NOW)).toContain(
      'value="github-101"><button type="submit">Put to sleep</button>',
    );
  });

  test('escapes wiki names, error texts, events and notices', () => {
    const report = statusReportFixture();
    const evil = '<img src=x onerror=alert(1)>';
    const family = report.wikis[1];
    if (family === undefined || family.sync === null) throw new Error('fixture changed');
    family.name = evil;
    family.owner = `"${evil}`;
    family.key = `k"><script>alert(1)</script>`;
    family.sync.pushError = `</div><script>alert(2)</script>`;
    report.events.push({ at: '2026-12-08T20:00:00.000Z', kind: 'push-failed', text: evil });
    report.attention.push({ kind: 'memory-tight', text: `<b onclick=x>${evil}</b>` });
    report.server.version = '<script>v</script>';
    const page = renderStatusPage(
      report,
      { hosts: [{ key: 'h', label: '<i>', admins: [evil] }] },
      NOW,
    );
    expect(page).not.toContain('<img');
    expect(page).not.toContain('<b onclick');
    expect(page).not.toContain('<i>');
    expect(page.match(/<script>/g)).toHaveLength(1);
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(page).toContain('id="wiki-k&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
  });

  test('the reload script carries no data from the report', () => {
    const page = renderStatusPage(statusReportFixture(), viewer, NOW);
    const script = /<script>(.*?)<\/script>/.exec(page)?.[1] ?? '';
    expect(script).toContain('location.replace(location.pathname)');
    expect(script).toContain('30000');
    expect(script).not.toMatch(/handbook|family|1\.4\.0|docdru/);
  });

  test('shows a fixed sentence for a known action result and nothing for anything else', () => {
    const slept = renderStatusPage(statusReportFixture(), viewer, NOW, 'slept');
    expect(slept).toContain('The wiki was put to sleep.');
    const asleep = renderStatusPage(statusReportFixture(), viewer, NOW, 'asleep');
    expect(asleep).toContain('so it was not synced');
    const odd = renderStatusPage(statusReportFixture(), viewer, NOW, '<script>x</script>');
    expect(odd).not.toContain('<script>x');
    expect(odd).not.toContain('class="notice done"');
    for (const inherited of ['constructor', 'toString', '__proto__']) {
      expect(renderStatusPage(statusReportFixture(), viewer, NOW, inherited)).not.toContain(
        'class="notice done"',
      );
    }
  });

  test('copes with a server that cannot read memory, the volume or MCP sessions', () => {
    const report = statusReportFixture();
    report.server.memory = null;
    report.server.volume = null;
    report.server.mcpSessions = null;
    report.wikis = [];
    report.events = [];
    report.attention = [];
    const page = renderStatusPage(report, viewer, NOW);
    expect(page).toContain('cannot read the container');
    expect(page).toContain('No wikis on the hosts you administer.');
    expect(page).not.toContain('needs a look');
  });
});

describe('reportForViewer', () => {
  test('an admin of one host sees only its wikis, events and notices, plus server totals', () => {
    const report = statusReportFixture();
    report.events.push({
      at: '2026-12-08T20:00:00.000Z',
      kind: 'push-failed',
      wiki: 'forgejo-7',
      text: 'family failed',
    });
    report.attention.push({ kind: 'memory-tight', text: 'memory above 80%' });
    const github = reportForViewer(report, ['github']);
    expect(github.wikis.map((wiki) => wiki.key)).toEqual(['github-101']);
    expect(github.events.map((event) => event.text)).not.toContain('family failed');
    expect(github.events).toHaveLength(2);
    expect(github.attention.map((item) => item.kind)).toEqual(['memory-tight']);
    expect(github.server).toEqual(report.server);

    const forgejo = reportForViewer(report, ['forgejo']);
    expect(forgejo.wikis.map((wiki) => wiki.key)).toEqual(['forgejo-7', 'forgejo-9']);
    expect(forgejo.events.map((event) => event.text)).toEqual(['family failed']);
    expect(forgejo.attention).toHaveLength(2);

    expect(reportForViewer(report, ['github', 'forgejo'])).toEqual(report);
    expect(StatusReportSchema.parse(github)).toEqual(github);
  });

  test('an item about one wiki that lost its wiki key is shown to nobody', () => {
    const report = statusReportFixture();
    report.events = [
      { at: '2026-12-08T20:00:00.000Z', kind: 'start', text: 'Started forgejo/docdru/family' },
      { at: '2026-12-08T20:01:00.000Z', kind: 'busy', text: 'too many sessions' },
    ];
    report.attention = [
      { kind: 'push-failing', text: 'forgejo/docdru/family does not push' },
      { kind: 'memory-tight', text: 'memory above 80%' },
    ];
    const shown = reportForViewer(report, ['github', 'forgejo']);
    expect(shown.events.map((event) => event.kind)).toEqual(['busy']);
    expect(shown.attention.map((item) => item.kind)).toEqual(['memory-tight']);
  });

  test('events of a wiki the report does not list are left out', () => {
    const report = statusReportFixture();
    report.events = [{ at: '2026-12-08T20:00:00.000Z', kind: 'start', wiki: 'gone-1', text: 'x' }];
    expect(reportForViewer(report, ['github', 'forgejo']).events).toEqual([]);
  });
});

describe('formatting', () => {
  test.each([
    ['2026-12-08T21:00:10.000Z', 'just now'],
    ['2026-12-08T20:59:40.000Z', '32 seconds ago'],
    ['2026-12-08T20:58:00.000Z', '2 min ago'],
    ['2026-12-08T19:00:00.000Z', '2 h ago'],
    ['2026-12-07T17:40:00.000Z', 'yesterday'],
    ['2026-12-05T10:00:00.000Z', '3 days ago'],
    ['2026-11-28T10:00:00.000Z', '28 Nov'],
  ])('%s is %s', (iso, text) => {
    expect(relativeTime(iso, NOW)).toBe(text);
  });

  test('bytes', () => {
    expect(formatBytes(212 * 1048576)).toBe('212 MB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2 GB');
  });
});
