import type { BridgeConfig } from './bridge-client';

// Only the known personal deployment accepts the pairing token for this board.
// The two Agent profiles share a pairing, but the read-only exports live in the cloud.
const ORIGIN = 'https://8-153-102-156.sslip.io';
const BOARD = ORIGIN + '/agent/api/quant-cb/';
export const strategies = ['C1', 'C1-W', 'C2', 'C3'] as const;
export const allKinds = [...strategies, 'B1', 'B2'] as const;
export type Strategy = (typeof strategies)[number];
export type Kind = (typeof allKinds)[number];
export type Capital = 20 | 40;
export const names: Record<Kind, string> = {
  C1: '月度低价',
  'C1-W': '周度低价',
  C2: '分层随机',
  C3: '模型过滤',
  B1: '中证转债',
  B2: '合格池等权',
};
export const accountId = (kind: Kind, cap: Capital) => `${kind}-${cap}k`;
export const candidateIds = ([20, 40] as const).flatMap((cap) => strategies.map((kind) => accountId(kind, cap)));

type Bond = { code: string; name: string };
export type PositionWatch = {
  asOf: string | null;
  lowSince: string | null;
  lossSince: string | null;
  net: number | null;
  rate: number | null;
  income: number;
};
export type Position = Bond & {
  watch?: PositionWatch;
  lots: number;
  mark: number;
  cost: number;
  value: number;
  weight: number;
  floating: number;
  industry: string;
  rating: string;
  premium: number | null;
  call: string | null;
  remaining: number | null;
  years: number | null;
  flags: string[];
};
type Order = Bond & {
  side: 'buy' | 'sell';
  lots: number;
  signal: string;
  reason: string;
};
type Fill = Order & { price: number; amount: number; fee: number; slippage: number };
type CashFlow = Bond & { amount: number; kind: string; estimated: boolean };
type Instruction = Order & { carry: boolean };
export type PastItem = { account: string; day: string } & (
  (Fill & { type: 'fills' }) | (Order & { type: 'missed' }) | (CashFlow & { type: 'flows' })
);
export type BoardItem = PastItem | (Instruction & { account: string; day: string | null; type: 'pending' });
export type Account = {
  nav: number;
  cash: number;
  count: number;
  pnl: number;
  daily: number;
  cumulative: number;
  drawdown: number;
  stopped: boolean;
  percentile?: number;
  positions: Position[];
  pending: Instruction[];
  fills: Fill[];
  missed: Order[];
  flows: CashFlow[];
};
export type ModelView = {
  day: string;
  eligible: number;
  rejected: number;
  scores: (Bond & {
    score: number;
    rejected: boolean;
    close: number | null;
    premium: number | null;
    industry: string;
  })[];
};
type Stamp = { version: 1; through: string; revision: string };
export type BoardSnapshot = Stamp & {
  watchVersion?: 1;
  next: string | null;
  days: string[];
  source: string;
  signal: string;
  series: Record<string, [number, number, number][]>;
  accounts: Record<string, Account>;
  activity: PastItem[];
  models: ModelView[];
  ic: { day: string; signal: string; value: number | null; pairs: number }[];
  comparisons: {
    month: string;
    candidate: string;
    complete: boolean;
    through: string;
    difference: number;
    net_yuan_difference: number;
    overlap: number | null;
    avoided_loss: number;
    missed_profit: number;
    substitutes: number;
    cost_difference: number;
  }[];
  quality: {
    checks: number;
    accounts: number;
    b1: number;
    fills: number;
    random: number;
    eligible: number;
    stockReserve?: boolean;
    f4_unknown: string[];
    f4_review: string[];
    unresolved_delist: string[];
  };
};
export type Health = Stamp & {
  at: string;
  jobs: { kind: string; at: string; status: string }[];
  apis: Record<string, boolean>;
  probe: string | null;
  estimated: string | null;
  alternate: number;
  incidents: string[];
  pending: number;
  sendErrors: number;
  queued: number;
  auditErrors: number;
  lastSent: string | null;
  publicFailures: number;
  matched: { passed: boolean; count: number; traded: number }[];
  reserve: Partial<{
    ready: boolean;
    retrospective: boolean;
    date: string;
    at: string;
    equities: number;
    bonds: number;
    indices: number;
    suspended: number;
    verified: number | null;
    divergences: number | null;
  }>;
};
export type Bundle = { board: BoardSnapshot; health: Health | null };

export function boardOrders(board: BoardSnapshot): BoardItem[] {
  return candidateIds.flatMap((account) =>
    board.accounts[account].pending.map((r) => ({
      ...r,
      account,
      day: board.next,
      type: 'pending' as const,
    })),
  );
}

