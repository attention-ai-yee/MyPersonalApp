import { type Href, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { NavIcon } from '@/components/nav-icon';
import { pageStyles } from '@/components/page-header';
import { useTheme } from '@/hooks/use-theme';
import { useVideos } from './use-videos';
import { beijing } from '@/db/video-board';

export function VideoShortcut() {
  const t = useTheme(),
    router = useRouter();
  const { board, error, pairing } = useVideos();
  const channels = board?.channels ?? [];
  const latest = channels
    .map((c) => c.last)
    .filter((v): v is string => !!v)
    .sort()
    .at(-1);
  const label = pairing
    ? '配对个人 Agent 后查看'
    : error
      ? '暂时无法更新，点按重试'
      : board
        ? board.totalEpisodes + ' 期 · ' + channels.length + ' 个平台 · ' + beijing(latest)
        : '作品表现 · 留存分析 · 复盘';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={'视频工厂，' + label}
      onPress={() => router.navigate('/video-factory?from=%2Fworkbench' as Href)}
      style={({ pressed }) => [
        pageStyles.card,
        s.row,
        { backgroundColor: pressed ? t.backgroundSelected : t.backgroundElement, borderColor: t.border },
      ]}
    >
      <View style={[s.icon, { backgroundColor: t.accentSoft }]}>
        <NavIcon name="play.rectangle" color={t.accent} fallback="▷" size={23} />
      </View>
      <View style={s.center}>
        <Text style={[pageStyles.sectionTitle, { color: t.text }]}>视频工厂</Text>
        <Text style={[pageStyles.caption, { color: t.textSecondary }]}>{label}</Text>
      </View>
      <NavIcon name="chevron.right" fallback="›" size={15} color={t.textSecondary} />
    </Pressable>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 15 },
  center: { flex: 1, gap: 2 },
  icon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
});
