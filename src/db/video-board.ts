import type { BridgeConfig } from './bridge-client';

const origin = 'https://8-153-102-156.sslip.io';
const endpoint = origin + '/agent/api/video-factory/snapshot.json';
export const platformKeys = ['douyin', 'channels'] as const;
export type PlatformKey = (typeof platformKeys)[number];
export const periodHours = { firstHour: 1, sixHours: 6, day: 24 } as const;
export type Period = 'latest' | keyof typeof periodHours;
export type Channel = {
  key: PlatformKey;
  label: string;
  last: string | null;
  check?: { at: string; outcome: 'skipped' | 'collected' | 'attention' } | null;
  matched: number;
  due: number;
  status: 'ok' | 'attention' | 'due';
};
const counts = ['views', 'likes', 'collects', 'shares', 'comments', 'followers'] as const;
const rates = ['completionRate', 'completion5s', 'bounce2s'] as const;
export type CountKey = (typeof counts)[number];
export type Metrics = { at: string; avgSeconds?: number } & Partial<
  Record<CountKey | (typeof rates)[number], number>
>;
export type Episode = {
  id: string;
  duration: number | null;
  cover: string | null;
  scenes: { at: number; line: string }[];
};
export type CommentItem = {
  text: string;
  kind: 'viewer' | 'owner' | 'assistant' | 'reaction';
  at: string;
  timeKnown: boolean;
  reply: boolean;
  parent: string | null;
  tags: string[];
};
export type Work = {
  comments?: { stored: number; viewers: number; items: CommentItem[] };
  episode: string;
  platform: PlatformKey;
  title: string;
  publishedAt: string;
  track: string;
  format: string;
  topic: string;
  hook: string | null;
  latest: Metrics | null;
  firstHour?: Metrics | null;
  sixHours?: Metrics | null;
  day: Metrics | null;
  sampleStatus: string;
  sampleLabel: string;
  history: [string, number][];
  windows?: (string | null)[];
  retention: { at: string; series: [number, number | null][] } | null;
  experiment: string | null;
};
export type VideoBoard = {
  version: 1;
  generatedAt: string;
  channels: Channel[];
  works: Work[];
  episodes: Episode[];
  totalEpisodes: number;
  demand: { platform: PlatformKey; label: string; count: number; episodes: number }[];
  rules: { platform: PlatformKey; name: string; points: number; n: number; peers: number; delta: number }[];
  policy: { minViews: number; minGroup: number; exploreEvery: number; window: number; tolerance: number };
};
export class VideoError extends Error {
  constructor(
    message: string,
    readonly pairing = false
  ) {
    super(message);
  }
}
export const elapsed = (at: string, from: string) => (Date.parse(at) - Date.parse(from)) / 3600000;
export function beijing(at?: string | null) {
  if (!at || !Number.isFinite(Date.parse(at))) return '—';
  return new Date(Date.parse(at) + 28800000).toISOString().slice(5, 16).replace('T', ' ');
}
export const display = (n?: number | null) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—';
export const pct = (n?: number | null) =>
  typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2) + '%' : '—';
export function proportion(m: Metrics | null, k: CountKey) {
  const n = m?.[k];
  return m?.views && typeof n === 'number' ? (100 * n) / m.views : null;
}
export function mainMetric(w: Work, m: Metrics | null): [string, string] {
  if (w.platform === 'douyin') return ['5 秒留存', pct(m?.completion5s)];
  return ['完播率', pct(m?.completionRate)];
}
export function formatLabel(w: Work) {
  if (w.track === 'independent') return '独立作品';
  if (w.track === 'hot30') return 'AI / 科技热点';
  return w.format === 'ranking' ? 'GitHub 榜单' : 'GitHub 项目';
}
export function missingPeriod(w: Work, period: Period) {
  if (period === 'latest') return '尚无实测';
  if (period === 'day') return w.sampleLabel;
  return '发布满 ' + periodHours[period] + ' 小时的窗口暂无实测';
}
export function totals(rows: Work[], period: Period, k: CountKey) {
  const available = rows.map((w) => w[period]?.[k]).filter((n): n is number => typeof n === 'number');
  return available.length ? available.reduce((a, b) => a + b, 0) : null;
}
// One row per published episode and platform. Ratios are never additive.
export function combinedVideoData(board: VideoBoard, period: Period, metric: CountKey) {
  const channels = board.channels.filter((c) => platformKeys.includes(c.key));
  const rows = board.works.filter((w) => channels.some((p) => p.key === w.platform));
  const metricCount = (list: Work[], key: CountKey) => list.filter((w) => w[period]?.[key] != null).length;
  const cards = counts.map((key) => ({
    key,
    value: totals(rows, period, key),
    known: metricCount(rows, key),
  }));
  const total = totals(rows, period, metric);
  const sources = channels.map((c) => {
    const posts = rows.filter((w) => w.platform === c.key),
      value = totals(posts, period, metric);
    return {
      channel: c,
      value,
      portion: value != null && total != null && total > 0 ? value / total : null,
      known: metricCount(posts, metric),
      count: posts.length,
    };
  });
  const groups = board.episodes
    .flatMap((episode) => {
      const posts = channels.map((c) => rows.find((w) => w.episode === episode.id && w.platform === c.key));
      const valid = posts.filter((w): w is Work => !!w);
      if (!valid.length) return [];
      return [
        {
          episode,
          title: valid[0].title,
          posts,
          total: totals(valid, period, metric),
          known: metricCount(valid, metric),
          count: valid.length,
          first: valid.map((w) => w.publishedAt).sort()[0],
        },
      ];
    })
    .sort((a, b) => Date.parse(b.first) - Date.parse(a.first));
  return { total, channels, sources, cards, groups, records: rows.length };
}
const date = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\dT/.test(s) && Number.isFinite(Date.parse(s));
const str = (s: unknown): s is string => typeof s === 'string' && s.length <= 240;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const rate = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const validPoint = (m: Metrics | null, from: string) =>
  m === null ||
  (m &&
    date(m.at) &&
    elapsed(m.at, from) >= 0 &&
    counts.every((k) => m[k] === undefined || count(m[k])) &&
    rates.every((k) => m[k] === undefined || rate(m[k])) &&
    (m.avgSeconds === undefined || (Number.isFinite(m.avgSeconds) && m.avgSeconds >= 0)));
