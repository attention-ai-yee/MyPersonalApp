import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator, AppState, Keyboard, KeyboardAvoidingView, Platform, Pressable,
  ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DailyPriorities, localDay } from '@/components/daily-priorities';
import { NavIcon } from '@/components/nav-icon';
import { HeaderAction, PageHeader, pageStyles } from '@/components/page-header';
import { BoardShortcut } from '@/components/quant-board/shortcut';
import { VideoShortcut } from '@/components/video-board/shortcut';
import { Fonts, MaxContentWidth } from '@/constants/theme';
import { createNote, listNotes, setTodoCompleted, togglePinNote, type NoteItem } from '@/db/database';
import { useTheme } from '@/hooks/use-theme';

export default function WorkbenchScreen() {
  const theme = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [draft, setDraft] = useState('');
  const [showDone, setShowDone] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const readVersion = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++readVersion.current;
    try {
      const rows = await listNotes();
      if (version === readVersion.current) {
        setNotes(rows);
        setNow(new Date());
        setError('');
      }
    } catch {
      if (version === readVersion.current) setError('暂时读不到本机事项，请重试。');
    } finally {
      if (version === readVersion.current) setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => {
    void refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    const clock = setInterval(() => setNow(new Date()), 60000);
    return () => { sub.remove(); clearInterval(clock); };
  }, [refresh]));

  async function change(action: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch {
      setError('未能保存这次修改，请重试。');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function addTodo() {
    const title = draft.trim();
    if (!title) return;
    void change(async () => {
      await createNote({ title, content: '', tag: '待办' });
      setDraft('');
      Keyboard.dismiss();
    });
  }

  const todos = notes.filter(note => note.tag === '待办');
  const open = todos.filter(note => !note.completedAt);
  const focus = open.filter(note => note.pinned);
  const remaining = open.filter(note => !note.pinned);
  const completed = todos.filter(note => note.completedAt)
    .sort((a, b) => b.completedAt!.localeCompare(a.completedAt!));
  const doneToday = completed.filter(note => new Date(note.completedAt!).toDateString() === now.toDateString());
  const recent = notes.filter(note => note.tag !== '待办')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
  const openNote = (id: number) => router.navigate({ pathname: '/notes', params: { noteId: String(id) } } as Href);
  const card = [styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }];

  function todoRow(note: NoteItem) {
    const done = !!note.completedAt;
    return <View key={note.id} style={[styles.row, { borderTopColor: theme.border }]}>
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: done, disabled: busy }}
        accessibilityLabel={`${done ? '重新打开' : '完成'}：${note.title}`}
        disabled={busy} onPress={() => void change(() => setTodoCompleted(note.id, !done))} style={styles.iconButton}>
        <NavIcon name={done ? 'checkmark.circle.fill' : 'circle'} fallback={done ? '✓' : '○'} size={23}
          color={done ? theme.success : theme.textSecondary} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`编辑：${note.title}`} onPress={() => openNote(note.id)} style={styles.rowTitle}>
        <Text style={[styles.item, { color: done ? theme.textSecondary : theme.text, textDecorationLine: done ? 'line-through' : 'none' }]}>{note.title}</Text>
      </Pressable>
      {!done && <Pressable accessibilityRole="button" accessibilityLabel={`${note.pinned ? '移出重点' : '设为重点'}：${note.title}`}
        disabled={busy} onPress={() => void change(() => togglePinNote(note.id))} style={styles.iconButton}>
        <NavIcon name={note.pinned ? 'star.fill' : 'star'} fallback={note.pinned ? '★' : '☆'} color={note.pinned ? theme.accent : theme.textSecondary} />
      </Pressable>}
    </View>;
  }

  return <KeyboardAvoidingView style={[styles.flex, { backgroundColor: theme.background }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <PageHeader title="我的工作台" onBack={() => router.navigate('/')}
      trailing={<HeaderAction label="Agent 管理" onPress={() => router.navigate('/agent-activity' as Href)} />} />
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
      contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom + 20, 32) }]}>
      <View style={styles.day}>
        <Text style={[styles.date, { color: theme.textSecondary }]}>{now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</Text>
        <Text accessibilityRole="header" style={[styles.heading, { color: theme.text }]}>今日安排</Text>
        {!loading && !error && <Text style={{ color: theme.textSecondary }}>待办 {open.length} 项　·　今天已完成 {doneToday.length} 项</Text>}
      </View>
      <BoardShortcut />
      <VideoShortcut />
      {!loading && <DailyPriorities notes={notes} day={localDay(now)} busy={busy}
        onAdd={title => void change(async () => { await createNote({ title, content: '', tag: '待办' }); })} />}
      <View style={[styles.capture, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        <TextInput value={draft} onChangeText={setDraft} editable={!busy} placeholder="记下一件要做的事"
          accessibilityLabel="新待办" placeholderTextColor={theme.textSecondary} returnKeyType="done" onSubmitEditing={addTodo}
          style={[styles.input, { color: theme.text }]} />
        <Pressable accessibilityRole="button" accessibilityLabel="添加待办" onPress={addTodo} disabled={busy || !draft.trim()}
          style={[styles.add, { backgroundColor: draft.trim() ? theme.accent : theme.backgroundSelected }]}>
          <NavIcon name="plus" fallback="＋" color={draft.trim() ? theme.onAccent : theme.textSecondary} />
        </Pressable>
      </View>
      {!!error && <Pressable accessibilityRole="button" onPress={() => void refresh()}><Text style={{ color: theme.danger }}>{error}　重新读取</Text></Pressable>}
      {loading ? <ActivityIndicator color={theme.accent} /> : <>
        {!!focus.length && <View style={card}>
          <View style={styles.sectionHead}>
            <NavIcon name="star.fill" fallback="★" color={theme.accent} size={17} />
            <Text style={[pageStyles.sectionTitle, { color: theme.text }]}>我标记的重点</Text>
          </View>
          {focus.map(todoRow)}
        </View>}
        <View style={card}>
          <Text style={[styles.sectionHead, pageStyles.sectionTitle, { color: theme.text }]}>我的待办</Text>
          {remaining.length ? remaining.map(todoRow) : <Text style={[styles.hint, { color: theme.textSecondary }]}>
            {focus.length ? '其余待办已清空。' : '暂无待办。'}
          </Text>}
          {!!completed.length && <>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: showDone }} onPress={() => setShowDone(!showDone)}
              style={[styles.row, styles.disclosure, { borderTopColor: theme.border }]}>
              <Text style={{ color: theme.textSecondary }}>已完成（{completed.length}）</Text>
              <NavIcon name={showDone ? 'chevron.up' : 'chevron.down'} fallback={showDone ? '⌃' : '⌄'} color={theme.textSecondary} size={13} />
            </Pressable>
            {showDone && completed.map(todoRow)}
          </>}
        </View>
        {!!recent.length && <View style={card}>
          <View style={[styles.sectionHead, styles.between]}>
            <Text style={[pageStyles.sectionTitle, { color: theme.text }]}>最近笔记</Text>
            <Pressable accessibilityRole="button" onPress={() => router.navigate('/notes')} hitSlop={8}><Text style={{ color: theme.accent }}>全部笔记</Text></Pressable>
          </View>
          {recent.map(note => <Pressable key={note.id} accessibilityRole="button" onPress={() => openNote(note.id)}
            style={[styles.row, styles.disclosure, { borderTopColor: theme.border }]}>
            <Text style={[styles.item, styles.flex, { color: theme.text }]} numberOfLines={1}>{note.title}</Text>
            <Text style={{ color: theme.textSecondary }}>{note.tag}　›</Text>
          </Pressable>)}
        </View>}
      </>}
    </ScrollView>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', padding: 16, gap: 16 },
  day: { gap: 6, paddingVertical: 6 },
  date: { fontSize: 14, fontWeight: '500' },
  heading: { fontSize: 32, lineHeight: 42, fontFamily: Fonts.rounded, fontWeight: '700' },
  card: { ...pageStyles.card, overflow: 'hidden' },
  sectionHead: { paddingHorizontal: 16, paddingVertical: 14, flexDirection: 'row', gap: 8, alignItems: 'center' },
  between: { justifyContent: 'space-between' },
  hint: { ...pageStyles.caption, paddingHorizontal: 16, paddingBottom: 16 },
  capture: { ...pageStyles.card, minHeight: 54, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 5 },
  input: { flex: 1, fontSize: 16, paddingVertical: 10 },
  add: { minHeight: 44, minWidth: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 50, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 5 },
  rowTitle: { flex: 1, minHeight: 44, justifyContent: 'center', paddingVertical: 8 },
  item: { fontSize: 16, lineHeight: 23 },
  iconButton: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  disclosure: { paddingHorizontal: 16, justifyContent: 'space-between' },
});
