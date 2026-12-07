import { requireOptionalNativeModule } from 'expo';
import { useFocusEffect, useRouter } from 'expo-router';
import type { SharePayload } from 'expo-sharing';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSendShared } from '@/components/chat-workspace';
import { PageHeader, pageStyles } from '@/components/page-header';
import type { DraftFile } from '@/db/chat-attachments';
import { saveSharedNote } from '@/db/shared-notes';
import { useTheme } from '@/hooks/use-theme';

function getSharingModule(): typeof import('expo-sharing') | null {
  try {
    if (!requireOptionalNativeModule('ExpoSharing')) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-sharing') as typeof import('expo-sharing');
  } catch {
    return null;
  }
}

function sharedFiles(items: SharePayload[]): DraftFile[] {
  return items.filter(item => item.shareType !== 'url' && item.shareType !== 'text').map(item => {
    if (!item.value.startsWith('file://')) throw new Error('分享的文件暂时不可读，请重新分享');
    return { uri: item.value, name: decodeURIComponent(item.value.split('/').pop() || '附件'),
      type: item.mimeType || 'application/octet-stream' };
  });
}

export default function IncomingShare() {
  const theme = useTheme();
  const router = useRouter();
  const send = useSendShared();
  const [items, setItems] = useState<SharePayload[]>([]);
  const [instruction, setInstruction] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const last = useRef('');
  useFocusEffect(useCallback(() => {
    const refresh = () => {
      try {
        const sharing = getSharingModule();
        if (!sharing) {
          setError('当前安装包暂不支持系统分享扩展，安装 Build 4 IPA 后可用。');
          return;
        }
        const value = sharing.getSharedPayloads();
        const key = JSON.stringify(value);
        if (last.current !== key) { last.current = key; setItems(value); setInstruction(''); setError(''); }
      } catch { setError('无法读取分享内容。请确认安装包保留了分享扩展和 App Groups 权限。'); }
    };
    refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => sub.remove();
  }, []));

  const submit = async (action: 'note' | 'agent') => {
    if (locked.current || !items.length) return;
    const sharing = getSharingModule();
    if (!sharing) {
      setError('当前安装包暂不支持系统分享扩展，安装 Build 4 IPA 后可用。');
      return;
    }
    locked.current = true; setBusy(true); setError('');
    const snapshot = JSON.stringify(items);
    try {
      const files = sharedFiles(items);
      const text = items.filter(item => item.shareType === 'url' || item.shareType === 'text').map(i => i.value).join('\n');
      const body = [instruction.trim(), text].filter(Boolean).join('\n\n');
      let noteId: number | undefined;
      if (action === 'note') noteId = (await saveSharedNote(body, files)).id;
      else if (!await send(body || '请查看分享的附件。', files)) { setError('暂未发送。请检查 Agent 连接，或等上一条回复完成后重试。'); return; }
      if (JSON.stringify(sharing.getSharedPayloads()) !== snapshot) return;
      sharing.clearSharedPayloads();
      last.current = ''; setItems([]);
      if (noteId) router.replace({ pathname: '/notes', params: { noteId: String(noteId) } });
      else router.replace('/');
    } catch (err) { setError(err instanceof Error ? err.message : '处理失败，请重试'); }
    finally { locked.current = false; setBusy(false); }
  };

  return <View style={{ flex: 1, backgroundColor: theme.background }}>
    <PageHeader title="分享给个人助手" onBack={() => router.replace('/')} />
    <ScrollView contentContainerStyle={pageStyles.content} keyboardShouldPersistTaps="handled">
      {items.map((item, i) => <Text key={i} numberOfLines={3} style={{ color: theme.text }}>
        {item.shareType === 'url' || item.shareType === 'text' ? item.value : item.value.split('/').pop()}
      </Text>)}
      {!items.length && !error && <Text style={{ color: theme.textSecondary }}>暂无分享内容</Text>}
      {!!items.length && <TextInput value={instruction} onChangeText={setInstruction} editable={!busy} multiline
        placeholder="补充说明（可选）" placeholderTextColor={theme.textSecondary}
        style={[pageStyles.field, { padding: 12, color: theme.text, borderColor: theme.border }]} />}
      {(['agent','note'] as const).map(action => <Pressable key={action} disabled={busy || !items.length}
        accessibilityRole="button" onPress={() => void submit(action)}
        style={[pageStyles.card, { padding: 14, borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
        <Text style={{ color: theme.accent }}>{action === 'agent' ? '交给 Agent' : '存为笔记'}</Text>
      </Pressable>)}
      {busy && <ActivityIndicator color={theme.accent} />}
      {!!error && <Text style={{ color: theme.danger }}>{error}</Text>}
    </ScrollView>
  </View>;
}
