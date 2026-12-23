import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { c4Ids, type C4Id, type C4Live, type C4View } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { Holdings, Ledger } from './ledger';
import { SeriesTrend } from './trend';
import { Caption, Legend, Line, money, Options, Panel, pct, s, signedColor, Stat, time } from './ui';

function status(view?: C4View, id?: C4Id) {
  if (!view || view.status === 'syncing') return '等待同步';
  if (view.status === 'failed') return '检查异常';
  if (view.overdue.length) return '等待行情补齐';
  if (Date.now() - Date.parse(view.checkedAt) > 14 * 3600000) return '检查延迟';
  if (view.status === 'waiting') return '等待首次信号';
  if (id && view.accounts[id].stopped) return '安全停止';
  if (id && !view.activity.some((r) => r.account === id && r.type === 'fills') && view.accounts[id].pending.length > 0)
    return '等待首次成交';
  return '已记账';
}

export function C4Comparison({ view, select, active }: { view?: C4View; select: (id: C4Id) => void; active?: C4Id }) {
  const t = useTheme();
  return (
    <View style={[s.rule, { borderTopColor: t.border, gap: 5 }]}>
      <View style={s.between}>
        <Text style={[s.strong, { color: t.text }]}>C4 独立模拟</Text>
        <Caption>每户 4 万元</Caption>
      </View>
      {c4Ids.map((id, i) => {
        const acc = view?.status === 'active' ? view.accounts[id] : null;
        const label = i ? 'C4-W' : 'C4';
        return (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={'切换到 ' + label}
            accessibilityState={{ selected: id === active }}
            onPress={() => select(id)}
            style={({ pressed }) => [
              s.row,
              {
                minHeight: 44,
                paddingHorizontal: 8,
                marginHorizontal: -8,
                borderRadius: 10,
                backgroundColor: id === active ? t.accentSoft : pressed ? t.background : 'transparent',
              },
            ]}
          >
            <View style={[s.flex, s.row]}>
              <Text style={[s.strong, { color: t.accent }]}>{label}</Text>
              <Text style={[s.small, { color: t.textSecondary }]}>{i ? '周度' : '月度'}</Text>
            </View>
            {acc ? (
              <>
                <Text style={{ width: 75, textAlign: 'right', fontSize: 13, color: signedColor(t, acc.cumulative) }}>
                  {pct(acc.cumulative, true)}
                </Text>
                <Text style={{ width: 75, textAlign: 'right', fontSize: 13, color: t.text }}>{pct(acc.drawdown)}</Text>
              </>
            ) : (
              <Text style={{ fontSize: 13, color: t.textSecondary }}>{status(view)} ›</Text>
            )}
          </Pressable>
        );
      })}
      <Caption>
        {view?.status === 'active'
          ? '起算日 ' + view.first + '，累计收益和最大回撤按 C4 自己的起点计算。'
          : view?.status === 'waiting' && view.first
            ? '预计 ' + view.first + ' 收盘生成首个信号，建账后显示收益和回撤。'
            : 'C4 单独起算，不计入原账户统计。'}
      </Caption>
    </View>
  );
}

const names = ['C4 月度', 'C4-W 周度'];
function Live({ data, selected }: { data: C4Live; selected: C4Id }) {
  const t = useTheme();
  const [page, setPage] = useState<'summary' | 'positions' | 'activity'>('summary');
  const [all, setAll] = useState(false);
  const a = data.accounts[selected];
  const lines = useMemo(() => c4Ids.map((id) => data.navs[id]), [data]);
  return (
    <>
      <Panel
        title={selected}
        right={
          <Legend
            text={a.stopped ? '安全停止' : status(data, selected)}
            tone={a.stopped || data.late.length ? 'amber' : 'blue'}
          />
        }
      >
        <View style={s.row}>
          <Stat label="总资产（元）" value={money(a.nav)} />
          <Stat label="累计收益" value={pct(a.cumulative, true)} align="center" color={signedColor(t, a.cumulative)} />
          <Stat label="最大回撤" value={pct(a.drawdown)} align="right" />
        </View>
        <View style={s.row}>
          <Stat label="可用现金" value={money(a.cash)} />
          <Stat label="当日损益" value={money(a.pnl, true)} align="center" color={signedColor(t, a.pnl)} />
          <Stat label="持仓 / 挂单" value={a.count + ' / ' + a.pending.length} align="right" />
        </View>
        <Caption>
          收盘 {data.through} · 当日成交 {a.fills.length} 笔 · 未成交 {a.missed.length} 笔
        </Caption>
        {!!data.late.length && <Legend tone="amber" text={'信号延迟 ' + data.late.length + ' 天 · 不补成交'} />}
      </Panel>
      <Options
        accessibilityLabel="C4 账户记录"
        selected={page}
        set={setPage}
        items={[
          ['summary', '走势'],
          ['positions', '持仓'],
          ['activity', '挂单与成交'],
        ]}
      />
      {page === 'summary' && <SeriesTrend board={data} capital={40} series={lines} labels={names} />}
      {page === 'positions' && <Holdings key={selected} account={a} />}
      {page === 'activity' && (
        <Ledger key={selected} board={data} selected={selected} all={all} changeAll={setAll} initial="all" />
      )}
    </>
  );
}

