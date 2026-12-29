import type { ReactNode } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { NavIcon } from '@/components/nav-icon';
import { useTheme } from '@/hooks/use-theme';
import type { Episode } from '@/db/video-board';

export function Panel({ children }: { children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={[s.box, { backgroundColor: t.backgroundElement, borderColor: t.border }]}>{children}</View>
  );
}
export function Label({ children, title = false }: { children: ReactNode; title?: boolean }) {
  const t = useTheme();
  return (
    <Text style={title ? [s.title, { color: t.text }] : [s.note, { color: t.textSecondary }]}>
      {children}
    </Text>
  );
}
export function Badge({ text, warn = false }: { text: string; warn?: boolean }) {
  const t = useTheme();
  return (
    <Text
      style={[
        s.tag,
        {
          backgroundColor: warn ? t.warningSoft : t.accentSoft,
          color: warn ? (t.warning === '#D97706' ? '#894A08' : t.warning) : t.accent,
        },
      ]}
    >
      {text}
    </Text>
  );
}
export function Options<K extends string>({
  choices,
  value,
  set,
  label,
}: {
  choices: readonly (readonly [K, string])[];
  value: K;
  set: (k: K) => void;
  label: string;
}) {
  const t = useTheme();
  return (
    <View accessibilityLabel={label} style={[s.choices, { backgroundColor: t.backgroundSelected }]}>
      {choices.map(([key, name]) => (
        <Pressable
          key={key}
          accessibilityRole="tab"
          accessibilityState={{ selected: key === value }}
          accessibilityLabel={name}
          onPress={() => set(key)}
          style={({ pressed }) => [
            s.choice,
            {
              backgroundColor: key === value ? t.backgroundElement : 'transparent',
              opacity: pressed ? 0.65 : 1,
            },
          ]}
        >
          <Text
            style={{
              color: key === value ? t.accent : t.textSecondary,
              fontWeight: key === value ? '700' : '500',
              fontSize: 14,
            }}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {name}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
export function Poster({ item }: { item?: Episode }) {
  const t = useTheme();
  if (item?.cover)
    return (
      <Image
        source={{ uri: item.cover }}
        style={[s.cover, { backgroundColor: t.backgroundSelected }]}
        resizeMode="cover"
        accessible={false}
      />
    );
  return (
    <View style={[s.cover, { backgroundColor: t.accentSoft }]}>
      <NavIcon name="film" fallback="▷" color={t.accent} />
    </View>
  );
}
export function Action({
  text,
  onPress,
  disabled = false,
}: {
  text: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.action,
        { backgroundColor: t.accentSoft, opacity: disabled ? 0.42 : pressed ? 0.7 : 1 },
      ]}
    >
      <Text style={{ color: t.accent, fontSize: 14, fontWeight: '600' }}>{text}</Text>
    </Pressable>
  );
}
export const s = StyleSheet.create({
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  spread: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  box: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, padding: 15, gap: 12 },
  title: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  note: { fontSize: 13, lineHeight: 19 },
  strong: { fontSize: 15, fontWeight: '600', lineHeight: 22 },
  tag: {
    fontSize: 12,
    fontWeight: '600',
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 7,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  choices: { flexDirection: 'row', padding: 3, borderRadius: 12, gap: 3 },
  choice: {
    flex: 1,
    minHeight: 38,
    justifyContent: 'center',
    alignItems: 'center',
    borderRadius: 9,
    paddingHorizontal: 4,
  },
  action: {
    borderRadius: 11,
    minHeight: 42,
    paddingVertical: 9,
    paddingHorizontal: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cover: { width: 54, height: 72, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  number: { fontSize: 18, lineHeight: 24, fontWeight: '700', fontVariant: ['tabular-nums'] },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  inset: { padding: 12, borderRadius: 12, gap: 5 },
  list: { gap: 14 },
  hair: { height: StyleSheet.hairlineWidth },
  center: { alignItems: 'center', justifyContent: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 14 },
  cell: { width: '33.333%', gap: 2, paddingRight: 4 },
});
