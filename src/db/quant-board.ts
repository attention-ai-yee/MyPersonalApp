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
    executionExceptions?: { day: string; account: string; late: boolean; missedExits: string[] }[];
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
export const c4Ids = ['C4-40k', 'C4-W-40k'] as const;
export type C4Id = (typeof c4Ids)[number];
// Separate from the signed twelve-account audit. These two have no 20k counterpart.
export const overviewChoices = [...strategies, 'C4', 'C4-W', 'C6'] as const;
export type OverviewChoice = (typeof overviewChoices)[number];
export function overviewAccount(choice: OverviewChoice, cap: Capital) {
  if (choice === 'C6') return { group: 'c6' as const, capital: 40 as const };
  if (choice === 'C4' || choice === 'C4-W')
    return { group: 'c4' as const, id: choice === 'C4' ? c4Ids[0] : c4Ids[1], capital: 40 as const };
  return { group: 'original' as const, id: accountId(choice, cap), capital: cap, kind: choice };
}
type C4Schedule = Stamp & {
  checkedAt: string;
  effective: string;
  first: string | null;
  opening: string | null;
  overdue: string[];
};
export const c4Peers = ['B1-40k', 'B2-40k', 'C1-40k', 'C1-W-40k', 'C3-40k'] as const;
export type C4Score = Bond & {
  industry: string;
  close: number | null;
  years: number | null;
  prediction: number;
  model: number;
  cheap: number;
  score: number;
  status: 'short' | 'eligible' | 'holdOnly' | 'excluded';
  ranks: Record<C4Id, number | null>;
  held: C4Id[];
  exits: C4Id[];
};
export type C4Insights = {
  peers: Record<(typeof c4Peers)[number], number[]>;
  signals: Record<C4Id, string>;
  random: Record<
    C4Id,
    { frequency: 'monthly' | 'weekly'; count: number; percentile: number; tied: number; median: number; p80: number }
  >;
  models: { day: string; rows: C4Score[] }[];
  ic: { day: string; pairs: number; value: number | null }[];
};
export type C4Live = C4Schedule & {
  insights?: C4Insights;
  status: 'active';
  first: string;
  opening: string;
  next: string;
  days: string[];
  late: string[];
  accounts: Record<C4Id, Account>;
  activity: PastItem[];
  navs: Record<C4Id, number[]>;
};
export type C4View = C4Live | (C4Schedule & { status: 'waiting' }) | { status: 'failed' } | { status: 'syncing' };
export const c6Ids = ['C6-1', 'C6-2', 'C6-3', 'C6-4'] as const;
export type C6Id = (typeof c6Ids)[number];
export const c6Plans = ['C6', 'C6N', 'C5', 'C4R'] as const;
type C6Schedule = C4Schedule & {
  starts: Record<C6Id, string | null>;
  terms: {
    capital: number;
    spacing: number;
    target: number;
    lots: number;
    fee: number;
    gain: number;
    margin: number;
    baseCap: number;
    ceiling: number;
    promise: number;
    bonus: number;
    gap: number;
  };
};
export type C6Score = Bond & {
  industry: string;
  price: number | null;
  years: number | null;
  parts: (number | null)[];
  bonus: number;
  score: number;
  eligible: boolean;
};
export type C6Live = C6Schedule & {
  status: 'active';
  first: string;
  opening: string;
  next: string;
  days: string[];
  missed: string[];
  accounts: Record<C6Id, Account>;
  navs: Record<C6Id, number[]>;
  activity: PastItem[];
  plans: Record<(typeof c6Plans)[number], number[]>;
  index: number[] | null;
  scores: C6Score[];
  cap: number;
  limitSales: Record<C6Id, number>;
  decision: { number: number; day: string; passed: boolean } | null;
};
export type C6View = C6Live | (C6Schedule & { status: 'waiting' }) | { status: 'failed' } | { status: 'syncing' };
export type Health = Stamp & {
  c6?: C6View;
  c4?: C4View;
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

export type TradeBook = Pick<BoardSnapshot, 'accounts' | 'next' | 'activity'> | C4Live | C6Live;

export function boardOrders(board: TradeBook): BoardItem[] {
  const ids: readonly string[] = 'plans' in board ? c6Ids : 'navs' in board ? c4Ids : candidateIds;
  const accounts: Record<string, Account> = board.accounts;
  return ids.flatMap((account) =>
    accounts[account].pending.map((r) => ({
      ...r,
      account,
      day: board.next,
      type: 'pending' as const,
    })),
  );
}

export function boardActivity(board: TradeBook): BoardItem[] {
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

function validWatch(value: PositionWatch | undefined, board: Pick<BoardSnapshot, 'watchVersion' | 'through' | 'days'>) {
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
export function bondWarnings(board: BoardSnapshot | C4Live | C6Live, selected?: string) {
  const groups = new Map<string, WatchedLot[]>();
  const affected = new Set<string>();
  if ('navs' in board || board.watchVersion === 1) {
    const accounts: Record<string, Account> = board.accounts;
    for (const account of 'plans' in board ? c6Ids : 'navs' in board ? c4Ids : candidateIds) {
      if (selected && account !== selected) continue;
      for (const position of accounts[account].positions) {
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

function validHoldings(item: Account, board: Pick<BoardSnapshot, 'days' | 'through' | 'watchVersion'>) {
  return !(
    item.positions.length !== item.count ||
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
    !item.pending.every((p) => validOrder(p) && p.signal <= board.through)
  );
}

function validExecution(board: BoardSnapshot) {
  const q = board.quality,
    rows = q.executionExceptions ?? [];
  return (
    Array.isArray(rows) &&
    Number.isInteger(q.checks) &&
    q.checks >= 0 &&
    q.checks + rows.length === q.accounts &&
    rows.every(
      (r) =>
        r &&
        board.days.includes(r.day) &&
        ([20, 40] as const).some((cap) => allKinds.some((k) => accountId(k, cap) === r.account)) &&
        typeof r.late === 'boolean' &&
        stringList(r.missedExits) &&
        (r.late || r.missedExits.length > 0),
    ) &&
    new Set(rows.map((r) => r.day + '|' + r.account)).size === rows.length
  );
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
    !validExecution(board) ||
    board.quality.accounts !== board.days.length * allKinds.length * 2 ||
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
      if (kind.startsWith('C') && !validHoldings(item, board)) throw invalid();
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

export function c4Stats(series: number[]) {
  let peak = 40000,
    drawdown = 0;
  for (const v of series) {
    peak = Math.max(peak, v);
    drawdown = Math.max(drawdown, 1 - v / peak);
  }
  return { cumulative: series[series.length - 1] / 40000 - 1, drawdown };
}

function validC4Insights(d: C4Live, info: C4Insights) {
  try {
    if (
      !c4Peers.every((k) => {
        const line = info.peers[k];
        return Array.isArray(line) && line.length === d.days.length && line.every((x) => Number.isFinite(x) && x > 0);
      })
    )
      return false;
    if (
      !Array.isArray(info.models) ||
      !info.models.length ||
      info.models.length > 2 ||
      !info.models.every(
        (m, i) =>
          d.days.includes(m.day) &&
          (!i || m.day < info.models[i - 1].day) &&
          Array.isArray(m.rows) &&
          new Set(m.rows.map((r) => r.code)).size === m.rows.length &&
          m.rows.every(
            (r, j) =>
              validBond(r) &&
              typeof r.industry === 'string' &&
              optionalNumber(r.close) &&
              optionalNumber(r.years) &&
              [r.model, r.cheap].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) &&
              Number.isFinite(r.prediction) &&
              Number.isFinite(r.score) &&
              Math.abs(r.score - r.cheap - r.model) < 1e-10 &&
              (!j || r.score <= m.rows[j - 1].score + 1e-12) &&
              ['short', 'eligible', 'holdOnly', 'excluded'].includes(r.status) &&
              [r.held, r.exits].every((ids) => Array.isArray(ids) && ids.every((id) => c4Ids.includes(id))) &&
              c4Ids.every((id) => r.ranks[id] === null || (Number.isInteger(r.ranks[id]) && r.ranks[id]! > 0)),
          ),
      )
    )
      return false;
    if (
      !Array.isArray(info.ic) ||
      !info.ic.every(
        (v, i) =>
          d.days.includes(v.day) &&
          (!i || v.day > info.ic[i - 1].day) &&
          Number.isInteger(v.pairs) &&
          v.pairs >= 0 &&
          (v.value === null || (Number.isFinite(v.value) && Math.abs(v.value) <= 1 + 1e-10)),
      )
    )
      return false;
    return c4Ids.every((id, i) => {
      const r = info.random[id];
      return (
        info.models.some((m) => m.day === info.signals[id]) &&
        r.frequency === (i ? 'weekly' : 'monthly') &&
        r.count === 1000 &&
        Number.isInteger(r.tied) &&
        r.tied >= 0 &&
        r.tied <= r.count &&
        [r.median, r.p80, r.percentile].every(Number.isFinite) &&
        r.median <= r.p80 &&
        r.percentile >= 0 &&
        r.percentile <= 100 &&
        info.models.every((m) =>
          m.rows
            .map((x) => x.ranks[id])
            .filter((n) => n !== null)
            .every((n, j) => n === j + 1),
        )
      );
    });
  } catch {
    return false;
  }
}

function validFollower(
  data: {
    accounts: Record<string, Account>;
    navs: Record<string, number[]>;
    days: string[];
    through: string;
    activity: PastItem[];
  },
  ids: readonly string[],
) {
  for (const id of ids) {
    const a = data.accounts[id],
      nav = data.navs[id];
    if (
      !a ||
      ![a.nav, a.cash, a.pnl, a.daily, a.cumulative, a.drawdown].every(Number.isFinite) ||
      a.nav <= 0 ||
      a.cash < -0.00001 ||
      typeof a.stopped !== 'boolean' ||
      !Array.isArray(nav) ||
      nav.length !== data.days.length ||
      !nav.every((v) => Number.isFinite(v) && v > 0) ||
      Math.abs(nav.at(-1)! - a.nav) > 1e-5 ||
      Math.abs(a.nav / 40000 - 1 - a.cumulative) > 1e-8 ||
      ![a.positions, a.pending, a.fills, a.missed, a.flows].every(Array.isArray) ||
      !validHoldings(a, { ...data, watchVersion: 1 }) ||
      !a.pending.every((r) => data.days.includes(r.signal) && typeof r.carry === 'boolean')
    )
      return false;
  }
  if (
    !data.activity.every(
      (r) =>
        ids.some((id) => r.account === id) &&
        data.days.includes(r.day) &&
        (r.type === 'flows'
          ? validBond(r) && Number.isFinite(r.amount) && typeof r.kind === 'string'
          : (r.type === 'fills' || r.type === 'missed') &&
            validOrder(r) &&
            data.days.includes(r.signal) &&
            r.signal < r.day &&
            (r.type === 'missed' || [r.fee, r.price, r.slippage, r.amount].every(Number.isFinite))),
    )
  )
    return false;

  return true;
}

export function parseC6(raw: unknown, board: BoardSnapshot): C6View | undefined {
  if (raw == null) return undefined;
  const invalid = { status: 'failed' as const };
  try {
    if ((raw as C6View).status === 'syncing') return { status: 'syncing' };
    const d = raw as C6Schedule & { status: string };
    if (
      !stamp(raw) ||
      d.revision !== board.revision ||
      d.through !== board.through ||
      !Number.isFinite(Date.parse(d.checkedAt)) ||
      !Number.isFinite(Date.parse(d.effective)) ||
      !Array.isArray(d.overdue) ||
      !d.overdue.every((v) => isDate(v) && v > d.through) ||
      (d.first !== null && !isDate(d.first)) ||
      (d.opening !== null && (!d.first || !isDate(d.opening) || d.opening <= d.first)) ||
      d.starts['C6-1'] !== d.first ||
      !c6Ids.every(
        (id, i) =>
          d.starts[id] === null ||
          (isDate(d.starts[id]) && (i === 0 || (!!d.starts[c6Ids[i - 1]] && d.starts[id]! > d.starts[c6Ids[i - 1]]!))),
      )
    )
      return invalid;
    const t = d.terms;
    if (
      t.capital !== 40000 ||
      t.spacing !== 5 ||
      t.target !== 15 ||
      t.lots !== 3 ||
      ![t.fee, t.gain, t.margin, t.baseCap, t.ceiling, t.promise, t.bonus, t.gap].every(
        (x) => Number.isFinite(x) && x > 0,
      )
    )
      return invalid;
    if (d.status === 'waiting') {
      if ('accounts' in d || 'activity' in d || 'plans' in d || (d.first && d.first <= d.through)) return invalid;
      return raw as C6View;
    }
    const v = raw as C6Live;
    if (
      v.status !== 'active' ||
      !v.first ||
      !v.opening ||
      v.next !== board.next ||
      !Array.isArray(v.days) ||
      !v.days.length ||
      v.days.join(',') !== board.days.filter((day) => day >= v.first).join(',') ||
      v.days[0] !== v.first ||
      v.opening !== (v.days[1] ?? v.next) ||
      !Array.isArray(v.missed) ||
      !v.missed.every((day) => v.days.includes(day)) ||
      !Array.isArray(v.activity) ||
      Object.keys(v.accounts).length !== 4 ||
      !validFollower(v, c6Ids) ||
      !Number.isFinite(v.cap) ||
      v.cap < t.baseCap ||
      v.cap > t.ceiling
    )
      return invalid;
    const validLine = (line: number[]) =>
      Array.isArray(line) && line.length === v.days.length && line.every((q) => Number.isFinite(q) && q > 0);
    if (
      !c6Plans.every((k) => validLine(v.plans[k])) ||
      (v.index !== null && (!validLine(v.index) || Math.abs(v.index[0] - t.capital) > 1e-5)) ||
      !v.plans.C6.every((amount, i) => Math.abs(amount - c6Ids.reduce((sum, id) => sum + v.navs[id][i], 0) / 4) < 1e-5)
    )
      return invalid;
    for (const [i, id] of c6Ids.entries()) {
      const delay = i * t.spacing;
      if (
        (v.days[delay] && v.starts[id] !== v.days[delay]) ||
        !Number.isInteger(v.limitSales[id]) ||
        v.limitSales[id] < 0 ||
        v.navs[id].slice(0, delay + 1).some((x) => Math.abs(x - t.capital) > 1e-5) ||
        (v.days.length <= delay && (v.accounts[id].pending.length || v.accounts[id].count)) ||
        v.activity.some((r) => r.account === id && v.days.indexOf(r.day) <= delay)
      )
        return invalid;
    }
    if (
      !Array.isArray(v.scores) ||
      new Set(v.scores.map((r) => r.code)).size !== v.scores.length ||
      !v.scores.every(
        (r, i) =>
          validBond(r) &&
          typeof r.industry === 'string' &&
          typeof r.eligible === 'boolean' &&
          optionalNumber(r.price) &&
          optionalNumber(r.years) &&
          Number.isFinite(r.score) &&
          r.score >= 0 &&
          r.score <= 3 + t.bonus + 1e-8 &&
          (!i || r.score <= v.scores[i - 1].score + 1e-8) &&
          (r.bonus === 0 || r.bonus === t.bonus) &&
          Array.isArray(r.parts) &&
          r.parts.length === 3 &&
          (r.parts.every((x) => x === null) ||
            (r.parts.every((x) => Number.isFinite(x) && x! >= 0 && x! <= 1) &&
              Math.abs(r.parts.reduce<number>((n, x) => n + x!, r.bonus) - r.score) < 1e-8)),
      )
    )
      return invalid;
    if (
      v.decision !== null &&
      (![1, 2].includes(v.decision.number) ||
        !v.days.includes(v.decision.day) ||
        typeof v.decision.passed !== 'boolean')
    )
      return invalid;
    return v;
  } catch {
    return invalid;
  }
}

// A broken optional follower must never take down the original account view.
export function parseC4(raw: unknown, board: BoardSnapshot): C4View | undefined {
  if (raw == null) return undefined;
  const invalid = { status: 'failed' as const };
  try {
    const data = raw as C4Live;
    if ((raw as C4View).status === 'syncing') return { status: 'syncing' };
    if (
      !stamp(raw) ||
      data.through !== board.through ||
      data.revision !== board.revision ||
      !Number.isFinite(Date.parse(data.effective)) ||
      !Number.isFinite(Date.parse(data.checkedAt)) ||
      !Array.isArray(data.overdue) ||
      !data.overdue.every((d) => isDate(d) && d > data.through) ||
      !(
        (data.first === null && data.opening === null) ||
        (isDate(data.first) && isDate(data.opening) && data.opening > data.first)
      )
    )
      return invalid;
    if ((raw as C4View).status === 'waiting') {
      if ('accounts' in (raw as object) || 'activity' in (raw as object) || (data.first && data.first <= data.through))
        return invalid;
      return raw as C4View;
    }
    if (
      data.status !== 'active' ||
      !data.first ||
      !data.opening ||
      data.next !== board.next ||
      !Array.isArray(data.days) ||
      !data.days.length ||
      data.days[0] !== data.first ||
      data.days.join(',') !== board.days.filter((d) => d >= data.first).join(',') ||
      !Array.isArray(data.late) ||
      !data.late.every((d) => data.days.includes(d)) ||
      Object.keys(data.accounts).length !== 2 ||
      !Array.isArray(data.activity)
    )
      return invalid;
    if (!validFollower(data, c4Ids)) return invalid;
    // Refuse malformed analytics without losing independently checked positions and fills.
    if (data.insights !== undefined && !validC4Insights(data, data.insights)) return { ...data, insights: undefined };
    return data;
  } catch {
    return invalid;
  }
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
  // The health feed may include minute quotes for other clients. This board
  // displays sealed closes only, including on its workbench shortcut.
  const h = pulse as (Health & { intraday?: unknown }) | null;
  if (h && typeof h === 'object') delete h.intraday;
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
  if (health?.c4) health.c4 = parseC4(health.c4, board);
  if (health?.c6) health.c6 = parseC6(health.c6, board);
  return { board, health };
}
