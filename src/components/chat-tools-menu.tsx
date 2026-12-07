import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { AgentNode } from '@/components/chat-sidebar';
import { NavIcon } from '@/components/nav-icon';
import { listAgentModels, updateAgentConfig, type AgentModel, type AgentStatus } from '@/db/agent-client';
import type { BridgeConfig } from '@/db/bridge-client';
import type { AttachmentKind, DraftFile } from '@/db/chat-attachments';
import { useTheme } from '@/hooks/use-theme';

const effortLabels: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '超高' };

export function AttachmentChip({ file, disabled, onRemove }: { file: DraftFile; disabled: boolean; onRemove: () => void }) {
  const theme = useTheme();
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!file.file || !file.type.startsWith('image/')) return;
    const url = URL.createObjectURL(file.file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const uri = file.uri || preview;
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityLabel={'移除附件 ' + file.name}
    onPress={onRemove} style={[styles.chip, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
    {uri && file.type.startsWith('image/')
      ? <Image source={{ uri }} style={{ width: 34, height: 34, borderRadius: 6 }} />
      : <NavIcon name="doc" fallback="▤" size={18} color={theme.textSecondary} />}
    <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text }}>{file.name}</Text>
    <Text style={{ color: theme.textSecondary }}>×</Text>
  </Pressable>;
}

export function shortModelLabel(label: string) {
  if (label === 'gemini-pro-orchestrator') return '编排 Carbon';
  return label
    .replace(/^Gemini[ -](?:\d+(?:\.\d+)*|Pro)[ -]|^Claude[ -]/i, '')
    .replace(/^Orchestrator/i, '编排')
    .replace(/^GPT-OSS[ -]/i, 'OSS ')
    .replace(/(?:\s*\(|-)(low|medium|high|xhigh)\)?$/i,
      (_, tier: string) => ' · ' + effortLabels[tier.toLowerCase()])
    .replace(/(\d)-(?=\d)/g, '$1.')
    .replace(/[()-]/g, ' ')
    .replace(/\s+/g, ' ').trim()
    .replace(/\b[a-z]/g, c => c.toUpperCase());
}

export type ChatPanel = 'tools' | 'models' | null;

