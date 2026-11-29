import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useOpenTaskChat } from '@/components/chat-workspace';
import { pageStyles } from '@/components/page-header';
import { delegatePriority, getDailyPlan, listDelegatedTasks, type DailyPlan, type DelegatedTask, type PlanNote, type PrioritySuggestion } from '@/db/agent-client';
import { loadBridgeConfig, type BridgeConfig } from '@/db/bridge-client';
import { getAppMetaValue, setAppMetaValue, type NoteItem } from '@/db/database';
import { useTheme } from '@/hooks/use-theme';

const CACHE = 'workbench.daily-plan.v1';

type EditedPriority = { item: PrioritySuggestion; instruction: string; project: string; sentId?: string };
type Edits = Record<string, EditedPriority>;
const stateLabels: Record<DelegatedTask['state'], string> = {
  queued: '已排队', running: '执行中', waiting_approval: '待审批', completed: '已完成', failed: '执行失败', canceled: '已取消',
};
function editKey(item: PrioritySuggestion) {
  return JSON.stringify([item.action, [...item.sources].sort()]);
}

export function localDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function noteInputs(notes: NoteItem[], day: string): PlanNote[] {
  const cutoff = new Date(day + 'T12:00:00');
  cutoff.setDate(cutoff.getDate() - 14);
  return notes.filter(n => n.pinned || (n.tag === '待办' && !n.completedAt) || localDay(new Date(n.updatedAt)) >= localDay(cutoff))
    .filter(n => !(n.tag === '验证' && ['欢迎使用 MyPersonalApp', 'Web 预览模式说明'].includes(n.title)))
    .sort((a, b) => Number(b.pinned && !b.completedAt) - Number(a.pinned && !a.completedAt) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 16).map(n => ({
      id: n.id, tag: n.tag, pinned: n.pinned, completed: !!n.completedAt,
      title: n.title.slice(0, 100), updated: localDay(new Date(n.updatedAt)),
      text: n.content.replace(/!\[([^\]]*)\]\([^\n]*\)/g, '$1').slice(0, 350),
    }));
}

