const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

test('both dashboards are reachable from the workbench and the chat drawer', () => {
  const source = (file) => readFileSync(join(__dirname, '../src', file), 'utf8');
  for (const [route, folder, shortcut] of [
    ['video-factory', 'video-board', 'VideoShortcut'],
    ['quant-cb', 'quant-board', 'BoardShortcut'],
  ]) {
    assert.ok(source(`app/${route}.tsx`).includes('export default'));
    assert.ok(source('app/workbench.tsx').includes(`<${shortcut} />`));
    assert.ok(source(`components/${folder}/shortcut.tsx`).includes(`/${route}?from=`));
    assert.ok(source('components/chat-sidebar.tsx').includes(`/${route}?from=`));
    for (const file of ['app-tabs.tsx', 'app-tabs.web.tsx']) {
      assert.ok(source('components/' + file).includes(`name="${route}"`));
    }
  }
});
const host = 'https://8-153-102-156.sslip.io',
  url = host + '/agent/api/video-factory/snapshot.json';
const at = '2026-12-13T06:01:00Z',
  publishedAt = '2026-12-12T06:00:00Z';
function client(fetch) {
  const file = join(__dirname, '../src/db/video-board.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, fetch });
  return exports;
}
const lecture = () => ({
  version: 1,
  generatedAt: at,
  totalEpisodes: 1,
  channels: ['douyin', 'channels'].map((key) => ({
    key,
    label: key,
    last: at,
    matched: 1,
    due: 0,
    status: 'ok',
  })),
  episodes: [{ id: 'v1', duration: 28, cover: null, scenes: [{ line: '练球时怎么检查过网？', at: 0 }] }],
  works: [
    {
      episode: 'v1',
      title: '网球',
      track: 'hot30',
      format: 'event',
      topic: '模型',
      hook: null,
      platform: 'douyin',
      publishedAt,
      latest: { at, views: 500, collects: 7, comments: 0 },
      day: { at, views: 400, completion5s: 38, completionRate: 12 },
      sampleStatus: 'ready',
      sampleLabel: '有效',
      retention: {
        at,
        series: [
          [100, 100],
          [43, null],
        ],
      },
      history: [[at, 500]],
      windows: [null, null, at, null, null],
      experiment: 'baseline',
    },
  ],
  policy: { minViews: 100, minGroup: 3, window: 24, tolerance: 0.5, exploreEvery: 5 },
  rules: [],
  demand: [],
});
const signal = new AbortController().signal;
const cfg = { url: host + '/agent', token: 'fixture-only' };
test('both paired profiles can only read the exact snapshot endpoint with a bearer header', async () => {
  const calls = [];
  const api = client(async (u, opts) => {
    calls.push([u, opts]);
    return new Response(JSON.stringify(lecture()), { headers: { 'Content-Type': 'application/json' } });
  });
  for (const profile of ['/agent', '/pc-agent/']) {
    const b = await api.fetchVideoBoard({ ...cfg, url: host + profile }, signal);
    assert.equal(b.works.length, 1);
  }
  assert.equal(calls.length, 2);
  for (const [u, o] of calls) {
    assert.equal(u, url);
    assert.equal(o.method, 'GET');
    assert.equal(o.headers.Authorization, 'Bearer ' + cfg.token);
    assert.equal(o.redirect, 'error');
    assert.equal(o.cache, 'no-store');
    assert.equal(o.credentials, 'omit');
  }
  for (const bad of [
    '',
    'http://8-153-102-156.sslip.io/agent',
    host + '/other',
    host + '/agent?token=a',
    host + '.example.org/agent',
  ]) {
    await assert.rejects(api.fetchVideoBoard({ ...cfg, url: bad }, signal), (e) => e.pairing === true);
  }
  await assert.rejects(api.fetchVideoBoard({ ...cfg, token: '' }, signal), (e) => e.pairing === true);
  assert.equal(calls.length, 2);
});
test('unavailable, malformed or redirected snapshots do not become valid reports', async () => {
  for (const response of [{ status: 401 }, { status: 403 }])
    await assert.rejects(
      client(async () => response).fetchVideoBoard(cfg, signal),
      (e) => e.pairing === true
    );
  for (const r of [
    { status: 200, ok: true, redirected: true },
    { status: 200, ok: true, url: host + '/login' },
    new Response('not data'),
  ])
    await assert.rejects(client(async () => r).fetchVideoBoard(cfg, signal));
  const api = client();
  for (const mutate of [
    (b) => b.works.push(b.works[0]),
    (b) => (b.episodes[0].cover = 'https://other.example/poster'),
    (b) => (b.works[0].retention.series[1][0] = 102),
    (b) => (b.works[0].day.at = publishedAt),
    (b) => (b.works[0].latest.views = -1),
    (b) => (b.works[0].history = [['not a date', 43]]),
    (b) => (b.channels[1].key = 'unknown'),
  ]) {
    const v = lecture();
    mutate(v);
    assert.throws(() => api.parseVideoBoard(v));
  }
});
test('首小时和六小时只合计各自的实采，旧快照不拿最新值补齐', () => {
  const api = client();
  assert.equal(api.totals(api.parseVideoBoard(lecture()).works, 'firstHour', 'views'), null);
  const b = lecture(),
    w = b.works[0];
  w.track = w.format = 'independent';
  w.firstHour = { at: '2026-12-12T07:00:00Z', views: 0 };
  w.sixHours = { at: '2026-12-12T12:30:00Z', views: 75 };
  w.windows[0] = w.firstHour.at;
  w.windows[1] = w.sixHours.at;
  const rows = api.parseVideoBoard(b);
  assert.equal(api.formatLabel(w), '独立作品');
  assert.equal(api.totals(rows.works, 'firstHour', 'views'), 0);
  assert.equal(api.combinedVideoData(rows, 'sixHours', 'views').total, 75);
  assert.equal(api.combinedVideoData(rows, 'sixHours', 'comments').total, null);
  for (const at of ['2026-12-12T11:59:59Z', '2026-12-12T12:30:01Z']) {
    w.sixHours.at = at;
    w.windows[1] = at;
    assert.throws(() => api.parseVideoBoard(b));
  }
  w.sixHours.at = '2026-12-12T12:05:00Z';
  assert.throws(() => api.parseVideoBoard(b));
});
test('zero, missing, first-day and cumulative counts remain distinct', () => {
  const api = client();
  const b = api.parseVideoBoard(lecture());
  assert.equal(api.totals(b.works, 'day', 'views'), 400);
  assert.equal(api.totals(b.works, 'latest', 'views'), 500);
  assert.equal(api.totals(b.works, 'latest', 'comments'), 0);
  assert.equal(api.totals(b.works, 'day', 'comments'), null);
  assert.equal(api.proportion({ at, views: 0, collects: 2 }, 'collects'), null);
  assert.equal(api.proportion(b.works[0].latest, 'collects'), 1.4);
  assert.equal(api.beijing(at), '12-13 14:01');
  assert.equal(api.pct(null), '—');
});
test('video board links from the drawer and workbench resolve in both layouts', () => {
  for (const file of [
    'src/components/app-tabs.tsx',
    'src/components/app-tabs.web.tsx',
    'src/components/chat-sidebar.tsx',
    'src/components/video-board/shortcut.tsx',
  ]) {
    const raw = readFileSync(join(__dirname, '..', file), 'utf8');
    assert.match(raw, /\/video-factory/);
  }
  assert.match(readFileSync(join(__dirname, '../src/app/workbench.tsx'), 'utf8'), /VideoShortcut/);
});
test('两平台按剧集合并，旧快照中退役渠道的作品、指标和评论信号全部排除', () => {
  const api = client();
  const b = lecture(),
    base = b.works[0];
  b.channels.push({ key: 'xhs', label: 'old', paused: true, status: 'paused' });
  b.demand.push({ platform: 'xhs', label: 'archived', count: 15, episodes: 1 });
  b.rules.push({ platform: 'xhs', name: 'old', points: 3, n: 5, peers: 5, delta: 4 });
  b.episodes.push({ ...b.episodes[0], id: 'v2' });
  b.works.push({
    ...base,
    platform: 'channels',
    retention: null,
    latest: { at, views: 300, followers: 1, comments: 1 },
    day: { at, views: 250 },
  });
  b.works.push({
    ...base,
    platform: 'xhs',
    retention: null,
    latest: { at, views: 60, collects: 1 },
    day: null,
  });
  b.works.push({ ...base, episode: 'v2', latest: { at, views: 25, collects: 0, comments: 0 }, day: null });
  b.episodes.push({ ...b.episodes[0], id: 'archived-only' });
  b.works.push({ ...base, episode: 'archived-only', platform: 'xhs' });
  b.totalEpisodes = 3;
  const current = api.parseVideoBoard(b);
  assert.equal(current.channels.length, 2);
  assert.equal(current.totalEpisodes, 2);
  assert.doesNotMatch(JSON.stringify(current), /xhs|archived-only/);
  const all = api.combinedVideoData(current, 'latest', 'views');
  assert.equal(all.groups.length, 2);
  assert.equal(all.records, 3);
  assert.equal(all.total, 825);
  assert.equal(all.groups.find((g) => g.episode.id === 'v1').total, 800);
  assert.equal(all.groups.find((g) => g.episode.id === 'v2').total, 25);
  assert.equal(all.cards.find((c) => c.key === 'collects').value, 7);
  assert.equal(all.cards.find((c) => c.key === 'followers').known, 1);
  assert.equal(
    all.cards.some((c) => c.key === 'completionRate'),
    false
  );
  assert.equal(api.combinedVideoData(b, 'latest', 'views').total, 825);
  assert.equal(api.combinedVideoData(b, 'day', 'views').total, 650);
  assert.equal(
    api.combinedVideoData(b, 'day', 'views').groups.find((g) => g.episode.id === 'v2').total,
    null
  );
  const follows = api.combinedVideoData(b, 'latest', 'followers');
  assert.equal(follows.total, 1);
  assert.equal(
    follows.sources.some((s) => s.channel.key === 'xhs'),
    false
  );
  assert.equal(follows.sources.find((s) => s.channel.key === 'channels').portion, 1);
  assert.equal(api.combinedVideoData(b, 'day', 'shares').total, null);
});
test('评论只有白名单字段可显示，旧版快照缺少正文时仍可读', () => {
  const api = client(),
    plain = lecture();
  assert.equal(api.parseVideoBoard(plain).works[0].comments, undefined);
  const c = {
    text: '请实测',
    kind: 'viewer',
    timeKnown: true,
    at,
    reply: true,
    parent: '支持手机吗',
    tags: ['实测需求'],
  };
  const v = lecture();
  v.works[0].comments = { stored: 3, viewers: 2, items: [c] };
  assert.equal(api.parseVideoBoard(v).works[0].comments.items[0].text, '请实测');
  for (const error of [
    { kind: 'other' },
    { text: '' },
    { text: '长'.repeat(1001) },
    { at: 'bad time' },
    { tags: 'text' },
    { parent: 23 },
  ]) {
    const invalid = structuredClone(v);
    Object.assign(invalid.works[0].comments.items[0], error);
    assert.throws(() => api.parseVideoBoard(invalid));
  }
  const wrong = structuredClone(v);
  wrong.works[0].comments.viewers = 7;
  assert.throws(() => api.parseVideoBoard(wrong));
});
