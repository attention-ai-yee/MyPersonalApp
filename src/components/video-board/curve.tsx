import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { beijing, display, elapsed, pct, type Work, type Episode } from '@/db/video-board';
import { useTheme } from '@/hooks/use-theme';
import { Action, Label, Options, Panel, s } from './ui';

type Mode = 'retention' | 'views';
type Point = [number, number, number | null];
const choices = [
  ['retention', '逐秒留存'],
  ['views', '播放走势'],
] as const;
const H = 148;

export function Curve({ work, episode }: { work: Work; episode?: Episode }) {
  const [mode, setMode] = useState<Mode>(work.retention ? 'retention' : 'views');
  const t = useTheme(),
    [width, measure] = useState(0);
  const [position, pick] = useState(work.retention ? 5 : -1);
  const retention = mode === 'retention' ? work.retention : null;
  const raw: Point[] = retention
    ? retention.series.map(([a, b], i) => [i, a, b])
    : work.history.map(([at, n]) => [elapsed(at, work.publishedAt), n, null]);
  if (!raw.length)
    return (
      <Panel>
        <Label title>播放走势</Label>
        <Label>暂无可用采集点</Label>
      </Panel>
    );
  const idx = position < 0 ? raw.length - 1 : Math.min(position, raw.length - 1);
  const [time, a, b] = raw[idx],
    duration = Math.max(0.02, raw.at(-1)![0]);
  const max = retention ? 100 : Math.max(1, ...raw.map((r) => r[1]));
  const x = (n: number) => (n / duration) * width,
    y = (n: number) => H * (1 - n / max);
  const phrase = episode?.scenes.filter((q) => q.at <= time).at(-1)?.line;
  // Use the actual elapsed x coordinate. Preserve gaps in the supplied comparison.
  function series(key: 1 | 2, color: string) {
    const lines = [];
    const stride = Math.max(1, Math.ceil(raw.length / 180));
    for (let end = stride; end < raw.length + stride; end += stride) {
      const i = end - stride,
        j = Math.min(raw.length - 1, end);
      if (i >= j) break;
      const start = raw[i],
        stop = raw[j],
        lo = start[key],
        hi = stop[key];
      if (lo === null || hi === null || (stride > 1 && raw.slice(i, j).some((q) => q[key] === null)))
        continue;
      const x1 = x(start[0]),
        x2 = x(stop[0]),
        y1 = y(lo),
        y2 = y(hi),
        dx = x2 - x1,
        dy = y2 - y1,
        len = Math.hypot(dx, dy);
      lines.push(
        <View
          key={key + '-' + i}
          style={{
            position: 'absolute',
            height: key === 1 ? 2.5 : 1.8,
            backgroundColor: color,
            width: len + 1.3,
            borderRadius: 2,
            left: (x1 + x2 - len - 1.3) / 2,
            top: (y1 + y2) / 2 - 1,
            transform: [{ rotate: Math.atan2(dy, dx) + 'rad' }],
          }}
        />
      );
    }
    return lines;
  }
  function change(mode: Mode) {
    setMode(mode);
    pick(mode === 'retention' ? 5 : -1);
  }
  function closest(px: number) {
    if (!width) return;
    const seek = (px / width) * duration;
    let best = 0;
    raw.forEach((point, i) => {
      if (Math.abs(point[0] - seek) < Math.abs(raw[best][0] - seek)) best = i;
    });
    pick(best);
  }
  const label = retention ? '第 ' + time + ' 秒' : '发布 ' + time.toFixed(1) + ' 小时';
  const value = retention ? pct(a) : display(a) + ' 次';
  const control = (n: number) => pick(Math.max(0, Math.min(raw.length - 1, idx + n)));
  return (
    <Panel>
      {work.retention ? (
        <Options choices={choices} value={mode} label="曲线" set={change} />
      ) : (
        <Label title>播放走势</Label>
      )}
      <View style={s.spread}>
        <View style={s.row}>
          <View style={[s.hair, { width: 17, height: 3, backgroundColor: t.accent }]} />
          <Label>{retention ? '本片留存' : '累计播放'}</Label>
        </View>
        {retention && (
          <View style={s.row}>
            <View style={[s.hair, { width: 17, height: 2, backgroundColor: t.textSecondary }]} />
            <Label>抖音同类作品</Label>
          </View>
        )}
      </View>
      <View style={styles.axes}>
        {[0, 0.5, 1].map((f) => (
          <Text
            key={f}
            numberOfLines={1}
            adjustsFontSizeToFit
            style={[styles.axis, { color: t.textSecondary, top: y(f * max) - 8 }]}
          >
            {retention ? pct(f * 100).replace('.00', '') : display(Math.round(f * max))}
          </Text>
        ))}
        <Pressable
          accessibilityRole="adjustable"
          accessibilityLabel={label + '，' + value}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent: e }) => control(e.actionName === 'increment' ? 1 : -1)}
          onLayout={(e) => measure(e.nativeEvent.layout.width)}
          onPress={(e) => closest(e.nativeEvent.locationX)}
          style={{ height: H }}
        >
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {[0, 0.25, 0.5, 0.75, 1].map((f) => (
              <View
                key={f}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  height: StyleSheet.hairlineWidth,
                  top: H * f,
                  backgroundColor: t.border,
                }}
              />
            ))}
            {width > 0 && (
              <>
                {retention && series(2, t.textSecondary)}
                {series(1, t.accent)}
                <View
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    width: 1,
                    left: x(time),
                    backgroundColor: t.textSecondary,
                    opacity: 0.5,
                  }}
                />
                <View
                  style={{
                    position: 'absolute',
                    width: 11,
                    height: 11,
                    borderRadius: 6,
                    left: x(time) - 5.5,
                    top: y(a) - 5.5,
                    backgroundColor: t.accent,
                    borderColor: t.backgroundElement,
                    borderWidth: 1.5,
                  }}
                />
              </>
            )}
          </View>
        </Pressable>
        <View style={[s.spread, { marginTop: 7 }]}>
          {[0, 0.5, 1].map((n) => (
            <Label key={n}>
              {retention ? Math.round(duration * n) + ' 秒' : (duration * n).toFixed(1) + 'h'}
            </Label>
          ))}
        </View>
      </View>
      <View style={[s.inset, { backgroundColor: t.background }]}>
        <View style={s.spread}>
          <Text style={[s.strong, { color: t.text }]}>{label}</Text>
          <Text style={[s.number, { color: t.accent }]}>{value}</Text>
        </View>
        {b !== null && (
          <Label>
            同类 {pct(b)} · {a > b ? '+' : ''}
            {(a - b).toFixed(2)} 个百分点
          </Label>
        )}
        {retention && <Text style={[s.strong, { color: t.text }]}>{phrase || '这期没有逐句时间标记'}</Text>}
        {!retention && <Label>{beijing(work.history[idx][0])} 采集</Label>}
      </View>
      <View style={s.spread}>
        <Action text={retention ? '上一秒' : '上一点'} onPress={() => control(-1)} disabled={!idx} />
        <Action text={retention ? '第 5 秒' : '最新'} onPress={() => pick(retention ? 5 : -1)} />
        <Action
          text={retention ? '下一秒' : '下一点'}
          onPress={() => control(1)}
          disabled={idx === raw.length - 1}
        />
      </View>
      <Label>
        {retention
          ? beijing(retention.at) + ' 导出 · 曲线与列表的统计更新时间可能不同'
          : '按实际采集时间展示，点曲线查看当时数据。'}
      </Label>
    </Panel>
  );
}
const styles = StyleSheet.create({
  axes: { marginVertical: 6, marginLeft: 47, marginRight: 6 },
  axis: { position: 'absolute', left: -50, width: 43, fontSize: 12, lineHeight: 16, textAlign: 'right' },
});
