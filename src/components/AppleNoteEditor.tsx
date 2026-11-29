import { requireOptionalNativeModule } from 'expo';
import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { usePathname } from 'expo-router';
import React, { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import {
  Alert,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { NOTE_TAGS, type NoteItem, type NoteTag } from '@/db/database';
import { useTheme } from '@/hooks/use-theme';

export type NoteBlockType = 'body' | 'h1' | 'h2' | 'todo' | 'bullet' | 'quote' | 'image';

export interface NoteBlock {
  id: string;
  type: NoteBlockType;
  text: string;
  checked?: boolean;
  uri?: string;
}

let blockCounter = 0;
function nextBlockId(): string {
  blockCounter += 1;
  return `blk_${Date.now()}_${blockCounter}`;
}

export function parseContentToBlocks(content: string): NoteBlock[] {
  if (!content || !content.trim()) {
    return [{ id: nextBlockId(), type: 'body', text: '' }];
  }
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: NoteBlock[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      blocks.push({
        id: nextBlockId(),
        type: 'image',
        text: imgMatch[1] === '图片' ? '' : imgMatch[1],
        uri: imgMatch[2].trim(),
      });
      continue;
    }

    const todoMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (todoMatch) {
      blocks.push({
        id: nextBlockId(),
        type: 'todo',
        checked: todoMatch[1].toLowerCase() === 'x',
        text: todoMatch[2],
      });
      continue;
    }

    const h1Match = line.match(/^#\s+(.*)$/);
    if (h1Match) {
      blocks.push({ id: nextBlockId(), type: 'h1', text: h1Match[1] });
      continue;
    }

    const h2Match = line.match(/^#{2,3}\s+(.*)$/);
    if (h2Match) {
      blocks.push({ id: nextBlockId(), type: 'h2', text: h2Match[1] });
      continue;
    }

    const bulletMatch = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bulletMatch) {
      blocks.push({ id: nextBlockId(), type: 'bullet', text: bulletMatch[1] });
      continue;
    }

    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      blocks.push({ id: nextBlockId(), type: 'quote', text: quoteMatch[1] });
      continue;
    }

    blocks.push({ id: nextBlockId(), type: 'body', text: line });
  }

  return blocks.length > 0 ? blocks : [{ id: nextBlockId(), type: 'body', text: '' }];
}

export function serializeBlocksToContent(blocks: NoteBlock[]): string {
  const lines: string[] = [];
  for (const b of blocks) {
    if (b.type === 'image') {
      if (b.uri) {
        lines.push(`![${b.text.trim() || '图片'}](${b.uri})`);
      }
      continue;
    }
    if (b.type === 'h1') {
      lines.push(b.text.trim() ? `# ${b.text}` : '');
    } else if (b.type === 'h2') {
      lines.push(b.text.trim() ? `## ${b.text}` : '');
    } else if (b.type === 'todo') {
      lines.push(`- [${b.checked ? 'x' : ' '}] ${b.text}`);
    } else if (b.type === 'bullet') {
      lines.push(`- ${b.text}`);
    } else if (b.type === 'quote') {
      lines.push(`> ${b.text}`);
    } else {
      lines.push(b.text);
    }
  }
  return lines.join('\n').trim();
}

export function extractNotePreview(content: string): { summary: string; firstImageUri: string | null } {
  let firstImageUri: string | null = null;
  const textParts: string[] = [];
  for (const raw of content.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const imgMatch = line.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      if (!firstImageUri) firstImageUri = imgMatch[2].trim();
      continue;
    }
    const cleaned = line
      .replace(/^#{1,3}\s+/, '')
      .replace(/^[-*]\s+\[[ xX]\]\s*/, '☐ ')
      .replace(/^[-*•]\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (cleaned) textParts.push(cleaned);
    if (textParts.length >= 2) break;
  }
  return {
    summary: textParts.join(' · ') || (firstImageUri ? '[图片]' : '无附加文本'),
    firstImageUri,
  };
}

function formatFullDate(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface AppleNoteEditorProps {
  visible: boolean;
  note: NoteItem | null;
  defaultTag: NoteTag;
  onSaveDraft: (payload: {
    id: number | null;
    title: string;
    content: string;
    tag: NoteTag;
  }) => Promise<NoteItem | null>;
  onClose: () => void;
  onSendToAgent?: (note: NoteItem) => void;
  onSaveToMemory?: (note: NoteItem) => void;
  onTogglePin?: (note: NoteItem) => void;
  onDelete?: (note: NoteItem) => void;
}

export function AppleNoteEditor({
  visible,
  note,
  defaultTag,
  onSaveDraft,
  onClose,
  onSendToAgent,
  onSaveToMemory,
  onTogglePin,
  onDelete,
}: AppleNoteEditorProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const pathname = usePathname();

  const [currentNoteId, setCurrentNoteId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [tag, setTag] = useState<NoteTag>(defaultTag);
  const [blocks, setBlocks] = useState<NoteBlock[]>([]);
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [showFormatPanel, setShowFormatPanel] = useState(false);
  const [showTagPicker, setShowTagPicker] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [zoomImageUri, setZoomImageUri] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');

  const inputRefs = useRef<Record<string, React.ComponentRef<typeof TextInput> | null>>({});
  const titleRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const dirtyRef = useRef(false);
  const savingPromiseRef = useRef<Promise<NoteItem | null> | null>(null);
  const latestNoteRef = useRef<NoteItem | null>(note);

  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardVisible(true),
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardVisible(false),
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Initialize editor state when opened
  useEffect(() => {
    if (!visible) return;
    latestNoteRef.current = note;
    setCurrentNoteId(note?.id ?? null);
    setTitle(note?.title ?? '');
    setTag(note?.tag ?? defaultTag);
    const parsed = parseContentToBlocks(note?.content ?? '');
    setBlocks(parsed);
    setActiveBlockId(parsed[0]?.id ?? null);
    setShowFormatPanel(false);
    setShowTagPicker(false);
    setSaveState('idle');
    dirtyRef.current = false;

    if (!note) {
      const timer = setTimeout(() => titleRef.current?.focus(), 220);
      return () => clearTimeout(timer);
    }
  }, [defaultTag, note, visible]);

  const persistNow = useCallback(async (): Promise<NoteItem | null> => {
    const serialized = serializeBlocksToContent(blocks);
    const cleanTitle = title.trim();
    if (!cleanTitle && !serialized) {
      return latestNoteRef.current;
    }
    setSaveState('saving');
    const p = onSaveDraft({
      id: currentNoteId,
      title: cleanTitle,
      content: serialized,
      tag,
    });
    savingPromiseRef.current = p;
    try {
      const saved = await p;
      if (saved) {
        setCurrentNoteId(saved.id);
        latestNoteRef.current = saved;
      }
      dirtyRef.current = false;
      setSaveState('saved');
      return saved;
    } catch {
      setSaveState('idle');
      return latestNoteRef.current;
    } finally {
      savingPromiseRef.current = null;
    }
  }, [blocks, currentNoteId, onSaveDraft, tag, title]);

  // Auto-save debounce (like iOS Notes)
  useEffect(() => {
    if (!visible || !dirtyRef.current) return;
    const timer = setTimeout(() => {
      void persistNow();
    }, 650);
    return () => clearTimeout(timer);
  }, [blocks, persistNow, tag, title, visible]);

  const handleBack = async () => {
    Keyboard.dismiss();
    if (dirtyRef.current) {
      await persistNow();
    } else if (savingPromiseRef.current) {
      await savingPromiseRef.current;
    }
    onClose();
  };

  const onEditorBack = useEffectEvent(() => {
    if (zoomImageUri) setZoomImageUri(null);
    else void handleBack();
  });

  useEffect(() => {
    if (!visible || pathname !== '/notes') return;
    if (Platform.OS === 'web') {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape' && !event.defaultPrevented) onEditorBack();
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onEditorBack();
      return true;
    });
    return () => sub.remove();
  }, [pathname, visible]);

  const handleDone = async () => {
    Keyboard.dismiss();
    setShowFormatPanel(false);
    if (dirtyRef.current) {
      await persistNow();
    }
  };

  const markDirty = () => {
    dirtyRef.current = true;
    setSaveState('idle');
  };

  const focusBlock = (id: string) => {
    setActiveBlockId(id);
    setTimeout(() => {
      inputRefs.current[id]?.focus();
    }, 40);
  };

  const updateBlockText = (id: string, nextText: string) => {
    // Handle Enter key inside structured blocks (todo / bullet / heading / quote)
    if (nextText.includes('\n')) {
      const idx = blocks.findIndex((b) => b.id === id);
      if (idx >= 0) {
        const current = blocks[idx];
        const parts = nextText.split('\n');
        const firstPart = parts[0];
        const restPart = parts.slice(1).join('\n');

        // Pressing Enter on an empty list/todo item exits list mode (exact iOS Notes behavior!)
        if ((current.type === 'todo' || current.type === 'bullet') && !firstPart.trim() && !restPart) {
          markDirty();
          setBlocks((prev) =>
            prev.map((b) => (b.id === id ? { ...b, type: 'body', text: '', checked: undefined } : b)),
          );
          return;
        }

        const nextType: NoteBlockType =
          current.type === 'todo'
            ? 'todo'
            : current.type === 'bullet'
              ? 'bullet'
              : 'body';
        const newBlk: NoteBlock = {
          id: nextBlockId(),
          type: nextType,
          text: restPart,
          checked: nextType === 'todo' ? false : undefined,
        };
        markDirty();
        setBlocks((prev) => {
          const copy = [...prev];
          copy[idx] = { ...copy[idx], text: firstPart };
          copy.splice(idx + 1, 0, newBlk);
          return copy;
        });
        focusBlock(newBlk.id);
        return;
      }
    }

    markDirty();
    setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, text: nextText } : b)));
  };

  const handleKeyPress = (id: string, key: string) => {
    if (key !== 'Backspace') return;
    const idx = blocks.findIndex((b) => b.id === id);
    if (idx < 0) return;
    const cur = blocks[idx];
    if (cur.text.length > 0) return;

    // Backspace on empty formatted block -> revert to body
    if (cur.type !== 'body' && cur.type !== 'image') {
      markDirty();
      setBlocks((prev) =>
        prev.map((b) => (b.id === id ? { ...b, type: 'body', checked: undefined } : b)),
      );
      return;
    }

    // Backspace on empty body block -> remove and focus previous text block
    if (blocks.length > 1 && idx > 0) {
      const prevBlock = blocks[idx - 1];
      markDirty();
      setBlocks((prev) => prev.filter((b) => b.id !== id));
      if (prevBlock && prevBlock.type !== 'image') {
        focusBlock(prevBlock.id);
      }
    }
  };

  const getActiveBlock = (): NoteBlock | undefined => {
    return blocks.find((b) => b.id === activeBlockId) ?? blocks[blocks.length - 1];
  };

  const setActiveBlockType = (nextType: NoteBlockType) => {
    const target = getActiveBlock();
    markDirty();
    if (!target || target.type === 'image') {
      const newBlk: NoteBlock = {
        id: nextBlockId(),
        type: nextType,
        text: '',
        checked: nextType === 'todo' ? false : undefined,
      };
      setBlocks((prev) => [...prev, newBlk]);
      focusBlock(newBlk.id);
      return;
    }
    const resolvedType = target.type === nextType && (nextType === 'todo' || nextType === 'bullet') ? 'body' : nextType;
    setBlocks((prev) =>
      prev.map((b) =>
        b.id === target.id
          ? { ...b, type: resolvedType, checked: resolvedType === 'todo' ? Boolean(b.checked) : undefined }
          : b,
      ),
    );
    focusBlock(target.id);
  };

  const toggleTodoChecked = (id: string) => {
    markDirty();
    setBlocks((prev) =>
      prev.map((b) => (b.id === id ? { ...b, checked: !b.checked } : b)),
    );
  };

  const insertImageBlock = (uri: string) => {
    const imgBlock: NoteBlock = { id: nextBlockId(), type: 'image', text: '', uri };
    const afterBlock: NoteBlock = { id: nextBlockId(), type: 'body', text: '' };
    markDirty();
    setBlocks((prev) => {
      const idx = prev.findIndex((b) => b.id === activeBlockId);
      const insertAt = idx >= 0 ? idx + 1 : prev.length;
      const copy = [...prev];
      copy.splice(insertAt, 0, imgBlock, afterBlock);
      return copy;
    });
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 120);
  };

  const removeBlock = (id: string) => {
    markDirty();
    setBlocks((prev) => {
      const next = prev.filter((b) => b.id !== id);
      return next.length > 0 ? next : [{ id: nextBlockId(), type: 'body', text: '' }];
    });
  };

  const pasteImageFromClipboard = async () => {
    try {
      const hasImg = await Clipboard.hasImageAsync();
      if (!hasImg) {
        Alert.alert('剪贴板暂无图片', '可先在系统相册中「拷贝照片」，再点此按钮粘贴。');
        return;
      }
      const img = await Clipboard.getImageAsync({ format: 'jpeg', jpegQuality: 0.72 });
      if (img?.data) {
        const dataUri = img.data.startsWith('data:')
          ? img.data
          : `data:image/jpeg;base64,${img.data}`;
        insertImageBlock(dataUri);
      }
    } catch (err) {
      Alert.alert('粘贴图片失败', err instanceof Error ? err.message : String(err));
    }
  };

  const pickImageFromSource = async (source: 'library' | 'camera') => {
    if (!requireOptionalNativeModule('ExponentImagePicker')) {
      Alert.alert(
        '需要安装 Build 3 IPA',
        '当前手机安装的 Build 2 尚未内置系统相册模块，升级到 Build 3 IPA 后即可直接选相册照片或拍照。',
      );
      return;
    }

    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ImagePicker = require('expo-image-picker') as typeof import('expo-image-picker');

      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert('需要相机权限', '请在 iPhone 设置中允许 MyPersonalApp 访问相机。');
          return;
        }
        const res = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          quality: 0.72,
          base64: true,
        });
        if (res.canceled || !res.assets?.[0]) return;
        const asset = res.assets[0];
        const uri = asset.base64
          ? `data:${asset.mimeType || 'image/jpeg'};base64,${asset.base64}`
          : asset.uri;
        insertImageBlock(uri);
        return;
      }

      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert('需要相册权限', '请在 iPhone 设置中允许 MyPersonalApp 访问照片。');
        return;
      }
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: 6,
        quality: 0.72,
        base64: true,
      });
      if (res.canceled || !res.assets?.length) return;
      for (const asset of res.assets) {
        const uri = asset.base64
          ? `data:${asset.mimeType || 'image/jpeg'};base64,${asset.base64}`
          : asset.uri;
        insertImageBlock(uri);
      }
    } catch (err) {
      Alert.alert('选择图片失败', err instanceof Error ? err.message : String(err));
    }
  };

  const handleInsertImage = () => {
    Keyboard.dismiss();
    const hasNativePicker = Boolean(requireOptionalNativeModule('ExponentImagePicker'));
    if (hasNativePicker) {
      Alert.alert('插入图片', undefined, [
        { text: '从相册选择照片', onPress: () => void pickImageFromSource('library') },
        { text: '拍照', onPress: () => void pickImageFromSource('camera') },
        { text: '从剪贴板粘贴图片', onPress: () => void pasteImageFromClipboard() },
        { text: '取消', style: 'cancel' },
      ]);
    } else {
      Alert.alert(
        '插入图片',
        '当前 IPA（Build 2）尚未包含原生相册模块，升级到 Build 3 后可直接打开系统相册。你也可以先在相册「拷贝照片」后直接粘贴：',
        [
          { text: '从剪贴板粘贴图片', onPress: () => void pasteImageFromClipboard() },
          { text: '取消', style: 'cancel' },
        ],
      );
    }
  };

  const handleMoreMenu = async () => {
    Keyboard.dismiss();
    const saved = dirtyRef.current ? await persistNow() : latestNoteRef.current;
    const buttons: { text: string; style?: 'default' | 'cancel' | 'destructive'; onPress?: () => void }[] = [];

    if (saved && onSendToAgent) {
      buttons.push({
        text: '✦ 发给个人 Agent 执行',
        onPress: () => {
          onClose();
          onSendToAgent(saved);
        },
      });
    }
    if (saved && onSaveToMemory) {
      buttons.push({
        text: '🧠 存入长期记忆',
        onPress: () => onSaveToMemory(saved),
      });
    }
    if (saved && onTogglePin) {
      buttons.push({
        text: saved.pinned ? '取消置顶' : '📌 置顶此备忘录',
        onPress: () => onTogglePin(saved),
      });
    }
    buttons.push({
      text: `切换分类（当前：${tag}）`,
      onPress: () => setShowTagPicker((v) => !v),
    });
    if (saved && onDelete) {
      buttons.push({
        text: '删除备忘录',
        style: 'destructive',
        onPress: () => {
          onClose();
          onDelete(saved);
        },
      });
    }
    buttons.push({ text: '取消', style: 'cancel' });

    Alert.alert(title.trim() || '备忘录操作', undefined, buttons);
  };

  if (!visible) return null;

  const activeBlock = getActiveBlock();
  const activeType = activeBlock?.type ?? 'body';

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: theme.background }]}
      accessibilityViewIsModal
      onAccessibilityEscape={() => zoomImageUri ? setZoomImageUri(null) : void handleBack()}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      {/* iOS Notes Top Navigation Bar */}
      <View
        style={[
          styles.navBar,
          {
            paddingTop: insets.top + 6,
            borderBottomColor: theme.border,
            backgroundColor: theme.background,
          },
        ]}>
        <Pressable
          onPress={() => void handleBack()}
          hitSlop={10}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.backChevron, { color: theme.accent }]}>‹</Text>
          <Text style={[styles.backText, { color: theme.accent }]}>备忘录</Text>
        </Pressable>

        <View style={styles.navRight}>
          {saveState === 'saving' ? (
            <Text style={[styles.saveHint, { color: theme.textSecondary }]}>保存中…</Text>
          ) : saveState === 'saved' ? (
            <Text style={[styles.saveHint, { color: theme.textSecondary }]}>已保存</Text>
          ) : null}

          <Pressable
            onPress={() => void handleMoreMenu()}
            hitSlop={8}
            style={({ pressed }) => [
              styles.circleAction,
              { borderColor: theme.accent, opacity: pressed ? 0.6 : 1 },
            ]}>
            <Text style={[styles.moreDots, { color: theme.accent }]}>⋯</Text>
          </Pressable>

          {keyboardVisible ? (
            <Pressable onPress={() => void handleDone()} hitSlop={8}>
              <Text style={[styles.doneText, { color: theme.accent }]}>完成</Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {/* Full-screen borderless writing canvas */}
      <ScrollView
        ref={scrollRef}
        style={styles.canvas}
        contentContainerStyle={styles.canvasContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive">
        {/* Date + Tag line */}
        <View style={styles.metaRow}>
          <Text style={[styles.metaDate, { color: theme.textSecondary }]}>
            {formatFullDate(note?.updatedAt)}
          </Text>
          <Pressable
            onPress={() => setShowTagPicker((v) => !v)}
            style={[styles.tagPill, { backgroundColor: theme.backgroundElement }]}>
            <Text style={[styles.tagPillText, { color: theme.accent }]}>#{tag}</Text>
          </Pressable>
        </View>

        {showTagPicker ? (
          <View style={styles.tagPickerRow}>
            {NOTE_TAGS.map((t) => {
              const selected = tag === t;
              return (
                <Pressable
                  key={t}
                  onPress={() => {
                    markDirty();
                    setTag(t);
                    setShowTagPicker(false);
                  }}
                  style={[
                    styles.tagOption,
                    {
                      backgroundColor: selected ? theme.accent : theme.backgroundElement,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.tagOptionText,
                      { color: selected ? '#FFFFFF' : theme.textSecondary },
                    ]}>
                    {t}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {/* Borderless large Title */}
        <TextInput
          ref={titleRef}
          value={title}
          onChangeText={(t) => {
            markDirty();
            setTitle(t);
          }}
          placeholder="标题"
          placeholderTextColor={theme.textSecondary}
          returnKeyType="next"
          blurOnSubmit={false}
          onSubmitEditing={() => {
            const first = blocks[0];
            if (first && first.type !== 'image') focusBlock(first.id);
          }}
          style={[styles.titleInput, { color: theme.text }]}
        />

        {/* WYSIWYG Blocks */}
        {blocks.map((blk) => {
          if (blk.type === 'image' && blk.uri) {
            return (
              <View key={blk.id} style={styles.imageBlockWrap}>
                <Pressable
                  onPress={() => setZoomImageUri(blk.uri ?? null)}
                  style={[styles.imageCard, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
                  <Image
                    source={{ uri: blk.uri }}
                    style={styles.blockImage}
                    contentFit="cover"
                    transition={150}
                  />
                  <Pressable
                    onPress={() => removeBlock(blk.id)}
                    hitSlop={8}
                    style={styles.removeImgBtn}>
                    <Text style={styles.removeImgText}>×</Text>
                  </Pressable>
                </Pressable>
                <TextInput
                  value={blk.text}
                  onChangeText={(t) => {
                    markDirty();
                    setBlocks((prev) =>
                      prev.map((b) => (b.id === blk.id ? { ...b, text: t } : b)),
                    );
                  }}
                  placeholder="添加图片说明…"
                  placeholderTextColor={theme.textSecondary}
                  style={[styles.captionInput, { color: theme.textSecondary }]}
                />
              </View>
            );
          }

          if (blk.type === 'todo') {
            return (
              <View key={blk.id} style={styles.todoRow}>
                <Pressable
                  onPress={() => toggleTodoChecked(blk.id)}
                  hitSlop={8}
                  style={[
                    styles.todoCircle,
                    {
                      borderColor: blk.checked ? theme.accent : theme.textSecondary,
                      backgroundColor: blk.checked ? theme.accent : 'transparent',
                    },
                  ]}>
                  {blk.checked ? <Text style={styles.todoCheck}>✓</Text> : null}
                </Pressable>
                <TextInput
                  ref={(el) => {
                    inputRefs.current[blk.id] = el;
                  }}
                  value={blk.text}
                  onFocus={() => setActiveBlockId(blk.id)}
                  onChangeText={(t) => updateBlockText(blk.id, t)}
                  onKeyPress={(e) => handleKeyPress(blk.id, e.nativeEvent.key)}
                  placeholder="待办事项"
                  placeholderTextColor={theme.textSecondary}
                  multiline
                  style={[
                    styles.blockInput,
                    styles.bodyText,
                    {
                      color: blk.checked ? theme.textSecondary : theme.text,
                      textDecorationLine: blk.checked ? 'line-through' : 'none',
                    },
                  ]}
                />
              </View>
            );
          }

          if (blk.type === 'bullet') {
            return (
              <View key={blk.id} style={styles.bulletRow}>
                <Text style={[styles.bulletDot, { color: theme.text }]}>•</Text>
                <TextInput
                  ref={(el) => {
                    inputRefs.current[blk.id] = el;
                  }}
                  value={blk.text}
                  onFocus={() => setActiveBlockId(blk.id)}
                  onChangeText={(t) => updateBlockText(blk.id, t)}
                  onKeyPress={(e) => handleKeyPress(blk.id, e.nativeEvent.key)}
                  placeholder="列表项"
                  placeholderTextColor={theme.textSecondary}
                  multiline
                  style={[styles.blockInput, styles.bodyText, { color: theme.text }]}
                />
              </View>
            );
          }

          if (blk.type === 'quote') {
            return (
              <View
                key={blk.id}
                style={[styles.quoteRow, { borderLeftColor: theme.accent }]}>
                <TextInput
                  ref={(el) => {
                    inputRefs.current[blk.id] = el;
                  }}
                  value={blk.text}
                  onFocus={() => setActiveBlockId(blk.id)}
                  onChangeText={(t) => updateBlockText(blk.id, t)}
                  onKeyPress={(e) => handleKeyPress(blk.id, e.nativeEvent.key)}
                  placeholder="引用内容"
                  placeholderTextColor={theme.textSecondary}
                  multiline
                  style={[styles.blockInput, styles.quoteText, { color: theme.textSecondary }]}
                />
              </View>
            );
          }

          const textStyle =
            blk.type === 'h1'
              ? styles.h1Text
              : blk.type === 'h2'
                ? styles.h2Text
                : styles.bodyText;

          return (
            <TextInput
              key={blk.id}
              ref={(el) => {
                inputRefs.current[blk.id] = el;
              }}
              value={blk.text}
              onFocus={() => setActiveBlockId(blk.id)}
              onChangeText={(t) => updateBlockText(blk.id, t)}
              onKeyPress={(e) => handleKeyPress(blk.id, e.nativeEvent.key)}
              placeholder={blocks.length === 1 && !title ? '开始记录…' : ''}
              placeholderTextColor={theme.textSecondary}
              multiline
              style={[styles.blockInput, textStyle, { color: theme.text }]}
            />
          );
        })}

        {/* Tap empty space below blocks to keep typing seamlessly */}
        <Pressable
          style={styles.emptyTapArea}
          onPress={() => {
            const last = blocks[blocks.length - 1];
            if (last && last.type !== 'image') {
              focusBlock(last.id);
            } else {
              const newBlk: NoteBlock = { id: nextBlockId(), type: 'body', text: '' };
              setBlocks((prev) => [...prev, newBlk]);
              focusBlock(newBlk.id);
            }
          }}
        />
      </ScrollView>

      {/* Inline Aa Format Picker (Apple Notes style) */}
      {showFormatPanel ? (
        <View
          style={[
            styles.formatPanel,
            { backgroundColor: theme.backgroundElement, borderTopColor: theme.border },
          ]}>
          {(
            [
              { type: 'h1' as NoteBlockType, label: '大标题' },
              { type: 'h2' as NoteBlockType, label: '小标题' },
              { type: 'body' as NoteBlockType, label: '正文' },
              { type: 'quote' as NoteBlockType, label: '引用' },
            ] as const
          ).map((opt) => {
            const isSelected = activeType === opt.type;
            return (
              <Pressable
                key={opt.type}
                onPress={() => setActiveBlockType(opt.type)}
                style={[
                  styles.formatChip,
                  { backgroundColor: isSelected ? theme.accent : theme.background },
                ]}>
                <Text
                  style={[
                    styles.formatChipText,
                    { color: isSelected ? '#FFFFFF' : theme.text },
                  ]}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* iOS Notes Bottom Toolbar */}
      <View
        style={[
          styles.bottomBar,
          {
            backgroundColor: theme.backgroundElement,
            borderTopColor: theme.border,
            paddingBottom: keyboardVisible ? 8 : Math.max(insets.bottom, 10),
          },
        ]}>
        <Pressable
          onPress={() => setShowFormatPanel((v) => !v)}
          style={[
            styles.toolIconBtn,
            showFormatPanel ? { backgroundColor: theme.accentSoft } : undefined,
          ]}>
          <Text style={[styles.toolIconText, { color: showFormatPanel ? theme.accent : theme.text }]}>
            Aa
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setActiveBlockType('todo')}
          style={[
            styles.toolIconBtn,
            activeType === 'todo' ? { backgroundColor: theme.accentSoft } : undefined,
          ]}>
          <Text style={[styles.toolIconText, { color: activeType === 'todo' ? theme.accent : theme.text }]}>
            ☑
          </Text>
        </Pressable>

        <Pressable
          onPress={() => setActiveBlockType('bullet')}
          style={[
            styles.toolIconBtn,
            activeType === 'bullet' ? { backgroundColor: theme.accentSoft } : undefined,
          ]}>
          <Text style={[styles.toolIconText, { color: activeType === 'bullet' ? theme.accent : theme.text }]}>
            •≡
          </Text>
        </Pressable>

        <Pressable onPress={() => void handleInsertImage()} style={styles.toolIconBtn}>
          <Text style={[styles.toolIconText, { color: theme.text }]}>🖼</Text>
        </Pressable>

        {keyboardVisible ? (
          <Pressable
            onPress={() => {
              setShowFormatPanel(false);
              Keyboard.dismiss();
            }}
            style={styles.toolIconBtn}>
            <Text style={[styles.toolIconText, { color: theme.textSecondary }]}>⌄</Text>
          </Pressable>
        ) : null}
      </View>
      {/* Fullscreen Image Viewer (absolute overlay instead of nested Modal for iOS stability) */}
      {zoomImageUri ? (
        <Pressable style={styles.zoomOverlay} onPress={() => setZoomImageUri(null)}>
          <Image source={{ uri: zoomImageUri }} style={styles.zoomImage} contentFit="contain" />
          <Text style={styles.zoomHint}>轻触关闭</Text>
        </Pressable>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  backChevron: {
    fontSize: 30,
    lineHeight: 30,
    fontWeight: '400',
    marginTop: -2,
  },
  backText: {
    fontSize: 17,
    fontWeight: '500',
  },
  navRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  saveHint: {
    fontSize: 12,
  },
  circleAction: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moreDots: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 16,
  },
  doneText: {
    fontSize: 17,
    fontWeight: '600',
  },
  canvas: {
    flex: 1,
  },
  canvasContent: {
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 40,
    flexGrow: 1,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 10,
  },
  metaDate: {
    fontSize: 12,
  },
  tagPill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  tagPillText: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  tagPickerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  tagOption: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  tagOptionText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  titleInput: {
    fontSize: 25,
    fontWeight: '700',
    lineHeight: 32,
    paddingVertical: 4,
    marginBottom: 8,
  },
  blockInput: {
    flex: 1,
    paddingVertical: 3,
    paddingHorizontal: 0,
  },
  bodyText: {
    fontSize: 16.5,
    lineHeight: 24,
  },
  h1Text: {
    fontSize: 21,
    fontWeight: '700',
    lineHeight: 28,
    marginTop: 6,
  },
  h2Text: {
    fontSize: 18,
    fontWeight: '700',
    lineHeight: 25,
    marginTop: 4,
  },
  quoteRow: {
    borderLeftWidth: 3,
    paddingLeft: 12,
    marginVertical: 4,
  },
  quoteText: {
    fontSize: 15.5,
    lineHeight: 22,
    fontStyle: 'italic',
  },
  todoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 2,
  },
  todoCircle: {
    width: 21,
    height: 21,
    borderRadius: 11,
    borderWidth: 1.6,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  todoCheck: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingVertical: 1,
  },
  bulletDot: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    marginTop: 2,
  },
  imageBlockWrap: {
    marginVertical: 8,
  },
  imageCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  blockImage: {
    width: '100%',
    height: 220,
  },
  removeImgBtn: {
    position: 'absolute',
    top: 8,
    right: 8,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(0,0,0,0.62)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeImgText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    lineHeight: 19,
  },
  captionInput: {
    fontSize: 13,
    paddingTop: 5,
    paddingHorizontal: 2,
  },
  emptyTapArea: {
    minHeight: 180,
    flex: 1,
  },
  formatPanel: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  formatChip: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 7,
    alignItems: 'center',
  },
  formatChipText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 8,
    paddingHorizontal: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolIconBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolIconText: {
    fontSize: 17,
    fontWeight: '600',
  },
  zoomOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 99,
    backgroundColor: 'rgba(0,0,0,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  zoomImage: {
    width: '100%',
    height: '80%',
  },
  zoomHint: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    marginTop: 12,
  },
});
