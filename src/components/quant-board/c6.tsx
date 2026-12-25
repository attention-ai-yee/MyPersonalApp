import { useState } from 'react';
import { Text, View } from 'react-native';
import { type C6View, type C6Live, type C6Id, type BoardSnapshot, c6Ids, c6Plans, c4Stats } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { AccountHero, Allocation, Risks } from './overview';
import { WatchBanner, WatchPanel } from './warnings';
import { Ledger, Holdings, RecordRow, type LedgerFilter } from './ledger';
import { SeriesTrend } from './trend';
import {
  Action,
  Caption,
  Line,
  Legend,
  Panel,
  Options,
  Stat,
  Search,
  signedColor,
  money,
  pct,
  match,
  s,
  time,
} from './ui';

const names = { C6: 'C6 主方案', C6N: '不挂限价单', C5: 'C5 对照', C4R: '同期 C4' };
type Section = 'overview' | 'holdings' | 'ledger' | 'risk' | 'model';
type Props = {
  view?: C6View;
  board: BoardSnapshot;
  selected: C6Id;
  choose: (id: C6Id) => void;
  section: Section;
  initial: LedgerFilter;
  go: (s: Section, pending?: boolean) => void;
};
type Schedule = Extract<C6View, { status: 'active' | 'waiting' }>;

function Rules({ data }: { data: Schedule }) {
  const t = data.terms;
  return (
    <Panel title="C6 每日选券" right={<Legend text="岭回归 · 反转" />}>
      <Caption>
        把 C4 评分、短期反转和四个岭回归模型的综合信号分别转成百分位，三项相加。近 {t.promise}{' '}
        个交易日有不强赎承诺的券再加 {t.bonus} 分。
      </Caption>
      <Line title="目标持仓" value={t.target + ' 只 · 每只至多 ' + t.lots + ' 手'} />
      <Line title="可买价格上限" value={t.baseCap + ' 至 ' + t.ceiling + ' 元'} />
      <Line title="换券分差" value={'严格大于 ' + t.gap + ' 分'} />
      <Line title="最低佣金" value={t.fee + ' 元 / 笔'} />
      <Caption>
        昨天收盘已持有的券，开盘交易后仍持有时，按昨收上浮 {pct(t.gain)}{' '}
        模拟限价卖出。开盘未达到限价时，最高价还要比限价高至少 {pct(t.margin)}。实际以封存成交为准。
      </Caption>
    </Panel>
  );
}

function Scores({ data, id }: { data: C6Live; id: C6Id }) {
  const t = useTheme();
  const [q, search] = useState('');
  const [group, set] = useState<'eligible' | 'bonus' | 'held' | 'all'>('eligible');
  const [limit, more] = useState(15);
  const held = new Set(data.accounts[id].positions.map((r) => r.code));
  const orders = new Map(data.accounts[id].pending.map((o) => [o.code, o.side]));
  const eligible = data.scores.filter((r) => r.eligible);
  const rank = new Map(eligible.map((v, i) => [v.code, i + 1]));
  const rows = data.scores.filter(
    (r) =>
      match(q, r.name, r.code, r.industry) &&
      (group === 'all' || (group === 'held' ? held.has(r.code) : r.eligible && (group === 'eligible' || r.bonus > 0))),
  );
  return (
    <>
      <Panel title="逐券评分" right={<Caption>{data.through}</Caption>}>
        <View style={s.row}>
          <Stat label="价格上限" value={data.cap.toFixed(3)} />
          <Stat label="可买" value={eligible.length + ' 只'} align="center" />
          <Stat label="其中获加分" value={eligible.filter((r) => r.bonus > 0).length + ' 只'} align="right" />
        </View>
        <Caption>按可买券的总分排序。持仓、行业上限和换券分差也会影响挂单，排名不等于买入指令。</Caption>
        <Options
          items={[
            ['eligible', '可买'],
            ['bonus', '不强赎'],
            ['held', '持有'],
            ['all', '全部'],
          ]}
          selected={group}
          set={(v) => {
            set(v);
            more(15);
          }}
          accessibilityLabel="C6 评分范围"
        />
        <Search
          value={q}
          set={(v) => {
            search(v);
            more(15);
          }}
          placeholder="搜索转债、代码或行业"
        />
        {rows.slice(0, limit).map((r) => (
          <View key={r.code} style={[s.rule, { borderTopColor: t.border }]}>
            <View style={s.between}>
              <Text style={[s.strong, s.flex, { color: t.text }]}>
                {rank.get(r.code) ?? '—'}　{r.name}
              </Text>
              <Text style={[s.strong, { color: t.accent }]}>{r.score.toFixed(4)}</Text>
              <Legend
                text={
                  orders.has(r.code)
                    ? orders.get(r.code) === 'buy'
                      ? '待买'
                      : '待卖'
                    : held.has(r.code)
                      ? '持有'
                      : r.eligible
                        ? '可买'
                        : '未入池'
                }
                tone={r.eligible ? 'blue' : 'gray'}
              />
            </View>
            <Caption>
              {r.code} · {r.industry} · {r.price?.toFixed(3) ?? '—'} 元{r.bonus ? ' · 不强赎 +' + r.bonus : ''}
            </Caption>
            <View style={s.row}>
              {['C4', '反转', '岭回归'].map((key, i) => (
                <Stat
                  key={key}
                  label={key}
                  value={pct(r.parts[i])}
                  align={i === 0 ? 'left' : i === 1 ? 'center' : 'right'}
                />
              ))}
            </View>
          </View>
        ))}
        {!rows.length && <Caption>此范围内暂无评分记录。</Caption>}
        {rows.length > limit && (
          <Action label={'查看更多（剩余 ' + (rows.length - limit) + ' 只）'} onPress={() => more(limit + 15)} />
        )}
        {limit > 15 && <Action label="收起" onPress={() => more(15)} />}
      </Panel>
      <Rules data={data} />
    </>
  );
}

