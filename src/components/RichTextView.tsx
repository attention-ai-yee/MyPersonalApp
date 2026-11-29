import { Image } from 'expo-image';
import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { Fonts } from '@/constants/theme';

export interface RichTextTheme {
  text: string;
  textSecondary: string;
  accent: string;
  accentSoft: string;
  background: string;
  border: string;
  warningSoft: string;
}

interface RichTextViewProps {
  content: string;
  theme: RichTextTheme;
  compact?: boolean;
  maxBlocks?: number;
  onToggleCheckbox?: (lineIndex: number, nextChecked: boolean) => void;
}

interface InlineToken {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
  highlight?: boolean;
}

const INLINE_RE =
  /(\*\*[^*]+\*\*|~~[^~]+~~|==[^=]+==|`[^`]+`|\*[^*\n]+\*)/g;

function parseInlineTokens(line: string): InlineToken[] {
  const out: InlineToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;

  while ((match = INLINE_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out.push({ text: line.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('**') && raw.endsWith('**')) {
      out.push({ text: raw.slice(2, -2), bold: true });
    } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
      out.push({ text: raw.slice(2, -2), strike: true });
    } else if (raw.startsWith('==') && raw.endsWith('==')) {
      out.push({ text: raw.slice(2, -2), highlight: true });
    } else if (raw.startsWith('`') && raw.endsWith('`')) {
      out.push({ text: raw.slice(1, -1), code: true });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      out.push({ text: raw.slice(1, -1), italic: true });
    } else {
      out.push({ text: raw });
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < line.length) {
    out.push({ text: line.slice(lastIndex) });
  }
  return out.length > 0 ? out : [{ text: line }];
}

function renderInline(
  text: string,
  theme: RichTextTheme,
  baseColor: string,
  baseStyle?: object,
) {
  const tokens = parseInlineTokens(text);
  return (
    <Text style={[{ color: baseColor }, baseStyle]}>
      {tokens.map((tok, i) => (
        <Text
          key={i}
          style={[
            tok.bold ? styles.bold : undefined,
            tok.italic ? styles.italic : undefined,
            tok.strike ? styles.strike : undefined,
            tok.highlight ? { backgroundColor: theme.warningSoft, color: theme.text } : undefined,
            tok.code
              ? {
                  fontFamily: Fonts.mono,
                  backgroundColor: theme.background,
                  color: theme.accent,
                  fontSize: 12.5,
                }
              : undefined,
          ]}>
          {tok.text}
        </Text>
      ))}
    </Text>
  );
}

export function RichTextView({
  content,
  theme,
  compact = false,
  maxBlocks,
  onToggleCheckbox,
}: RichTextViewProps) {
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    if (maxBlocks !== undefined && blocks.length >= maxBlocks) {
      blocks.push(
        <Text key={`more_${i}`} style={[styles.moreText, { color: theme.textSecondary }]}>
          …
        </Text>,
      );
      break;
    }

    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length && !lines[j].trim().startsWith('```')) {
        codeLines.push(lines[j]);
        j += 1;
      }
      blocks.push(
        <View
          key={`code_${i}`}
          style={[
            styles.codeBlock,
            { backgroundColor: theme.background, borderColor: theme.border },
          ]}>
          <Text
            style={[styles.codeText, { color: theme.text, fontFamily: Fonts.mono }]}
            numberOfLines={compact ? 4 : undefined}>
            {codeLines.join('\n') || ' '}
          </Text>
        </View>,
      );
      i = j + 1;
      continue;
    }

    // Empty line
    if (!line.trim()) {
      if (!compact) {
        blocks.push(<View key={`sp_${i}`} style={styles.spacer} />);
      }
      i += 1;
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      const hStyle = level === 1 ? styles.h1 : level === 2 ? styles.h2 : styles.h3;
      blocks.push(
        <View key={`h_${i}`} style={styles.rowBlock}>
          {renderInline(hMatch[2], theme, theme.text, hStyle)}
        </View>,
      );
      i += 1;
      continue;
    }

    // Image block: ![alt](uri)
    const imgMatch = line.trim().match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      const alt = imgMatch[1].trim();
      const uri = imgMatch[2].trim();
      blocks.push(
        <Pressable
          key={`img_${i}`}
          onPress={(e) => {
            e.stopPropagation?.();
            setPreviewUri(uri);
          }}
          style={[styles.imageCard, { borderColor: theme.border, backgroundColor: theme.background }]}>
          <Image
            source={{ uri }}
            style={compact ? styles.imageCompact : styles.imageFull}
            contentFit="cover"
            transition={150}
          />
          {alt && alt !== '图片' ? (
            <Text style={[styles.imageCaption, { color: theme.textSecondary }]} numberOfLines={1}>
              {alt}
            </Text>
          ) : null}
        </Pressable>,
      );
      i += 1;
      continue;
    }

    // Checkbox task item: - [ ] or - [x]
    const todoMatch = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (todoMatch) {
      const lineIdx = i;
      const checked = todoMatch[1].toLowerCase() === 'x';
      const body = todoMatch[2];
      blocks.push(
        <Pressable
          key={`todo_${i}`}
          disabled={!onToggleCheckbox}
          onPress={(e) => {
            e.stopPropagation?.();
            onToggleCheckbox?.(lineIdx, !checked);
          }}
          hitSlop={4}
          style={styles.todoRow}>
          <View
            style={[
              styles.checkbox,
              {
                borderColor: checked ? theme.accent : theme.textSecondary,
                backgroundColor: checked ? theme.accent : 'transparent',
              },
            ]}>
            {checked ? <Text style={styles.checkmark}>✓</Text> : null}
          </View>
          <View style={styles.flex1}>
            {renderInline(
              body,
              theme,
              checked ? theme.textSecondary : theme.text,
              [styles.bodyText, checked ? styles.strike : undefined],
            )}
          </View>
        </Pressable>,
      );
      i += 1;
      continue;
    }

    // Blockquote
    const quoteMatch = line.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      blocks.push(
        <View
          key={`q_${i}`}
          style={[styles.quoteBox, { borderLeftColor: theme.accent, backgroundColor: theme.background }]}>
          {renderInline(quoteMatch[1], theme, theme.textSecondary, styles.bodyText)}
        </View>,
      );
      i += 1;
      continue;
    }

    // Bullet list
    const bulletMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (bulletMatch) {
      blocks.push(
        <View key={`ul_${i}`} style={styles.listRow}>
          <Text style={[styles.bullet, { color: theme.accent }]}>•</Text>
          <View style={styles.flex1}>
            {renderInline(bulletMatch[1], theme, theme.textSecondary, styles.bodyText)}
          </View>
        </View>,
      );
      i += 1;
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\s*(\d+\.)\s+(.+)$/);
    if (olMatch) {
      blocks.push(
        <View key={`ol_${i}`} style={styles.listRow}>
          <Text style={[styles.olNum, { color: theme.accent }]}>{olMatch[1]}</Text>
          <View style={styles.flex1}>
            {renderInline(olMatch[2], theme, theme.textSecondary, styles.bodyText)}
          </View>
        </View>,
      );
      i += 1;
      continue;
    }

    // Normal paragraph line
    blocks.push(
      <View key={`p_${i}`} style={styles.rowBlock}>
        {renderInline(line, theme, theme.textSecondary, styles.bodyText)}
      </View>,
    );
    i += 1;
  }

  return (
    <>
      <View style={styles.container}>{blocks}</View>
      <Modal
        visible={Boolean(previewUri)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewUri(null)}>
        <Pressable style={styles.modalOverlay} onPress={() => setPreviewUri(null)}>
          {previewUri ? (
            <Image source={{ uri: previewUri }} style={styles.modalImage} contentFit="contain" />
          ) : null}
          <Text style={styles.modalCloseHint}>轻触任意处关闭</Text>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { gap: 3 },
  flex1: { flex: 1 },
  rowBlock: {},
  spacer: { height: 5 },
  bodyText: { fontSize: 13.5, lineHeight: 19.5 },
  h1: { fontSize: 17, fontWeight: '800', lineHeight: 23 },
  h2: { fontSize: 15.5, fontWeight: '700', lineHeight: 21 },
  h3: { fontSize: 14.5, fontWeight: '700', lineHeight: 20 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
  moreText: { fontSize: 12, fontWeight: '600' },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  bullet: { fontSize: 14, fontWeight: '800', lineHeight: 19.5 },
  olNum: { fontSize: 13, fontWeight: '700', lineHeight: 19.5, minWidth: 18 },
  todoRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 1 },
  checkbox: {
    width: 17,
    height: 17,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1.5,
  },
  checkmark: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', lineHeight: 13 },
  quoteBox: {
    borderLeftWidth: 3,
    paddingLeft: 9,
    paddingVertical: 4,
    borderRadius: 4,
  },
  codeBlock: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginVertical: 2,
  },
  codeText: { fontSize: 12, lineHeight: 17 },
  imageCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 3,
  },
  imageCompact: {
    width: '100%',
    height: 150,
  },
  imageFull: {
    width: '100%',
    height: 220,
  },
  imageCaption: {
    fontSize: 11.5,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  modalImage: {
    width: '100%',
    height: '80%',
  },
  modalCloseHint: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    marginTop: 12,
  },
});
