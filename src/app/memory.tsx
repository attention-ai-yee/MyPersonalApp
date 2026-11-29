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
import { editMemoryField, memoryFields, readMemoryField } from '@/db/memory-fields';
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
  const [mode, setMode] = useState<'配置' | '全文'>('配置');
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
      const saved = await saveAgentMemory(doc.config, doc.draft);
      setDoc(prev => prev && sameAgent(prev.config, doc.config) ? { ...prev, saved, draft: saved } : prev);
      setJustSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试');
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  };

  const inputStyle = [styles.input, { backgroundColor: theme.backgroundElement, borderColor: theme.border, color: theme.text }];
  const target = ['/workbench', '/notes', '/explore'].includes(from ?? '') ? from! : '/';
  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.screen, { backgroundColor: theme.background, paddingTop: insets.top }]}>
      <View style={styles.page}>
        <View style={styles.header}>
          <Pressable accessibilityRole="button" accessibilityLabel="返回" hitSlop={8} onPress={() => router.navigate(target as Href)}>
            <Text style={[styles.action, { color: theme.accent }]}>‹ 返回</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={!dirty || loading || saving || conflict} onPress={() => void save()}>
            <Text style={[styles.action, { color: dirty && !loading && !saving && !conflict ? theme.accent : theme.textSecondary }]}>
              {saving ? '保存中…' : '保存'}
            </Text>
          </Pressable>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingBottom: Math.max(24, insets.bottom) }]}>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>长期记忆</Text>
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
            <View style={[styles.modes, { backgroundColor: theme.backgroundElement }]}>
              {(['配置', '全文'] as const).map(item => <Pressable key={item} accessibilityRole="tab"
                accessibilityState={{ selected: mode === item }} onPress={() => setMode(item)}
                style={[styles.mode, mode === item && { backgroundColor: theme.accentSoft }]}>
                <Text style={{ color: mode === item ? theme.accent : theme.textSecondary }}>{item}</Text>
              </Pressable>)}
            </View>
            {mode === '配置' ? memoryFields.map(field => <View key={field} style={styles.group}>
              <Text style={[styles.label, { color: theme.text }]}>{field}</Text>
              <TextInput accessibilityLabel={field} value={readMemoryField(doc.draft, field)} editable={!saving && !loading}
                onChangeText={value => changeDraft(editMemoryField(doc.draft, field, value))} style={inputStyle} />
            </View>) : <View style={styles.group}>
              <Text style={[styles.label, { color: theme.text }]}>memory.md</Text>
              <TextInput accessibilityLabel="长期记忆全文" multiline textAlignVertical="top" autoCapitalize="none"
                editable={!saving && !loading} value={doc.draft} onChangeText={changeDraft} style={[inputStyle, styles.editor]} />
            </View>}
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
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, minHeight: 48 },
  action: { fontSize: 16, fontWeight: '600', paddingVertical: 8 },
  content: { padding: 20, gap: 18 },
  title: { fontSize: 30, fontWeight: '700' },
  modes: { flexDirection: 'row', borderRadius: 12, padding: 3 },
  mode: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 40, borderRadius: 10 },
  label: { fontSize: 15, fontWeight: '600' },
  group: { gap: 8 },
  input: { minHeight: 48, fontSize: 16, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  editor: { minHeight: 280, lineHeight: 22, fontFamily: Fonts.mono },
});
