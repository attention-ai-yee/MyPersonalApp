import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '@/hooks/use-theme';
import { NavIcon } from '@/components/nav-icon';
import {
  beijing,
  combinedVideoData,
  display,
  pct,
  type CountKey,
  type VideoBoard,
  type Period,
  type Work,
} from '@/db/video-board';
import { Panel, Label, Poster, s } from './ui';

type Props = {
  board: VideoBoard;
  period: Period;
  metric: CountKey;
  setMetric: (k: CountKey) => void;
  open: (work: Work) => void;
};
const labels: Record<CountKey, string> = {
  views: '播放量',
  likes: '点赞',
  collects: '收藏',
  shares: '分享',
  comments: '评论',
  followers: '新增关注',
};

export function Combined({ board, period, metric, setMetric, open }: Props) {
  const t = useTheme(),
    [byTotal, sort] = useState(false);
  const group = combinedVideoData(board, period, metric);
  const colors = { douyin: t.accent, channels: t.success };
  const title = labels[metric];
  if (byTotal) group.groups.sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
  return (
    <>
      <View style={local.tiles}>
        {group.cards.map(({ key, value, known }) => {
          const chosen = metric === key,
            ink = chosen ? t.onAccent : t.text;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen }}
              accessibilityLabel={labels[key] + '合计，' + display(value)}
              onPress={() => setMetric(key)}
              style={({ pressed }) => [
                local.tile,
                {
                  backgroundColor: chosen ? t.accent : t.backgroundElement,
                  borderColor: chosen ? t.accent : t.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text
                style={[s.note, { color: chosen ? t.onAccent : t.textSecondary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {labels[key]}
              </Text>
              <Text style={[local.figure, { color: ink }]} numberOfLines={1} adjustsFontSizeToFit>
                {display(value)}
              </Text>
              {(known !== group.records || key === 'views') && (
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{ fontSize: 11, color: chosen ? t.onAccent : t.textSecondary }}
                >
                  {known}/{group.records} 份数据
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>
      <Panel>
        <View style={s.spread}>
          <Label title>{title}构成</Label>
          <Label>
            {group.groups.length} 期 · {group.channels.length} 个平台
          </Label>
        </View>
        {group.total != null && group.total > 0 && (
          <View style={[local.bar, { backgroundColor: t.backgroundSelected }]}>
            {group.sources.map(({ channel: c, portion }) =>
              portion != null && portion > 0 ? (
                <View key={c.key} style={{ flex: portion, backgroundColor: colors[c.key] }} />
              ) : null
            )}
          </View>
        )}
        {group.sources.map(({ channel: c, value, portion, known, count }) => (
          <View key={c.key} style={s.row}>
            <View style={[local.dot, { backgroundColor: colors[c.key] }]} />
            <Text style={[s.strong, { color: t.text, flex: 1 }]} numberOfLines={1} adjustsFontSizeToFit>
              {c.label}
            </Text>
            {known !== count && (
              <Label>
                {known}/{count} 期
              </Label>
            )}
            <Text style={[s.strong, { color: t.text }]}>{display(value)}</Text>
            <Text style={[s.note, { color: t.textSecondary, width: 61, textAlign: 'right' }]}>
              {portion == null ? '—' : pct(100 * portion)}
            </Text>
          </View>
        ))}
      </Panel>
      <View style={s.spread}>
        <Label title>各期{title}合计</Label>
        <Pressable
          accessibilityRole="button"
          onPress={() => sort(!byTotal)}
          style={[s.row, { minHeight: 38 }]}
        >
          <Text style={{ fontWeight: '600', color: t.accent }}>{byTotal ? '合计最多' : '最近发布'}</Text>
          <NavIcon name="arrow.up.arrow.down" color={t.accent} fallback="↕" size={14} />
        </Pressable>
      </View>
      {group.groups.map((g) => (
        <Panel key={g.episode.id}>
          <View style={s.row}>
            <Poster item={g.episode} />
            <View style={[s.flex, { gap: 6 }]}>
              <Text style={[s.strong, { color: t.text }]} numberOfLines={2}>
                {g.title}
              </Text>
              <Label>
                {beijing(g.first)} · {g.known}/{g.count} 个平台有数据
              </Label>
            </View>
            <Text
              style={[s.number, { color: t.accent, maxWidth: '33%' }]}
              adjustsFontSizeToFit
              numberOfLines={1}
            >
              {display(g.total)}
            </Text>
          </View>
          <View
            style={[
              s.row,
              { borderTopColor: t.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 7, gap: 4 },
            ]}
          >
            {group.channels.map((c, i) => {
              const w = g.posts[i],
                value = display(w?.[period]?.[metric]);
              return (
                <Pressable
                  key={c.key}
                  accessibilityRole="button"
                  onPress={() => {
                    if (w) open(w);
                  }}
                  disabled={!w}
                  accessibilityLabel={g.title + '，' + c.label + '，' + title + value + '，查看详情'}
                  style={({ pressed }) => [
                    local.cell,
                    { backgroundColor: pressed ? t.accentSoft : 'transparent' },
                  ]}
                >
                  <Label>{c.label}</Label>
                  <View style={[s.row, { gap: 4 }]}>
                    <Text style={[s.strong, { color: t.text }]}>{value}</Text>
                    {w && <NavIcon name="chevron.right" color={t.textSecondary} fallback="›" size={11} />}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </Panel>
      ))}
      {!group.groups.length && (
        <Panel>
          <Label>当前范围暂无已发布的作品。</Label>
        </Panel>
      )}
      <Label>点指标切换合计，点平台数字看单条详情。播放按次数相加，跨平台不去重。缺少数据时保留横线。</Label>
    </>
  );
}
const local = StyleSheet.create({
  tiles: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  tile: {
    width: '32%',
    paddingHorizontal: 11,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
    minHeight: 86,
  },
  figure: {
    fontSize: 22,
    lineHeight: 28,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    letterSpacing: -0.5,
  },
  bar: { height: 12, borderRadius: 6, overflow: 'hidden', flexDirection: 'row' },
  dot: { height: 9, width: 9, borderRadius: 5 },
  cell: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
});