export function C4Screen({
  view,
  through,
  selected,
  choose,
  inline = false,
}: {
  view?: C4View;
  through: string;
  selected: C4Id;
  choose: (id: C4Id) => void;
  inline?: boolean;
}) {
  const t = useTheme();
  const monthly = selected === 'C4-40k';
  if (!view || view.status === 'failed' || view.status === 'syncing') {
    return (
      <Panel title="C4 独立模拟" right={<Legend text={status(view)} tone="amber" />}>
        <Caption>
          {view?.status === 'failed'
            ? 'C4 运行或账本核验未通过，暂不显示账户金额。'
            : '正在等待与 ' + through + ' 收盘一致的 C4 记录。请稍后刷新。'}
        </Caption>
      </Panel>
    );
  }
  const waiting = view.status === 'waiting';
  return (
    <>
      {!inline && (
        <Options
          accessibilityLabel="C4 账户"
          selected={selected}
          set={choose}
          items={[
            [c4Ids[0], names[0]],
            [c4Ids[1], names[1]],
          ]}
        />
      )}
      {!!view.overdue.length && (
        <Panel title="等待上游收盘数据" right={<Legend text={view.overdue.length + ' 日未封存'} tone="amber" />}>
          <Caption>
            现有行情截至 {through}，缺口从 {view.overdue[0]} 起。尚未生成的信号不能用于此前的开盘。
          </Caption>
        </Panel>
      )}
      {waiting ? (
        <Panel title={selected} right={<Legend text={status(view)} tone={view.overdue.length ? 'amber' : 'blue'} />}>
          <View style={s.row}>
            <Stat label="登记本金（元）" value="40,000.00" />
            <Stat label="调仓频率" value={monthly ? '每月' : '每周'} align="right" />
          </View>
          <View style={[s.rule, { borderTopColor: t.border }]}>
            <Line title="签署生效 · 北京时间" value={time(view.effective)} />
            <Line title="预计首个信号" value={view.first ? view.first + ' 收盘' : '待交易日历确认'} />
            <Line title="最早模拟成交" value={view.opening ? view.opening + ' 开盘' : '待确认'} />
          </View>
          <View style={{ gap: 6, backgroundColor: t.background, borderRadius: 12, padding: 12 }}>
            <Text style={[s.strong, { color: t.text }]}>尚未建仓</Text>
            <Caption>
              首个信号封存后显示挂单。下一交易日收盘记账后，可查看持仓、成交价、手数、现金和未成交原因。
            </Caption>
          </View>
        </Panel>
      ) : (
        <Live key={selected} data={view} selected={selected} />
      )}
      {inline && (
        <Panel title="策略对比" right={<Caption>累计收益 / 最大回撤</Caption>}>
          <C4Comparison view={view} select={choose} active={selected} />
        </Panel>
      )}
      <Panel
        title="模型评分与估值偏离"
        right={<Legend text={monthly ? '参与判定' : '仅作观察'} tone={monthly ? 'blue' : 'gray'} />}
      >
        <Caption>
          冻结的模型预测分和低估程度各占一半。目标持有 30 只，每券至多 2 手。两账户分别从 4 万元空仓开始。
        </Caption>
        <Line title="首次建仓后调仓" value={monthly ? '每月最后一个交易日' : '每周最后一个交易日'} />
        <Line title="风险退出检查" value="每个交易日收盘" />
        <Caption>
          {monthly ? '满 12 个月后按登记规则独立判定。' : '周度版只观察调仓频率的影响，不参与实盘资格判定。'}
        </Caption>
      </Panel>
      <Panel title="C4 运行记录">
        <Line title="最近检查 · 北京时间" value={time(view.checkedAt)} />
        <Line title="上游行情截至" value={through} />
        <Caption>每天 08:45、19:40、21:40、23:40 检查已封存的收盘数据。检查时刻不代表成交时间。</Caption>
      </Panel>
    </>
  );
}
