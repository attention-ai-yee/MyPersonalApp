import { useState } from 'react';
import { Text, View } from 'react-native';

import { accountId, type BoardSnapshot, type Capital, type Health } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import {
  Action,
  Caption,
  date,
  Legend,
  Line,
  match,
  money,
  Options,
  Panel,
  pct,
  points,
  s,
  Search,
  signedColor,
  Stat,
  time,
} from './ui';

export function Model({ board, capital }: { board: BoardSnapshot; capital: Capital }) {
  const [mode, setMode] = useState<'recent' | 'effective'>('recent');
  const [group, setGroup] = useState<'all' | 'excluded' | 'kept'>('all');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(15);
  const t = useTheme();
  const m = mode === 'effective' ? board.models.find((x) => x.day === board.signal)! : board.models[0];
  const effective = m.day === board.signal;
  const delta = board.comparisons.filter((d) => d.candidate === accountId('C3', capital)).at(-1);
  const checks = board.ic.filter((v) => v.signal === 'model_score').reverse();
  const scores = m.scores
    .map((r, i) => ({ ...r, rank: i + 1 }))
    .filter(
      (r) => match(query, r.name, r.code, r.industry) && (group === 'all' || r.rejected === (group === 'excluded')),
    );
  return (
    <>
      <Panel title="LightGBM · C3 模型过滤" right={<Legend text={capital / 10 + ' 万元'} />}>
        <Caption>调仓日先剔除评分最低的 30%（向下取整），再按 C1 排序。周末评分用于观察，不会触发 C3 周调仓。</Caption>
        {delta && (
          <>
            <Caption>
              {delta.month} · {delta.complete ? '已结月' : '月中观察'} · C3 相对同本金 C1
            </Caption>
            <View style={s.row}>
              <Stat
                label="收益率差"
                value={money(100 * delta.difference, true) + ' 点'}
                color={signedColor(t, delta.difference)}
              />
              <Stat
                label="损益差（元）"
                value={money(delta.net_yuan_difference, true)}
                color={signedColor(t, delta.net_yuan_difference)}
                align="center"
              />
              <Stat label="持仓重叠" value={pct(delta.overlap)} align="right" />
            </View>
            <Caption>
              避开亏损 {points(delta.avoided_loss)} 个百分点，错过收益 {points(delta.missed_profit)}{' '}
              个百分点。持仓差异不能单独证明模型有效。
            </Caption>
          </>
        )}
      </Panel>
      <Panel title="周度 Rank IC" right={<Caption>{checks.filter((c) => c.value != null).length} 个有效周</Caption>}>
        <Caption>按下一周可执行的开盘收益核对排序。未到退出日或缺少完整样本时显示待观察。</Caption>
        {checks.slice(0, 6).map((r) => {
          const price = board.ic.find((p) => p.day === r.day && p.signal === 'price_score');
          return (
            <View style={s.between} key={r.day}>
              <Caption>
                {date(r.day)} · {r.pairs} 只
              </Caption>
              {r.value == null ? (
                <Legend text="待观察" tone="gray" />
              ) : (
                <Text style={{ color: t.text }}>
                  模型 {r.value.toFixed(4)}　价格 {price?.value?.toFixed(4) ?? '—'}
                </Text>
              )}
            </View>
          );
        })}
      </Panel>
      <Panel title="逐券模型分" right={<Caption>{m.day}</Caption>}>
        {board.models.length > 1 && (
          <Options
            accessibilityLabel="模型截面"
            items={[
              ['recent', '最近截面'],
              ['effective', '调仓时'],
            ]}
            selected={mode}
            set={(k) => {
              setMode(k);
              setLimit(15);
            }}
          />
        )}
        <View style={s.row}>
          <Stat label="合格" value={m.eligible + ' 只'} />
          <Stat label={effective ? '调仓剔除' : '末尾观察组'} value={m.rejected + ' 只'} align="center" />
          <Stat label={effective ? '保留' : '前段观察组'} value={m.eligible - m.rejected + ' 只'} align="right" />
        </View>
        <Caption>
          {effective ? '该截面对应当前调仓信号。' : `实际调仓使用 ${board.signal} 截面。`}{' '}
          分数表示相对排序，不代表预期收益。
        </Caption>
        <Options
          accessibilityLabel="评分组别"
          items={[
            ['all', '全部'],
            ['excluded', effective ? '剔除' : '末尾组'],
            ['kept', effective ? '保留' : '前段组'],
          ]}
          selected={group}
          set={(k) => {
            setGroup(k);
            setLimit(15);
          }}
        />
        <Search
          placeholder="搜索名称、代码或行业"
          value={query}
          set={(v) => {
            setQuery(v);
            setLimit(15);
          }}
        />
        {scores.slice(0, limit).map((r) => (
          <View key={r.code} style={[s.rule, { borderTopColor: t.border }]}>
            <View style={s.between}>
              <Text style={[s.strong, s.flex, { color: t.text }]}>
                {r.rank}　{r.name}
              </Text>
              <Text style={[s.strong, { color: t.text }]}>{r.score.toFixed(6)}</Text>
              <Legend
                tone={r.rejected ? 'amber' : 'blue'}
                text={r.rejected ? (effective ? '剔除' : '末尾组') : effective ? '保留' : '前段组'}
              />
            </View>
            <Caption>
              {r.code} · {r.industry} · 收盘 {r.close?.toFixed(3) ?? '—'}
            </Caption>
          </View>
        ))}
        {!scores.length && <Caption>暂无匹配的评分。</Caption>}
        {scores.length > limit && (
          <Action label={`查看更多（剩余 ${scores.length - limit} 只）`} onPress={() => setLimit(limit + 25)} />
        )}
        {limit > 15 && <Action label="收起" onPress={() => setLimit(15)} />}
      </Panel>
    </>
  );
}

