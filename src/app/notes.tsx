import { Image } from 'expo-image';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppleNoteEditor, extractNotePreview } from '@/components/AppleNoteEditor';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { getAgentMemory, saveAgentMemory, sendAgentChat } from '@/db/agent-client';
import { loadBridgeConfig } from '@/db/bridge-client';
import {
  createNote,
  deleteNote,
  listNotes,
  NOTE_TAGS,
  togglePinNote,
  updateNote,
  type NoteItem,
  type NoteTag,
} from '@/db/database';
import { useTheme } from '@/hooks/use-theme';

function formatShortTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function NotesScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterTag, setFilterTag] = useState<NoteTag | '全部'>('全部');
  const [banner, setBanner] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Full-screen iOS Notes editor state
  const [editorVisible, setEditorVisible] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteItem | null>(null);

  const loadData = useCallback(async () => {
    try {
      const nextNotes = await listNotes();
      setNotes(nextNotes);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '读取本地备忘录失败',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData]),
  );

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return notes.filter((item) => {
      if (filterTag !== '全部' && item.tag !== filterTag) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        item.tag.toLowerCase().includes(q)
      );
    });
  }, [filterTag, notes, searchQuery]);

  const pinnedNotes = useMemo(() => filteredNotes.filter((n) => n.pinned), [filteredNotes]);
  const normalNotes = useMemo(() => filteredNotes.filter((n) => !n.pinned), [filteredNotes]);

  const openCreateEditor = () => {
    setEditingNote(null);
    setEditorVisible(true);
  };

  const openNoteEditor = (item: NoteItem) => {
    setEditingNote(item);
    setEditorVisible(true);
  };

  const handleSaveDraft = useCallback(
    async (payload: {
      id: number | null;
      title: string;
      content: string;
      tag: NoteTag;
    }): Promise<NoteItem | null> => {
      const cleanTitle = payload.title.trim();
      const cleanContent = payload.content.trim();
      if (!cleanTitle && !cleanContent) return null;

      if (payload.id) {
        await updateNote({
          id: payload.id,
          title: cleanTitle,
          content: cleanContent,
          tag: payload.tag,
        });
        const nextList = await listNotes();
        setNotes(nextList);
        return nextList.find((n) => n.id === payload.id) ?? null;
      }

      const created = await createNote({
        title: cleanTitle,
        content: cleanContent,
        tag: payload.tag,
      });
      await loadData();
      return created;
    },
    [loadData],
  );

  const handleTogglePin = async (item: NoteItem) => {
    await togglePinNote(item.id);
    await loadData();
  };

  const handleDeleteNote = (item: NoteItem) => {
    Alert.alert('删除备忘录', `确定要删除「${item.title}」吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            await deleteNote(item.id);
            await loadData();
            setBanner({ kind: 'success', text: `已删除「${item.title}」` });
          })();
        },
      },
    ]);
  };

  const handleSendToAgent = async (item: NoteItem) => {
    setBanner(null);
    try {
      const cfg = await loadBridgeConfig();
      if (!cfg.url || !cfg.token) {
        Alert.alert('尚未连接个人 Agent', '请先在「我的 → 设置」中配置连接信息。');
        return;
      }
      const cleanText = item.content.replace(/!\[[^\]]*\]\(data:image\/[^)]+\)/g, '[附图]').trim();
      const prompt = cleanText ? `${item.title}\n\n${cleanText}` : item.title;
      await sendAgentChat(cfg, prompt);
      setBanner({ kind: 'success', text: `已发给个人 Agent：${item.title}` });
      router.push('/' as Href);
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '发送给 Agent 失败',
      });
    }
  };

  const handleSaveToMemory = async (item: NoteItem) => {
    setBanner(null);
    try {
      const cfg = await loadBridgeConfig();
      if (!cfg.url || !cfg.token) {
        Alert.alert('尚未连接个人 Agent', '请先在「我的 → 设置」中配置连接信息。');
        return;
      }
      const current = await getAgentMemory(cfg);
      const cleanText = item.content.replace(/!\[[^\]]*\]\(data:image\/[^)]+\)/g, '[附图]').trim();
      const entry = `\n- [${item.tag}] **${item.title}**${cleanText ? `：${cleanText}` : ''}`;
      await saveAgentMemory(cfg, `${current.trimEnd()}${entry}\n`);
      setBanner({ kind: 'success', text: `已存入个人 Agent 长期记忆：${item.title}` });
    } catch (err) {
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : '写入长期记忆失败',
      });
    }
  };

  const handleRowLongPress = (item: NoteItem) => {
    Alert.alert(item.title || '备忘录', undefined, [
      { text: '✦ 发给个人 Agent', onPress: () => void handleSendToAgent(item) },
      { text: '🧠 存入长期记忆', onPress: () => void handleSaveToMemory(item) },
      { text: item.pinned ? '取消置顶' : '📌 置顶', onPress: () => void handleTogglePin(item) },
      { text: '删除', style: 'destructive', onPress: () => handleDeleteNote(item) },
      { text: '取消', style: 'cancel' },
    ]);
  };

  const renderNoteGroup = (title: string, items: NoteItem[]) => {
    if (items.length === 0) return null;
    return (
      <View style={styles.sectionWrap}>
        <Text style={[styles.sectionHeader, { color: theme.textSecondary }]}>{title}</Text>
        <View
          style={[
            styles.groupedCard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          {items.map((item, idx) => {
            const { summary, firstImageUri } = extractNotePreview(item.content);
            const isLast = idx === items.length - 1;
            return (
              <Pressable
                key={item.id}
                onPress={() => openNoteEditor(item)}
                onLongPress={() => handleRowLongPress(item)}
                style={({ pressed }) => [
                  styles.noteRow,
                  !isLast ? { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth } : undefined,
                  pressed ? { opacity: 0.7 } : undefined,
                ]}>
                <View style={styles.noteRowMain}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    {item.title || '无标题'}
                  </Text>
                  <View style={styles.rowSubLine}>
                    <Text style={[styles.rowTime, { color: theme.textSecondary }]}>
                      {formatShortTime(item.updatedAt)}
                    </Text>
                    <Text style={[styles.rowSummary, { color: theme.textSecondary }]} numberOfLines={1}>
                      {summary}
                    </Text>
                  </View>
                  <View style={styles.rowTagWrap}>
                    <Text style={[styles.rowTagText, { color: theme.textSecondary }]}>
                      #{item.tag}
                    </Text>
                  </View>
                </View>

                {firstImageUri ? (
                  <Image
                    source={{ uri: firstImageUri }}
                    style={[styles.rowThumb, { backgroundColor: theme.background }]}
                    contentFit="cover"
                  />
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </View>
    );
  };

  const bottomPad = Math.max(insets.bottom + 24, 32);

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <ScrollView
        style={[styles.flex, editorVisible && styles.hidden]}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + 8, paddingBottom: bottomPad },
        ]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void loadData();
            }}
            tintColor={theme.accent}
          />
        }>
        <View style={styles.innerColumn}>
          <Pressable
            onPress={() => router.push('/' as Href)}
            hitSlop={10}
            style={({ pressed }) => [
              { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 },
            ]}>
            <Text style={{ color: theme.accent, fontSize: 28, lineHeight: 28, marginTop: -2 }}>‹</Text>
            <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>对话</Text>
          </Pressable>

          {/* iOS Notes Header */}
          <View style={styles.headerRow}>
            <View>
              <Text style={[styles.pageTitle, { color: theme.text }]}>备忘录</Text>
              <Text style={[styles.pageCount, { color: theme.textSecondary }]}>
                {notes.length} 条备忘录 · 长按条目可快速发给 Agent
              </Text>
            </View>
            <Pressable
              onPress={openCreateEditor}
              hitSlop={8}
              style={({ pressed }) => [
                styles.headerComposeBtn,
                { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 },
              ]}>
              <Text style={styles.headerComposeIcon}>✎</Text>
            </Pressable>
          </View>

          {/* Rounded iOS Search Bar */}
          <View
            style={[
              styles.searchBar,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Text style={[styles.searchIcon, { color: theme.textSecondary }]}>🔍</Text>
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="搜索"
              placeholderTextColor={theme.textSecondary}
              style={[styles.searchInput, { color: theme.text }]}
              clearButtonMode="while-editing"
            />
          </View>

          {/* Compact Tag Filter Pills */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.tagRow}>
            {(['全部', ...NOTE_TAGS] as const).map((tag) => {
              const active = filterTag === tag;
              return (
                <Pressable
                  key={tag}
                  onPress={() => setFilterTag(tag)}
                  style={[
                    styles.tagChip,
                    {
                      backgroundColor: active ? theme.accent : theme.backgroundElement,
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
          </ScrollView>

          {banner ? (
            <Pressable
              onPress={() => setBanner(null)}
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
            </Pressable>
          ) : null}

          {loading ? (
            <ActivityIndicator size="small" color={theme.accent} style={styles.loader} />
          ) : filteredNotes.length === 0 ? (
            <Pressable
              onPress={openCreateEditor}
              style={[
                styles.emptyCard,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.emptyTitle, { color: theme.text }]}>
                {notes.length === 0 ? '轻触开始记录第一条备忘录' : '没有匹配的备忘录'}
              </Text>
              <Text style={[styles.emptyDesc, { color: theme.textSecondary }]}>
                像 iOS 备忘录一样支持标题、待办清单、列表与图片，返回即自动保存。
              </Text>
            </Pressable>
          ) : (
            <>
              {renderNoteGroup('置顶', pinnedNotes)}
              {renderNoteGroup(pinnedNotes.length > 0 ? '备忘录' : '全部', normalNotes)}
            </>
          )}
        </View>
      </ScrollView>

      {/* Full-screen iOS Notes WYSIWYG Editor */}
      <AppleNoteEditor
        visible={editorVisible}
        note={editingNote}
        defaultTag={filterTag === '全部' ? '备忘' : filterTag}
        onSaveDraft={handleSaveDraft}
        onClose={() => {
          setEditorVisible(false);
          setEditingNote(null);
          void loadData();
        }}
        onSendToAgent={(n) => void handleSendToAgent(n)}
        onSaveToMemory={(n) => void handleSaveToMemory(n)}
        onTogglePin={(n) => void handleTogglePin(n)}
        onDelete={(n) => handleDeleteNote(n)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hidden: { display: 'none' },
  scrollContent: {
    paddingHorizontal: Spacing.three,
    alignItems: 'center',
  },
  innerColumn: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  pageTitle: {
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  pageCount: {
    fontSize: 12.5,
    marginTop: 2,
  },
  headerComposeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerComposeIcon: {
    color: '#FFFFFF',
    fontSize: 18,
    fontWeight: '700',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 6,
  },
  searchIcon: {
    fontSize: 14,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  tagRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  tagChip: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  tagChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  banner: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  bannerText: {
    fontSize: 13,
    fontWeight: '600',
  },
  loader: {
    marginTop: 32,
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  emptyDesc: {
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 20,
  },
  sectionWrap: {
    gap: 6,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
    paddingLeft: 6,
  },
  groupedCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  noteRowMain: {
    flex: 1,
    gap: 3,
  },
  rowTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  rowSubLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rowTime: {
    fontSize: 13,
    fontWeight: '500',
  },
  rowSummary: {
    flex: 1,
    fontSize: 13.5,
  },
  rowTagWrap: {
    flexDirection: 'row',
    marginTop: 2,
  },
  rowTagText: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  rowThumb: {
    width: 52,
    height: 52,
    borderRadius: 8,
  },
});
