import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { accountId, type BoardSnapshot, type Capital, type Strategy } from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';
import { Action, Caption, date, money, Options, Panel, pct, s, Stat } from './ui';

type Metric = 'rate' | 'assets' | 'dd';
const modes = [
  ['rate', '收益率'],
  ['assets', '净资产'],
  ['dd', '回撤'],
] as const;
const height = 136;

function geometry(series: number[][], capital: Capital, metric: Metric, width: number) {
  const start = capital * 1000;
  const lines = series.map((values) => {
    let peak = start;
    return values.map((nav) => {
      peak = Math.max(peak, nav);
      return metric === 'assets' ? nav : metric === 'dd' ? 1 - nav / peak : nav / start - 1;
    });
  });
  const base = metric === 'assets' ? start : 0;
  const low = Math.min(base, ...lines.flat());
  const high = Math.max(base, ...lines.flat());
  const padding = (high - low || (metric === 'assets' ? 100 : 0.01)) * 0.11;
  const x = (i: number) => (lines[0].length === 1 ? width / 2 : (i * width) / (lines[0].length - 1));
  const y = (v: number) => ((high + padding - v) / (high - low + 2 * padding)) * height;
  const segments = lines.map((values) =>
    values.slice(1).map((v, i) => {
      const dx = x(i + 1) - x(i);
      const dy = y(v) - y(values[i]);
      const length = Math.sqrt(dx * dx + dy * dy);
      return {
        top: (y(v) + y(values[i])) / 2 - 1,
        left: x(i) + (dx - length) / 2 - 0.4,
        width: length + 0.8,
        transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
      };
    }),
  );
  return { high, low, x, y, segments, lines };
}

export function Trend({ board, kind, capital }: { board: BoardSnapshot; kind: Strategy; capital: Capital }) {
  const series = useMemo(
    () => ([kind, 'B1', 'B2'] as const).map((k) => board.series[accountId(k, capital)].map((r) => r[0])),
    [board, kind, capital],
  );
  return <SeriesTrend board={board} series={series} capital={capital} labels={[kind, 'B1 中证转债', 'B2 等权']} />;
}

export function SeriesTrend({
  board,
  series,
  capital,
  labels,
}: {
  board: { days: string[] };
  series: number[][];
  capital: Capital;
  labels: string[];
}) {
  const t = useTheme();
  const [mode, setMode] = useState<Metric>('rate');
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<number | null>(null);
  const end = board.days.length - 1;
  const pos = Math.min(cursor ?? end, end);
  const g = useMemo(() => geometry(series, capital, mode, width), [series, capital, mode, width]);
  const colors = [t.accent, '#8999B3', '#E5A132'];
  const format = (v: number) => (mode === 'assets' ? money(v) : pct(v, mode === 'rate'));
  const points = g.high === g.low ? [g.low] : [g.high, (g.high + g.low) / 2, g.low];
  const move = (n: number) => setCursor(n >= end ? null : Math.max(n, 0));
  return (
    <Panel title="账户走势" right={<Caption>{board.days.length} 个交易日</Caption>}>
      <Options items={modes} selected={mode} set={setMode} accessibilityLabel="走势图指标" />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ width: mode === 'assets' ? 58 : 47 }}>
          {points.map((v, i) => (
            <Text
              key={i}
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.tick, { color: t.textSecondary, top: g.y(v) - 8 }]}
            >
              {mode === 'assets' ? Math.round(v) : pct(v)}
            </Text>
          ))}
        </View>
        <View style={[s.flex, { marginRight: 6 }]} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
          <Pressable
            accessibilityRole="adjustable"
            accessibilityLabel="逐日查看账户曲线"
            accessibilityValue={{
              min: 1,
              max: end + 1,
              now: pos + 1,
              text: board.days[pos] + ' ' + format(g.lines[0][pos]),
            }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => move(pos + (e.nativeEvent.actionName === 'increment' ? 1 : -1))}
            onPress={(e) => {
              if (width) move(Math.round((e.nativeEvent.locationX / width) * end));
            }}
            style={{ height }}
          >
            {width > 0 && (
              <View pointerEvents="none" style={StyleSheet.absoluteFill}>
                {points.map((v, i) => (
                  <View key={i} style={[styles.grid, { backgroundColor: t.border, top: g.y(v) }]} />
                ))}
                {[1, 2, 0]
                  .filter((k) => k < series.length)
                  .map((k) => (
                    <View key={k} style={StyleSheet.absoluteFill}>
                      {g.segments[k].map((line, i) => (
                        <View
                          key={i}
                          style={[styles.segment, line, { backgroundColor: colors[k], height: k ? 1.6 : 2.5 }]}
                        />
                      ))}
                    </View>
                  ))}
                <View style={[styles.cursor, { backgroundColor: t.textSecondary, left: g.x(pos) }]} />
                {g.lines.map((line, k) => (
                  <View
                    key={k}
                    style={[
                      styles.point,
                      {
                        backgroundColor: colors[k],
                        left: g.x(pos) - 4,
                        top: g.y(line[pos]) - 4,
                        borderColor: t.backgroundElement,
                      },
                    ]}
                  />
                ))}
              </View>
            )}
          </Pressable>
          <View style={s.between}>
            {[...new Set([0, Math.floor(end / 2), end])].map((i) => (
              <Text key={i} style={[s.small, { color: t.textSecondary }]}>
                {date(board.days[i])}
              </Text>
            ))}
          </View>
        </View>
      </View>
      <View style={s.between}>
        <Action label="‹ 前日" onPress={() => move(pos - 1)} />
        <Text style={[s.strong, { color: t.text }]}>{board.days[pos]}</Text>
        <Action label={pos === end ? '最新' : '后日 ›'} onPress={() => move(pos + 1)} />
      </View>
      <View style={s.row}>
        {labels.map((name, k) => (
          <Stat
            key={k}
            label={name}
            value={format(g.lines[k][pos])}
            color={colors[k]}
            align={k === 0 ? 'left' : k === labels.length - 1 ? 'right' : 'center'}
          />
        ))}
      </View>
    </Panel>
  );
}
const styles = StyleSheet.create({
  tick: { position: 'absolute', right: 0, fontSize: 11, lineHeight: 16 },
  grid: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth },
  segment: { position: 'absolute', borderRadius: 2 },
  cursor: { position: 'absolute', width: StyleSheet.hairlineWidth, top: 4, bottom: 3, opacity: 0.6 },
  point: { position: 'absolute', width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
});