export function healthState(h: Health | null) {
  if (!h) return '状态待同步';
  if (Date.now() - Date.parse(h.at) > 1200000) return '状态更新延迟';
  if (
    h.incidents.length ||
    h.sendErrors ||
    h.queued ||
    h.publicFailures ||
    h.auditErrors ||
    h.jobs.some((j) => j.status === 'failed')
  )
    return '运行需核对';
  if (h.pending) return '等待估值';
  if (!h.probe || Date.now() - Date.parse(h.probe) > 30 * 3600000) return '权限待核对';
  if (!Object.values(h.apis).every(Boolean)) return '接口异常';
  return '运行正常';
}

const jobs: Record<string, string> = {
  daily: '每日收盘',
  weekly: '周检查',
  monthly: '月报',
  registration: '签署核验',
};
const statuses: Record<string, string> = {
  ok: '正常',
  running: '运行中',
  skipped: '跳过',
  failed: '失败',
  waiting: '等待中',
};

export function SystemStatus({ board, health: h }: { board: BoardSnapshot; health: Health | null }) {
  const t = useTheme();
  const q = board.quality;
  const state = healthState(h);
  const reserve = h?.reserve;
  return (
    <>
      <Panel title="账本核验" right={<Legend text={state} tone={state === '运行正常' ? 'green' : 'amber'} />}>
        <View style={s.row}>
          <Stat label="账户日通过" value={q.checks + ' / ' + q.accounts} />
          <Stat label="成交（含 B2）" value={q.fills + ' 笔'} align="center" />
          <Stat label="随机对照" value={q.random + ' 组'} align="right" />
        </View>
        {!!q.executionExceptions?.length && (
          <View style={{ gap: 8 }}>
            <Legend text={'原账户执行未通过 · ' + q.executionExceptions.length + ' 个账户日'} tone="amber" />
            {[...new Set(q.executionExceptions.map((r) => r.day))].map((day) => {
              const list = q.executionExceptions!.filter((r) => r.day === day);
              const late = list.filter((r) => r.late).length;
              const missed = list.filter((r) => r.missedExits.length).length;
              return (
                <Line
                  key={day}
                  title={date(day)}
                  value={[late ? '延迟 ' + late + ' 户' : '', missed ? '风险单续挂 ' + missed + ' 户' : '']
                    .filter(Boolean)
                    .join(' · ')}
                />
              );
            })}
            <Caption>现金与持仓已对账。错过的开盘不补成交，执行失败保留在原考核记录中。C4 单独计时。</Caption>
          </View>
        )}
        <Line title="最近收盘" value={board.through} />
        <Line title="账本版本" value={board.revision} />
        <Line title="输入摘要" value={board.source.slice(0, 12)} />
        {!h && <Caption>暂时没有与账本日期和版本相符的系统状态，请刷新。</Caption>}
      </Panel>
      {h && (
        <>
          <Panel title="任务与通知" right={<Caption>{time(h.at)}</Caption>}>
            {h.jobs.map((job) => (
              <View key={job.kind} style={s.between}>
                <Text style={[s.strong, s.flex, { color: t.text }]}>{jobs[job.kind] ?? job.kind}</Text>
                <Caption>{time(job.at)}</Caption>
                <Legend text={statuses[job.status] ?? '待核对'} tone={job.status === 'ok' ? 'green' : 'amber'} />
              </View>
            ))}
            <Caption>每日 18:00 检查，工作日 20:00 检查周末信号，每月首个周末 10:00 汇总。时间均为北京时间。</Caption>
            <Line title="最近飞书投递" value={time(h.lastSent)} />
            <Line title="待重试 / 未恢复事件" value={`${h.sendErrors + h.queued} 条 / ${h.incidents.length} 个`} />
            <Line title="等待估值" value={h.pending + ' 天'} />
          </Panel>
          <Panel title="数据源">
            <Line
              title="Tushare 可读接口"
              value={`${Object.values(h.apis).filter(Boolean).length} / ${Object.keys(h.apis).length}`}
            />
            <Line title="权限探测" value={time(h.probe)} />
            <Line title="预计到期（待确认）" value={h.estimated || '未知'} />
            <Line title="已验证备用凭据接口" value={h.alternate + ' 项'} />
            <Line
              title="行情双源核对"
              value={h.matched.length && h.matched.every((r) => r.passed) ? h.matched[0].count + ' 只一致' : '待核实'}
            />
            {reserve?.date && (
              <>
                <Line title={reserve.retrospective ? '备用源历史复核' : '备用行情'} value={reserve.date} />
                <Caption>
                  转债 {reserve.bonds ?? '—'} 只 · 正股 {reserve.equities ?? '—'} 只 · 指数 {reserve.indices ?? '—'} 个
                </Caption>
                <Caption>
                  已核对 {reserve.verified ?? '—'} 条，差异 {reserve.divergences ?? '—'} 条。
                  {q.stockReserve ? '当日已使用备用正股日线。' : '当日未使用备用正股日线。'}
                </Caption>
              </>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
