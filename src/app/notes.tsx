import Constants, { ExecutionEnvironment } from 'expo-constants';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  createNote,
  deleteNote,
  getDatabaseStats,
  listNotes,
  NOTE_TAGS,
  togglePinNote,
  type DatabaseStats,
  type NoteItem,
  type NoteTag,
} from '@/db/database';
import { useTheme } from '@/hooks/use-theme';

function getRuntimeLabel(): { label: string; isStandaloneRelease: boolean } {
  if (Platform.OS === 'web') {
    return { label: 'Web 预览', isStandaloneRelease: false };
  }
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
    return { label: 'Expo Go 调试', isStandaloneRelease: false };
  }
  if (__DEV__) {
    return { label: '原生 Debug', isStandaloneRelease: false };
  }
  return { label: '独立 Release', isStandaloneRelease: true };
}

function formatDateTime(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function NotesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const runtime = getRuntimeLabel();

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [selectedTag, setSelectedTag] = useState<NoteTag>('备忘');
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [nextNotes, nextStats] = await Promise.all([listNotes(), getDatabaseStats()]);
      setNotes(nextNotes);
      setStats(nextStats);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '读取 SQLite 数据失败',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void loadData();
  }, [loadData]);

  const handleSaveNote = async () => {
    if (!title.trim() && !content.trim()) {
      setBanner({ kind: 'error', text: '请先输入标题或内容再保存。' });
      return;
    }

    Keyboard.dismiss();
    setSaving(true);
    setBanner(null);
    try {
      await createNote({ title, content, tag: selectedTag });
      setTitle('');
      setContent('');
      await loadData();
      setBanner({ kind: 'success', text: '已写入本机 SQLite 数据库（完全离线持久保存）。' });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '保存笔记失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (item: NoteItem) => {
    try {
      await togglePinNote(item.id);
      await loadData();
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '更新置顶状态失败',
      });
    }
  };

  const performDelete = async (id: number) => {
    try {
      await deleteNote(id);
      await loadData();
      setBanner({ kind: 'success', text: '已删除该条记录。' });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '删除失败',
      });
    }
  };

  const handleDeleteNote = (item: NoteItem) => {
    if (Platform.OS === 'web') {
      void performDelete(item.id);
      return;
    }
    Alert.alert('删除记录', `确认删除「${item.title}」吗？`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void performDelete(item.id) },
    ]);
  };

  const contentPaddingTop = Platform.OS === 'web' ? Spacing.six + Spacing.three : insets.top + Spacing.three;
  const contentPaddingBottom =
    Platform.OS === 'ios' && insets.bottom >= 60
      ? insets.bottom + Spacing.three
      : insets.bottom + BottomTabInset + Spacing.four;

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        style={styles.flex}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: contentPaddingTop, paddingBottom: contentPaddingBottom },
        ]}>
        <View style={styles.innerColumn}>
          <View style={styles.headerRow}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.pageTitle, { color: theme.text }]}>离线笔记</Text>
              <Text style={[styles.pageSubtitle, { color: theme.textSecondary }]}>
                纯离线 iOS 验证基座 · SQLite + SecureStore
              </Text>
            </View>
            <View
              style={[
                styles.runtimeBadge,
                {
                  backgroundColor: runtime.isStandaloneRelease
                    ? theme.successSoft
                    : theme.accentSoft,
                },
              ]}>
              <Text
                style={[
                  styles.runtimeBadgeText,
                  { color: runtime.isStandaloneRelease ? theme.success : theme.accent },
                ]}>
                {runtime.label}
              </Text>
            </View>
          </View>

          <View style={styles.metricsRow}>
            <View
              style={[
                styles.metricCard,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.metricValue, { color: theme.accent }]}>
                {stats ? `#${stats.launchCount}` : '-'}
              </Text>
              <Text style={[styles.metricLabel, { color: theme.textSecondary }]}>冷启动次数</Text>
            </View>
            <View
              style={[
                styles.metricCard,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.metricValue, { color: theme.text }]}>
                {stats ? stats.noteCount : '-'}
              </Text>
              <Text style={[styles.metricLabel, { color: theme.textSecondary }]}>离线笔记</Text>
            </View>
            <View
              style={[
                styles.metricCard,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.metricValue, { color: theme.success }]}>
                {stats ? `v${stats.schemaVersion}` : '-'}
              </Text>
              <Text style={[styles.metricLabel, { color: theme.textSecondary }]}>SQLite 迁移</Text>
            </View>
            <View
              style={[
                styles.metricCard,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.metricValue, { color: theme.text }]}>
                {stats ? `${stats.checkedCount}/${stats.totalChecks}` : '-'}
              </Text>
              <Text style={[styles.metricLabel, { color: theme.textSecondary }]}>验收进度</Text>
            </View>
          </View>

          {banner ? (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor: banner.kind === 'success' ? theme.successSoft : theme.dangerSoft,
                },
              ]}>
              <Text
                style={[
                  styles.bannerText,
                  { color: banner.kind === 'success' ? theme.success : theme.danger },
                ]}>
                {banner.text}
              </Text>
            </View>
          ) : null}

          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>新增离线记录</Text>

            <View style={styles.tagRow}>
              {NOTE_TAGS.map((tag) => {
                const active = selectedTag === tag;
                return (
                  <Pressable
                    key={tag}
                    onPress={() => setSelectedTag(tag)}
                    style={[
                      styles.tagChip,
                      {
                        backgroundColor: active ? theme.accent : theme.background,
                        borderColor: active ? theme.accent : theme.border,
                      },
                    ]}>
                    <Text
                      style={[
                        styles.tagChipText,
                        { color: active ? '#FFFFFF' : theme.textSecondary },
                      ]}>
                      {tag}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="标题（例如：首次真机离线测试）"
              placeholderTextColor={theme.textSecondary}
              returnKeyType="next"
              style={[
                styles.input,
                {
                  color: theme.text,
                  backgroundColor: theme.background,
                  borderColor: theme.border,
                },
              ]}
            />

            <TextInput
              value={content}
              onChangeText={setContent}
              placeholder="内容（保存后可杀掉 App、关闭电脑重新打开检验数据仍在）"
              placeholderTextColor={theme.textSecondary}
              multiline
              textAlignVertical="top"
              style={[
                styles.input,
                styles.multilineInput,
                {
                  color: theme.text,
                  backgroundColor: theme.background,
                  borderColor: theme.border,
                },
              ]}
            />

            <Pressable
              onPress={() => void handleSaveNote()}
              disabled={saving}
              style={({ pressed }) => [
                styles.primaryButton,
                { backgroundColor: theme.accent, opacity: pressed || saving ? 0.75 : 1 },
              ]}>
              <Text style={styles.primaryButtonText}>
                {saving ? '写入中...' : '保存到本机 SQLite'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.listHeader}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>
              已保存记录（{notes.length}）
            </Text>
            <Text style={[styles.listHint, { color: theme.textSecondary }]}>
              {stats?.storageEngine === 'expo-sqlite' ? '本地 SQLite 持久存储' : 'Web 内存预览'}
            </Text>
          </View>

          {loading ? (
            <View style={styles.centeredBlock}>
              <ActivityIndicator color={theme.accent} />
            </View>
          ) : notes.length === 0 ? (
            <View
              style={[
                styles.card,
                styles.centeredBlock,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.emptyText, { color: theme.textSecondary }]}>
                暂无记录。添加一条记录后重启 App，冷启动次数会 +1 且记录保持完整。
              </Text>
            </View>
          ) : (
            notes.map((item) => (
              <View
                key={item.id}
                style={[
                  styles.card,
                  styles.noteCard,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <View style={styles.noteTopRow}>
                  <View style={styles.noteTitleRow}>
                    {item.pinned ? (
                      <View style={[styles.miniPill, { backgroundColor: theme.warningSoft }]}>
                        <Text style={[styles.miniPillText, { color: theme.warning }]}>置顶</Text>
                      </View>
                    ) : null}
                    <View style={[styles.miniPill, { backgroundColor: theme.accentSoft }]}>
                      <Text style={[styles.miniPillText, { color: theme.accent }]}>{item.tag}</Text>
                    </View>
                    <Text style={[styles.noteTitle, { color: theme.text }]} numberOfLines={2}>
                      {item.title}
                    </Text>
                  </View>
                </View>

                {item.content ? (
                  <Text style={[styles.noteContent, { color: theme.textSecondary }]}>
                    {item.content}
                  </Text>
                ) : null}

                <View style={[styles.noteFooter, { borderTopColor: theme.border }]}>
                  <Text style={[styles.noteMeta, { color: theme.textSecondary }]}>
                    #{item.id} · {formatDateTime(item.updatedAt)}
                  </Text>
                  <View style={styles.noteActions}>
                    <Pressable
                      onPress={() => void handleTogglePin(item)}
                      style={({ pressed }) => [
                        styles.actionButton,
                        { backgroundColor: theme.background, opacity: pressed ? 0.65 : 1 },
                      ]}>
                      <Text style={[styles.actionText, { color: theme.accent }]}>
                        {item.pinned ? '取消置顶' : '置顶'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteNote(item)}
                      style={({ pressed }) => [
                        styles.actionButton,
                        { backgroundColor: theme.dangerSoft, opacity: pressed ? 0.65 : 1 },
                      ]}>
                      <Text style={[styles.actionText, { color: theme.danger }]}>删除</Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
  },
  innerColumn: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: Spacing.three,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  headerTextWrap: {
    flex: 1,
    gap: 2,
  },
  pageTitle: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  pageSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  runtimeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    marginTop: 4,
  },
  runtimeBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  metricCard: {
    flex: 1,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 2,
  },
  metricValue: {
    fontSize: 18,
    fontWeight: '700',
  },
  metricLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  banner: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tagChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  tagChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  multilineInput: {
    minHeight: 84,
  },
  primaryButton: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  listHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 2,
  },
  listHint: {
    fontSize: 12,
  },
  centeredBlock: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: Spacing.four,
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
  },
  noteCard: {
    gap: 10,
  },
  noteTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  noteTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
  },
  miniPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  miniPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  noteTitle: {
    fontSize: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  noteContent: {
    fontSize: 14,
    lineHeight: 20,
  },
  noteFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    marginTop: 2,
  },
  noteMeta: {
    fontSize: 12,
  },
  noteActions: {
    flexDirection: 'row',
    gap: 8,
  },
  actionButton: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  actionText: {
    fontSize: 12,
    fontWeight: '600',
  },
});
