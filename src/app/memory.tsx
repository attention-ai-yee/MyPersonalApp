import { ChatMarkdown } from '@/components/chat-markdown';
import { HeaderAction, PageHeader, pageStyles } from '@/components/page-header';
import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text,
  TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Fonts, MaxContentWidth } from '@/constants/theme';
import { getAgentMemory, saveAgentMemory } from '@/db/agent-client';
import { loadBridgeConfig, type BridgeConfig } from '@/db/bridge-client';
import { useTheme } from '@/hooks/use-theme';

type Document = { config: BridgeConfig; saved: string; draft: string };
function sameAgent(a: BridgeConfig, b: BridgeConfig) {
  return a.url === b.url && a.token === b.token;
}

export default function MemoryScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const [doc, setDoc] = useState<Document | null>(null);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [unpaired, setUnpaired] = useState(false);
  const [saving, setSaving] = useState(false);
  const savePending = useRef(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [reload, setReload] = useState(0);

  useFocusEffect(useCallback(() => {
    let active = true;
    setLoading(true);
    setError('');
    setJustSaved(false);
    setConflict(false);
    void (async () => {
      try {
        const config = await loadBridgeConfig();
        if (!active) return;
        const paired = Boolean(config.url && config.token);
        setUnpaired(!paired);
        setDoc(prev => paired && prev && sameAgent(prev.config, config) ? prev : null);
        if (!paired) return;
        const content = await getAgentMemory(config);
        if (active) setDoc(prev => prev && prev.draft !== prev.saved ? prev : { config, saved: content, draft: content });
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : '读取长期记忆失败');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [reload]));

  const dirty = !!doc && doc.draft !== doc.saved;
  const changeDraft = (text: string) => {
    setDoc(prev => prev && { ...prev, draft: text });
    setJustSaved(false);
  };

  const save = async () => {
    if (!doc || !dirty || loading || savePending.current) return;
    savePending.current = true;
    setSaving(true);
    setError('');
    try {
      const latest = await getAgentMemory(doc.config);
      if (latest !== doc.saved) {
        setConflict(true);
        setError('长期记忆已在其他地方更新。请先复制要保留的修改，再载入最新版。');
        return;
      }
      const saved = await saveAgentMemory(doc.config, doc.draft, doc.saved);
      setDoc(prev => prev && sameAgent(prev.config, doc.config) ? { ...prev, saved, draft: saved } : prev);
      setJustSaved(true);
      setEditing(false);
    } catch (err) {
      if (err instanceof Error && err.message.includes('记忆已更新')) setConflict(true);
      setError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  };

  const inputStyle = [styles.input, { backgroundColor: theme.backgroundElement, borderColor: theme.border, color: theme.text }];
  const target = from === '/agent-activity' || from === '/workbench' || from === '/notes' || from === '/explore' ? from : '/';
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.screen, { backgroundColor: theme.background }]}>
      <PageHeader title="长期记忆" onBack={() => router.navigate(target as Href)}
        trailing={editing ? <HeaderAction label={saving ? '保存中…' : '保存'} disabled={!dirty || loading || saving || conflict} onPress={() => void save()} /> : <HeaderAction label="编辑" disabled={!doc || loading} onPress={() => setEditing(true)} />} />
      <View style={styles.page}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[pageStyles.content, { paddingBottom: Math.max(24, insets.bottom) }]}>
          {loading && <ActivityIndicator color={theme.accent} />}
          {unpaired && !loading && <View style={styles.group}>
            <Text style={{ color: theme.textSecondary }}>连接个人 Agent 后，即可配置和编辑长期记忆。</Text>
            <Pressable accessibilityRole="button" onPress={() => router.navigate('/')}><Text style={{ color: theme.accent }}>前往对话页配对</Text></Pressable>
          </View>}
          {!!error && <View style={styles.group}>
            <Text accessibilityLiveRegion="polite" style={{ color: theme.danger }}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={() => {
              if (conflict) setDoc(null);
              setReload(n => n + 1);
            }}><Text style={{ color: theme.accent }}>{conflict ? '放弃本页修改并载入最新版' : '重新读取'}</Text></Pressable>
          </View>}
          {doc && <>
            <Text style={[pageStyles.caption, { color: theme.textSecondary }]}>Agent 会在对话中整理你明确提过的长期偏好和目标。你可以在这里纠正它。</Text>
            {editing ? <TextInput accessibilityLabel="长期记忆全文" multiline textAlignVertical="top" autoCapitalize="none"
              editable={!saving && !loading} value={doc.draft} onChangeText={changeDraft} style={[inputStyle, styles.editor]} />
              : <ChatMarkdown content={doc.saved.trim() || '暂无长期记忆'} />}
            {editing && <Pressable accessibilityRole="button" disabled={saving} onPress={() => {
              changeDraft(doc.saved); setEditing(false); setConflict(false); setError('');
            }}><Text style={{ color: theme.accent }}>取消编辑</Text></Pressable>}
            {(dirty || justSaved) && <Text accessibilityLiveRegion="polite" style={{ color: theme.textSecondary }}>
              {dirty ? '有未保存的修改' : '已保存到个人 Agent'}
            </Text>}
          </>}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  page: { flex: 1, width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  group: { gap: 8 },
  input: { minHeight: 48, fontSize: 16, ...pageStyles.field, padding: 12 },
  editor: { minHeight: 280, lineHeight: 22, fontFamily: Fonts.mono },
});
