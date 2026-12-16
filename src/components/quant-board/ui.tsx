import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { NavIcon } from '@/components/nav-icon';
import { pageStyles } from '@/components/page-header';
import { useTheme } from '@/hooks/use-theme';

export type Palette = ReturnType<typeof useTheme>;
export const money = (v: number, signed = false) =>
  (v < 0 ? '−' : signed && v > 0 ? '+' : '') +
  Math.abs(v)
    .toFixed(2)
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const pct = (v?: number | null, signed = false) => (v == null ? '—' : money(v * 100, signed) + '%');
export const date = (d?: string | null) => (d ? d.slice(5, 10).replace('-', '/') : '待定');
export const time = (d?: string | null) => {
  const ms = d ? Date.parse(d) : NaN;
  if (!Number.isFinite(ms)) return '暂无';
  const beijing = new Date(ms + 8 * 3600000).toISOString();
  return date(beijing) + ' ' + beijing.slice(11, 16);
};
export const points = (v: number) => (v > 0 ? '+' : '') + (100 * v).toFixed(4);
export const signedColor = (t: Palette, n: number) => (n > 0 ? t.danger : n < 0 ? t.success : t.text);
export const match = (q: string, ...values: (string | null | undefined)[]) =>
  !q.trim() || values.some((v) => v?.toLowerCase().includes(q.trim().toLowerCase()));

export function Caption({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <Text style={[pageStyles.caption, { color: t.textSecondary }]}>{children}</Text>;
}

export function Legend({
  text,
  tone = 'blue',
}: {
  text: string;
  tone?: 'blue' | 'red' | 'green' | 'gray' | 'amber';
}) {
  const t = useTheme();
  const colors = {
    blue: [t.accent, t.accentSoft],
    red: [t.danger, t.dangerSoft],
    green: [t.success, t.successSoft],
    amber: [t.warning, t.warningSoft],
    gray: [t.textSecondary, t.background],
  };
  return <Text style={[s.badge, { color: colors[tone][0], backgroundColor: colors[tone][1] }]}>{text}</Text>;
}

export function Panel({ title, right, children }: { title?: string; right?: ReactNode; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[pageStyles.card, s.panel, { backgroundColor: t.backgroundElement, borderColor: t.border }]}>
      {!!title && (
        <View style={s.between}>
          <Text style={[pageStyles.sectionTitle, { color: t.text, flexShrink: 1 }]}>{title}</Text>
          {right}
        </View>
      )}
      {children}
    </View>
  );
}

export function Action({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      hitSlop={7}
      style={({ pressed }) => [s.action, { opacity: pressed ? 0.55 : 1 }]}
    >
      <Text style={{ color: t.accent, fontWeight: '600', fontSize: 14 }}>{label}</Text>
    </Pressable>
  );
}

export function Options<T extends string>({
  items,
  selected,
  set,
  accessibilityLabel,
}: {
  items: readonly (readonly [T, string])[];
  selected: T;
  set: (key: T) => void;
  accessibilityLabel: string;
}) {
  const t = useTheme();
  return (
    <View accessibilityLabel={accessibilityLabel} style={[s.segment, { backgroundColor: t.backgroundSelected }]}>
      {items.map(([key, label]) => {
        const active = selected === key;
        return (
          <Pressable
            key={key}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              s.option,
              { backgroundColor: active ? t.backgroundElement : 'transparent', opacity: pressed ? 0.6 : 1 },
            ]}
            onPress={() => set(key)}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={{ fontWeight: active ? '700' : '500', color: active ? t.accent : t.textSecondary, fontSize: 14 }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Search({
  value,
  set,
  placeholder,
}: {
  value: string;
  set: (value: string) => void;
  placeholder: string;
}) {
  const t = useTheme();
  return (
    <View style={[s.search, { backgroundColor: t.background }]}>
      <NavIcon name="magnifyingglass" size={16} fallback="⌕" color={t.textSecondary} />
      <TextInput
        accessibilityLabel={placeholder}
        placeholder={placeholder}
        placeholderTextColor={t.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        value={value}
        onChangeText={set}
        style={[s.flex, { color: t.text, fontSize: 16, minHeight: 42, paddingVertical: 6 }]}
      />
      {!!value && (
        <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="清空搜索" onPress={() => set('')}>
          <NavIcon name="xmark.circle.fill" size={18} fallback="×" color={t.textSecondary} />
        </Pressable>
      )}
    </View>
  );
}

export function Stat({
  label,
  value,
  color,
  align = 'left',
}: {
  label: string;
  value: string;
  color?: string;
  align?: 'left' | 'right' | 'center';
}) {
  const t = useTheme();
  return (
    <View style={[s.flex, { gap: 4 }]}>
      <Text style={[s.small, { color: t.textSecondary, textAlign: align }]}>{label}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[s.num, { color: color ?? t.text, textAlign: align }]}>
        {value}
      </Text>
    </View>
  );
}

export function Line({ title, value }: { title: string; value: string }) {
  const t = useTheme();
  return (
    <View style={s.between}>
      <Caption>{title}</Caption>
      <Text style={[s.strong, { color: t.text, textAlign: 'right', flexShrink: 1 }]}>{value}</Text>
    </View>
  );
}

export const s = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  panel: { padding: 16, gap: 14 },
  column: { gap: 13 },
  badge: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    overflow: 'hidden',
  },
  segment: { borderRadius: 11, flexDirection: 'row', padding: 3, gap: 1 },
  option: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 34, padding: 3, borderRadius: 9 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 12, paddingHorizontal: 11 },
  strong: { fontSize: 15, lineHeight: 21, fontWeight: '600', fontVariant: ['tabular-nums'] },
  small: { fontSize: 12, lineHeight: 17 },
  num: { fontSize: 17, lineHeight: 22, fontWeight: '600', fontVariant: ['tabular-nums'] },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 8 },
  action: { justifyContent: 'center', alignItems: 'center', minHeight: 30 },
  empty: { paddingVertical: 14, alignItems: 'center', gap: 9 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
});
