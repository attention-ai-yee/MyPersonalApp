import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Account } from '@/db/quant-board';
import { estimate, type MinuteView } from '@/db/quant-intraday';
import { useTheme } from '@/hooks/use-theme';
import { Action, Caption, date, Legend, money, Options, Panel, pct, s, signedColor, Stat } from './ui';

type Props = {
  account: Account;
  label: string;
  frame: MinuteView;
  through: string;
  detail: boolean;
  holdings: () => void;
};
const price = (n?: number | null) => (n == null ? '—' : n.toFixed(3));
const stamp = (digits: string) => digits.slice(0, 2) + ':' + digits.slice(2, 4);

export function Intraday({ account, label, frame, through, detail, holdings }: Props) {
  const t = useTheme();
  const [sort, setSort] = useState<'weight' | 'gain' | 'loss'>('weight');
  const { rows, pending, covered, buyMove, nav, pnl, rate } = estimate(account, frame);
  const missing = rows.length - covered;
  const delayed = frame.phase === '行情延迟';
  const priced = !rows.length || covered > 0;
  const visible = detail ? rows : rows.slice(0, 5);
  if (detail && sort !== 'weight') visible.sort((a, b) => (sort === 'gain' ? -1 : 1) * (a.delta - b.delta));
  return (
    <>
      <View style={styles.hero}>
        <View style={s.between}>
          <Text style={styles.label}>{label} · 估算总资产（元）</Text>
          <Text style={[styles.tag, delayed && styles.delay]}>{frame.phase}</Text>
        </View>
        <Text adjustsFontSizeToFit numberOfLines={1} style={styles.total}>
          {priced ? money(nav) : '暂无估值'}
        </Text>
        <View style={s.row}>
          {[
            ['今日估算盈亏', priced ? money(pnl, true) : '—'],
            ['今日涨跌', priced ? pct(rate, true) : '—'],
            ['账面现金', money(account.cash)],
          ].map(([title, value], i) => (
            <View
              key={title}
              style={[s.flex, { gap: 4, alignItems: i === 0 ? 'flex-start' : i === 1 ? 'center' : 'flex-end' }]}
            >
              <Text style={styles.label}>{title}</Text>
              <Text style={[s.num, styles.white]} numberOfLines={1} adjustsFontSizeToFit>
                {value}
              </Text>
            </View>
          ))}
        </View>
        <View style={[s.between, styles.rule]}>
          <Text style={styles.label}>
            腾讯 · {date(frame.day)} {frame.taken}
          </Text>
          <Text style={styles.label}>
            持仓报价 {covered}/{rows.length}
          </Text>
        </View>
      </View>
      <Caption>以 {date(through)} 正式收盘持仓估值，交易时段每分钟刷新。未计入当日交易、费用或结算。</Caption>
      {delayed && <Legend tone="amber" text="行情延迟 · 仅显示上次采样估值" />}
      {!!missing && <Caption>{missing} 只缺少近期有效报价，沿用上次账面价，逐券涨跌留空。</Caption>}
      {!!pending.length && (
        <Panel title={'待确认订单 · ' + pending.length} right={<Legend tone="amber" text="未计入持仓" />}>
          {buyMove !== null && (
            <View style={s.between}>
              <Caption>买单按开盘价买入的假设盈亏</Caption>
              <Text style={[s.num, { color: signedColor(t, buyMove) }]}>{money(buyMove, true)}</Text>
            </View>
          )}
          <Caption>仅按计划手数和开盘价作参考，未扣费用和滑点。是否成交以收盘账本为准。</Caption>
          {(detail ? pending : pending.slice(0, 3)).map(({ code, name, side, lots, q }, i) => (
            <View key={code + i} style={[s.row, s.rule, { borderColor: t.border }]}>
              <View style={[s.flex, { flexGrow: 1.5 }]}>
                <Text numberOfLines={1} style={[s.strong, { color: t.text }]}>
                  {name}
                </Text>
                <Caption>
                  {side === 'buy' ? '拟买' : '拟卖'} {lots} 手 · {code.slice(0, 6)}
                </Caption>
              </View>
              <Stat align="right" label="开盘" value={price(q?.open)} />
              <Stat align="right" label="最新" value={price(q?.price)} />
            </View>
          ))}
          {!detail && <Action label="查看全部订单参考 ›" onPress={holdings} />}
        </Panel>
      )}
      <Panel
        title={'持仓估值 · ' + rows.length + ' 只'}
        right={!detail && rows.length ? <Action label="全部持仓 ›" onPress={holdings} /> : undefined}
      >
        {!rows.length && <Caption>上次封存时为空仓。当前估算仅包含现金。</Caption>}
        {detail && rows.length > 1 && (
          <Options
            accessibilityLabel="持仓排序"
            selected={sort}
            set={setSort}
            items={[
              ['weight', '按市值'],
              ['gain', '今日盈利优先'],
              ['loss', '今日亏损优先'],
            ]}
          />
        )}
        {visible.map((row) => (
          <View key={row.code} style={[s.rule, { borderColor: t.border }]}>
            <View style={s.between}>
              <Text style={[s.strong, { color: t.text }]}>
                {row.name}　{row.lots} 手
              </Text>
              {row.q ? (
                <Caption>
                  {row.code.slice(0, 6)} · {stamp(row.q.quoted)}
                </Caption>
              ) : (
                <Legend tone="amber" text="沿用账面价" />
              )}
            </View>
            <View style={s.row}>
              <Stat label={row.q ? '最新价' : '账面价'} value={price(row.q?.price ?? row.mark)} />
              <Stat
                align="center"
                label="今日盈亏"
                value={row.q ? money(row.delta, true) : '—'}
                color={signedColor(t, row.delta)}
              />
              <Stat
                align="right"
                label="持仓浮盈亏"
                value={money(row.unrealized, true)}
                color={signedColor(t, row.unrealized)}
              />
            </View>
            {detail && (
              <View style={s.between}>
                <Caption>成本 {price(row.cost)}</Caption>
                <Caption>
                  市值 {money(row.market)} · {pct(nav > 0 ? row.market / nav : null)}
                </Caption>
              </View>
            )}
          </View>
        ))}
        {!detail && rows.length > 5 && <Caption>按估算市值展示前 5 只。</Caption>}
      </Panel>
    </>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: '#075657', borderRadius: 20, padding: 18, gap: 14 },
  label: { fontSize: 13, color: '#D2EDEB', fontVariant: ['tabular-nums'] },
  tag: {
    fontSize: 12,
    fontWeight: '700',
    borderRadius: 7,
    overflow: 'hidden',
    backgroundColor: '#C5F4E3',
    color: '#075657',
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  delay: { backgroundColor: '#FFE4AE', color: '#733E00' },
  total: { fontSize: 35, fontWeight: '700', fontVariant: ['tabular-nums'], color: 'white' },
  white: { color: 'white' },
  rule: { paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#498584' },
});
