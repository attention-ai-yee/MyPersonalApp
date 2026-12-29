import type { Account, BoardSnapshot } from './quant-board';

type Quote = { price: number; open: number | null; quoted: string };
type Frame = { day: string; taken: string; quotes: Record<string, Quote> };
export type MinuteView = Frame & { phase: '盘中估算' | '午间休市' | '收盘待封存' | '行情延迟' };

const seconds = (v: string) => Number(v.slice(0, 2)) * 3600 + Number(v.slice(2, 4)) * 60 + Number(v.slice(4));
const positive = (v: number) => Number.isFinite(v) && v > 0;
const validClock = /^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/;

export function expectingMinute(board: Pick<BoardSnapshot, 'next'>, now = Date.now()) {
  const beijing = new Date(now + 8 * 3600000).toISOString();
  return board.next === beijing.slice(0, 10) && beijing.slice(11, 16) >= '09:26';
}

// A health response already has to match the sealed revision and date. The quote
// additionally has to be today's Beijing session immediately after that close.
export function minuteView(
  raw: unknown,
  board: Pick<BoardSnapshot, 'through' | 'next'>,
  now = Date.now(),
): MinuteView | null {
  const value = raw as Frame | null;
  const beijing = new Date(now + 8 * 3600000).toISOString();
  if (
    !value ||
    value.day !== beijing.slice(0, 10) ||
    value.day !== board.next ||
    value.day <= board.through ||
    typeof value.taken !== 'string' ||
    !/^(?:09|1[0-5]):[0-5]\d:[0-5]\d$/.test(value.taken) ||
    value.taken < '09:26' ||
    value.taken >= '15:02' ||
    !value.quotes ||
    typeof value.quotes !== 'object'
  )
    return null;
  const taken = seconds(value.taken.replaceAll(':', ''));
  const clock = beijing.slice(11, 19);
  const current = seconds(clock.replaceAll(':', ''));
  if (taken > current + 15) return null;
  const lunch = clock >= '11:31' && clock < '13:00';
  const ended = clock >= '15:00';
  const expected = lunch ? seconds('113000') : ended ? seconds('150000') : current;
  const stale = expected - taken > 150 || (ended && value.taken < '15:00');
  const quotes: Record<string, Quote> = {};
  for (const [code, q] of Object.entries(value.quotes)) {
    if (
      !/^\d{6}\.(SH|SZ)$/.test(code) ||
      !q ||
      !positive(q.price) ||
      typeof q.quoted !== 'string' ||
      !validClock.test(q.quoted) ||
      q.quoted < '092500' ||
      seconds(q.quoted) > taken + 60
    )
      continue;
    quotes[code] = { price: q.price, open: q.open != null && positive(q.open) ? q.open : null, quoted: q.quoted };
  }
  if (!Object.keys(quotes).length) return null;
  return {
    day: value.day,
    taken: value.taken,
    quotes,
    phase: stale ? '行情延迟' : lunch ? '午间休市' : ended ? '收盘待封存' : '盘中估算',
  };
}

export function estimate(account: Account, frame: MinuteView) {
  const sample = seconds(frame.taken.replaceAll(':', ''));
  function quote(code: string) {
    const q = frame.quotes[code];
    return q && sample - seconds(q.quoted) <= 180 ? q : null;
  }
  const rows = account.positions
    .map((p) => {
      const q = quote(p.code);
      const delta = q ? (q.price - p.mark) * p.lots * 10 : 0;
      return { ...p, q, delta, market: p.value + delta, unrealized: p.floating + delta };
    })
    .sort((a, b) => b.market - a.market);
  const pnl = rows.reduce((sum, row) => sum + row.delta, 0);
  const covered = rows.filter((r) => r.q).length;
  const pending = account.pending.map((order) => ({ ...order, q: quote(order.code) }));
  // A hypothetical move on the buy list, never included in assets or actual P&L.
  const buys = pending.filter((r) => r.side === 'buy');
  const buyMove =
    buys.length && buys.every((r) => r.q?.open != null)
      ? buys.reduce((sum, r) => sum + (r.q!.price - r.q!.open!) * r.lots * 10, 0)
      : null;
  return {
    rows,
    pending,
    covered,
    buyMove,
    nav: account.nav + pnl,
    pnl,
    rate: account.nav > 0 ? pnl / account.nav : null,
  };
}