export function DailyPriorities({ notes, day, busy, onAdd }: {
  notes: NoteItem[]; day: string; busy: boolean; onAdd: (title: string) => void;
}) {
  const theme = useTheme();
  const openTaskChat = useOpenTaskChat();
  const model = useRef<{ cfg: BridgeConfig; day: string; edits: Edits; storage: string } | null>(null);
  const lock = useRef(false);
  const [working, setWorking] = useState(false);
  const [edits, setEdits] = useState<Edits>({});
  const [editor, setEditor] = useState<EditedPriority | null>(null);
  const [pickProject, setPickProject] = useState(false);
  const [tasks, setTasks] = useState<DelegatedTask[]>([]);
  const [plan, setPlan] = useState<DailyPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(0);
  const payload = useMemo(() => JSON.stringify(noteInputs(notes, day)), [notes, day]);

  useFocusEffect(useCallback(() => {
    let active = true;
    async function refresh() {
      setLoading(true);
      setMessage('');
      try {
        const cfg = await loadBridgeConfig();
        if (!active) return;
        if (!cfg.url || !cfg.token) {
          model.current = null;
          setEdits({}); setTasks([]); setEditor(null);
          setPlan(null);
          setMessage('先在对话页连接个人 Agent，就能根据最近的工作整理建议。');
          return;
        }
        if (model.current?.cfg.url !== cfg.url || model.current.cfg.token !== cfg.token || model.current.day !== day) {
          const storage = CACHE + '.edits.' + cfg.url;
          const raw = await getAppMetaValue(storage);
          if (!active) return;
          let loaded: Edits = {};
          try {
            const record = raw && JSON.parse(raw);
            if (record?.day === day && record.edits) loaded = record.edits;
          } catch { /* Start with an empty draft list if local storage is damaged. */ }
          model.current = { cfg, day, edits: loaded, storage };
          setEdits(loaded); setTasks([]); setEditor(null);
        }
        const saved = await getAppMetaValue(CACHE);
        if (!active) return;
        let cached = null;
        try { cached = saved ? JSON.parse(saved) : null; } catch { /* Replace invalid cached data. */ }
        setPlan(cached?.url === cfg.url && cached.plan?.day === day && Array.isArray(cached.plan.items) ? cached.plan : null);
        const latest = await getDailyPlan(cfg, day, JSON.parse(payload));
        if (!active) return;
        setPlan(latest);
        if (latest.delegated) setTasks(latest.delegated);
        await setAppMetaValue(CACHE, JSON.stringify({ url: cfg.url, plan: latest }));
      } catch (e) {
        if (active) setMessage(e instanceof Error ? e.message : '暂时无法连接 Agent');
      } finally {
        if (active) setLoading(false);
      }
    }
    const timer = setTimeout(() => { void refresh(); }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [day, payload, retry]));

  const hasActive = tasks.some(t => ['queued', 'running', 'waiting_approval'].includes(t.state));
  useFocusEffect(useCallback(() => {
    if (!hasActive) return;
    let active = true;
    let reading = false;
    const timer = setInterval(async () => {
      const current = model.current;
      if (!current || current.day !== day || reading) return;
      reading = true;
      try {
        const res = await listDelegatedTasks(current.cfg, day);
        if (active && model.current === current) setTasks(res.tasks);
      } catch { /* Keep the last known task state while reconnecting. */ }
      finally { reading = false; }
    }, 3000);
    return () => { active = false; clearInterval(timer); };
  }, [hasActive, day]));

  async function apply(edit: EditedPriority, dispatch: boolean) {
    const current = model.current;
    const instruction = edit.instruction.trim();
    if (!current || current.day !== day || lock.current || !instruction) return;
    lock.current = true;
    setWorking(true); setMessage('');
    const key = editKey(edit.item);
    async function persist(value: EditedPriority) {
      if (!current || model.current !== current) return;
      const next = { ...current.edits, [key]: value };
      await setAppMetaValue(current.storage, JSON.stringify({ day, edits: next }));
      if (model.current === current) { current.edits = next; setEdits(next); }
    }
    try {
      const saved = { ...edit, instruction };
      await persist(saved);
      if (model.current !== current) return;
      if (dispatch) {
        const { task } = await delegatePriority(current.cfg, day, edit.item, instruction, edit.project);
        if (model.current !== current) return;
        setTasks(prev => [task, ...prev.filter(t => t.id !== task.id)]);
        openTaskChat(task.chat_conversation_id || "main_" + task.id, true);
        await persist({ ...saved, sentId: task.id });
      }
      setEditor(null);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '未能保存或提交，请重试');
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  const current = plan?.day === day ? plan : null;
  const items = [...(current?.items ?? [])];
  for (const saved of Object.values(edits)) {
    if (!items.some(i => editKey(i) === editKey(saved.item))) items.push(saved.item);
  }
  if (editor && !items.some(i => editKey(i) === editKey(editor.item))) items.push(editor.item);
  const openTask = (taskId: string) => openTaskChat(tasks.find(t => t.id === taskId)?.chat_conversation_id || 'main_' + taskId);
  return <View style={[styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.accent }]}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={[pageStyles.sectionTitle, { color: theme.text }]}>今天先做什么</Text>
      {loading ? <ActivityIndicator size="small" color={theme.accent} /> :
        <Pressable accessibilityRole="button" onPress={() => setRetry(n => n + 1)} hitSlop={8}>
          <Text style={{ color: theme.accent }}>重新整理</Text>
        </Pressable>}
    </View>
    {loading && !current && <Text style={{ color: theme.textSecondary }}>正在结合近期对话、笔记和项目整理…</Text>}
    {!!message && <Text style={{ color: theme.textSecondary }}>{current ? '显示上次整理的建议。' : ''}{message}</Text>}
    {current && items.length === 0 && !tasks.length && <Text style={{ color: theme.textSecondary }}>近期记录里还没有明确需要你推进的事。</Text>}
    {items.map((item, i) => {
      const key = editKey(item);
      const saved = edits[key] ?? { item, instruction: item.action, project: item.project ?? '' };
      const sentId = saved.sentId || tasks.find(t => t.id === item.taskId)?.id;
      if (sentId && tasks.some(t => t.id === sentId)) return null;
      const editing = editor && editKey(editor.item) === key;
      const existing = notes.find(n => n.tag === '待办' && n.title === saved.instruction);
      return <View key={key} style={[styles.item, { borderColor: theme.border }]}>
        <Text style={[styles.title, { color: theme.text }]}>{i + 1}. {saved.instruction}</Text>
        <Text style={[styles.why, { color: theme.text }]}>{item.why}</Text>
        <Text style={[pageStyles.caption, { color: theme.textSecondary }]}>{item.sources.join('　·　')}</Text>
        {editing && editor ? <>
          <TextInput accessibilityLabel="执行要求" multiline maxLength={2000} editable={!working}
            value={editor.instruction} onChangeText={instruction => setEditor({ ...editor, instruction })}
            style={[styles.field, { color: theme.text, borderColor: theme.border }]} />
          <Pressable accessibilityRole="button" onPress={() => setPickProject(!pickProject)} style={styles.link}>
            <Text style={{ color: theme.accent }}>执行位置：{editor.project || '个人工作区'}　⌄</Text>
          </Pressable>
          {pickProject && <View style={styles.actions}>{['', ...(current?.projects ?? [])].map(project =>
            <Pressable key={project} onPress={() => { setEditor({ ...editor, project }); setPickProject(false); }} style={styles.link}>
              <Text style={{ color: theme.accent }}>{project || '个人工作区'}</Text></Pressable>)}</View>}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={working || !editor.instruction.trim()} onPress={() => void apply(editor, true)}
              style={[styles.primary, { backgroundColor: theme.accent }]}><Text style={{ color: theme.onAccent }}>交给 Agent</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={working || !editor.instruction.trim()} onPress={() => void apply(editor, false)} style={styles.link}>
              <Text style={{ color: theme.accent }}>仅保存</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={working} onPress={() => setEditor(null)} style={styles.link}><Text style={{ color: theme.textSecondary }}>取消</Text></Pressable>
          </View>
        </> : sentId ? <Pressable accessibilityRole="button" onPress={() => openTask(sentId)} style={styles.link}>
          <Text style={{ color: theme.accent }}>进入任务聊天 ›</Text></Pressable> : <>
          <Text style={[pageStyles.caption, { color: theme.textSecondary }]}>执行位置：{saved.project || '个人工作区'}</Text>
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={working || !!editor} onPress={() => void apply(saved, true)}
              style={[styles.primary, { backgroundColor: theme.accent }]}><Text style={{ color: theme.onAccent }}>交给 Agent</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={working || !!editor} onPress={() => { setEditor(saved); setPickProject(false); }} style={styles.link}>
              <Text style={{ color: theme.accent }}>编辑</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={!!existing || busy || working} onPress={() => onAdd(saved.instruction)} style={styles.link}>
              <Text style={{ color: existing ? theme.textSecondary : theme.accent }}>{existing ? existing.completedAt ? '已完成' : '已在待办' : '＋ 加入待办'}</Text></Pressable>
          </View>
        </>}
      </View>;
    })}
    {tasks.map(task => <Pressable accessibilityRole="button" key={task.id} onPress={() => openTask(task.id)}
      style={[styles.item, { borderColor: theme.border }]}>
      <Text style={[styles.title, { color: theme.text }]}>{task.title}</Text>
      <Text style={{ color: theme.accent }}>{stateLabels[task.state]} · 进入任务聊天 ›</Text>
    </Pressable>)}
  </View>;
}

const styles = StyleSheet.create({
  card: { ...pageStyles.card, borderWidth: 1, padding: 16, gap: 10 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 28 },
  item: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 5 },
  title: { fontSize: 17, fontWeight: '600', lineHeight: 24 },
  why: { fontSize: 15, lineHeight: 22 },
  field: { ...pageStyles.field, minHeight: 76, padding: 10, fontSize: 16, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 12, alignItems: 'center', flexWrap: 'wrap' },
  primary: { borderRadius: 10, paddingHorizontal: 14, minHeight: 44, justifyContent: 'center' },
  link: { alignSelf: 'flex-start', paddingVertical: 8 },
});
