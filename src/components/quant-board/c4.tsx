import { useState } from 'react';
import { Text, View } from 'react-native';
import { c4Ids, type C4Id, type C4Live, type C4View, type BoardSnapshot } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { Holdings, Ledger, RecordRow, type LedgerFilter } from './ledger';
import { AccountHero, Allocation, Risks } from './overview';
import { WatchBanner, WatchPanel } from './warnings';
import { Comparisons, ScoreList } from './c4-insights';
import { status } from './c4-comparison';
import { Action, Caption, Legend, Line, money, Options, Panel, pct, s, time } from './ui';

type Section = 'overview' | 'holdings' | 'ledger' | 'model' | 'risk';
type Go = (section: Section, pending?: boolean) => void;
const label = (id: C4Id) => (id === c4Ids[0] ? 'C4 · 月度' : 'C4-W · 周度');

function Method({ id }: { id: C4Id }) {
  const monthly = id === c4Ids[0];
  return (
    <Panel
      title="模型评分与估值偏离"
      right={<Legend text={monthly ? '参与判定' : '仅作观察'} tone={monthly ? 'blue' : 'gray'} />}
    >
      <Caption>冻结的 LightGBM 预测分和低估程度各占一半。综合分越高排名越靠前，同分按代码。评分不是预期收益。</Caption>
      <Line title="调仓频率" value={monthly ? '每月最后一个交易日' : '每周最后一个交易日'} />
      <Line title="目标持券 / 保留名次" value="30 只 / 前 60 名" />
      <Line title="调仓时剩余期限" value="至少 1 年" />
      <Line title="行业 / 发行人 / 单券上限" value="6 只 / 1 只 / 2 手" />
      <Caption>
        {monthly ? '满 12 个月后按登记规则独立判定。' : '周度版只观察调仓频率的影响，不参与实盘资格判定。'}
      </Caption>
    </Panel>
  );
}

function Pending({ view, id, section }: { view: Extract<C4View, { status: 'waiting' }>; id: C4Id; section: Section }) {
  const t = useTheme();
  const descriptions = {
    overview: '首个信号封存后开始计净值。等待期间不把登记本金当作当前资产，也不填入零收益。',
    holdings: '开盘模拟成交并封存后，显示逐券成本、手数、收益和现金余额。',
    ledger: '首个信号封存后显示挂单，下一交易日收盘后列出实际成交、交易成本和未成交原因。',
    risk: '有持仓后展示行业与现金分布、单券权重、价格预警和风险卖单。',
    model: '首个调仓日封存后可查模型原分、低估百分位和综合排名。周度 Rank IC 等到对应收益可用后显示。',
  };
  const titles = {
    overview: '等待首次信号',
    holdings: '尚未建仓',
    ledger: '暂无挂单或成交',
    model: '尚无封存评分',
    risk: '尚无持仓敞口',
  };
  return (
    <>
      <View style={{ backgroundColor: '#244FBB', padding: 18, gap: 14, borderRadius: 20 }}>
        <View style={s.between}>
          <Text style={{ color: '#fff', fontSize: 15, fontWeight: '600' }}>{label(id)}　登记本金（元）</Text>
          <Text
            style={{
              fontSize: 12,
              color: '#fff',
              backgroundColor: '#ffffff24',
              borderRadius: 6,
              overflow: 'hidden',
              padding: 5,
            }}
          >
            未建仓
          </Text>
        </View>
        <Text style={{ fontSize: 34, color: '#fff', fontWeight: '700' }}>40,000.00</Text>
        <View style={s.row}>
          {['今日盈亏', '累计收益', '最大回撤'].map((k, i) => (
            <View
              key={k}
              style={{ flex: 1, alignItems: i === 0 ? 'flex-start' : i === 1 ? 'center' : 'flex-end', gap: 4 }}
            >
              <Text style={{ color: '#DFE9FF', fontSize: 13 }}>{k}</Text>
              <Text style={{ color: '#fff' }}>—</Text>
            </View>
          ))}
        </View>
      </View>
      <Panel title={titles[section]} right={<Legend text={id} />}>
        <Line title="预计首个信号" value={view.first ? view.first + ' 收盘' : '待确认'} />
        <Line title="最早模拟成交" value={view.opening ? view.opening + ' 开盘' : '待确认'} />
        <View style={[s.rule, { borderTopColor: t.border }]}>
          <Caption>{descriptions[section]}</Caption>
        </View>
      </Panel>
      {section === 'overview' && (
        <Panel title="同期对照" right={<Caption>等待首份日账</Caption>}>
          <Line title="账户走势" value="B1 中证转债 · B2 等权" />
          <Line title="随机组合" value={(id === c4Ids[0] ? '月度' : '周度') + ' · 1,000 组'} />
          <Caption>两条基准与本账户同时起算。有首份日账后可查看净资产、收益率、回撤及同频收益百分位。</Caption>
        </Panel>
      )}
      {section === 'risk' && (
        <Panel title="风险检查">
          <Caption>每个交易日收盘核对 E1–E6。收盘低于 90 元或单券含息亏损达到 10% 仅作提醒，不产生额外卖单。</Caption>
        </Panel>
      )}
      {(section === 'overview' || section === 'model') && <Method id={id} />}
    </>
  );
}

