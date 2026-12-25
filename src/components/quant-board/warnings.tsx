import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { NavIcon } from '@/components/nav-icon';
import {
  bondWarnings,
  type BoardSnapshot,
  type C4Live,
  type C6Live,
  type PositionWatch,
  type WatchedLot,
} from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { Action, Caption, Legend, money, Options, Panel, pct, s, signedColor } from './ui';

export function WatchTags({ watch: w }: { watch?: PositionWatch }) {
  if (!w || !(w.lowSince || w.lossSince)) return null;
  return (
    <View style={s.wrap}>
      {w.lowSince && <Legend text="收盘低于 90 元" tone="amber" />}
      {w.lossSince && <Legend text="亏损 ≥ 10%" tone="red" />}
      {w.rate !== null && <Caption>含息 {pct(w.rate, true)}</Caption>}
      {w.rate === null && <Caption>上次提示 · {w.asOf}</Caption>}
    </View>
  );
}

export function WatchBanner({ board, onPress }: { board: BoardSnapshot | C4Live | C6Live; onPress: () => void }) {
  const t = useTheme();
  const { groups, accounts } = bondWarnings(board);
  if (!groups.length) return null;
  const title = `单券预警 · ${groups.length} 只转债 · ${accounts} 个账户`;
  const names =
    groups
      .slice(0, 3)
      .map((g) => g[0].name)
      .join('、') + (groups.length > 3 ? ' 等' : '');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title + '，' + names + '，查看详情'}
      onPress={onPress}
      style={({ pressed }) => [styles.banner, { backgroundColor: t.warningSoft, opacity: pressed ? 0.7 : 1 }]}
    >
      <NavIcon name="exclamationmark.triangle.fill" color={t.warning} size={19} fallback="⚠" />
      <View style={[s.flex, { gap: 3 }]}>
        <Text style={[s.strong, { color: t.text }]}>{title}</Text>
        <Text style={[s.small, { color: t.textSecondary }]}>{names} · 仅提醒，不触发交易</Text>
      </View>
      <NavIcon name="chevron.right" color={t.textSecondary} fallback="›" size={14} />
    </Pressable>
  );
}

function BondCard({ rows, through }: { rows: WatchedLot[]; through: string }) {
  const t = useTheme();
  const first = rows[0];
  const stale = first.watch.asOf !== through;
  // Combine labels only when the trigger and its start date match across all accounts.
  const commonLow = rows.every((x) => x.watch.lowSince === first.watch.lowSince) ? first.watch.lowSince : null;
  const commonLoss = rows.every((x) => x.watch.lossSince === first.watch.lossSince) ? first.watch.lossSince : null;
  return (
    <View style={[s.rule, { borderTopColor: t.border, gap: 10 }]}>
      <View style={s.between}>
        <View style={s.flex}>
          <Text style={[s.num, { color: t.text }]}>{first.name}</Text>
          <Caption>
            {first.code} · {rows.length} 个账户
          </Caption>
        </View>
        <Text style={[s.strong, { color: t.text }]}>{stale ? '暂无有效收盘' : `收盘 ${first.mark.toFixed(3)} 元`}</Text>
      </View>
      {stale && <Caption>无有效行情，保留上次提示，未新增判断。</Caption>}
      {commonLow && (
        <View style={s.between}>
          <Legend text="收盘低于 90 元" tone="amber" />
          <Caption>{commonLow} 起</Caption>
        </View>
      )}
      {commonLoss && (
        <View style={s.between}>
          <Legend text="单券亏损 ≥ 10%" tone="red" />
          <Caption>{commonLoss} 起</Caption>
        </View>
      )}
      {rows.map((r) => (
        <View key={r.account} style={[styles.detail, { backgroundColor: t.background }]}>
          <View style={s.between}>
            <Text style={[s.strong, { color: t.text }]}>
              {r.account} · {r.lots} 手
            </Text>
            <Text style={[s.num, { color: signedColor(t, r.watch.rate ?? 0) }]}>{pct(r.watch.rate, true)}</Text>
          </View>
          <View style={s.between}>
            <Caption>成本 {r.cost.toFixed(4)}</Caption>
            <Caption>含息损益 {r.watch.net === null ? '—' : money(r.watch.net, true) + ' 元'}</Caption>
          </View>
          {r.watch.lowSince && !commonLow && <Caption>低于 90 元 · {r.watch.lowSince} 起</Caption>}
          {r.watch.lossSince && !commonLoss && <Caption>亏损达到 10% · {r.watch.lossSince} 起</Caption>}
          {r.watch.income > 0 && <Caption>含税后票息 {money(r.watch.income)} 元</Caption>}
          {r.watch.asOf !== through && <Caption>上次有效行情 {r.watch.asOf || '未知'}</Caption>}
        </View>
      ))}
    </View>
  );
}

export function WatchPanel({ board, selected }: { board: BoardSnapshot | C4Live | C6Live; selected: string }) {
  const [all, setAll] = useState(true);
  const [limit, setLimit] = useState(4);
  const { groups, accounts } = bondWarnings(board, all ? undefined : selected);
  if (!('navs' in board) && board.watchVersion !== 1)
    return (
      <Panel title="单券预警">
        <Caption>预警数据尚未同步，请稍后刷新。</Caption>
      </Panel>
    );
  return (
    <Panel
      title="单券预警"
      right={<Legend text={groups.length + ' 只 · ' + accounts + ' 个账户'} tone={groups.length ? 'amber' : 'gray'} />}
    >
      <Options
        items={[
          ['all', 'plans' in board ? '四个 C6 账户' : 'navs' in board ? '两个 C4 账户' : '全部模拟账户'],
          ['current', selected],
        ]}
        selected={all ? 'all' : 'current'}
        set={(v) => {
          setAll(v === 'all');
          setLimit(4);
        }}
        accessibilityLabel="预警账户范围"
      />
      <Caption>收盘低于 90 元或含息亏损达到 10% 时提醒。预警不触发卖出，交易仍按原策略执行。</Caption>
      {!groups.length && <Caption>此范围内暂无单券预警。</Caption>}
      {groups.slice(0, limit).map((g) => (
        <BondCard key={g[0].code} rows={g} through={board.through} />
      ))}
      {groups.length > limit && (
        <Action label={`查看更多（剩余 ${groups.length - limit} 只）`} onPress={() => setLimit(limit + 6)} />
      )}
      {limit > 4 && <Action label="收起" onPress={() => setLimit(4)} />}
      <Caption>按剩余持仓的含买入费成本与税后票息计算。无有效收盘时不新增预警。</Caption>
    </Panel>
  );
}

const styles = StyleSheet.create({
  banner: {
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  detail: { borderRadius: 11, padding: 11, gap: 5 },
});
