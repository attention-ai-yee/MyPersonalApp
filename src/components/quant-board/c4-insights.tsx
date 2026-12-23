import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { c4Ids, c4Stats, c4Peers, type C4Id, type C4Live, type C4Insights, type C4Score } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import {
  Action,
  Caption,
  Legend,
  Line,
  match,
  money,
  Options,
  Panel,
  pct,
  s,
  Search,
  signedColor,
  Stat,
  date,
} from './ui';
import { SeriesTrend } from './trend';
import { C4Comparison } from './c4-comparison';

const labels = ['B1 中证转债', 'B2 合格池等权', 'C1 月度', 'C1-W 周度', 'C3 模型过滤'];
const title = (id: C4Id) => (id === c4Ids[0] ? 'C4' : 'C4-W');

export function Comparisons({ data, selected, choose }: { data: C4Live; selected: C4Id; choose: (id: C4Id) => void }) {
  const t = useTheme();
  const [mode, setMode] = useState<'index' | 'frequency'>('index');
  const info = data.insights;
  const index = mode === 'index' && !!info;
  const lines = useMemo(
    () =>
      index && info
        ? [data.navs[selected], info.peers['B1-40k'], info.peers['B2-40k']]
        : c4Ids.map((id) => data.navs[id]),
    [data, index, info, selected],
  );
  const account = data.accounts[selected];
  const group = info?.random[selected];
  return (
    <>
      {info && (
        <Options
          accessibilityLabel="走势对照"
          items={[
            ['index', '同期基准'],
            ['frequency', '月度与周度'],
          ]}
          selected={mode}
          set={setMode}
        />
      )}
      <SeriesTrend
        board={data}
        capital={40}
        series={lines}
        labels={index ? [title(selected), 'B1 中证转债', 'B2 等权'] : ['C4 月度', 'C4-W 周度']}
      />
      {info && group ? (
        <>
          <Panel title="同期超额收益" right={<Caption>累计 · 百分点</Caption>}>
            <View style={s.row}>
              {(['B1-40k', 'B2-40k', 'C3-40k'] as const).map((id, i) => {
                const excess = account.cumulative - c4Stats(info.peers[id]).cumulative;
                return (
                  <Stat
                    key={id}
                    label={'相对 ' + id.split('-')[0]}
                    value={money(excess * 100, true)}
                    color={signedColor(t, excess)}
                    align={i === 0 ? 'left' : i === 1 ? 'center' : 'right'}
                  />
                );
              })}
            </View>
            <Caption>自 {data.first} 同时起算，使用相同开盘窗口。C3 等对照的起点与原模拟账户不同。</Caption>
          </Panel>
          <Panel
            title="随机组合对照"
            right={<Legend text={(group.frequency === 'weekly' ? '周度' : '月度') + ' · 1,000 组'} />}
          >
            <View style={s.row}>
              <Stat
                label="收益百分位"
                value={group.tied === group.count ? '全部并列' : 'P' + group.percentile.toFixed(1)}
                color={t.accent}
              />
              <Stat label="随机中位收益" value={pct(group.median, true)} align="center" />
              <Stat label="P80 收益" value={pct(group.p80, true)} align="right" />
            </View>
            <Caption>
              按同本金、同频率的年化收益排名，统计收益不高于本账户的组合。
              {group.tied ? group.tied + ' 组与本账户并列。' : ''}中位数和 P80 显示区间累计收益。
            </Caption>
          </Panel>
        </>
      ) : (
        <Panel title="同期对照待核验">
          <Caption>当前只显示两个 C4 账户的封存走势。对照数据完整后再显示基准与百分位。</Caption>
        </Panel>
      )}
      <Panel title="策略对比" right={<Caption>每户 4 万元</Caption>}>
        {info && (
          <>
            <View style={s.row}>
              <Text style={[s.small, s.flex, { color: t.textSecondary }]}>同期组合</Text>
              {['累计收益', '最大回撤'].map((v) => (
                <Text key={v} style={[s.small, { width: 75, textAlign: 'right', color: t.textSecondary }]}>
                  {v}
                </Text>
              ))}
            </View>
            {c4Peers.map((id, i) => {
              const stats = c4Stats(info.peers[id]);
              return (
                <View key={id} style={s.row}>
                  <Text style={[s.flex, { fontSize: 13, color: t.text }]}>{labels[i]}</Text>
                  <Text
                    style={{ fontSize: 13, textAlign: 'right', width: 75, color: signedColor(t, stats.cumulative) }}
                  >
                    {pct(stats.cumulative, true)}
                  </Text>
                  <Text style={{ fontSize: 13, textAlign: 'right', width: 75, color: t.text }}>
                    {pct(stats.drawdown)}
                  </Text>
                </View>
              );
            })}
          </>
        )}
        <C4Comparison view={data} active={selected} select={choose} />
      </Panel>
    </>
  );
}

