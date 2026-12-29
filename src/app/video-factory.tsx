import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PageHeader, HeaderAction } from '@/components/page-header';
import { NavIcon } from '@/components/nav-icon';
import { useTheme } from '@/hooks/use-theme';
import { MaxContentWidth } from '@/constants/theme';
import { useVideos } from '@/components/video-board/use-videos';
import { Label, Badge, Action, Panel, Options, Poster, s } from '@/components/video-board/ui';
import { Curve } from '@/components/video-board/curve';
import { Comments } from '@/components/video-board/comments';
import { Combined } from '@/components/video-board/combined';
import {
  beijing,
  pct,
  display,
  proportion,
  totals,
  elapsed,
  formatLabel,
  missingPeriod,
  periodHours,
  mainMetric,
  type CountKey,
  type Period,
  type PlatformKey,
  type VideoBoard,
  type Work,
  type Episode,
  type Channel,
} from '@/db/video-board';

const tabs = [
  ['works', '作品表现'],
  ['comments', '评论'],
  ['review', '内容复盘'],
  ['health', '采集状态'],
] as const;
const periods = [
  ['latest', '最新累计'],
  ['firstHour', '1 小时'],
  ['sixHours', '6 小时'],
  ['day', '24 小时'],
] as const;
type Tab = (typeof tabs)[number][0];
const routes = ['/', '/workbench', '/explore', '/notes', '/memory', '/agent-activity', '/quant-cb'];
const trialNames: Record<string, string> = {
  baseline: '已建立基线',
  positive: '单条达标',
  negative: '低于对照',
  guarded: '保护指标下降',
  unclear: '差异不足',
};
function Totals({ list, period }: { list: Work[]; period: Period }) {
  const n = list.filter((w) => w[period]?.views != null).length;
  const k = ['likes', 'collects', 'shares', 'comments'] as const;
  return (
    <View style={st.hero}>
      <View style={s.spread}>
        <Text style={st.heroCaption}>播放量</Text>
        <Text style={st.heroCaption}>
          {n} / {list.length} 条有数据
        </Text>
      </View>
      <Text style={st.total}>{display(totals(list, period, 'views'))}</Text>
      <View style={st.totalsRow}>
        {k.map((key, i) => (
          <View key={key} style={s.flex}>
            <Text style={st.heroCaption}>{['点赞', '收藏', '分享', '评论'][i]}</Text>
            <Text
              style={[s.number, { color: '#fff', marginTop: 4 }]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {display(totals(list, period, key))}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
function Row({ w, item, period, select }: { w: Work; item?: Episode; period: Period; select: () => void }) {
  const t = useTheme(),
    m = w[period] ?? null;
  const [name, num] = mainMetric(w, m);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={select}
      accessibilityLabel={w.title + '，作品详情'}
      style={({ pressed }) => [
        st.work,
        { backgroundColor: pressed ? t.backgroundSelected : t.backgroundElement, borderColor: t.border },
      ]}
    >
      <View style={s.row}>
        <Poster item={item} />
        <View style={[s.flex, { gap: 4 }]}>
          <Text style={[s.strong, { color: t.text }]} numberOfLines={2}>
            {w.title}
          </Text>
          <Label>
            {beijing(w.publishedAt)}
            {item?.duration ? '  ·  ' + item.duration.toFixed(1) + ' 秒' : ''}
          </Label>
        </View>
        <NavIcon name="chevron.right" fallback="›" color={t.textSecondary} size={14} />
      </View>
      {m ? (
        <View style={s.spread}>
          <View style={s.row}>
            <Label>播放</Label>
            <Text style={[s.strong, { color: t.text }]}>{display(m.views)}</Text>
          </View>
          <View style={s.row}>
            <Label>{name}</Label>
            <Text style={[s.strong, { color: t.accent }]}>{num}</Text>
          </View>
        </View>
      ) : (
        <Label>{missingPeriod(w, period)}</Label>
      )}
    </Pressable>
  );
}
function Stats({ work: w, period }: { work: Work; period: Period }) {
  const t = useTheme(),
    m = w[period];
  if (!m)
    return (
      <Panel>
        <Label>{missingPeriod(w, period)}</Label>
      </Panel>
    );
  const cards = [
    ['播放', display(m.views)],
    ['点赞', display(m.likes)],
    ['收藏', display(m.collects)],
    ['评论', display(m.comments)],
    ['分享', display(m.shares)],
    ['涨粉', display(m.followers)],
    ...[
      ['完播率', pct(m.completionRate)],
      ['平均观看', m.avgSeconds == null ? '—' : m.avgSeconds.toFixed(1) + ' 秒'],
      ['分享率', pct(proportion(m, 'shares'))],
    ],
    ...(w.platform === 'douyin'
      ? [
          ['5 秒留存', pct(m.completion5s)],
          ['2 秒跳出', pct(m.bounce2s)],
          ['收藏率', pct(proportion(m, 'collects'))],
        ]
      : []),
  ];
  return (
    <Panel>
      <View style={s.grid}>
        {cards.map(([key, v]) => (
          <View key={key} style={s.cell}>
            <Label>{key}</Label>
            <Text style={[s.number, { color: t.text }]} numberOfLines={1} adjustsFontSizeToFit>
              {v}
            </Text>
          </View>
        ))}
      </View>
      <Label>
        {beijing(m.at)} 采集 · 发布后 {elapsed(m.at, w.publishedAt).toFixed(2)} 小时
      </Label>
    </Panel>
  );
}
function Review({
  board: b,
  channel: c,
  select,
}: {
  board: VideoBoard;
  channel: Channel;
  select: (w: Work) => void;
}) {
  const t = useTheme(),
    works = b.works.filter((w) => w.platform === c.key);
  const ready = works.filter((w) => w.sampleStatus === 'ready'),
    rules = b.rules.filter((r) => r.platform === c.key),
    needs = b.demand.filter((r) => r.platform === c.key);
  return (
    <>
      <Panel>
        <View style={s.spread}>
          <Label title>首日有效样本</Label>
          <Badge text={ready.length + ' / ' + works.length + ' 期'} />
        </View>
        <Label>
          取发布后 {b.policy.window}–{b.policy.window + b.policy.tolerance} 小时的第一份采样。低于{' '}
          {b.policy.minViews} 次播放或指标缺失时，不参与策略调整。
        </Label>
        {works.map((w) => (
          <Pressable
            key={w.episode}
            onPress={() => select(w)}
            accessibilityRole="button"
            style={({ pressed }) => [st.reviewLine, { borderColor: t.border, opacity: pressed ? 0.6 : 1 }]}
          >
            <View style={[s.row, { justifyContent: 'space-between' }]}>
              <Text style={[s.flex, s.strong, { color: t.text }]} numberOfLines={2}>
                {w.title}
              </Text>
              <NavIcon name="chevron.right" size={14} color={t.textSecondary} fallback="›" />
            </View>
            <View style={s.wrap}>
              <Badge text={w.sampleLabel} warn={w.sampleStatus === 'missed'} />
              {w.hook && <Label>{w.hook}</Label>}
              {w.experiment && trialNames[w.experiment] && <Label>{trialNames[w.experiment]}</Label>}
            </View>
            {!!w.day && (
              <Label>
                {display(w.day.views)} 次播放 · {mainMetric(w, w.day).join(' ')}
              </Label>
            )}
          </Pressable>
        ))}
      </Panel>
      <Panel>
        <Label title>选题与实验</Label>
        {rules.length ? (
          rules.map((r, i) => (
            <Label key={i}>
              {r.name} · {r.points > 0 ? '提高' : '降低'}优先级（{r.n} 期对 {r.peers} 期）
            </Label>
          ))
        ) : (
          <Label>
            证据尚不足以调整策略。两组相同条件作品各至少 {b.policy.minGroup} 期，每 {b.policy.exploreEvery}{' '}
            期保留一次探索。
          </Label>
        )}
        <Label title>评论需求</Label>
        {needs.length ? (
          needs.map((r, i) => (
            <Label key={i}>
              {r.label} · {r.count} 次提及，涉及 {r.episodes} 期
            </Label>
          ))
        ) : (
          <Label>暂无可分类的需求。未读取到的评论不推断内容。</Label>
        )}
      </Panel>
    </>
  );
}
function Status({ board: b }: { board: VideoBoard }) {
  const theme = useTheme();
  return (
    <>
      <Panel>
        <Label title>平台连接</Label>
        {b.channels.map((c) => (
          <View key={c.key} style={{ gap: 6 }}>
            <View style={s.spread}>
              <Text style={[s.strong, { color: theme.text }]}>{c.label}</Text>
              <Badge
                warn={c.status !== 'ok'}
                text={{ attention: '需核对', ok: '正常', due: '待采集' }[c.status]}
              />
            </View>
            <Label>
              最近实采 {beijing(c.last)} · {c.matched} 条匹配
            </Label>
            <Label>
              {c.check
                ? '到期检查 ' +
                  beijing(c.check.at) +
                  ' · ' +
                  { skipped: '无需采集', collected: '已采集', attention: '需核对' }[c.check.outcome]
                : '尚无到期检查记录'}
            </Label>
          </View>
        ))}
      </Panel>
      <Panel>
        <Label title>各期采样</Label>
        {b.works.map((w) => {
          const c = b.channels.find((v) => v.key === w.platform)!;
          return (
            <View key={w.platform + w.episode} style={{ gap: 6 }}>
              <Label>
                {c.label} · {w.title}
              </Label>
              <View style={s.wrap}>
                {[1, 6, 24, 72, 168].map((h, i) => {
                  const captured = w.windows
                    ? w.windows[i]
                    : w.history.some(([at]) => {
                        const a = elapsed(at, w.publishedAt);
                        return a >= h && a <= h + 0.5;
                      });
                  const age = elapsed(b.generatedAt, w.publishedAt);
                  const state = captured ? '已采' : age > h + 0.5 ? '错过' : age >= h ? '待采' : '未到';
                  return <Badge key={h} warn={state === '错过'} text={h + 'h ' + state} />;
                })}
              </View>
            </View>
          );
        })}
      </Panel>
    </>
  );
}
export default function VideoFactoryScreen() {
  const t = useTheme(),
    insets = useSafeAreaInsets(),
    router = useRouter();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const [tab, show] = useState<Tab>('works'),
    [key, platform] = useState<PlatformKey>('douyin'),
    [period, setPeriod] = useState<Period>('latest');
  const [summary, combine] = useState(true);
  const [metric, measure] = useState<CountKey>('views');
  const [sort, sortByViews] = useState(false),
    [id, look] = useState<string | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null),
    savedY = useRef(0);
  const { board, refreshing, error, refresh, pairing } = useVideos();
  useFocusEffect(
    useCallback(() => {
      look(null);
      show('works');
      combine(true);
      measure('views');
      setPeriod('latest');
      savedY.current = 0;
      scroll.current?.scrollTo({ y: 0, animated: false });
    }, [])
  );
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  const c = board?.channels.find((c) => c.key === key),
    list = board?.works.filter((w) => w.platform === key) ?? [];
  if (sort) list.sort((a, b) => (b[period]?.views ?? -1) - (a[period]?.views ?? -1));
  const work = list.find((w) => w.episode === id);
  const aggregated = summary && (tab === 'works' || tab === 'comments') && !work;
  const media = (e: string) => board?.episodes.find((m) => m.id === e);
  const open = (w: Work) => {
    platform(w.platform);
    look(w.episode);
    if (tab === 'review') setPeriod('day');
    requestAnimationFrame(top);
  };
  const back = () => {
    if (work) {
      look(null);
      requestAnimationFrame(() => scroll.current?.scrollTo({ y: savedY.current, animated: false }));
      return;
    }
    router.navigate((from && routes.includes(from) ? from : '/workbench') as Href);
  };
  const stale = !!c?.last && elapsed(new Date().toISOString(), c.last) > 26;
  const newest =
    aggregated || tab === 'health'
      ? board?.channels
          .map((ch) => ch.last)
          .filter((at): at is string => !!at)
          .sort()
          .at(-1)
      : c?.last;
  const status = board ? '最近采集 ' + beijing(newest) : '运营看板 · 只读';
  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <PageHeader
        title={work ? '作品详情' : '视频工厂'}
        subtitle={work ? c?.label + ' · ' + beijing(work.publishedAt) + ' 发布' : status}
        onBack={back}
        trailing={
          <HeaderAction
            label="刷新看板"
            icon="arrow.clockwise"
            fallback="↻"
            disabled={refreshing}
            onPress={refresh}
          />
        }
      />
      {board && !work && (
        <View style={[st.nav, { backgroundColor: t.backgroundElement, borderColor: t.border }]}>
          {tabs.map(([id, label]) => (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === id }}
              onPress={() => {
                show(id);
                top();
              }}
              style={[st.navItem, { borderBottomColor: tab === id ? t.accent : 'transparent' }]}
            >
              <Text
                style={{
                  color: tab === id ? t.accent : t.textSecondary,
                  fontWeight: tab === id ? '700' : '500',
                  fontSize: 15,
                }}
              >
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      <ScrollView
        ref={scroll}
        style={{ flex: 1 }}
        onScroll={(e) => {
          if (!work) savedY.current = e.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={80}
        refreshControl={
          <RefreshControl
            refreshing={refreshing && !!board}
            onRefresh={refresh}
            tintColor={t.accent}
            colors={[t.accent]}
          />
        }
        contentContainerStyle={[st.body, { paddingBottom: Math.max(insets.bottom + 24, 46) }]}
      >
        {!board && !error && (
          <View style={[s.center, s.list, { paddingVertical: 80 }]}>
            <ActivityIndicator color={t.accent} />
            <Label>正在核对作品数据…</Label>
          </View>
        )}
        {!!error && (
          <Panel>
            <Label title>{pairing ? '需要配对' : board ? '当前为上次读取的数据' : '暂时无法读取'}</Label>
            <Label>{error}</Label>
            <View style={s.spread}>
              <Action text="重新读取" onPress={refresh} />
              {pairing && <Action text="前往配对" onPress={() => router.navigate('/')} />}
            </View>
          </Panel>
        )}
        {board && c && (
          <>
            {!work && tab !== 'health' && (
              <Options<PlatformKey | 'all'>
                label="平台"
                value={aggregated ? 'all' : key}
                set={(k) => {
                  if (tab === 'works' || tab === 'comments') combine(k === 'all');
                  if (k !== 'all') platform(k);
                  top();
                }}
                choices={[
                  ...(tab === 'works' || tab === 'comments'
                    ? [['all', tab === 'comments' ? '全部平台' : '平台合计'] as const]
                    : []),
                  ...board.channels.map((r) => [r.key, r.label] as const),
                ]}
              />
            )}
            {!aggregated && (stale || c.status === 'attention') && tab !== 'health' && (
              <View style={[s.inset, { backgroundColor: t.warningSoft }]}>
                <Text style={[s.note, { color: t.text }]}>
                  {stale ? '此平台已经超过 26 小时没有新快照。' : '该平台的采集结果需要核对。'}
                </Text>
              </View>
            )}
            {work && (
              <Panel>
                <View style={s.row}>
                  <Poster item={media(work.episode)} />
                  <View style={[s.flex, { gap: 8 }]}>
                    <Text style={[s.title, { color: t.text }]}>{work.title}</Text>
                    <Label>
                      {formatLabel(work)}
                      {work.hook ? ' · ' + work.hook : ''}
                      {media(work.episode)?.duration
                        ? ' · ' + media(work.episode)!.duration!.toFixed(1) + ' 秒'
                        : ''}
                    </Label>
                  </View>
                </View>
              </Panel>
            )}
            {(tab === 'works' || !!work) && (
              <Options choices={periods} value={period} set={setPeriod} label="时间范围" />
            )}
            {work ? (
              <>
                <Stats work={work} period={period} />
                <Curve key={work.episode} work={work} episode={media(work.episode)} />
                <Comments board={board} rows={[work]} key={work.platform + work.episode} />
              </>
            ) : tab === 'comments' ? (
              <Comments board={board} rows={aggregated ? board.works : list} open={open} />
            ) : aggregated ? (
              <Combined board={board} period={period} metric={metric} setMetric={measure} open={open} />
            ) : tab === 'works' ? (
              <>
                <Totals list={list} period={period} />
                <View style={s.spread}>
                  <Label title>作品列表 · {list.length}</Label>
                  <Pressable accessibilityRole="button" onPress={() => sortByViews(!sort)} style={st.sort}>
                    <Text style={{ color: t.accent, fontWeight: '600' }}>
                      {sort ? '播放最多' : '最新发布'}
                    </Text>
                    <NavIcon name="arrow.up.arrow.down" color={t.accent} fallback="↕" size={14} />
                  </Pressable>
                </View>
                {list.map((w) => (
                  <Row
                    key={w.episode}
                    w={w}
                    item={media(w.episode)}
                    period={period}
                    select={() => open(w)}
                  />
                ))}
                {!list.length && (
                  <Panel>
                    <Label>当前平台暂无已发布的作品。</Label>
                  </Panel>
                )}
                <Label>
                  {period !== 'latest'
                    ? '只显示发布满 ' + periodHours[period] + ' 小时后 30 分钟内的首份实测。'
                    : '按作品上架时间累计，播放量不等于独立人数。'}{' '}
                  最近采集 {beijing(c.last)}
                </Label>
              </>
            ) : tab === 'review' ? (
              <Review board={board} channel={c} select={open} />
            ) : (
              <Status board={board} />
            )}
            <Label>北京时间 · 仅查看 · 刷新只读取已同步的快照</Label>
          </>
        )}
      </ScrollView>
    </View>
  );
}
const st = StyleSheet.create({
  body: { maxWidth: MaxContentWidth, width: '100%', alignSelf: 'center', padding: 15, gap: 12 },
  nav: {
    flexDirection: 'row',
    justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 15,
    gap: 10,
  },
  navItem: {
    flex: 1,
    maxWidth: 200,
    alignItems: 'center',
    justifyContent: 'center',
    height: 45,
    borderBottomWidth: 2.5,
  },
  hero: { backgroundColor: '#344EC4', borderRadius: 18, padding: 18, paddingVertical: 16 },
  heroCaption: { color: '#E5EBFF', fontSize: 13, lineHeight: 18, fontWeight: '500' },
  total: {
    fontSize: 35,
    lineHeight: 44,
    fontWeight: '700',
    color: '#fff',
    letterSpacing: -0.7,
    fontVariant: ['tabular-nums'],
    marginTop: 4,
  },
  totalsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: '#8097E9',
    paddingTop: 12,
    marginTop: 12,
  },
  work: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
  },
  sort: { minHeight: 35, paddingHorizontal: 5, gap: 6, flexDirection: 'row', alignItems: 'center' },
  reviewLine: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 7 },
});