export function boardActivity(board: BoardSnapshot): BoardItem[] {
  return [...boardOrders(board), ...[...board.activity].reverse()];
}

export class BoardError extends Error {
  constructor(
    message: string,
    readonly pairing = false,
  ) {
    super(message);
  }
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);
}
function stamp(value: unknown): value is Stamp {
  const doc = value as Partial<Stamp> | null;
  return doc?.version === 1 && isDate(doc.through) && typeof doc.revision === 'string';
}

const optionalNumber = (v: unknown) => v === null || Number.isFinite(v);
const stringList = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === 'string');
const validBond = (v: Bond) => typeof v.name === 'string' && typeof v.code === 'string';
const validOrder = (v: Order) =>
  validBond(v) &&
  (v.side === 'buy' || v.side === 'sell') &&
  isDate(v.signal) &&
  typeof v.reason === 'string' &&
  Number.isInteger(v.lots) &&
  v.lots > 0;

function validWatch(value: PositionWatch | undefined, board: BoardSnapshot) {
  if (value === undefined) return board.watchVersion === undefined;
  if (!value || board.watchVersion !== 1 || !Number.isFinite(value.income) || value.income < 0) return false;
  const { asOf, lowSince, lossSince, rate, net } = value;
  if (asOf !== null && (!isDate(asOf) || !board.days.includes(asOf))) return false;
  if (
    ![lowSince, lossSince].every(
      (x) => x === null || (asOf !== null && isDate(x) && board.days.includes(x) && x <= asOf),
    )
  )
    return false;
  return asOf === board.through ? Number.isFinite(rate) && Number.isFinite(net) : rate === null && net === null;
}

// Risk notices are projected from the server. They have no path to orders or trades.
export type WatchedLot = Position & { account: string; watch: PositionWatch };
export function bondWarnings(board: BoardSnapshot, selected?: string) {
  const groups = new Map<string, WatchedLot[]>();
  const affected = new Set<string>();
  if (board.watchVersion === 1) {
    for (const account of candidateIds) {
      if (selected && account !== selected) continue;
      for (const position of board.accounts[account].positions) {
        const watch = position.watch;
        if (!watch || !(watch.lowSince || watch.lossSince)) continue;
        const list = groups.get(position.code) ?? [];
        list.push({ ...position, watch, account });
        groups.set(position.code, list);
        affected.add(account);
      }
    }
  }
  return {
    accounts: affected.size,
    groups: [...groups.values()].sort(
      (a, b) => Number(!!b[0].watch.lowSince) - Number(!!a[0].watch.lowSince) || a[0].code.localeCompare(b[0].code),
    ),
  };
}

