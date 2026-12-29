import { type Href, usePathname, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { Keyboard, Pressable, RefreshControl, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';

import type { AgentConversation } from '@/db/agent-client';
import { useTheme } from '@/hooks/use-theme';
import { NavIcon } from './nav-icon';

export type AgentNode = 'cloud' | 'pc';

type SidebarAction = 'new' | 'project' | 'workbench' | 'notes' | 'profile';

const shortcuts = [
  { action: 'new', title: '新对话', icon: 'square.and.pencil', fallback: '✎' },
  { action: 'project', title: '项目工作区', icon: 'folder', fallback: '▱' },
  { action: 'workbench', title: '工作台', icon: 'checklist', fallback: '☷' },
  { action: 'notes', title: '备忘录', icon: 'note.text', fallback: '▤' },
] as const;

export function ChatSidebar({ conversations, activeId, onSelect, onDelete, onAction, onClose, statusText, statusColor, workload, refreshing, onRefresh, activeNode = 'cloud', onSwitchNode }: {
  conversations: AgentConversation[];
  activeId: string | null;
  onSelect: (chat: AgentConversation) => void;
  onDelete: (chat: AgentConversation) => void;
  onAction: (action: SidebarAction) => void;
  onClose: () => void;
  statusText: string;
  statusColor: string;
  workload: string;
  refreshing: boolean;
  onRefresh: () => void;
  activeNode?: AgentNode;
  onSwitchNode?: (node: AgentNode) => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const sections = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    const groups = new Map<string, AgentConversation[]>();
    const sorted = [...conversations].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    for (const chat of sorted) {
      if (needle && ![chat.title || '新对话', chat.preview || ''].some(s => s.toLowerCase().includes(needle))) continue;
      const at = Date.parse(chat.updated_at);
      const title = needle ? '搜索结果' : at >= +today ? '今天' : at >= +yesterday ? '昨天' : '更早';
      const group = groups.get(title);
      if (group) group.push(chat);
      else groups.set(title, [chat]);
    }
    return Array.from(groups, ([title, data]) => ({ title, data }));
  }, [conversations, needle]);

  return (
    <>
      <View style={styles.searchRow}>
        <View style={[styles.search, { backgroundColor: theme.backgroundSelected }]}>
          <NavIcon name="magnifyingglass" fallback="⌕" color={theme.textSecondary} />
          <TextInput accessibilityLabel="搜索对话" placeholder="搜索对话" value={query} onChangeText={setQuery}
            placeholderTextColor={theme.textSecondary} returnKeyType="search" autoCorrect={false}
            style={[styles.searchInput, { color: theme.text }]} />
          {query.length > 0 && <Pressable accessibilityRole="button" accessibilityLabel="清除搜索" hitSlop={6} onPress={() => setQuery('')}>
            <NavIcon name="xmark.circle.fill" fallback="×" size={17} color={theme.textSecondary} />
          </Pressable>}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="收起侧栏" onPress={onClose} style={styles.close}>
          <NavIcon name="sidebar.left" fallback="◧" size={21} color={theme.text} />
        </Pressable>
      </View>
      <SectionList
        style={styles.list} sections={sections} keyExtractor={chat => chat.id}
        stickySectionHeadersEnabled={false} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListHeaderComponent={!needle ? <View style={styles.shortcuts}>
          {onSwitchNode && (
            <View style={[styles.nodeSwitchTrack, { backgroundColor: theme.backgroundSelected }]}>
              {([
                { key: 'cloud' as const, label: '☁️ 云端 IanBot' },
                { key: 'pc' as const, label: '🖥 电脑 agy' },
              ]).map((opt) => {
                const selected = activeNode === opt.key;
                return (
                  <Pressable
                    key={opt.key}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => onSwitchNode(opt.key)}
                    style={[
                      styles.nodeSwitchPill,
                      selected
                        ? { backgroundColor: theme.backgroundElement }
                        : undefined,
                    ]}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.nodeSwitchText,
                        {
                          color: selected ? theme.accent : theme.textSecondary,
                          fontWeight: selected ? '700' : '500',
                        },
                      ]}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {shortcuts.map(item => (
            <Pressable key={item.action} accessibilityRole="button" accessibilityLabel={item.title} onPress={() => onAction(item.action)}
              style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.backgroundSelected : 'transparent' }]}>
              <NavIcon name={item.icon} fallback={item.fallback} size={20} color={theme.text} />
              <Text style={[styles.shortcutText, { color: theme.text }]}>{item.title}</Text>
              {item.action === 'workbench' && !!workload && <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{workload}</Text>}
            </Pressable>
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel="转债看板"
            onPress={() => {
              onClose();
              if (pathname !== '/quant-cb') {
                router.navigate(('/quant-cb?from=' + encodeURIComponent(pathname)) as Href);
              }
            }}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.backgroundSelected : 'transparent' }]}>
            <NavIcon name="chart.line.uptrend.xyaxis" fallback="↗" size={20} color={theme.text} />
            <Text style={[styles.shortcutText, { color: theme.text }]}>转债看板</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>模拟</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="视频工厂"
            onPress={() => {
              onClose();
              if (pathname !== '/video-factory') {
                router.navigate(('/video-factory?from=' + encodeURIComponent(pathname)) as Href);
              }
            }}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.backgroundSelected : 'transparent' }]}>
            <NavIcon name="play.rectangle" fallback="▷" size={21} color={theme.text} />
            <Text style={[styles.shortcutText, { color: theme.text }]}>视频工厂</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>看板</Text>
          </Pressable>
        </View> : undefined}
        renderSectionHeader={({ section }) => (
          <View style={styles.section}>
            <Text accessibilityRole="header" style={[styles.sectionText, { color: theme.textSecondary }]}>{section.title}</Text>
          </View>
        )}
        renderItem={({ item }) => {
          const selected = item.id === activeId;
          return <View style={[styles.chatRow, { backgroundColor: selected ? theme.backgroundSelected : 'transparent' }]}>
            <Pressable accessibilityRole="button" accessibilityState={{ selected }}
              accessibilityHint="长按管理对话" onPress={() => { Keyboard.dismiss(); onSelect(item); }}
              onLongPress={() => onDelete(item)} style={styles.chatButton}>
              <Text numberOfLines={1} style={[styles.chatTitle, { color: theme.text }]}>{item.title || '新对话'}</Text>
            </Pressable>
            {selected && <Pressable accessibilityRole="button" accessibilityLabel="管理当前对话" style={styles.close} onPress={() => onDelete(item)}>
              <NavIcon name="ellipsis" fallback="···" color={theme.textSecondary} />
            </Pressable>}
          </View>;
        }}
        ListEmptyComponent={<Text style={[styles.empty, { color: theme.textSecondary }]}>{needle ? '没有找到匹配的对话' : '暂无历史对话'}</Text>}
      />
      <Pressable accessibilityRole="button" accessibilityLabel="我的，设置与更新" onPress={() => onAction('profile')}
        style={[styles.profile, { borderColor: theme.border }]}>
        <View style={[styles.avatar, { backgroundColor: theme.text }]}><Text style={{ color: theme.background, fontWeight: '600' }}>我</Text></View>
        <View style={styles.profileInfo}>
          <Text style={[styles.shortcutText, { color: theme.text }]}>我的</Text>
          <View style={styles.status}><View style={[styles.dot, { backgroundColor: statusColor }]} /><Text style={{ color: theme.textSecondary, fontSize: 12 }}>{statusText}</Text></View>
        </View>
        <NavIcon name="chevron.right" fallback="›" size={14} color={theme.textSecondary} />
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 8 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 9, flex: 1, borderRadius: 22, paddingHorizontal: 12, minHeight: 42 },
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 8, fontSize: 16 },
  close: { width: 40, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  list: { flex: 1 },
  shortcuts: { paddingBottom: 12 },
  nodeSwitchTrack: { flexDirection: 'row', borderRadius: 12, padding: 3, gap: 3, marginBottom: 8 },
  nodeSwitchPill: { flex: 1, minHeight: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  nodeSwitchText: { fontSize: 13.5 },
  row: { minHeight: 44, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 11 },
  shortcutText: { fontSize: 16, fontWeight: '600', flexShrink: 1 },
  section: { paddingTop: 13, paddingBottom: 6, paddingHorizontal: 12 },
  sectionText: { fontSize: 12, lineHeight: 18, fontWeight: '600' },
  chatRow: { borderRadius: 12, flexDirection: 'row', alignItems: 'center' },
  chatButton: { flex: 1, minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
  chatTitle: { fontSize: 15 },
  empty: { paddingHorizontal: 12, paddingVertical: 16, fontSize: 14 },
  profile: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  profileInfo: { flex: 1, gap: 3 },
  status: { flexDirection: 'row', gap: 5, alignItems: 'center' },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
