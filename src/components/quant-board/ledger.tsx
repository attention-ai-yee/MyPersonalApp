import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { NavIcon } from '@/components/nav-icon';
import { boardActivity, type Account, type BoardItem, type TradeBook, type Position } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { WatchTags } from './warnings';
import { Action, Caption, date, Legend, match, money, Options, Panel, pct, s, Search, signedColor, Stat } from './ui';

function Holding({ r }: { r: Position }) {
  const t = useTheme();
  const [more, setMore] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: more }}
      onPress={() => setMore(!more)}
      style={[s.rule, { borderTopColor: t.border }]}
    >
      <View style={s.between}>
        <View style={[s.flex, { gap: 3 }]}>
          <Text style={[s.strong, { color: t.text }]}>{r.name}</Text>
          <Caption>
            {r.code} · {r.lots} 手
          </Caption>
        </View>
        <View style={{ alignItems: 'flex-end', gap: 3 }}>
          <Text style={[s.strong, { color: signedColor(t, r.floating) }]}>{money(r.floating, true)}</Text>
          <Caption>市值 {money(r.value)}</Caption>
        </View>
        <NavIcon
          name={more ? 'chevron.up' : 'chevron.down'}
          size={12}
          fallback={more ? '⌃' : '⌄'}
          color={t.textSecondary}
        />
      </View>
      <View style={s.between}>
        <Caption>
          成本 {r.cost.toFixed(3)}　收盘 {r.mark.toFixed(3)}
        </Caption>
        <Caption>权重 {pct(r.weight)}</Caption>
      </View>
      <WatchTags watch={r.watch} />
      {more && (
        <View style={{ gap: 6, padding: 12, borderRadius: 10, backgroundColor: t.background }}>
          <Text style={{ color: t.text }}>
            {r.industry} · {r.rating} · 剩余 {r.years == null ? '未知' : r.years.toFixed(2) + ' 年'}
          </Text>
          <Caption>
            转股溢价率 {r.premium == null ? '—' : money(r.premium) + '%'}　余额{' '}
            {r.remaining == null ? '—' : money(r.remaining) + ' 亿'}
          </Caption>
          <Caption>赎回状态　{r.call || '未记录'}</Caption>
          {r.watch && (
            <Caption>
              含息损益 {r.watch.net === null ? '—' : money(r.watch.net, true) + ' 元'} · 已计票息{' '}
              {money(r.watch.income)} 元
            </Caption>
          )}
          {!!r.flags.length && (
            <View style={s.wrap}>
              {r.flags
                .filter((k) => !r.watch || !['收盘价低于 90 元', '单券亏损达到 10%'].includes(k))
                .map((k) => (
                  <Legend key={k} text={k} tone="amber" />
                ))}
            </View>
          )}
        </View>
      )}
    </Pressable>
  );
}

export function Holdings({ account }: { account: Account }) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'weight' | 'best' | 'worst'>('weight');
  const t = useTheme();
  const a = account;
  const profit = a.positions.reduce((v, h) => v + h.floating, 0);
  const visible = a.positions
    .filter((h) => match(query, h.name, h.code, h.industry))
    .sort((p, q) =>
      sort === 'weight' ? q.weight - p.weight : sort === 'best' ? q.floating - p.floating : p.floating - q.floating,
    );
  return (
    <Panel
      title="收盘持仓"
      right={
        <Caption>
          {a.count} 只 · {pct(1 - a.cash / a.nav)} 仓位
        </Caption>
      }
    >
      <View style={s.row}>
        <Stat label="持仓市值" value={money(a.nav - a.cash)} />
        <Stat label="浮动盈亏" value={money(profit, true)} color={signedColor(t, profit)} align="center" />
        <Stat label="剩余现金" value={money(a.cash)} align="right" />
      </View>
      <Search value={query} set={setQuery} placeholder="搜索名称、代码或行业" />
      <Options
        accessibilityLabel="持仓排序"
        items={[
          ['weight', '按权重'],
          ['best', '盈利优先'],
          ['worst', '亏损优先'],
        ]}
        selected={sort}
        set={setSort}
      />
      <Caption>点按单券查看评级、溢价率和风险提示。</Caption>
      {visible.map((r) => (
        <Holding key={r.code} r={r} />
      ))}
      {!visible.length && <Caption>{a.positions.length ? '没有匹配的转债。' : '账户空仓。'}</Caption>}
      <Caption>买入成本含佣金。浮动盈亏按收盘持仓计算，不含票息、已实现损益和未来卖出费用。</Caption>
    </Panel>
  );
}

