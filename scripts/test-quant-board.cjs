const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const agent = 'https://8-153-102-156.sslip.io/agent';
const cfg = { url: agent, token: 'fixture' };
const signal = new AbortController().signal;
function client(fetch) {
  const file = join(__dirname, '../src/db/quant-board.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, fetch });
  return exports;
}
function fixture() {
  const { allKinds, accountId } = client();
  const stamp = { version: 1, through: '2030-12-13', revision: 'original' };
  const accounts = {},
    series = {};
  for (const c of [20, 40]) {
    for (const k of allKinds) {
      const key = accountId(k, c);
      accounts[key] = {
        nav: c * 1000,
        cash: c * 1000,
        cumulative: 0,
        daily: 0,
        drawdown: 0,
        pnl: 0,
        count: 0,
        positions: [],
        pending: [],
        fills: [],
        missed: [],
        flows: [],
      };
      series[key] = [[c * 1000, c * 1000, 0]];
    }
  }
  const order = {
    side: 'buy',
    signal: stamp.through,
    lots: 1,
    code: '110001.SH',
    name: '样本转债',
    carry: false,
    reason: '调仓',
  };
  accounts['C1-W-20k'].pending.push(order);
  const board = {
    ...stamp,
    accounts,
    series,
    source: 'abc',
    days: [stamp.through],
    next: '2030-12-16',
    signal: stamp.through,
    quality: { checks: 12, accounts: 12, f4_unknown: [], f4_review: [], unresolved_delist: [] },
    activity: [
      { ...order, signal: '2030-12-12', day: stamp.through, reason: '现金不足', type: 'missed', account: 'C2-20k' },
      {
        ...order,
        signal: '2030-12-12',
        day: stamp.through,
        type: 'fills',
        account: 'C1-20k',
        price: 99,
        fee: 1,
        slippage: 0.99,
        amount: 990,
      },
    ],
    comparisons: [],
    ic: [],
    models: [{ day: stamp.through, eligible: 0, rejected: 0, scores: [] }],
  };
  return {
    board,
    health: {
      ...stamp,
      at: '2030-12-13T17:44:00+08:00',
      jobs: [],
      matched: [],
      incidents: [],
      apis: {},
      reserve: {},
    },
  };
}

test('only configured HTTPS cloud/PC profiles can use the paired board', async () => {
  const deny = client(() => assert.fail('untrusted destination'));
  for (const url of [
    '',
    'http://8-153-102-156.sslip.io/agent',
    'https://example.org/agent',
    agent + '/other',
    agent + '?token=1',
  ]) {
    await assert.rejects(deny.fetchBoard({ url, token: 'test' }, signal), (e) => e.pairing);
  }
  await assert.rejects(deny.fetchBoard({ ...cfg, token: ' ' }, signal), (e) => e.pairing);
  const { board, health } = fixture();
  const requests = [];
  const paired = client(async (url, options) => {
    requests.push(url);
    assert.equal(options.headers.Authorization, 'Bearer fixture');
    assert.equal(options.method, 'GET');
    assert.equal(options.signal, signal);
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
    return Response.json(url.endsWith('health.json') ? health : board);
  });
  for (const url of [agent + '/', agent.replace('/agent', '/pc-agent')]) {
    const current = await paired.fetchBoard({ ...cfg, url }, signal);
    assert.equal(current.board.through, board.through);
    assert.equal(current.health.revision, 'original');
  }
  assert.deepEqual(
    requests,
    [...Array(2)].flatMap(() => ['snapshot', 'health'].map((k) => agent + '/api/quant-cb/' + k + '.json')),
  );
});

test('only sealed balances reach the mobile board even when health includes live data', async () => {
  const { board, health } = fixture();
  const pulse = { ...health, intraday: { day: board.next, quotes: { '110001.SH': { price: 999 } } } };
  const api = client(async (url) => Response.json(url.endsWith('health.json') ? pulse : board));
  const current = await api.fetchBoard(cfg, signal);
  assert.equal(current.health.through, board.through);
  assert.ok(!('intraday' in current.health));
  assert.deepEqual(current.board.accounts, board.accounts);
  for (const path of ['app/quant-cb.tsx', 'components/quant-board/shortcut.tsx']) {
    const screen = readFileSync(join(__dirname, '../src', path), 'utf8');
    assert.doesNotMatch(screen, /盘中估算|minuteView|quant-intraday|假设盈亏/);
    assert.match(screen, /board\.through/);
  }
});

test('do not present pending orders or non-fills as trades', () => {
  const c = client(),
    { board } = fixture();
  const rows = c.boardActivity(c.parseBoard(board));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].type, 'pending');
  assert.equal(rows[0].account, 'C1-W-20k');
  assert.equal(rows[0].day, board.next);
  assert.equal(rows[1].type, 'fills');
  assert.equal(rows[2].type, 'missed');
  assert.equal(board.activity[0].type, 'missed');
});

