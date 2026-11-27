import * as Clipboard from 'expo-clipboard';
import { Fragment, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useColorScheme, View } from 'react-native';

import { Fonts } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Segment =
  | { type: 'text'; content: string }
  | { type: 'code'; lang: string; content: string };

type Block =
  | { type: 'code'; lang: string; content: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'quote'; text: string }
  | { type: 'bullet'; text: string }
  | { type: 'ordered'; marker: string; text: string }
  | { type: 'paragraph'; text: string };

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
        blocks.push({ type: 'paragraph', text: paraBuf.join('\n') });
        paraBuf = [];
      }
    };

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        flushPara();
        continue;
      }

      if (/^([-*_])\1{2,}$/.test(trimmed)) {
        flushPara();
        blocks.push({ type: 'hr' });
        continue;
      }

      const headingMatch = line.match(/^\s*(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        flushPara();
        blocks.push({
          type: 'heading',
          level: headingMatch[1].length,
          text: headingMatch[2].trim(),
        });
        continue;
      }

      const quoteMatch = line.match(/^\s*>\s?(.*)$/);
      if (quoteMatch) {
        flushPara();
        blocks.push({ type: 'quote', text: quoteMatch[1] });
        continue;
      }

      const bulletMatch = line.match(/^\s*[-*•]\s+(.+)$/);
      if (bulletMatch) {
        flushPara();
        blocks.push({ type: 'bullet', text: bulletMatch[1] });
        continue;
      }

      const orderedMatch = line.match(/^\s*(\d+[.)])\s+(.+)$/);
      if (orderedMatch) {
        flushPara();
        blocks.push({
          type: 'ordered',
          marker: orderedMatch[1],
          text: orderedMatch[2],
        });
        continue;
      }

      paraBuf.push(line);
    }

    flushPara();
  }
  return blocks;
}

function InlineText({
  text,
  baseColor,
  codeBg,
  codeColor,
  fontSize = 16,
  lineHeight = 24,
  fontWeight,
}: {
  text: string;
  baseColor: string;
  codeBg: string;
  codeColor: string;
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: '400' | '500' | '600' | '700';
}) {
  const tokenRegex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  const parts = text.split(tokenRegex).filter((p) => p.length > 0);

  return (
    <Text
      selectable
      style={{
        color: baseColor,
        fontSize,
        lineHeight,
        fontWeight: fontWeight ?? '400',
      }}>
      {parts.map((part, idx) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
          return (
            <Text
              key={idx}
              style={{
                fontFamily: Fonts.mono,
                fontSize: Math.max(13, fontSize - 2),
                backgroundColor: codeBg,
                color: codeColor,
              }}>
              {` ${part.slice(1, -1)} `}
            </Text>
          );
        }
        if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
          return (
            <Text key={idx} style={{ fontWeight: '700', color: baseColor }}>
              {part.slice(2, -2)}
            </Text>
          );
        }
        if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
          return (
            <Text key={idx} style={{ fontStyle: 'italic', color: baseColor }}>
              {part.slice(1, -1)}
            </Text>
          );
        }
        return <Fragment key={idx}>{part}</Fragment>;
      })}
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
            {copied ? '已复制' : '复制'}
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

export function ChatMarkdown({ content }: { content: string }) {
  const theme = useTheme();
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  const codeBg = isDark ? '#262830' : '#EEF0F4';
  const codeColor = isDark ? '#F3F4F6' : '#1F2937';
  const blocks = parseBlocks(content);

  return (
    <View style={styles.container}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return <CodeBlockCard key={idx} lang={block.lang} content={block.content} />;
        }

        if (block.type === 'hr') {
          return <View key={idx} style={[styles.hr, { backgroundColor: theme.border }]} />;
        }

        if (block.type === 'heading') {
          const size = block.level === 1 ? 20 : block.level === 2 ? 18 : 16.5;
          const lh = block.level === 1 ? 28 : block.level === 2 ? 25 : 23;
          return (
            <View key={idx} style={styles.headingWrap}>
              <InlineText
                text={block.text}
                baseColor={theme.text}
                codeBg={codeBg}
                codeColor={codeColor}
                fontSize={size}
                lineHeight={lh}
                fontWeight="700"
              />
            </View>
          );
        }

        if (block.type === 'quote') {
          return (
            <View key={idx} style={[styles.quoteRow, { borderLeftColor: theme.border }]}>
              <InlineText
                text={block.text}
                baseColor={theme.textSecondary}
                codeBg={codeBg}
                codeColor={codeColor}
                fontSize={15}
                lineHeight={22}
              />
            </View>
          );
        }

        if (block.type === 'bullet') {
          return (
            <View key={idx} style={styles.listRow}>
              <Text style={[styles.bulletMarker, { color: theme.textSecondary }]}>•</Text>
              <View style={styles.listContent}>
                <InlineText
                  text={block.text}
                  baseColor={theme.text}
                  codeBg={codeBg}
                  codeColor={codeColor}
                />
              </View>
            </View>
          );
        }

        if (block.type === 'ordered') {
          return (
            <View key={idx} style={styles.listRow}>
              <Text style={[styles.orderedMarker, { color: theme.textSecondary }]}>
                {block.marker}
              </Text>
              <View style={styles.listContent}>
                <InlineText
                  text={block.text}
                  baseColor={theme.text}
                  codeBg={codeBg}
                  codeColor={codeColor}
                />
              </View>
            </View>
          );
        }

        return (
          <View key={idx}>
            <InlineText
              text={block.text}
              baseColor={theme.text}
              codeBg={codeBg}
              codeColor={codeColor}
            />
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  headingWrap: {
    marginTop: 4,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 4,
  },
  quoteRow: {
    borderLeftWidth: 3,
    paddingLeft: 12,
    paddingVertical: 2,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingLeft: 4,
    gap: 8,
  },
  bulletMarker: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: '700',
    width: 12,
    textAlign: 'center',
  },
  orderedMarker: {
    fontSize: 15,
    lineHeight: 24,
    fontWeight: '600',
    minWidth: 20,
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
});
