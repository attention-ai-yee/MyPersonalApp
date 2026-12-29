const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');

function read(name) {
  return fs.readFileSync(path.join(__dirname, '../src', name), 'utf8');
}
function compile(name, globals = {}) {
  const { outputText } = ts.transpileModule(read(name), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, ...globals });
  return exports;
}
const { minuteView, estimate, expectingMinute } = compile('db/quant-intraday.ts');
const board = { through: '2026-12-28', next: '2026-12-29' };
const at = (t) => Date.parse(board.next + 'T' + t + '+08:00');
const bond = '127089.SZ';
const raw = { day: board.next, taken: '10:15:05', quotes: { [bond]: { price: 80, open: 78, quoted: '101504' } } };
const frame = minuteView(raw, board, at('10:15:20'));
const account = {
  nav: 20000,
  cash: 18460,
  positions: [{ code: bond, lots: 2, mark: 77, value: 1540, floating: -260 }],
  pending: [],
};

test('one lot is ten bonds and intraday views never write the close', () => {
  const frozen = structuredClone(account);
  const a = estimate(account, frame);
  assert.equal(a.nav, 20060);
  assert.equal(a.pnl, 60);
  assert.equal(a.rate, 0.003);
  assert.equal(a.rows[0].market, 1600);
  assert.equal(a.rows[0].unrealized, -200);
  assert.deepEqual(account, frozen);
});

test('a first C6 buy plan stays cash even with a known opening quote', () => {
  const a = estimate(
    { nav: 40000, cash: 40000, positions: [], pending: [{ code: bond, side: 'buy', lots: 3 }] },
    frame,
  );
  assert.equal(a.nav, 40000);
  assert.equal(a.pnl, 0);
  assert.equal(a.rows.length, 0);
  assert.equal(a.buyMove, 60);
  const sell = estimate({ ...account, pending: [{ code: bond, side: 'sell', lots: 2 }] }, frame);
  assert.equal(sell.nav, 20060);
  assert.equal(sell.buyMove, null);
});

test('no carried quote after a new close, missed session, or day boundary', () => {
  assert.ok(!expectingMinute(board, at('09:10:00')));
  assert.ok(expectingMinute(board, at('11:15:00')));
  for (const bad of [null, {}, { ...raw, quotes: {} }, { ...raw, taken: '10:60:00' }, { ...raw, day: board.through }])
    assert.equal(minuteView(bad, board, at('10:16:00')), null);
  assert.equal(minuteView(raw, { through: board.next, next: '2026-12-30' }, at('10:16:00')), null);
  assert.equal(minuteView(raw, board, at('10:16:00') + 86400000), null);
  assert.equal(minuteView(raw, board, at('09:30:00')), null);
  assert.equal(minuteView(raw, { ...board, next: null }, at('10:16:00')), null);
});

test('delayed feeds, lunch and pending settlement are distinct in Beijing time', () => {
  assert.equal(frame.phase, '盘中估算');
  assert.equal(minuteView(raw, board, at('10:19:00')).phase, '行情延迟');
  assert.equal(minuteView({ ...raw, taken: '11:30:05' }, board, at('12:20:00')).phase, '午间休市');
  assert.equal(minuteView({ ...raw, taken: '11:30:05' }, board, at('13:02:00')).phase, '行情延迟');
  assert.equal(minuteView({ ...raw, taken: '15:01:05' }, board, at('18:00:00')).phase, '收盘待封存');
});

test('stale individual quotes and malformed prices never zero holdings', () => {
  for (const change of [
    { quoted: '100000' },
    { price: 0 },
    { price: NaN },
    { quoted: '101799' },
    { price: Infinity },
  ]) {
    const partial = minuteView(
      { ...raw, quotes: { ...raw.quotes, '110001.SH': raw.quotes[bond], [bond]: { ...raw.quotes[bond], ...change } } },
      board,
      at('10:15:20'),
    );
    const a = estimate(account, partial);
    assert.equal(a.covered, 0);
    assert.equal(a.nav, account.nav);
    assert.equal(a.rows[0].q, null);
  }
});

test('polls once a minute only in the foreground, with at most one request', async () => {
  let tick,
    listener,
    close,
    delay,
    requests = 0,
    remove = false,
    clear = false,
    latestSignal;
  const modules = {
    'expo-router': {
      useFocusEffect: (cb) => {
        close = cb();
      },
    },
    react: { useCallback: (fn) => fn, useRef: (current) => ({ current }), useState: (val) => [val, () => {}] },
    'react-native': {
      AppState: {
        currentState: 'active',
        addEventListener: (_, cb) => {
          listener = cb;
          return {
            remove: () => {
              remove = true;
            },
          };
        },
      },
    },
    '@/db/bridge-client': { loadBridgeConfig: async () => ({}) },
    '@/db/quant-board': {
      fetchBoard: async (_, signal) => {
        requests++;
        latestSignal = signal;
        if (requests === 3) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        return {};
      },
    },
  };
  const { useBoard } = compile('components/quant-board/use-board.ts', {
    require: (id) => modules[id],
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: (cb, ms) => {
      tick = cb;
      delay = ms;
    },
    clearInterval: () => {
      clear = true;
    },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  useBoard();
  await flush();
  assert.equal(delay, 60000);
  assert.equal(requests, 1);
  tick();
  tick();
  await flush();
  assert.equal(requests, 2);
  listener('background');
  tick();
  await flush();
  assert.equal(requests, 2);
  listener('active');
  await flush();
  close();
  await flush();
  assert.equal(requests, 3);
  assert.ok(latestSignal.aborted);
  assert.ok(remove && clear);
});