function Compare({ data, selected }: { data: C6Live; selected: C6Id }) {
  const t = useTheme();
  const [mode, choose] = useState<'index' | 'plans' | 'own'>('index');
  const nav = data.plans.C6;
  const stats = c4Stats(nav);
  const change = nav[nav.length - 1] - (nav.at(-2) ?? data.terms.capital);
  const started = c6Ids.filter((k) => data.days.includes(data.starts[k] ?? '')).length;
  const series =
    mode === 'plans'
      ? [nav, data.plans.C6N, data.plans.C5]
      : mode === 'own'
        ? [data.navs[selected], nav]
        : data.index
          ? [nav, data.index, data.plans.C4R]
          : [nav, data.plans.C4R];
  const labels =
    mode === 'plans'
      ? ['C6', '不挂限价', 'C5']
      : mode === 'own'
        ? [selected, '四户平均']
        : data.index
          ? ['C6', '中证转债', '同期 C4']
          : ['C6', '同期 C4'];
  return (
    <>
      <Panel title="C6 四户平均" right={<Legend text={started + ' / 4 已起步'} />}>
        <View style={s.between}>
          <Text style={{ fontWeight: '700', fontSize: 28, color: t.text }}>{money(nav[nav.length - 1])}</Text>
          <Caption>元 · 账户均值</Caption>
        </View>
        <View style={s.row}>
          <Stat label="今日盈亏" value={money(change, true)} color={signedColor(t, change)} />
          <Stat
            label="累计收益"
            value={pct(stats.cumulative, true)}
            align="center"
            color={signedColor(t, stats.cumulative)}
          />
          <Stat label="最大回撤" value={pct(stats.drawdown)} align="right" />
        </View>
        <Caption>以四户平均净值判定，未起步的账户按 4 万元现金计。下方持仓和挂单按选中的单户展示。</Caption>
        <Options
          accessibilityLabel="C6 走势对照"
          items={[
            ['index', '同期基准'],
            ['plans', '策略对照'],
            ['own', '单户对比'],
          ]}
          selected={mode}
          set={choose}
        />
      </Panel>
      <SeriesTrend board={data} capital={40} series={series} labels={labels} />
      <Panel title="同期方案" right={<Caption>累计收益 / 最大回撤</Caption>}>
        {c6Plans.map((k) => {
          const v = c4Stats(data.plans[k]);
          return (
            <View key={k} style={s.row}>
              <Text style={[s.flex, { fontSize: 14, color: k === 'C6' ? t.accent : t.text }]}>{names[k]}</Text>
              <Text style={{ width: 70, textAlign: 'right', color: signedColor(t, v.cumulative) }}>
                {pct(v.cumulative, true)}
              </Text>
              <Text style={{ width: 66, textAlign: 'right', color: t.text }}>{pct(v.drawdown)}</Text>
            </View>
          );
        })}
        <Line
          title="相对不挂限价"
          value={money((stats.cumulative - c4Stats(data.plans.C6N).cumulative) * 100, true) + ' 个百分点'}
        />
        <Caption>
          各方案均从 {data.first} 起算，采用 4 个错峰账户的均值。同期 C4 采用本次登记的对照口径，与原 C4 账户分开。
        </Caption>
      </Panel>
    </>
  );
}

function SchedulePanel({ data }: { data: Schedule }) {
  return (
    <Panel title="错峰起步" right={<Caption>每户 4 万元</Caption>}>
      {c6Ids.map((id, i) => (
        <Line key={id} title={id} value={data.starts[id] ?? '首日后第 ' + i * data.terms.spacing + ' 个交易日'} />
      ))}
      <Caption>相邻账户间隔 {data.terms.spacing} 个交易日。未来日期以交易所日历和数据封存为准。</Caption>
      <Line title="签名核验生效" value={time(data.effective)} />
      <Line title="最近运行" value={time(data.checkedAt)} />
      <Caption>每天 08:50、19:50、21:50、23:50 检查上游数据，不进行实盘交易。</Caption>
    </Panel>
  );
}

