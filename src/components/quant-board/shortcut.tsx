import { type Href, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { NavIcon } from '@/components/nav-icon';
import { pageStyles } from '@/components/page-header';
import { boardOrders, bondWarnings } from '@/db/quant-board';
import { minuteView } from '@/db/quant-intraday';
import { useTheme } from '@/hooks/use-theme';
import { useBoard } from './use-board';

export function BoardShortcut() {
  const t = useTheme();
  const router = useRouter();
  const { bundle, error, pairing } = useBoard();
  const board = bundle?.board;
  const frame = board && minuteView(bundle?.health?.intraday, board);
  const count = board ? boardOrders(board).length : 0;
  const warnings = board && !error ? bondWarnings(board).groups.length : 0;
  const summary = error
    ? pairing
      ? '配对个人 Agent 后查看'
      : '连接异常，点按重试'
    : frame
      ? `${frame.phase} · ${frame.taken.slice(0, 5)} 更新`
      : board
        ? `${board.through.slice(5).replace('-', '/')} 收盘  ·  ${count ? count + ' 笔待执行' : '暂无挂单'}`
        : '前向模拟 · 持仓与交易';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`转债看板，${summary}${warnings ? '，' + warnings + ' 只预警' : ''}`}
      onPress={() => router.navigate('/quant-cb?from=%2Fworkbench' as Href)}
      style={({ pressed }) => [
        pageStyles.card,
        styles.row,
        { backgroundColor: pressed ? t.backgroundSelected : t.backgroundElement, borderColor: t.border },
      ]}
    >
      <View style={[styles.tile, { backgroundColor: t.accentSoft }]}>
        <NavIcon name="chart.line.uptrend.xyaxis" size={22} color={t.accent} fallback="↗" />
      </View>
      <View style={styles.center}>
        <Text style={[pageStyles.sectionTitle, { color: t.text }]}>转债看板</Text>
        <Text style={[pageStyles.caption, { color: t.textSecondary }]}>{summary}</Text>
      </View>
      <Text
        style={[
          styles.tag,
          { backgroundColor: warnings ? t.warningSoft : t.accentSoft, color: warnings ? t.warning : t.accent },
        ]}
      >
        {warnings ? warnings + ' 只预警' : '模拟'}
      </Text>
      <NavIcon name="chevron.right" fallback="›" size={15} color={t.textSecondary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 15 },
  center: { flex: 1, gap: 2 },
  tile: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  tag: {
    overflow: 'hidden',
    fontSize: 12,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    fontWeight: '600',
  },
});
