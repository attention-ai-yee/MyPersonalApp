import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  accountId,
  allKinds,
  boardOrders,
  names,
  type Account,
  type BoardSnapshot,
  type Capital,
  type C4Id,
  type C4View,
  type C6View,
  c4Stats,
  type Strategy,
} from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { C4Comparison } from './c4-comparison';
import { RecordRow } from './ledger';
import { Trend } from './trend';
import { Action, Caption, date, Legend, Line, money, Panel, pct, s, signedColor, Stat } from './ui';

export function Allocation({ account: a }: { account: Account }) {
  const t = useTheme();
  const industries = new Map<string, number>();
  for (const h of a.positions) industries.set(h.industry, (industries.get(h.industry) ?? 0) + h.weight);
  const sorted = [...industries].sort((x, y) => y[1] - x[1]);
  return (
    <Panel title="资产分布" right={<Caption>按总资产计算</Caption>}>
      {[...sorted, ['现金', a.cash / a.nav] as [string, number]].map(([name, w]) => (
        <View style={s.row} key={name}>
          <Text style={{ color: t.text, width: 76, fontSize: 13 }}>{name}</Text>
          <View style={[styles.track, { backgroundColor: t.backgroundSelected }]}>
            <View
              style={[
                styles.bar,
                {
                  backgroundColor: name === '现金' ? t.textSecondary : t.accent,
                  width: `${Math.max(0, Math.min(100, 100 * w))}%`,
                },
              ]}
            />
          </View>
          <Text style={[styles.cell, { color: t.text, width: 63 }]}>{pct(w)}</Text>
        </View>
      ))}
    </Panel>
  );
}

export function AccountHero({
  label,
  account: a,
  holdings,
}: {
  label: string;
  account: Account;
  holdings: () => void;
}) {
  const t = useTheme();
  return (
    <>
      <View style={styles.hero}>
        <View pointerEvents="none" style={styles.ring} />
        <View style={s.between}>
          <Text style={styles.sub}>{label}　总资产（元）</Text>
          <Text style={styles.sim}>模拟</Text>
        </View>
        <Text style={styles.amount} numberOfLines={1} adjustsFontSizeToFit>
          {money(a.nav)}
        </Text>
        <View style={s.row}>
          {[
            ['今日盈亏', money(a.pnl, true)],
            ['累计收益', pct(a.cumulative, true)],
            ['最大回撤', pct(a.drawdown)],
          ].map(([key, val], i) => (
            <View
              key={key}
              style={[s.flex, { alignItems: i === 0 ? 'flex-start' : i === 1 ? 'center' : 'flex-end', gap: 5 }]}
            >
              <Text style={styles.sub}>{key}</Text>
              <Text adjustsFontSizeToFit numberOfLines={1} style={[s.num, { color: '#fff' }]}>
                {val}
              </Text>
            </View>
          ))}
        </View>
        <Pressable
          onPress={holdings}
          accessibilityRole="button"
          accessibilityLabel="查看收盘持仓"
          style={styles.heroRow}
        >
          <Text style={styles.sub}>现金 {money(a.cash)}</Text>
          <Text style={styles.sub}>仓位 {pct(1 - a.cash / a.nav)}</Text>
          <Text style={styles.sub}>{a.count} 只持仓 ›</Text>
        </Pressable>
      </View>
      {a.stopped && <Text style={{ color: t.danger }}>此账户已触发安全停止。</Text>}
    </>
  );
}

