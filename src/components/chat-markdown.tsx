import * as Clipboard from 'expo-clipboard';
import { Image } from 'expo-image';
import { Fragment, useState } from 'react';
import {
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useColorScheme,
  View,
} from 'react-native';

import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Segment =
  | { type: 'text'; content: string }
  | { type: 'code'; lang: string; content: string };

type TableAlign = 'left' | 'center' | 'right';

type Block =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'quote'; lines: string[] }
  | { type: 'todo'; checked: boolean; text: string; indent: number }
  | { type: 'bullet'; text: string; indent: number }
  | { type: 'ordered'; marker: string; text: string; indent: number }
  | { type: 'table'; headers: string[]; rows: string[][]; alignments: TableAlign[] }
  | { type: 'image'; alt: string; uri: string }
  | { type: 'paragraph'; text: string };

function normalizeBr(s: string): string {
  return s.replace(/<br\s*\/?>/gi, '\n');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(normalizeBr(cur.trim()));
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(normalizeBr(cur.trim()));
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseTableAlignments(line: string): TableAlign[] {
  return splitTableRow(line).map((c) => {
    if (c.startsWith(':') && c.endsWith(':')) return 'center';
    if (c.endsWith(':')) return 'right';
    return 'left';
  });
}

function splitCodeFences(input: string): Segment[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  const segments: Segment[] = [];
  let textBuf: string[] = [];
  let codeBuf: string[] = [];
  let inCode = false;
  let codeLang = '';

  const flushText = () => {
    if (textBuf.length > 0) {
      segments.push({ type: 'text', content: textBuf.join('\n') });
      textBuf = [];
    }
  };

  const flushCode = () => {
    segments.push({ type: 'code', lang: codeLang, content: codeBuf.join('\n') });
    codeBuf = [];
    codeLang = '';
  };

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*```([^\s`]*)\s*$/);
    if (fenceMatch) {
      if (!inCode) {
        flushText();
        inCode = true;
        codeLang = fenceMatch[1] || '';
      } else {
        flushCode();
        inCode = false;
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
    } else {
      textBuf.push(line);
    }
  }

  if (inCode) {
    flushCode();
  } else {
    flushText();
  }

  return segments;
}

function calcIndentLevel(line: string): number {
  const m = line.match(/^(\s*)/);
  const spaces = (m?.[1] ?? '').replace(/\t/g, '  ').length;
  return Math.min(3, Math.floor(spaces / 2));
}