export function ChatToolsMenu({ config, current, onSaved, onPick, panel, setPanel, activeNode = 'cloud', onSwitchNode }: {
  config: BridgeConfig; current: string; onSaved: (status: AgentStatus) => void; onPick: (kind: AttachmentKind) => void;
  panel: ChatPanel; setPanel: (panel: ChatPanel) => void;
  activeNode?: AgentNode; onSwitchNode?: (node: AgentNode) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const visible = panel !== null;
  const showModels = panel === 'models';
  const pendingPicker = useRef<AttachmentKind | null>(null);
  const [models, setModels] = useState<AgentModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const fetchedAt = useRef(0);
  const saveLock = useRef(false);
  const { url, token } = config;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    listAgentModels({ url, token }).then(({ models: items }) => {
      if (!active) return;
      setModels(items);
      fetchedAt.current = Date.now();
    }).catch(e => {
      if (active) setError(e instanceof Error ? e.message : '无法读取模型列表');
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [url, token, revision]);

  useEffect(() => {
    if (!visible) return;
    Keyboard.dismiss();
    setSearch('');
    if (fetchedAt.current && Date.now() - fetchedAt.current > 300000) setRevision(n => n + 1);
  }, [visible]);

  async function choose(slug: string) {
    if (saveLock.current) return;
    if (slug === current) { setPanel(null); return; }
    saveLock.current = true;
    setSaving(slug);
    setError('');
    try {
      const status = await updateAgentConfig(config, { default_model: slug });
      if (status.default_model !== slug) throw new Error('Agent 未确认模型切换，请重试');
      onSaved(status);
      setPanel(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : '模型切换失败，请重试');
    } finally {
      saveLock.current = false;
      setSaving('');
    }
  }

  const currentLabel = models.find(m => m.slug === current)?.label ?? current;
  const query = search.trim().toLowerCase();
  const matches = models.filter(m => (m.label + ' ' + m.slug).toLowerCase().includes(query))
    .sort((a, b) => Number(b.slug === current) - Number(a.slug === current));
  const close = () => { if (!saveLock.current) setPanel(null); };
  function pick(kind: AttachmentKind) {
    setPanel(null);
    if (Platform.OS === 'ios') pendingPicker.current = kind;
    else onPick(kind);
  }
  function afterDismiss() {
    const kind = pendingPicker.current;
    pendingPicker.current = null;
    if (kind) onPick(kind);
  }

  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="聊天工具" onPress={() => setPanel('tools')}
      style={({ pressed }) => [styles.trigger, { backgroundColor: pressed ? theme.backgroundSelected : theme.backgroundElement, borderColor: theme.border }]}>
      <NavIcon name="plus" fallback="＋" size={21} color={theme.text} />
    </Pressable>
    <Modal visible={visible} transparent animationType="slide" onDismiss={afterDismiss} onRequestClose={close}>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.sheet, { backgroundColor: theme.backgroundElement, paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={{ fontSize: 18, fontWeight: '700', color: theme.text }}>{showModels ? '选择节点与模型' : '聊天工具'}</Text>
            <Pressable accessibilityRole="button" disabled={!!saving} onPress={close} hitSlop={8}>
              <Text style={{ color: theme.accent }}>关闭</Text>
            </Pressable>
          </View>
          {showModels && onSwitchNode && (
            <View style={[styles.nodeTrack, { backgroundColor: theme.backgroundSelected }]}>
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
                    onPress={() => {
                      setPanel(null);
                      onSwitchNode(opt.key);
                    }}
                    style={[
                      styles.nodePill,
                      selected ? { backgroundColor: theme.backgroundElement } : undefined,
                    ]}>
                    <Text
                      numberOfLines={1}
                      style={{
                        fontSize: 13.5,
                        color: selected ? theme.accent : theme.textSecondary,
                        fontWeight: selected ? '700' : '500',
                      }}>
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {!showModels ? <View>
            {([
              ['照片', 'photo', '▧', () => pick('photo')],
              ['文件', 'doc', '▤', () => pick('file')],
              ['选择模型', 'slider.horizontal.3', '☷', () => setPanel('models')],
            ] as const).map(([title, icon, fallback, action]) => <Pressable key={title} accessibilityRole="button"
              accessibilityLabel={title} onPress={action} style={[styles.option, { borderColor: theme.border }]}>
              <NavIcon name={icon} fallback={fallback} size={19} color={theme.textSecondary} />
              <Text style={{ flex: 1, color: theme.text }}>{title}</Text>
              {title === '选择模型' && <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.textSecondary }}>{currentLabel}</Text>}
            </Pressable>)}
          </View> : <>
          <Text style={{ fontSize: 13, color: theme.textSecondary }}>用于接下来启动的聊天回复和任务。</Text>
          <TextInput accessibilityLabel="搜索模型" placeholder="搜索模型" value={search} onChangeText={setSearch}
            autoCorrect={false} autoCapitalize="none" placeholderTextColor={theme.textSecondary}
            style={[styles.search, { borderColor: theme.border, color: theme.text }]} />
          {!!error && <View style={styles.heading}>
            <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: theme.danger }}>{error}</Text>
            <Pressable accessibilityRole="button" onPress={() => setRevision(n => n + 1)} hitSlop={8}>
              <Text style={{ color: theme.accent }}>刷新列表</Text>
            </Pressable>
          </View>}
          {loading && <ActivityIndicator color={theme.accent} />}
          <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            {matches.map(m => <Pressable key={m.slug} accessibilityRole="radio" accessibilityLabel={m.label}
              aria-checked={m.slug === current} accessibilityState={{ checked: m.slug === current, disabled: !!saving }} disabled={!!saving}
              onPress={() => void choose(m.slug)} style={[styles.option, { borderColor: theme.border }]}>
              <Text style={{ flex: 1, color: m.slug === current ? theme.accent : theme.text }}>{m.label}</Text>
              {saving === m.slug ? <ActivityIndicator size="small" color={theme.accent} />
                : m.slug === current && <Text style={{ color: theme.accent }}>✓</Text>}
            </Pressable>)}
            {!loading && !error && !matches.length && <Text style={{ color: theme.textSecondary }}>没有匹配的模型</Text>}
          </ScrollView>
          </>}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  </>;
}

const styles = StyleSheet.create({
  chip: { maxWidth: 210, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 12,
    paddingHorizontal: 9, borderWidth: StyleSheet.hairlineWidth },
  trigger: { height: 44, width: 44, marginBottom: 2, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.48)' },
  sheet: { maxHeight: '80%', padding: 16, gap: 12, borderTopLeftRadius: 24, borderTopRightRadius: 24 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  nodeTrack: { flexDirection: 'row', borderRadius: 12, padding: 3, gap: 3 },
  nodePill: { flex: 1, minHeight: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  search: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  option: { minHeight: 46, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8 },
});