export function Overview({
  board,
  kind,
  capital,
  pick,
  c4,
  openC4,
  c6,
  openC6,
  pending,
  holdings,
}: {
  board: BoardSnapshot;
  kind: Strategy;
  capital: Capital;
  pick: (kind: Strategy) => void;
  c4?: C4View;
  c6?: C6View;
  openC6: () => void;
  openC4: (id: C4Id) => void;
  pending: () => void;
  holdings: () => void;
}) {
  const t = useTheme();
  const a = board.accounts[accountId(kind, capital)];
  const orders = boardOrders(board);
  const buys = orders.filter((o) => o.type === 'pending' && o.side === 'buy').length;
  const excess = a.cumulative - board.accounts[accountId('B1', capital)].cumulative;
  return (
    <>
      <AccountHero label={kind + ' · ' + names[kind]} account={a} holdings={holdings} />
      <Trend board={board} capital={capital} kind={kind} />
      <Panel title="策略对比" right={<Caption>本金 {capital / 10} 万 · 点按切换</Caption>}>
        <View style={s.row}>
          <Text style={[s.flex, s.small, { color: t.textSecondary }]}>组合</Text>
          {['累计收益', '最大回撤'].map((text) => (
            <Text key={text} style={[styles.cell, { color: t.textSecondary }]}>
              {text}
            </Text>
          ))}
        </View>
        {allKinds.map((k) => {
          const acc = board.accounts[accountId(k, capital)],
            active = k === kind;
          const body = (
            <>
              <View style={[s.flex, s.row]}>
                <Text style={[s.strong, { color: active ? t.accent : t.text }]}>{k}</Text>
                <Text style={[s.small, { color: t.textSecondary, flexShrink: 1 }]}>{names[k]}</Text>
              </View>
              <Text style={[styles.cell, { color: signedColor(t, acc.cumulative) }]}>{pct(acc.cumulative, true)}</Text>
              <Text style={[styles.cell, { color: t.text }]}>{pct(acc.drawdown)}</Text>
            </>
          );
          return k === 'B1' || k === 'B2' ? (
            <View key={k} style={[styles.peer, s.row]}>
              {body}
            </View>
          ) : (
            <Pressable
              key={k}
              accessibilityRole="button"
              accessibilityLabel={'切换到 ' + k}
              accessibilityState={{ selected: active }}
              onPress={() => pick(k)}
              style={({ pressed }) => [
                styles.peer,
                s.row,
                { backgroundColor: active ? t.accentSoft : pressed ? t.background : 'transparent' },
              ]}
            >
              {body}
            </Pressable>
          );
        })}
        <Caption>
          累计相对 B1 {money(100 * excess, true)} 个百分点。{kind} 在同本金同频率随机对照中的收益百分位为{' '}
          {a.percentile?.toFixed(1) ?? '—'}%。
        </Caption>
        <C4Comparison view={c4} select={openC4} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="切换到 C6"
          onPress={openC6}
          style={[s.rule, { borderTopColor: t.border }]}
        >
          <View style={s.between}>
            <Text style={[s.strong, { color: t.accent }]}>C6 · 四户平均 ›</Text>
            <Caption>
              {c6?.status === 'active'
                ? pct(c4Stats(c6.plans.C6).cumulative, true)
                : c6?.status === 'waiting'
                  ? '等待首次信号'
                  : c6?.status === 'failed'
                    ? '检查异常'
                    : '等待同步'}
            </Caption>
          </View>
          <Caption>每户 4 万元，间隔 5 个交易日依次起步。单独起算。</Caption>
        </Pressable>
      </Panel>
      <Panel title="下一交易日" right={<Action label="查看挂单 ›" onPress={pending} />}>
        <Caption>
          {board.next ?? '日期待确认'} 开盘 · 原策略账户 {buys} 笔待买，{orders.length - buys} 笔待卖
        </Caption>
        {orders.slice(0, 3).map((r, i) => (
          <RecordRow key={i} item={r} />
        ))}
        {orders.length > 3 && <Action label={`查看全部 ${orders.length} 笔挂单`} onPress={pending} />}
      </Panel>
      <Allocation account={a} />
    </>
  );
}

export function Risks({ board, account: a }: { board?: BoardSnapshot; account: Account }) {
  const t = useTheme();
  const flags = a.positions.filter((p) => p.flags.length);
  const exits = a.pending.filter((o) => o.side === 'sell');
  const quality = board?.quality;
  return (
    <>
      <Panel
        title="持仓风险"
        right={<Legend text={a.stopped ? '安全停止' : '模拟中'} tone={a.stopped ? 'red' : 'blue'} />}
      >
        <View style={s.row}>
          <Stat label="需关注" value={flags.length + ' 只'} />
          <Stat label="单券最高权重" value={pct(Math.max(0, ...a.positions.map((h) => h.weight)))} align="center" />
          <Stat label="已挂卖单" value={exits.length + ' 笔'} align="right" />
        </View>
        {flags.map((h) => (
          <View key={h.code} style={[s.rule, { borderTopColor: t.border }]}>
            <View style={s.between}>
              <Text style={[s.strong, { color: t.text }]}>
                {h.name} · {h.rating}
              </Text>
              <Legend text={exits.some((e) => e.code === h.code) ? '已挂卖单' : '暂无卖单'} tone="amber" />
            </View>
            <Caption>
              {h.code} · {h.flags.join('、')} · 收盘 {h.mark.toFixed(3)}
            </Caption>
          </View>
        ))}
        {!flags.length && <Caption>本账户暂无触发的持仓提示。</Caption>}
        <Caption>风险提示与调仓指令分开记录。实际卖出以模拟成交为准。</Caption>
      </Panel>
      <Allocation account={a} />
      {quality && board && (
        <Panel title="最新截面核验">
          <Line title="余额披露待核" value={quality.f4_review.join('、') || '无'} />
          <Line title="余额未知" value={quality.f4_unknown.length + ' 只'} />
          <Line title="未决终止" value={quality.unresolved_delist.join('、') || '无'} />
          <Caption>截至 {date(board.through)}，此处统计全市场筛选范围内的信息。</Caption>
        </Panel>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: '#244FBB', borderRadius: 20, padding: 19, gap: 12, overflow: 'hidden' },
  ring: {
    position: 'absolute',
    right: -80,
    top: -72,
    width: 225,
    height: 225,
    borderRadius: 113,
    borderColor: 'rgba(255,255,255,0.06)',
    borderWidth: 25,
  },
  sub: { color: '#DFE9FF', fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  sim: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    color: '#fff',
    backgroundColor: 'rgba(255,255,255,0.14)',
    fontSize: 12,
    borderRadius: 6,
    overflow: 'hidden',
  },
  amount: {
    color: '#fff',
    fontSize: 36,
    lineHeight: 42,
    letterSpacing: -1,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    marginTop: 2,
    paddingTop: 13,
    borderTopWidth: 1,
    borderColor: '#ffffff30',
  },
  cell: { width: 75, textAlign: 'right', fontSize: 13, fontVariant: ['tabular-nums'] },
  peer: { marginHorizontal: -8, marginVertical: -7, minHeight: 43, paddingHorizontal: 8, borderRadius: 10 },
  track: { flex: 1, height: 8, borderRadius: 6, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: 6 },
});