function parseBlocks(input: string): Block[] {
  const blocks: Block[] = [];
  for (const seg of splitCodeFences(input)) {
    if (seg.type === 'code') {
      blocks.push({ type: 'code', lang: seg.lang, content: seg.content });
      continue;
    }

    const lines = seg.content.split('\n');
    let paraBuf: string[] = [];
    const flushPara = () => {
      if (paraBuf.length > 0) {
        blocks.push({ type: 'paragraph', text: normalizeBr(paraBuf.join('\n')) });
        paraBuf = [];
      }
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        continue;
      }

      // Markdown table: header row + separator row (| --- | --- |)
      if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        flushPara();
        const headers = splitTableRow(line);
        const alignments = parseTableAlignments(lines[i + 1]);
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length) {
          const rowLine = lines[j];
          const rowTrimmed = rowLine.trim();
          if (!rowTrimmed || !rowLine.includes('|') || isTableSeparator(rowLine)) {
            break;
          }
          rows.push(splitTableRow(rowLine));
          j += 1;
        }
        blocks.push({ type: 'table', headers, rows, alignments });
        i = j - 1;
        continue;
      }

      // Horizontal rule (---, ***, ___, - - -)
      if (/^([-*_])(\s*\1){2,}$/.test(trimmed)) {
        flushPara();
        blocks.push({ type: 'hr' });
        continue;
      }

      // Headings: H1 - H6 (# to ######), with optional trailing #
      const headingMatch = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*$/);
      if (headingMatch) {
        flushPara();
        blocks.push({
          type: 'heading',
          level: headingMatch[1].length,
          text: headingMatch[2].trim(),
        });
        continue;
      }

      // Multi-line blockquote
      const quoteMatch = line.match(/^\s*>\s?(.*)$/);
      if (quoteMatch) {
        flushPara();
        const qLines: string[] = [quoteMatch[1]];
        let j = i + 1;
        while (j < lines.length) {
          const nextQ = lines[j].match(/^\s*>\s?(.*)$/);
          if (!nextQ) break;
          qLines.push(nextQ[1]);
          j += 1;
        }
        blocks.push({ type: 'quote', lines: qLines });
        i = j - 1;
        continue;
      }

      // Task list item: - [ ] or - [x]
      const todoMatch = line.match(/^\s*[-*•]\s+\[([ xX])\]\s*(.*)$/);
      if (todoMatch) {
        flushPara();
        blocks.push({
          type: 'todo',
          checked: todoMatch[1].toLowerCase() === 'x',
          text: todoMatch[2],
          indent: calcIndentLevel(line),
        });
        continue;
      }

      // Bullet list item
      const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (bulletMatch) {
        flushPara();
        blocks.push({
          type: 'bullet',
          text: bulletMatch[1],
          indent: calcIndentLevel(line),
        });
        continue;
      }

      // Ordered list item
      const orderedMatch = line.match(/^\s*(\d+[.)])\s+(.+)$/);
      if (orderedMatch) {
        flushPara();
        blocks.push({
          type: 'ordered',
          marker: orderedMatch[1],
          text: orderedMatch[2],
          indent: calcIndentLevel(line),
        });
        continue;
      }

      // Standalone image
      const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
      if (imgMatch) {
        flushPara();
        blocks.push({
          type: 'image',
          alt: imgMatch[1].trim(),
          uri: imgMatch[2].trim(),
        });
        continue;
      }

      paraBuf.push(line);
    }

    flushPara();
  }
  return blocks;
}