export function parseBoard(raw: unknown): BoardSnapshot {
  const board = raw as BoardSnapshot;
  const invalid = () => new BoardError('看板数据不完整，已停止展示本次结果。');
  if (
    !stamp(raw) ||
    (board.watchVersion !== undefined && board.watchVersion !== 1) ||
    !Array.isArray(board.days) ||
    !board.days.length ||
    board.days.at(-1) !== board.through ||
    !board.days.every((d, i) => isDate(d) && (!i || d > board.days[i - 1])) ||
    (board.next !== null && (!isDate(board.next) || board.next <= board.through)) ||
    !board.accounts ||
    !board.series ||
    !Array.isArray(board.activity) ||
    typeof board.source !== 'string' ||
    !Array.isArray(board.ic) ||
    !board.ic.every((r) => isDate(r.day) && optionalNumber(r.value) && Number.isInteger(r.pairs)) ||
    !Array.isArray(board.comparisons) ||
    !board.comparisons.every(
      (c) =>
        typeof c.month === 'string' &&
        [c.difference, c.net_yuan_difference, c.avoided_loss, c.missed_profit].every(Number.isFinite) &&
        optionalNumber(c.overlap),
    ) ||
    !Array.isArray(board.models) ||
    !board.models.length ||
    !board.models.some((m) => m.day === board.signal) ||
    !board.models.every(
      (m) =>
        isDate(m.day) &&
        m.day <= board.through &&
        Array.isArray(m.scores) &&
        m.scores.length === m.eligible &&
        m.scores.every(
          (s) =>
            validBond(s) &&
            typeof s.industry === 'string' &&
            Number.isFinite(s.score) &&
            typeof s.rejected === 'boolean' &&
            optionalNumber(s.close),
        ) &&
        m.scores.filter((s) => s.rejected).length === m.rejected,
    ) ||
    !board.quality ||
    board.quality.checks !== board.quality.accounts ||
    board.quality.checks !== board.days.length * allKinds.length * 2 ||
    ![board.quality.f4_unknown, board.quality.f4_review, board.quality.unresolved_delist].every(stringList)
  ) {
    throw invalid();
  }
  for (const cap of [20, 40] as const) {
    for (const kind of allKinds) {
      const key = accountId(kind, cap);
      const item = board.accounts[key];
      const line = board.series[key];
      if (
        !item ||
        ![item.nav, item.cash, item.daily, item.cumulative, item.pnl, item.drawdown].every(Number.isFinite) ||
        item.nav <= 0 ||
        !Array.isArray(line) ||
        line.length !== board.days.length ||
        !line.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)) ||
        Math.abs(line[line.length - 1][0] - item.nav) > 0.00001 ||
        ![item.positions, item.fills, item.missed, item.pending, item.flows].every(Array.isArray)
      )
        throw invalid();
      if (
        kind.startsWith('C') &&
        (item.positions.length !== item.count ||
          (item.percentile != null && !Number.isFinite(item.percentile)) ||
          !item.positions.every(
            (p) =>
              validBond(p) &&
              validWatch(p.watch, board) &&
              stringList(p.flags) &&
              typeof p.industry === 'string' &&
              typeof p.rating === 'string' &&
              (p.call === null || typeof p.call === 'string') &&
              [p.premium, p.years, p.remaining].every(optionalNumber) &&
              [p.mark, p.cost, p.weight, p.value, p.floating, p.lots].every(Number.isFinite),
          ) ||
          Math.abs(item.cash + item.positions.reduce((sum, p) => sum + p.value, 0) - item.nav) > 0.00001 ||
          !item.pending.every((p) => validOrder(p) && p.signal <= board.through))
      )
        throw invalid();
    }
  }
  if (
    !board.activity.every(
      (r) =>
        candidateIds.includes(r.account) &&
        ['fills', 'missed', 'flows'].includes(r.type) &&
        isDate(r.day) &&
        r.day <= board.through &&
        (r.type === 'flows'
          ? validBond(r) && typeof r.kind === 'string' && Number.isFinite(r.amount)
          : validOrder(r) &&
            r.signal < r.day &&
            (r.type !== 'fills' || [r.price, r.fee, r.slippage, r.amount].every(Number.isFinite))),
    )
  ) {
    throw invalid();
  }
  return board;
}

export function pairedWithBoard(cfg: Pick<BridgeConfig, 'url' | 'token'>) {
  const base = cfg.url.trim().replace(/\/+$/, '');
  return !!cfg.token.trim() && (base === ORIGIN + '/agent' || base === ORIGIN + '/pc-agent');
}

async function readExport(token: string, key: 'snapshot' | 'health', signal: AbortSignal): Promise<unknown> {
  const url = BOARD + key + '.json';
  const res = await fetch(url, {
    signal,
    method: 'GET',
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
  });
  if (res.status === 401 || res.status === 403) throw new BoardError('配对已失效，请重新连接个人 Agent。', true);
  if (res.status === 429) throw new BoardError('刷新过于频繁，稍后再试。');
  if (
    !res.ok ||
    res.redirected ||
    (res.url && res.url !== url) ||
    !res.headers.get('content-type')?.toLowerCase().startsWith('application/json')
  ) {
    throw new BoardError('暂时无法连接转债看板，请稍后重试。');
  }
  return res.json();
}

export async function fetchBoard(cfg: Pick<BridgeConfig, 'url' | 'token'>, signal: AbortSignal): Promise<Bundle> {
  if (!pairedWithBoard(cfg)) throw new BoardError('请先在对话页配对个人 Agent，再查看模拟账户。', true);
  const [raw, pulse] = await Promise.all([
    readExport(cfg.token.trim(), 'snapshot', signal),
    readExport(cfg.token.trim(), 'health', signal).catch((error) => {
      if (error instanceof BoardError && error.pairing) throw error;
      return null;
    }),
  ]);
  const board = parseBoard(raw);
  const h = pulse as Health | null;
  const health =
    stamp(h) &&
    h.through === board.through &&
    h.revision === board.revision &&
    typeof h.at === 'string' &&
    Array.isArray(h.jobs) &&
    h.jobs.every((j) => typeof j.kind === 'string' && typeof j.at === 'string') &&
    Array.isArray(h.incidents) &&
    Array.isArray(h.matched) &&
    h.apis &&
    h.reserve
      ? h
      : null;
  return { board, health };
}
