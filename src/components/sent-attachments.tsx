import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NavIcon } from '@/components/nav-icon';
import type { ChatAttachment } from '@/db/agent-client';
import type { BridgeConfig } from '@/db/bridge-client';
import { useTheme } from '@/hooks/use-theme';

function isImage(file: ChatAttachment) {
  return file.content_type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?)$/i.test(file.filename);
}

function fileUrl(cfg: BridgeConfig, file: ChatAttachment) {
  return cfg.url.replace(/\/+$/, '') + '/api/files/' + encodeURIComponent(file.id);
}

async function readBlob(url: string, token: string, signal: AbortSignal) {
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + token }, signal });
  if (!res.ok) throw new Error(res.status === 404 ? '附件已不存在' : '无法载入附件，请检查连接后重试');
  return res.blob();
}

function Thumbnail({ cfg, file }: { cfg: BridgeConfig; file: ChatAttachment }) {
  const theme = useTheme();
  const url = fileUrl(cfg, file) + '/thumbnail';
  const [webUri, setWebUri] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (Platform.OS !== 'web') return;
    const controller = new AbortController();
    let objectUrl = '';
    setWebUri('');
    async function load() {
      const blob = file.localFile ?? await readBlob(url, cfg.token, controller.signal);
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setWebUri(objectUrl);
      }
    }
    void load().catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url, cfg.token, file.localFile]);
  const source = Platform.OS === 'web' ? { uri: webUri } : file.localUri ? { uri: file.localUri }
    : { uri: url, headers: { Authorization: 'Bearer ' + cfg.token } };
  return <View style={[styles.thumb, { backgroundColor: theme.backgroundElement }]}>
    {failed ? <Text style={{ color: theme.textSecondary }}>{file.filename}</Text>
      : source.uri ? <Image source={source} resizeMode="cover" style={styles.thumb} onError={() => setFailed(true)} />
        : <ActivityIndicator color={theme.accent} />}
  </View>;
}

export function SentAttachments({ cfg, files, onOpen }: {
  cfg: BridgeConfig; files: ChatAttachment[]; onOpen: (f: ChatAttachment) => void;
}) {
  const theme = useTheme();
  return <View style={styles.files}>{files.map(f => {
    const photo = isImage(f);
    return <Pressable key={f.id} accessibilityRole="button" accessibilityLabel={(photo ? '查看大图 ' : '预览文件 ') + f.filename}
      onPress={() => onOpen(f)} style={photo ? styles.photo : [styles.card, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
      {photo ? <Thumbnail cfg={cfg} file={f} /> : <>
        <NavIcon name="doc" fallback="▤" size={21} color={theme.accent} />
        <Text numberOfLines={2} style={{ flexShrink: 1, color: theme.text }}>{f.filename}</Text>
        <NavIcon name="chevron.right" fallback="›" size={14} color={theme.textSecondary} />
      </>}
    </Pressable>;
  })}</View>;
}

async function openNative(cfg: BridgeConfig, file: ChatAttachment, signal: AbortSignal) {
  const { File, Directory, Paths } = require('expo-file-system') as typeof import('expo-file-system');
  let local;
  if (file.localUri) local = new File(file.localUri);
  else {
    const directory = new Directory(Paths.cache, 'chat-previews', file.id.replace(/[^\w-]/g, '_'));
    directory.create({ intermediates: true, idempotent: true });
    const safeName = file.filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '_') || '附件';
    local = await File.downloadFileAsync(fileUrl(cfg, file), new File(directory, safeName), {
      headers: { Authorization: 'Bearer ' + cfg.token }, idempotent: true, signal,
    });
  }
  if (signal.aborted) return;
  if (!await local.canPreview({ mimeType: file.content_type })) throw new Error('系统暂不支持预览这种文件格式');
  if (!signal.aborted) await local.preview({ title: file.filename, mimeType: file.content_type });
}

export function AttachmentPreview({ cfg, file, onClose }: {
  cfg: BridgeConfig; file: ChatAttachment; onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [uri, setUri] = useState('');
  const [contents, setContents] = useState<string | null>(null);
  const [error, setError] = useState('');
  const pdf = /\.pdf$/i.test(file.filename) || file.content_type === 'application/pdf';
  const textFile = /^text\//.test(file.content_type) || /\.(txt|md|json|csv|log|ya?ml|xml)$/i.test(file.filename);
  useEffect(() => {
    const controller = new AbortController();
    const active = () => !controller.signal.aborted;
    let objectUrl = '';
    async function open() {
      if (Platform.OS !== 'web') {
        await openNative(cfg, file, controller.signal);
        if (active()) onClose();
        return;
      }
      const blob = file.localFile ?? await readBlob(fileUrl(cfg, file), cfg.token, controller.signal);
      const text = textFile ? await blob.slice(0, 1024 * 1024).text() : null;
      if (!active()) return;
      objectUrl = URL.createObjectURL(pdf ? blob.slice(0, blob.size, 'application/pdf') : blob);
      setUri(objectUrl);
      setContents(text !== null && blob.size > 1024 * 1024 ? text + '\n…（预览前 1 MB）' : text);
    }
    void open().catch(e => {
      if (!active()) return;
      const reason = e instanceof Error ? e.message : '无法打开附件';
      if (Platform.OS === 'web') setError(reason);
      else { Alert.alert('预览失败', reason); onClose(); }
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [cfg, file, pdf, textFile, onClose]);

  if (Platform.OS !== 'web') return <View pointerEvents="none" style={styles.loading}><ActivityIndicator color={theme.accent} /></View>;
  return <Modal visible onRequestClose={onClose} animationType="fade">
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: theme.background }}>
      <View style={styles.bar}>
        <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontWeight: '600' }}>{file.filename}</Text>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={8}><Text style={{ color: theme.accent }}>关闭</Text></Pressable>
      </View>
      {error ? <Text style={{ padding: 16, color: theme.danger }}>{error}</Text> : !uri ? <ActivityIndicator color={theme.accent} />
        : isImage(file) ? <Image source={{ uri }} resizeMode="contain" accessibilityLabel={'大图 ' + file.filename} style={{ flex: 1 }} />
        : pdf ? <iframe title={file.filename} src={uri} style={{ flex: 1, width: '100%', border: 0 }} />
        : contents !== null ? <ScrollView contentContainerStyle={{ padding: 16 }}><Text selectable style={{ color: theme.text }}>{contents}</Text></ScrollView>
        : <View style={{ padding: 16, gap: 12 }}>
          <Text style={{ color: theme.text }}>浏览器无法预览此格式，可以下载后打开。</Text>
          <a href={uri} download={file.filename}>下载 {file.filename}</a>
        </View>}
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  files: { maxWidth: '88%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6, marginTop: 4 },
  photo: { borderRadius: 14, overflow: 'hidden' },
  thumb: { width: 128, height: 112, justifyContent: 'center', alignItems: 'center' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 9, maxWidth: '100%', minHeight: 48, borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 8 },
  bar: { minHeight: 52, paddingHorizontal: 16, alignItems: 'center', flexDirection: 'row', gap: 12 },
  loading: { position: 'absolute', alignSelf: 'center', top: '45%' },
});
