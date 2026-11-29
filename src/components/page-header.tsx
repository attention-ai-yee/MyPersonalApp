import type { ComponentProps, ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { NavIcon } from './nav-icon';

type HeaderActionProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
} & ({ icon: ComponentProps<typeof NavIcon>['name']; fallback: string } | { icon?: undefined });

export function HeaderAction(props: HeaderActionProps) {
  const theme = useTheme();
  const color = props.disabled ? theme.textSecondary : theme.accent;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.label} disabled={props.disabled}
      accessibilityState={{ disabled: !!props.disabled }} onPress={props.onPress}
      style={({ pressed }) => [styles.action, pressed && { backgroundColor: theme.accentSoft }]}>
      {props.icon ? <NavIcon name={props.icon} fallback={props.fallback} size={21} color={color} />
        : <Text style={[styles.actionText, { color }]}>{props.label}</Text>}
    </Pressable>
  );
}

export function PageHeader({ title, subtitle, onBack, leading, trailing, onTitlePress }: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  leading?: ReactNode;
  trailing?: ReactNode;
  onTitlePress?: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const heading = <>
    <View style={styles.titleRow}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.text }]}>{title}</Text>
      {onTitlePress && <NavIcon name="chevron.down" fallback="⌄" size={12} color={theme.textSecondary} />}
    </View>
    {!!subtitle && <Text numberOfLines={1} style={[styles.subtitle, { color: theme.textSecondary }]}>{subtitle}</Text>}
  </>;
  return (
    <View style={[styles.bar, { paddingTop: insets.top, backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      <View style={styles.row}>
        <View style={styles.left}>{leading ?? (onBack && <HeaderAction label="返回" icon="chevron.left" fallback="‹" onPress={onBack} />)}</View>
        {onTitlePress
          ? <Pressable accessibilityRole="button" accessibilityLabel={[title, subtitle].filter(Boolean).join('，')}
              onPress={onTitlePress} style={styles.heading}>{heading}</Pressable>
          : <View style={styles.heading}>{heading}</View>}
        <View style={styles.right}>{trailing}</View>
      </View>
    </View>
  );
}

export const pageStyles = StyleSheet.create({
  content: { padding: Spacing.three, gap: Spacing.three },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  sectionTitle: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 19 },
  field: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
});

const styles = StyleSheet.create({
  bar: { borderBottomWidth: StyleSheet.hairlineWidth },
  row: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', minHeight: 56,
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  left: { flex: 1, flexDirection: 'row', justifyContent: 'flex-start' },
  right: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end' },
  heading: { alignItems: 'center', justifyContent: 'center', maxWidth: '50%', minHeight: 44 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  title: { fontSize: 18, lineHeight: 24, fontWeight: '600', flexShrink: 1 },
  subtitle: { fontSize: 12, lineHeight: 16 },
  action: { minWidth: 44, minHeight: 44, paddingHorizontal: 5, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  actionText: { fontSize: 16, fontWeight: '600' },
});