const INLINE_TOKEN_RE =
  /(\[[^\]\n]+\]\([^)\n]+\)|`[^`\n]+`|\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*)/g;

function renderInlineNodes(
  text: string,
  baseColor: string,
  linkColor: string,
  codeBg: string,
  codeColor: string,
  fontSize: number,
  extraStyle?: object,
): React.ReactNode[] {
  const parts = text.split(INLINE_TOKEN_RE).filter((p) => p.length > 0);
  return parts.map((part, idx) => {
    // Markdown link: [label](url)
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const label = linkMatch[1];
      const url = linkMatch[2].trim();
      const canOpen = /^https?:\/\//i.test(url);
      return (
        <Text
          key={idx}
          onPress={canOpen ? () => void Linking.openURL(url) : undefined}
          style={[
            extraStyle,
            {
              color: linkColor,
              textDecorationLine: canOpen ? 'underline' : 'none',
            },
          ]}>
          {label}
        </Text>
      );
    }

    // Inline code: `code`
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <Text
          key={idx}
          style={[
            extraStyle,
            {
              fontFamily: Fonts.mono,
              fontSize: Math.max(12.5, fontSize - 2),
              backgroundColor: codeBg,
              color: codeColor,
            },
          ]}>
          {` ${part.slice(1, -1)} `}
        </Text>
      );
    }

    // Bold + Italic: ***text***
    if (part.startsWith('***') && part.endsWith('***') && part.length >= 6) {
      return (
        <Text key={idx} style={[extraStyle, { fontWeight: '700', fontStyle: 'italic', color: baseColor }]}>
          {renderInlineNodes(part.slice(3, -3), baseColor, linkColor, codeBg, codeColor, fontSize, {
            fontWeight: '700',
            fontStyle: 'italic',
          })}
        </Text>
      );
    }

    // Bold: **text** or __text__
    if (
      ((part.startsWith('**') && part.endsWith('**')) ||
        (part.startsWith('__') && part.endsWith('__'))) &&
      part.length >= 4
    ) {
      return (
        <Text key={idx} style={[extraStyle, { fontWeight: '700', color: baseColor }]}>
          {renderInlineNodes(part.slice(2, -2), baseColor, linkColor, codeBg, codeColor, fontSize, {
            fontWeight: '700',
          })}
        </Text>
      );
    }

    // Strikethrough: ~~text~~
    if (part.startsWith('~~') && part.endsWith('~~') && part.length >= 4) {
      return (
        <Text key={idx} style={[extraStyle, { textDecorationLine: 'line-through', color: baseColor }]}>
          {part.slice(2, -2)}
        </Text>
      );
    }

    // Italic: *text*
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
      return (
        <Text key={idx} style={[extraStyle, { fontStyle: 'italic', color: baseColor }]}>
          {part.slice(1, -1)}
        </Text>
      );
    }

    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function InlineText({
  text,
  baseColor,
  linkColor,
  codeBg,
  codeColor,
  fontSize = 15.5,
  lineHeight = 23,
  fontWeight,
  textAlign,
}: {
  text: string;
  baseColor: string;
  linkColor: string;
  codeBg: string;
  codeColor: string;
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: '400' | '500' | '600' | '700';
  textAlign?: TableAlign;
}) {
  return (
    <Text
      selectable
      style={{
        color: baseColor,
        fontSize,
        lineHeight,
        fontWeight: fontWeight ?? '400',
        textAlign,
      }}>
      {renderInlineNodes(text, baseColor, linkColor, codeBg, codeColor, fontSize)}
    </Text>
  );
}

function CodeBlockCard({ lang, content }: { lang: string; content: string }) {
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await Clipboard.setStringAsync(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const cardBg = isDark ? '#16171B' : '#F6F7F9';
  const headerBg = isDark ? '#1E2026' : '#ECEDF1';
  const borderColor = isDark ? '#2B2D35' : '#E2E4E9';
  const labelColor = isDark ? '#9CA3AF' : '#6B7280';
  const codeTextColor = isDark ? '#E5E7EB' : '#1F2937';

  return (
    <View style={[styles.codeCard, { backgroundColor: cardBg, borderColor }]}>
      <View style={[styles.codeHeader, { backgroundColor: headerBg, borderBottomColor: borderColor }]}>
        <Text style={[styles.codeLang, { color: labelColor, fontFamily: Fonts.mono }]}>
          {lang || 'code'}
        </Text>
        <Pressable
          onPress={() => void handleCopy()}
          hitSlop={8}
          style={({ pressed }) => [styles.codeCopyBtn, { opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[styles.codeCopyText, { color: labelColor }]}>
            {copied ? '已复制 ✓' : '复制'}
          </Text>
        </Pressable>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator
        contentContainerStyle={styles.codeBodyScroll}>
        <Text selectable style={[styles.codeText, { color: codeTextColor, fontFamily: Fonts.mono }]}>
          {content}
        </Text>
      </ScrollView>
    </View>
  );
}

const HEADING_SIZES: Record<number, { size: number; lh: number; mt: number }> = {
  1: { size: 21, lh: 29, mt: 8 },
  2: { size: 18.5, lh: 26, mt: 7 },
  3: { size: 16.5, lh: 23, mt: 6 },
  4: { size: 15.5, lh: 22, mt: 5 },
  5: { size: 14.5, lh: 21, mt: 4 },
  6: { size: 14, lh: 20, mt: 4 },
};

export function ChatMarkdown({ content }: { content: string }) {
  const theme = useTheme();
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  const codeBg = isDark ? '#262830' : '#EEF0F4';
  const codeColor = isDark ? '#F3F4F6' : '#1F2937';
  const linkColor = theme.accent;
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const blocks = parseBlocks(content);

  return (
    <>
      <View style={styles.container}>
        {blocks.map((block, idx) => {
          if (block.type === 'code') {
            return <CodeBlockCard key={idx} lang={block.lang} content={block.content} />;
          }

          if (block.type === 'hr') {
            return <View key={idx} style={[styles.hr, { backgroundColor: theme.border }]} />;
          }

          if (block.type === 'heading') {
            const spec = HEADING_SIZES[block.level] ?? HEADING_SIZES[6];
            return (
              <View
                key={idx}
                style={[
                  styles.headingWrap,
                  { marginTop: idx === 0 ? 0 : spec.mt },
                  block.level <= 2
                    ? { borderBottomColor: theme.border, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 4 }
                    : undefined,
                ]}>
                <InlineText
                  text={block.text}
                  baseColor={block.level >= 5 ? theme.textSecondary : theme.text}
                  linkColor={linkColor}
                  codeBg={codeBg}
                  codeColor={codeColor}
                  fontSize={spec.size}
                  lineHeight={spec.lh}
                  fontWeight="700"
                />
              </View>
            );
          }

          if (block.type === 'quote') {
            return (
              <View
                key={idx}
                style={[
                  styles.quoteRow,
                  {
                    borderLeftColor: theme.accent,
                    backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.03)',
                  },
                ]}>
                {block.lines.map((qLine, qIdx) => (
                  <InlineText
                    key={qIdx}
                    text={qLine}
                    baseColor={theme.textSecondary}
                    linkColor={linkColor}
                    codeBg={codeBg}
                    codeColor={codeColor}
                    fontSize={14.5}
                    lineHeight={21}
                  />
                ))}
              </View>
            );
          }

          if (block.type === 'todo') {
            return (
              <View key={idx} style={[styles.listRow, { paddingLeft: 2 + block.indent * 14 }]}>
                <View
                  style={[
                    styles.todoBox,
                    {
                      borderColor: block.checked ? theme.accent : theme.textSecondary,
                      backgroundColor: block.checked ? theme.accent : 'transparent',
                    },
                  ]}>
                  {block.checked ? <Text style={styles.todoCheck}>✓</Text> : null}
                </View>
                <View style={styles.listContent}>
                  <InlineText
                    text={block.text}
                    baseColor={block.checked ? theme.textSecondary : theme.text}
                    linkColor={linkColor}
                    codeBg={codeBg}
                    codeColor={codeColor}
                  />
                </View>
              </View>
            );
          }

          if (block.type === 'bullet') {
            const bulletChar = block.indent === 0 ? '•' : block.indent === 1 ? '◦' : '▪';
            return (
              <View key={idx} style={[styles.listRow, { paddingLeft: 2 + block.indent * 14 }]}>
                <Text style={[styles.bulletMarker, { color: theme.textSecondary }]}>
                  {bulletChar}
                </Text>
                <View style={styles.listContent}>
                  <InlineText
                    text={block.text}
                    baseColor={theme.text}
                    linkColor={linkColor}
                    codeBg={codeBg}
                    codeColor={codeColor}
                  />
                </View>
              </View>
            );
          }

          if (block.type === 'ordered') {
            return (
              <View key={idx} style={[styles.listRow, { paddingLeft: 2 + block.indent * 14 }]}>
                <Text style={[styles.orderedMarker, { color: theme.textSecondary }]}>
                  {block.marker}
                </Text>
                <View style={styles.listContent}>
                  <InlineText
                    text={block.text}
                    baseColor={theme.text}
                    linkColor={linkColor}
                    codeBg={codeBg}
                    codeColor={codeColor}
                  />
                </View>
              </View>
            );
          }

          if (block.type === 'table') {
            const colCount = Math.max(
              block.headers.length,
              ...block.rows.map((r) => r.length),
              1,
            );
            const colWidths = Array.from({ length: colCount }, (_, colIdx) => {
              const headerLen = (block.headers[colIdx] ?? '').replace(/[*`~]/g, '').length;
              const maxRowLen = block.rows.reduce(
                (acc, r) => Math.max(acc, (r[colIdx] ?? '').replace(/[*`~]/g, '').length),
                0,
              );
              const chars = Math.max(headerLen, maxRowLen, 3);
              return Math.min(210, Math.max(76, chars * 11 + 22));
            });
            const headerBg = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)';
            const zebraBg = isDark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.025)';

            return (
              <ScrollView
                key={idx}
                horizontal
                showsHorizontalScrollIndicator
                style={styles.tableScroll}>
                <View style={[styles.tableCard, { borderColor: theme.border }]}>
                  <View
                    style={[
                      styles.tableRow,
                      { backgroundColor: headerBg, borderBottomColor: theme.border },
                    ]}>
                    {Array.from({ length: colCount }, (_, colIdx) => (
                      <View
                        key={colIdx}
                        style={[
                          styles.tableCell,
                          { width: colWidths[colIdx], borderRightColor: theme.border },
                          colIdx === colCount - 1 ? styles.tableCellLast : undefined,
                        ]}>
                        <InlineText
                          text={block.headers[colIdx] ?? ''}
                          baseColor={theme.text}
                          linkColor={linkColor}
                          codeBg={codeBg}
                          codeColor={codeColor}
                          fontSize={13.5}
                          lineHeight={19}
                          fontWeight="700"
                          textAlign={block.alignments[colIdx] ?? 'left'}
                        />
                      </View>
                    ))}
                  </View>
                  {block.rows.map((row, rIdx) => (
                    <View
                      key={rIdx}
                      style={[
                        styles.tableRow,
                        rIdx % 2 === 1 ? { backgroundColor: zebraBg } : undefined,
                        rIdx === block.rows.length - 1
                          ? styles.tableRowLast
                          : { borderBottomColor: theme.border },
                      ]}>
                      {Array.from({ length: colCount }, (_, colIdx) => (
                        <View
                          key={colIdx}
                          style={[
                            styles.tableCell,
                            { width: colWidths[colIdx], borderRightColor: theme.border },
                            colIdx === colCount - 1 ? styles.tableCellLast : undefined,
                          ]}>
                          <InlineText
                            text={row[colIdx] ?? ''}
                            baseColor={theme.text}
                            linkColor={linkColor}
                            codeBg={codeBg}
                            codeColor={codeColor}
                            fontSize={13.5}
                            lineHeight={19}
                            textAlign={block.alignments[colIdx] ?? 'left'}
                          />
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            );
          }

          if (block.type === 'image') {
            return (
              <Pressable
                key={idx}
                onPress={() => setPreviewUri(block.uri)}
                style={[styles.imageCard, { borderColor: theme.border, backgroundColor: codeBg }]}>
                <Image
                  source={{ uri: block.uri }}
                  style={styles.mdImage}
                  contentFit="cover"
                  transition={150}
                />
                {block.alt && block.alt !== '图片' ? (
                  <Text style={[styles.imageCaption, { color: theme.textSecondary }]} numberOfLines={1}>
                    {block.alt}
                  </Text>
                ) : null}
              </Pressable>
            );
          }

          return (
            <View key={idx}>
              <InlineText
                text={block.text}
                baseColor={theme.text}
                linkColor={linkColor}
                codeBg={codeBg}
                codeColor={codeColor}
              />
            </View>
          );
        })}
      </View>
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
  container: {
    gap: 8,
  },
  headingWrap: {
    marginBottom: 1,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  quoteRow: {
    borderLeftWidth: 3,
    paddingLeft: 10,
    paddingVertical: 5,
    paddingRight: 8,
    borderRadius: 4,
    gap: 2,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  todoBox: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  todoCheck: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
  },
  bulletMarker: {
    fontSize: 16,
    lineHeight: 23,
    width: 12,
    textAlign: 'center',
  },
  orderedMarker: {
    fontSize: 14.5,
    lineHeight: 23,
    minWidth: 20,
    fontWeight: '600',
  },
  listContent: {
    flex: 1,
  },
  codeCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    marginVertical: 2,
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: {
    fontSize: 12,
    fontWeight: '600',
  },
  codeCopyBtn: {
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  codeCopyText: {
    fontSize: 12,
    fontWeight: '600',
  },
  codeBodyScroll: {
    padding: 12,
  },
  codeText: {
    fontSize: 13,
    lineHeight: 19,
  },
  tableScroll: {
    marginVertical: 4,
  },
  tableCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableRowLast: {
    borderBottomWidth: 0,
  },
  tableCell: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRightWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  tableCellLast: {
    borderRightWidth: 0,
  },
  imageCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 4,
  },
  mdImage: {
    width: '100%',
    height: 200,
  },
  imageCaption: {
    fontSize: 12,
    paddingHorizontal: 8,
    paddingVertical: 5,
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