test('drop incompatible dates, series, audit and holding totals', () => {
  const c = client();
  for (const edit of [
    (b) => b.days.pop(),
    (b) => b.quality.checks--,
    (b) => b.accounts['C1-20k'].cash--,
    (b) => b.accounts['C2-40k'].count++,
    (b) => b.series['B1-20k'][0][0]++,
    (b) => b.models[0].rejected++,
    (b) => (b.activity[1].price = NaN),
    (b) => (b.version = 2),
    (b) => (b.activity[0].signal = b.activity[0].day),
    (b) => (b.models[0].day = '2040-01-01'),
  ]) {
    const { board } = fixture();
    edit(board);
    assert.throws(() => c.parseBoard(board));
  }
});

test('never cache stale system health alongside a fresh snapshot; reject invalid pairings', async () => {
  const { board, health } = fixture();
  for (const invalid of [{ ...health, through: '2029-04-25' }, { ...health, revision: 'old' }, null]) {
    const c = client(async (url) => Response.json(url.endsWith('health.json') ? invalid : board));
    const result = await c.fetchBoard(cfg, signal);
    assert.equal(result.health, null);
    assert.equal(result.board.through, board.through);
  }
  const c = client(async (url) =>
    url.endsWith('health.json') ? new Response(null, { status: 401 }) : Response.json(board),
  );
  await assert.rejects(c.fetchBoard(cfg, signal), (e) => e.pairing);
  const html = client(async () => new Response('<html>gateway</html>'));
  await assert.rejects(html.fetchBoard(cfg, signal), /暂时无法/);
});

function watchedFixture() {
  const { board } = fixture();
  board.watchVersion = 1;
  for (const k of ['C1-20k', 'C3-40k']) {
    const acct = board.accounts[k];
    acct.cash -= 880;
    acct.count = 1;
    acct.positions.push({
      code: '110002.SH',
      name: '示例券',
      lots: 1,
      cost: 100,
      mark: 88,
      value: 880,
      weight: 880 / acct.nav,
      floating: -120,
      flags: ['收盘价低于 90 元', '单券亏损达到 10%'],
      industry: '电力',
      rating: 'AA',
      remaining: 6,
      premium: 14.5,
      call: null,
      years: 1.8,
      watch: {
        asOf: board.through,
        lowSince: board.through,
        lossSince: k.startsWith('C3') ? null : board.through,
        net: k.startsWith('C3') ? -90 : -120,
        rate: k.startsWith('C3') ? -0.09 : -0.12,
        income: k.startsWith('C3') ? 30 : 0,
      },
    });
  }
  return board;
}
test('one warning group preserves account-specific facts and leaves orders intact', () => {
  const c = client();
  const b = watchedFixture();
  const original = JSON.stringify(b);
  const orders = c.boardOrders(b);
  const { groups, accounts } = c.bondWarnings(c.parseBoard(b));
  assert.equal(groups.length, 1);
  assert.equal(accounts, 2);
  assert.equal(groups[0].length, 2);
  assert.equal(groups[0][0].watch.lossSince, b.through);
  assert.equal(groups[0][1].watch.lossSince, null);
  assert.equal(c.bondWarnings(b, 'C3-40k').accounts, 1);
  assert.equal(c.bondWarnings(b, 'C2-20k').accounts, 0);
  assert.deepEqual(c.boardOrders(b), orders);
  assert.equal(JSON.stringify(b), original);
  assert.equal(c.bondWarnings(fixture().board).groups.length, 0);
});
test('the app rejects future alerts and requires current, consistent loss fields', () => {
  const c = client();
  for (const edit of [
    (p) => (p.watch.lowSince = '2030-12-14'),
    (p) => (p.watch.rate = NaN),
    (p) => (p.watch.asOf = null),
    (p) => (p.watch.income = -1),
    (p) => (p.watch = undefined),
    (p) => (p.watch.lossSince = 'missing'),
    (p) => (p.watch.net = null),
  ]) {
    const b = watchedFixture();
    edit(b.accounts['C1-20k'].positions[0]);
    assert.throws(() => c.parseBoard(b));
  }
});