function Live({
  data,
  selected,
  section,
  go,
  choose,
  board,
  initial,
}: {
  data: C4Live;
  selected: C4Id;
  section: Section;
  go: Go;
  choose: (id: C4Id) => void;
  board: BoardSnapshot;
  initial: LedgerFilter;
}) {
  const [all, setAll] = useState(false);
  const a = data.accounts[selected];
  if (section === 'holdings')
    return (
      <>
        <Holdings account={a} />
        <Allocation account={a} />
      </>
    );
  if (section === 'ledger')
    return <Ledger board={data} selected={selected} all={all} changeAll={setAll} initial={initial} />;
  if (section === 'risk')
    return (
      <>
        <WatchPanel board={data} selected={selected} />
        <Risks board={board} account={a} />
      </>
    );
  if (section === 'model')
    return (
      <>
        {data.insights ? (
          <ScoreList id={selected} info={data.insights} />
        ) : (
          <Panel title="逐券评分">
            <Caption>评分截面尚未核验，暂不展示。</Caption>
          </Panel>
        )}
        <Method id={selected} />
      </>
    );
  const buys = a.pending.filter((r) => r.side === 'buy').length;
  const modelDay = data.insights?.signals[selected];
  return (
    <>
      <WatchBanner board={data} onPress={() => go('risk')} />
      <AccountHero label={label(selected)} account={a} holdings={() => go('holdings')} />
      <View style={s.between}>
        <Caption>
          {data.through} · {a.fills.length} 笔成交 · {a.missed.length} 笔未成交
        </Caption>
        <Action label="交易明细 ›" onPress={() => go('ledger')} />
      </View>
      <Comparisons data={data} selected={selected} choose={choose} />
      <Panel title="下一交易日" right={<Action label="查看挂单 ›" onPress={() => go('ledger', true)} />}>
        <Caption>
          {data.next} 开盘 · {selected} 待买 {buys} 笔，待卖 {a.pending.length - buys} 笔
        </Caption>
        {a.pending.slice(0, 3).map((r) => (
          <RecordRow key={r.code} item={{ ...r, account: selected, type: 'pending', day: data.next }} />
        ))}
        {!a.pending.length && <Caption>本账户暂无挂单。</Caption>}
      </Panel>
      <Allocation account={a} />
      <Panel title="调仓与评分" right={<Action label="逐券评分 ›" onPress={() => go('model')} />}>
        <Line title="调仓采用截面" value={modelDay ?? '待核验'} />
        <Line title="最近观察截面" value={data.insights?.models[0].day ?? '待核验'} />
        <Line title="持仓市值" value={money(a.nav - a.cash) + ' 元'} />
        <Line title="现金占比" value={pct(a.cash / a.nav)} />
      </Panel>
    </>
  );
}

export function C4Screen({
  view,
  board,
  selected,
  choose,
  section,
  standalone,
  go,
  initial,
}: {
  view?: C4View;
  board: BoardSnapshot;
  selected: C4Id;
  choose: (id: C4Id) => void;
  section: Section;
  standalone: boolean;
  go: Go;
  initial: LedgerFilter;
}) {
  if (!view || view.status === 'failed' || view.status === 'syncing') {
    return (
      <Panel title="C4 独立模拟" right={<Legend text={status(view)} tone="amber" />}>
        <Caption>
          {view?.status === 'failed'
            ? 'C4 运行或账本核验未通过，暂不显示账户金额。'
            : '正在等待与 ' + board.through + ' 收盘一致的 C4 记录。请稍后刷新。'}
        </Caption>
      </Panel>
    );
  }
  return (
    <>
      {standalone && (
        <Options
          accessibilityLabel="C4 账户"
          selected={selected}
          set={choose}
          items={[
            [c4Ids[0], 'C4 月度'],
            [c4Ids[1], 'C4-W 周度'],
          ]}
        />
      )}
      <View style={s.between}>
        <Legend text={status(view, selected)} tone={view.overdue.length ? 'amber' : 'blue'} />
        <Caption>
          {selected} · {selected === c4Ids[0] ? '参与判定' : '仅作观察'}
        </Caption>
      </View>
      {!!view.overdue.length && (
        <Panel title="等待上游收盘数据" right={<Legend text={view.overdue.length + ' 日未封存'} tone="amber" />}>
          <Caption>
            现有行情截至 {board.through}，缺口从 {view.overdue[0]} 起。尚未生成的信号不能用于此前的开盘。
          </Caption>
        </Panel>
      )}
      {view.status === 'active' && view.late.length > 0 && (
        <Legend tone="amber" text={'信号延迟 ' + view.late.length + ' 天 · 不补成交'} />
      )}
      {view.status === 'waiting' ? (
        <Pending view={view} id={selected} section={section} />
      ) : (
        <Live
          key={selected + section + initial}
          data={view}
          selected={selected}
          section={section}
          go={go}
          choose={choose}
          board={board}
          initial={initial}
        />
      )}
      {section === 'overview' && (
        <Panel title="C4 运行记录">
          <Line title="签署生效 · 北京时间" value={time(view.effective)} />
          <Line title="最近检查 · 北京时间" value={time(view.checkedAt)} />
          <Line title="上游行情截至" value={view.through} />
          <Caption>每天 08:45、19:40、21:40、23:40 检查已封存的收盘数据。检查时刻不代表成交时间。</Caption>
        </Panel>
      )}
    </>
  );
}