export function RecordRow({ item: r }: { item: BoardItem }) {
  const t = useTheme();
  const side = r.type === 'flows' ? '' : r.side === 'buy' ? '买入' : '卖出';
  const label =
    r.type === 'flows'
      ? r.kind
      : r.type === 'missed'
        ? '未成交'
        : r.type === 'pending'
          ? (r.carry ? '续挂' : '待') + side
          : '已' + side;
  const tone =
    r.type === 'flows'
      ? 'blue'
      : r.type === 'missed'
        ? 'amber'
        : r.type === 'pending'
          ? 'blue'
          : r.side === 'buy'
            ? 'red'
            : 'green';
  return (
    <View style={[s.rule, { borderTopColor: t.border }]}>
      <View style={s.between}>
        <View style={[s.row, s.flex]}>
          <Legend text={label} tone={tone} />
          <Text style={[s.strong, { color: t.text, flexShrink: 1 }]}>{r.name}</Text>
        </View>
        <Text style={[s.strong, { color: t.text }]}>
          {r.type === 'flows'
            ? money(r.amount, true) + ' 元'
            : (r.type === 'missed' ? side + ' ' : '') + r.lots + ' 手'}
        </Text>
      </View>
      <View style={s.between}>
        <Caption>
          {r.code} · {r.account}
        </Caption>
        <Caption>{r.type === 'pending' ? '预计 ' + date(r.day) + ' 开盘' : r.day}</Caption>
      </View>
      {r.type === 'fills' && (
        <>
          <Text style={{ color: t.text }}>
            成交价 {r.price.toFixed(6)}　金额 {money(r.amount)} 元
          </Text>
          <Caption>
            佣金 {money(r.fee)}　滑点 {money(r.slippage)}（已含）
          </Caption>
        </>
      )}
      {r.type === 'flows' ? (
        r.estimated && <Caption>到账金额为估算值</Caption>
      ) : (
        <Caption>
          信号 {r.signal} · {r.reason}
        </Caption>
      )}
    </View>
  );
}

const types = [
  ['all', '全部'],
  ['pending', '挂单'],
  ['fills', '成交'],
  ['missed', '未成交'],
  ['flows', '资金'],
] as const;
export type LedgerFilter = (typeof types)[number][0];

export function Ledger({
  board,
  selected,
  all,
  changeAll,
  initial,
}: {
  board: TradeBook;
  selected: string;
  all: boolean;
  changeAll: (value: boolean) => void;
  initial: LedgerFilter;
}) {
  const [type, setType] = useState<LedgerFilter>(initial);
  const [query, setQuery] = useState('');
  const [count, setCount] = useState(20);
  const items = useMemo(
    () => boardActivity(board).filter((r) => all || r.account === selected),
    [board, selected, all],
  );
  const fees = items.reduce((v, r) => (r.type === 'fills' ? v + r.fee + r.slippage : v), 0);
  const list = items.filter(
    (r) =>
      (type === 'all' || r.type === type) &&
      match(query, r.code, r.name, r.account, r.type === 'flows' ? r.kind : r.reason),
  );
  return (
    <Panel title="交易流水" right={<Legend text={all ? '全部账户' : selected} />}>
      <Options
        items={[
          ['one', '当前账户'],
          ['all', 'plans' in board ? '四个 C6 账户' : 'navs' in board ? '两个 C4 账户' : '全部模拟账户'],
        ]}
        selected={all ? 'all' : 'one'}
        accessibilityLabel="交易账户范围"
        set={(key) => {
          changeAll(key === 'all');
          setQuery('');
          setCount(20);
        }}
      />
      <View style={s.row}>
        <Stat label="累计成交" value={items.filter((r) => r.type === 'fills').length + ' 笔'} />
        <Stat label="累计佣金和滑点" value={money(fees)} align="center" />
        <Stat label="待执行" value={items.filter((r) => r.type === 'pending').length + ' 笔'} align="right" />
      </View>
      <Options
        items={types}
        selected={type}
        set={(k) => {
          setType(k);
          setCount(20);
        }}
        accessibilityLabel="交易类型"
      />
      <Search
        value={query}
        set={(v) => {
          setQuery(v);
          setCount(20);
        }}
        placeholder="搜索代码、账户、名称或原因"
      />
      {!list.length && <Caption>没有符合条件的记录。</Caption>}
      {list.slice(0, count).map((r, i) => (
        <RecordRow key={`${r.type}-${r.day}-${r.account}-${r.code}-${i}`} item={r} />
      ))}
      {list.length > count && (
        <Action label={`查看更多（剩余 ${list.length - count} 条）`} onPress={() => setCount(count + 20)} />
      )}
      {count > 20 && <Action label="收起" onPress={() => setCount(20)} />}
      <Caption>仅列候选模拟账户。挂单需等到下一开盘窗口撮合，成交价已含模拟滑点。</Caption>
    </Panel>
  );
}