test('C4 waiting is separate from existing accounts and contains no fictitious balance', () => {
  const { board } = fixture();
  const api = client();
  const c4 = {
    status: 'waiting',
    version: 1,
    effective: '2030-12-14T08:00:00+08:00',
    checkedAt: '2030-12-14T08:45:01+08:00',
    first: '2030-12-20',
    opening: '2030-12-23',
    through: board.through,
    revision: 'original',
    overdue: [],
  };
  assert.equal(api.parseC4(c4, board).status, 'waiting');
  assert.equal(api.parseC4({ ...c4, accounts: {} }, board).status, 'failed');
  assert.equal(api.parseC4({ ...c4, revision: 'old' }, board).status, 'failed');
  assert.equal(api.parseC4(null, board), undefined);
  assert.equal(api.boardOrders(board).length, 1);
});
test('C4 activity, nominal capital and series are checked independently', () => {
  const { board } = fixture(),
    api = client();
  const c4 = {
    status: 'active',
    version: 1,
    effective: '2030-12-11T08:00:00+08:00',
    checkedAt: '2030-12-13T19:40:01+08:00',
    first: board.through,
    opening: board.next,
    through: board.through,
    next: board.next,
    revision: board.revision,
    overdue: [],
    accounts: {},
    navs: {},
    activity: [],
    days: board.days,
    late: [],
  };
  for (const id of api.c4Ids) {
    c4.accounts[id] = { ...board.accounts['C1-40k'], stopped: false, pending: [...board.accounts['C1-W-20k'].pending] };
    c4.navs[id] = [40000];
  }
  assert.equal(api.parseC4(c4, board).status, 'active');
  assert.equal(api.boardActivity(c4).length, 2);
  assert.ok(api.boardActivity(c4).every((item) => item.type === 'pending' && item.account.startsWith('C4')));
  c4.activity.push(board.activity[0]);
  assert.equal(api.parseC4(c4, board).status, 'failed');
  c4.activity.pop();
  c4.accounts['C4-40k'].cash = 39999;
  assert.equal(api.parseC4(c4, board).status, 'failed');
  assert.equal(api.parseBoard(board).accounts['C1-40k'].cash, 40000);
});
test('the original formal failure count is never masked or silently accepted', () => {
  const { board } = fixture(),
    api = client();
  board.quality.checks = 11;
  assert.throws(() => api.parseBoard(board));
  const issue = { day: board.through, account: 'C1-40k', late: true, missedExits: [] };
  board.quality.executionExceptions = [issue];
  assert.equal(api.parseBoard(board).quality.checks, 11);
  issue.late = false;
  assert.throws(() => api.parseBoard(board));
  issue.missedExits.push('113051.SH');
  assert.equal(api.parseBoard(board).quality.checks, 11);
  board.quality.checks = 10;
  board.quality.executionExceptions.push(issue);
  assert.throws(() => api.parseBoard(board));
});

test('overview shows C4 separately for either starting capital and retains the original audit scope', () => {
  const api = client();
  assert.deepEqual([...api.overviewChoices], ['C1', 'C1-W', 'C2', 'C3', 'C4', 'C4-W', 'C6']);
  for (const cap of [20, 40]) {
    for (const k of ['C4', 'C4-W']) {
      const a = api.overviewAccount(k, cap);
      assert.equal(a.group, 'c4');
      assert.equal(a.capital, 40);
      assert.equal(a.id, k + '-40k');
    }
    assert.equal(api.overviewAccount('C1-W', cap).id, 'C1-W-' + cap + 'k');
  }
  assert.equal(api.candidateIds.length, 8);
  assert.equal(api.allKinds.length, 6);
});

test('C4 peers, model day, score components and matched random controls must be verified', () => {
  const { board } = fixture();
  const api = client();
  const view = {
    status: 'active',
    version: 1,
    effective: '2030-12-11T08:00:00+08:00',
    checkedAt: '2030-12-13T19:40:01+08:00',
    first: board.through,
    opening: board.next,
    through: board.through,
    next: board.next,
    revision: board.revision,
    overdue: [],
    accounts: {},
    navs: {},
    activity: [],
    days: board.days,
    late: [],
  };
  const row = {
    code: '113999.SH',
    name: '样本',
    industry: '测试',
    close: 100,
    years: 2,
    prediction: -0.1,
    model: 0.6,
    cheap: 0.7,
    score: 1.3,
    status: 'eligible',
    held: [],
    exits: [],
    ranks: {},
  };
  const info = {
    signals: {},
    peers: {},
    random: {},
    ic: [{ day: board.through, pairs: 0, value: null }],
    models: [{ day: board.through, rows: [row] }],
  };
  for (const k of api.c4Peers) info.peers[k] = [40000];
  api.c4Ids.forEach((id, i) => {
    view.accounts[id] = { ...board.accounts['C1-40k'], stopped: false };
    view.navs[id] = [40000];
    row.ranks[id] = 1;
    info.signals[id] = board.through;
    info.random[id] = {
      frequency: i ? 'weekly' : 'monthly',
      count: 1000,
      tied: 1000,
      percentile: 100,
      median: 0,
      p80: 0,
    };
  });
  view.insights = info;
  assert.equal(api.parseC4(view, board).insights.models[0].rows[0].score, 1.3);
  for (const mutate of [
    (x) => x.peers['B1-40k'].push(1),
    (x) => (x.peers['B2-40k'][0] = Infinity),
    (x) => (x.random['C4-W-40k'].frequency = 'monthly'),
    (x) => (x.random['C4-40k'].count = 999),
    (x) => (x.signals['C4-40k'] = '2030-12-15'),
    (x) => (x.models[0].rows[0].cheap = 0.2),
    (x) => (x.models[0].rows[0].ranks['C4-W-40k'] = 3),
    (x) => (x.ic[0].value = 2),
  ]) {
    const copy = structuredClone(view);
    mutate(copy.insights);
    const result = api.parseC4(copy, board);
    assert.equal(result.status, 'active');
    assert.equal(result.insights, undefined);
    assert.equal(result.accounts['C4-40k'].cash, 40000);
  }
  assert.equal(api.bondWarnings(view).accounts, 0);
  assert.equal(api.c4Stats([40000, 50000, 35000, 42000]).drawdown.toFixed(3), '0.300');
  assert.equal(api.c4Stats([40000, 50000, 35000, 42000]).cumulative.toFixed(3), '0.050');
});