export function parseVideoBoard(value: unknown): VideoBoard {
  let b = value as VideoBoard;
  const fail = () => {
    throw new VideoError('看板数据不完整，已停止显示本次结果。');
  };
  if (
    !b ||
    b.version !== 1 ||
    !date(b.generatedAt) ||
    !count(b.totalEpisodes) ||
    !Array.isArray(b.channels) ||
    b.channels.length > platformKeys.length + 1 ||
    !Array.isArray(b.works) ||
    b.works.length > 300 ||
    !Array.isArray(b.episodes) ||
    b.episodes.length > 100 ||
    !Array.isArray(b.demand) ||
    !Array.isArray(b.rules) ||
    !b.policy ||
    ![b.policy.minViews, b.policy.minGroup, b.policy.exploreEvery, b.policy.window].every(count) ||
    !Number.isFinite(b.policy.tolerance) ||
    b.policy.tolerance < 0
  )
    return fail();
  // Old snapshots may still be cached during the OTA rollout. Discard any
  // retired, explicitly paused channel before it reaches totals or the UI.
  if (b.channels.length === platformKeys.length + 1) {
    const archived = b.channels.filter(
      (c) =>
        c &&
        !platformKeys.includes(c.key) &&
        (c as { paused?: boolean }).paused === true &&
        String(c.status) === 'paused'
    );
    if (archived.length !== 1) return fail();
    const retired = archived[0].key;
    const works = b.works.filter((w) => w?.platform !== retired);
    const keep = new Set(works.map((w) => w?.episode));
    b = {
      ...b,
      channels: b.channels.filter((c) => c?.key !== retired),
      works,
      episodes: b.episodes.filter((e) => keep.has(e?.id)),
      totalEpisodes: keep.size,
      rules: b.rules.filter((r) => r?.platform !== retired),
      demand: b.demand.filter((d) => d?.platform !== retired),
    };
  }
  if (b.channels.length !== platformKeys.length) return fail();
  for (const c of b.channels)
    if (
      !c ||
      !platformKeys.includes(c.key) ||
      !str(c.label) ||
      !['ok', 'attention', 'due'].includes(c.status) ||
      !(c.last === null || date(c.last)) ||
      !(
        c.check == null ||
        (date(c.check.at) && ['skipped', 'collected', 'attention'].includes(c.check.outcome))
      ) ||
      !count(c.matched) ||
      !count(c.due)
    )
      return fail();
  if (new Set(b.channels.map((c) => c.key)).size !== platformKeys.length) return fail();
  const ids = new Set<string>(),
    pairs = new Set<string>();
  for (const e of b.episodes) {
    if (
      !e ||
      !str(e.id) ||
      !e.id ||
      ids.has(e.id) ||
      !Array.isArray(e.scenes) ||
      e.scenes.length > 30 ||
      !e.scenes.every((s) => !!s && Number.isFinite(s.at) && s.at >= 0 && str(s.line)) ||
      !(e.duration === null || (Number.isFinite(e.duration) && e.duration > 0)) ||
      !(
        e.cover === null ||
        (typeof e.cover === 'string' &&
          e.cover.length <= 60000 &&
          /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(e.cover))
      )
    )
      return fail();
    ids.add(e.id);
  }
  for (const w of b.works) {
    if (
      !w ||
      !ids.has(w.episode) ||
      !platformKeys.includes(w.platform) ||
      !date(w.publishedAt) ||
      ![w.title, w.track, w.format, w.topic, w.sampleLabel, w.sampleStatus].every(str) ||
      !(w.hook === null || str(w.hook)) ||
      !(w.experiment === null || str(w.experiment)) ||
      !validPoint(w.latest, w.publishedAt) ||
      !validPoint(w.day, w.publishedAt)
    )
      return fail();
    const key = w.platform + '|' + w.episode;
    if (pairs.has(key)) return fail();
    pairs.add(key);
    if (w.comments !== undefined) {
      const notes = w.comments;
      if (
        !notes ||
        !count(notes.stored) ||
        !count(notes.viewers) ||
        notes.viewers > notes.stored ||
        !Array.isArray(notes.items) ||
        notes.items.length > Math.min(notes.stored, 40) ||
        !notes.items.every(
          (c) =>
            c &&
            typeof c.text === 'string' &&
            c.text.trim().length > 0 &&
            Array.from(c.text).length <= 1000 &&
            ['viewer', 'owner', 'assistant', 'reaction'].includes(c.kind) &&
            date(c.at) &&
            typeof c.timeKnown === 'boolean' &&
            typeof c.reply === 'boolean' &&
            (c.parent === null || str(c.parent)) &&
            Array.isArray(c.tags) &&
            c.tags.length <= 16 &&
            c.tags.every(str)
        )
      )
        return fail();
    }
    for (const key of ['firstHour', 'sixHours'] as const) {
      const metric = w[key];
      if (metric === undefined || metric === null) continue;
      if (!validPoint(metric, w.publishedAt)) return fail();
      const h = elapsed(metric.at, w.publishedAt);
      if (
        h < periodHours[key] ||
        h > periodHours[key] + b.policy.tolerance ||
        Date.parse(metric.at) > Date.parse(b.generatedAt) ||
        (w.windows && w.windows[key === 'firstHour' ? 0 : 1] !== metric.at)
      )
        return fail();
    }
    if (w.day) {
      const h = elapsed(w.day.at, w.publishedAt);
      if (h < b.policy.window || h > b.policy.window + b.policy.tolerance) return fail();
    }
    if (
      !Array.isArray(w.history) ||
      w.history.length > 100 ||
      !w.history.every(
        (q, i) =>
          Array.isArray(q) &&
          q.length === 2 &&
          date(q[0]) &&
          count(q[1]) &&
          (!i || Date.parse(q[0]) >= Date.parse(w.history[i - 1][0]))
      )
    )
      return fail();
    if (
      w.windows &&
      (!Array.isArray(w.windows) ||
        w.windows.length !== 5 ||
        !w.windows.every((t) => t === null || date(t)))
    )
      return fail();
    const r = w.retention;
    if (
      r !== null &&
      (!r ||
        w.platform !== 'douyin' ||
        !date(r.at) ||
        !Array.isArray(r.series) ||
        r.series.length < 2 ||
        r.series.length > 3601 ||
        !r.series.every(
          (s) => Array.isArray(s) && s.length === 2 && rate(s[0]) && (s[1] === null || rate(s[1]))
        ))
    )
      return fail();
  }
  if (
    !b.demand.every(
      (d) => d && platformKeys.includes(d.platform) && str(d.label) && count(d.count) && count(d.episodes)
    ) ||
    !b.rules.every(
      (r) =>
        r &&
        platformKeys.includes(r.platform) &&
        str(r.name) &&
        Number.isFinite(r.points) &&
        count(r.n) &&
        count(r.peers)
    )
  )
    return fail();
  return b;
}
export function canReadVideos(cfg: Pick<BridgeConfig, 'token' | 'url'>) {
  const url = cfg.url.trim().replace(/\/+$/, '');
  return !!cfg.token.trim() && (url === origin + '/agent' || url === origin + '/pc-agent');
}
export async function fetchVideoBoard(cfg: Pick<BridgeConfig, 'token' | 'url'>, signal: AbortSignal) {
  if (!canReadVideos(cfg)) throw new VideoError('请先配对个人 Agent，再查看视频工厂。', true);
  const r = await fetch(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: 'Bearer ' + cfg.token.trim() },
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if ([401, 403].includes(r.status)) throw new VideoError('配对已失效，请重新连接个人 Agent。', true);
  if (
    !r.ok ||
    r.redirected ||
    (r.url && r.url !== endpoint) ||
    !r.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
    Number(r.headers.get('content-length') ?? 0) > 7000000
  )
    throw new VideoError('视频数据暂时不可用，请稍后再试。');
  return parseVideoBoard(await r.json());
}