export function C6Screen({ view, board, selected: id, choose, section, initial, go }: Props) {
  const t = useTheme();
  const [all, setAll] = useState(false);
  if (!view || view.status === 'failed' || view.status === 'syncing')
    return (
      <Panel title="C6 独立模拟">
        <Caption>
          {view?.status === 'failed'
            ? 'C6 任务或账本核验失败，暂不展示账户金额。'
            : '等待与当前收盘匹配的 C6 记录，请稍后刷新。'}
        </Caption>
      </Panel>
    );
  const active = view.status === 'active' ? view : null;
  const a = active?.accounts[id];
  const ready = active && active.days.includes(view.starts[id] ?? '');
  const label = ready ? '已起步' : active ? '等待起步' : '等待首次信号';
  const pending = a?.pending ?? [];
  const buys = pending.filter((r) => r.side === 'buy').length;
  return (
    <>
      <Options
        accessibilityLabel="C6 子账户"
        selected={id}
        set={(v) => {
          setAll(false);
          choose(v);
        }}
        items={c6Ids.map((k) => [k, k] as const)}
      />
      <View style={s.between}>
        <Legend text={label} tone={ready ? 'green' : 'blue'} />
        <Caption>{id} · 每日检查 · 4 万元</Caption>
      </View>
      {!!view.overdue.length && (
        <Panel title="上游行情未更新" right={<Legend text={view.overdue.length + ' 日待封存'} tone="amber" />}>
          <Caption>
            当前截至 {view.through}，缺口从 {view.overdue[0]} 开始。缺少当日数据时不生成信号，不补记错过的开盘。
          </Caption>
        </Panel>
      )}
      {!active ? (
        <>
          <View style={{ backgroundColor: '#244FBB', borderRadius: 20, padding: 18, gap: 13 }}>
            <Text style={{ color: '#DFE9FF', fontSize: 14 }}>{id}　登记本金（元）</Text>
            <Text style={{ fontSize: 33, fontWeight: '700', color: '#fff' }}>40,000.00</Text>
            <Text style={{ color: '#DFE9FF', fontSize: 13 }}>尚未记账 · 收益与回撤待首次封存</Text>
          </View>
          <Panel title="起步安排" right={<Legend text="已签署" />}>
            <Line title="本户预计信号日" value={view.starts[id] ?? '待日历确认'} />
            <Line title="首户最早模拟成交" value={view.opening ? view.opening + ' 开盘' : '待确认'} />
            <Caption>
              实际挂单、持仓、逐券评分和交易流水将在封存后自动显示。四户平均净值与不挂限价、C5、同期 C4 和中证转债比较。
            </Caption>
          </Panel>
          <SchedulePanel data={view} />
          <Rules data={view} />
        </>
      ) : (
        <>
          {!!active.missed.length && <Caption>已错过 {active.missed.length} 个开盘窗口，未补记交易。</Caption>}
          {section === 'overview' && (
            <>
              <WatchBanner board={active} onPress={() => go('risk')} />
              <Compare data={active} selected={id} />
              <AccountHero account={active.accounts[id]} label={id + ' · 单户'} holdings={() => go('holdings')} />
              <Panel title={id + ' · 交易记录'} right={<Action label="交易明细 ›" onPress={() => go('ledger')} />}>
                <Line title="今日成交 / 未成交" value={a!.fills.length + ' / ' + a!.missed.length + ' 笔'} />
                <Line title="累计限价卖出" value={active.limitSales[id] + ' 笔'} />
                <Line title={active.next + ' 开盘'} value={'待买 ' + buys + ' · 待卖 ' + (pending.length - buys)} />
                {pending.slice(0, 3).map((r) => (
                  <RecordRow key={r.code} item={{ ...r, account: id, day: active.next, type: 'pending' }} />
                ))}
                <Action label="查看开盘挂单 ›" onPress={() => go('ledger', true)} />
                <Caption>开盘挂单与盘中条件卖出分别统计。限价卖出只在实际模拟成交后计入流水。</Caption>
              </Panel>
              <Allocation account={active.accounts[id]} />
              <Panel title="判定进度" right={<Caption>四户平均</Caption>}>
                <Caption>
                  {active.decision
                    ? active.decision.day +
                      ' 第 ' +
                      active.decision.number +
                      ' 次判定，' +
                      (active.decision.passed ? '通过' : '未通过')
                    : '满 12 个月后的首个月末首次判定。首次未通过，满 24 个月后再判定一次。'}
                </Caption>
                <Action label="查看逐券评分 ›" onPress={() => go('model')} />
              </Panel>
              <SchedulePanel data={view} />
            </>
          )}
          {section === 'model' && <Scores data={active} id={id} />}
          {section === 'holdings' && (
            <>
              <Holdings account={active.accounts[id]} />
              <Allocation account={active.accounts[id]} />
            </>
          )}
          {section === 'ledger' && (
            <Ledger key={id + initial} board={active} selected={id} all={all} changeAll={setAll} initial={initial} />
          )}
          {section === 'risk' && (
            <>
              <WatchPanel board={active} selected={id} />
              <Risks board={board} account={active.accounts[id]} />
              <Rules data={view} />
            </>
          )}
        </>
      )}
    </>
  );
}