test('C6 is always visible, shows placeholders until signed closes, and never joins the C4 or original account groups', () => {
  const api = client(),
    { board } = fixture();
  assert.equal(api.overviewAccount('C6', 20).capital, 40);
  const wait = {
    version: 1,
    status: 'waiting',
    revision: board.revision,
    through: board.through,
    effective: '2030-12-14T10:01:00+08:00',
    checkedAt: '2030-12-14T20:01:00+08:00',
    overdue: [],
    first: '2030-12-16',
    opening: '2030-12-17',
    starts: { 'C6-1': '2030-12-16', 'C6-2': '2030-12-23', 'C6-3': null, 'C6-4': null },
    terms: {
      capital: 40000,
      spacing: 5,
      fee: 5,
      target: 15,
      lots: 3,
      gain: 0.05,
      margin: 0.001,
      baseCap: 130,
      ceiling: 150,
      promise: 120,
      bonus: 1,
      gap: 1.5,
    },
  };
  assert.equal(api.parseC6(wait, board).status, 'waiting');
  for (const x of [
    { accounts: {} },
    { revision: 'old' },
    { opening: wait.first },
    { first: board.through },
    { terms: { ...wait.terms, capital: 20000 } },
  ]) {
    assert.equal(api.parseC6({ ...wait, ...x }, board).status, 'failed');
  }
  const view = {
    ...wait,
    status: 'active',
    effective: '2030-12-13T10:00:00+08:00',
    first: board.through,
    opening: board.next,
    days: board.days,
    next: board.next,
    missed: [],
    starts: { ...wait.starts, 'C6-1': board.through },
    navs: {},
    accounts: {},
    plans: {},
    index: [40000],
    decision: null,
    activity: [],
    limitSales: {},
    cap: 135,
    scores: [
      {
        code: '113001.SH',
        name: '样本',
        industry: '样本',
        price: 120,
        years: 3,
        parts: [0.2, 0.3, 0.5],
        bonus: 1,
        score: 2,
        eligible: true,
      },
    ],
  };
  for (const id of api.c6Ids) {
    view.accounts[id] = { ...board.accounts['C1-40k'], stopped: false };
    view.navs[id] = [40000];
    view.limitSales[id] = 0;
  }
  view.accounts['C6-1'].pending = board.accounts['C1-W-20k'].pending;
  for (const p of api.c6Plans) view.plans[p] = [40000];
  assert.equal(api.parseC6(view, board).status, 'active');
  assert.deepEqual(
    [...api.boardOrders(view)].map((r) => r.account),
    ['C6-1'],
  );
  assert.equal(api.bondWarnings(view).groups.length, 0);
  for (const edit of [
    (v) => (v.plans.C6[0] = 40100),
    (v) => (v.scores[0].score = 1),
    (v) => (v.accounts['C6-2'].pending = v.accounts['C6-1'].pending),
    (v) => v.activity.push(board.activity[0]),
    (v) => (v.limitSales['C6-1'] = -1),
    (v) => (v.cap = 151),
    (v) => v.index.push(1),
    (v) => (v.starts['C6-1'] = '2030-12-05'),
  ]) {
    const copy = structuredClone(view);
    edit(copy);
    assert.equal(api.parseC6(copy, board).status, 'failed');
  }
  assert.equal(api.parseBoard(board).quality.accounts, 12);
});
