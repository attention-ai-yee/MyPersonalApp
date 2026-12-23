import { Pressable, Text, View } from 'react-native';
import { c4Ids, type C4Id, type C4View } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { Caption, pct, s, signedColor } from './ui';

export function status(view?: C4View, id?: C4Id) {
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
