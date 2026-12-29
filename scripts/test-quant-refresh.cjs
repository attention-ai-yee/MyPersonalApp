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