function tag(r: C4Score, id: C4Id) {
  if (r.exits.includes(id)) return '风险退出';
  if (r.status === 'short') return '不足 1 年';
  if (r.status === 'holdOnly') return '仅保留';
  if (r.ranks[id] == null) return '不参与';
  return r.held.includes(id) ? '已持有' : '可选';
}

export function ScoreList({ info, id }: { info: C4Insights; id: C4Id }) {
  const t = useTheme();
  const [mode, setMode] = useState<'used' | 'recent'>('used');
  const [query, search] = useState('');
  const [limit, more] = useState(15);
  const [filter, setFilter] = useState<'all' | 'rank' | 'held' | 'out'>('all');
  const used = info.signals[id];
  const m = mode === 'used' ? info.models.find((x) => x.day === used)! : info.models[0];
  const rows = m.rows.filter(
    (r) =>
      match(query, r.name, r.code, r.industry) &&
      (filter === 'all' ||
        (filter === 'held' ? r.held.includes(id) : filter === 'rank' ? r.ranks[id] !== null : r.ranks[id] === null)),
  );
  const ranked = m.rows.filter((r) => r.ranks[id] !== null).length;
  const recent = info.ic.slice(-6).reverse();
  return (
    <>
      <Panel title={'逐券评分 · ' + title(id)} right={<Caption>{m.day}</Caption>}>
        {used !== info.models[0].day && (
          <Options
            accessibilityLabel="C4 评分日期"
            items={[
              ['used', '调仓时'],
              ['recent', '最近截面'],
            ]}
            selected={mode}
            set={(v) => {
              setMode(v);
              more(15);
            }}
          />
        )}
        <View style={s.row}>
          <Stat label="已评分" value={m.rows.length + ' 只'} />
          <Stat label="参与排序" value={ranked + ' 只'} align="center" />
          <Stat label="不足 1 年" value={m.rows.filter((r) => r.status === 'short').length + ' 只'} align="right" />
        </View>
        <Caption>
          {m.day === used ? '本账户调仓采用此截面。' : '仅供观察，实际调仓采用 ' + used + ' 的截面。'}
          排名与持有标记按该日收盘展示。预测分百分位加低估百分位为综合分，满分 2 分。
        </Caption>
        <Options
          accessibilityLabel="评分筛选"
          items={[
            ['all', '全部'],
            ['rank', '参与排序'],
            ['held', '当时持有'],
            ['out', '未入榜'],
          ]}
          selected={filter}
          set={(k) => {
            setFilter(k);
            more(15);
          }}
        />
        <Search
          value={query}
          set={(v) => {
            search(v);
            more(15);
          }}
          placeholder="搜索转债、代码或行业"
        />
        {rows.slice(0, limit).map((r) => (
          <View key={r.code} style={[s.rule, { borderTopColor: t.border }]}>
            <View style={s.between}>
              <Text style={[s.flex, s.strong, { color: t.text }]}>
                {r.ranks[id] ?? '—'}　{r.name}
              </Text>
              <Text style={[s.strong, { color: t.accent }]}>{r.score.toFixed(4)}</Text>
              <Legend text={tag(r, id)} tone={r.ranks[id] === null ? 'amber' : 'blue'} />
            </View>
            <Caption>
              {r.code} · {r.industry} · 收盘 {r.close?.toFixed(3) ?? '—'} · {r.years?.toFixed(2) ?? '—'} 年
            </Caption>
            <View style={s.row}>
              <Stat label="模型原分" value={r.prediction.toFixed(5)} />
              <Stat label="模型百分位" value={pct(r.model)} align="center" />
              <Stat label="低估百分位" value={pct(r.cheap)} align="right" />
            </View>
          </View>
        ))}
        {!rows.length && <Caption>没有匹配的转债。</Caption>}
        {limit < rows.length && (
          <Action label={'查看更多（剩余 ' + (rows.length - limit) + ' 只）'} onPress={() => more(limit + 15)} />
        )}
        {limit > 15 && <Action label="收起" onPress={() => more(15)} />}
      </Panel>
      <Panel title="周度 Rank IC" right={<Caption>{info.ic.filter((v) => v.value !== null).length} 个有效周</Caption>}>
        <Caption>两账户共用同一套综合评分。按下一周可执行收益检验排序，只作观察。</Caption>
        {recent.map((r) => (
          <Line
            key={r.day}
            title={date(r.day) + ' · ' + r.pairs + ' 只'}
            value={r.value === null ? '待观察' : r.value.toFixed(4)}
          />
        ))}
        {!recent.length && <Caption>尚无可核对的周末截面。</Caption>}
      </Panel>
    </>
  );
}
