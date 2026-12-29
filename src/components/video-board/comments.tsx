import { useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { beijing, display, totals, type CommentItem, type VideoBoard, type Work } from '@/db/video-board';
import { useTheme } from '@/hooks/use-theme';
import { Panel, Label, Badge, Options, s } from './ui';

const labels = { viewer: '观众', reaction: '表情', assistant: '平台助手', owner: '作者' };
const modes = [
  ['all', '全部'],
  ['viewer', '观众留言'],
  ['other', '其他互动'],
] as const;

function CommentCard({
  row,
  entry,
  channel,
  open,
}: {
  row: Work;
  entry: CommentItem;
  channel: string;
  open?: (w: Work) => void;
}) {
  const [expand, set] = useState(false);
  const t = useTheme();
  return (
    <Panel>
      <View style={s.spread}>
        <View style={s.row}>
          <Text style={[s.strong, { color: t.text }]}>{channel}</Text>
          <Badge text={labels[entry.kind] + (entry.reply ? '回复' : '')} />
        </View>
        <Label>
          {beijing(entry.at)}
          {entry.timeKnown ? '' : ' 收录'}
        </Label>
      </View>
      {!!entry.parent && (
        <View style={[s.inset, { backgroundColor: t.background }]}>
          <Label>回复 · {entry.parent}</Label>
        </View>
      )}
      <Text selectable style={[style.body, { color: t.text }]} numberOfLines={expand ? undefined : 6}>
        {entry.text}
      </Text>
      {entry.text.length > 72 && (
        <Pressable accessibilityRole="button" onPress={() => set((x) => !x)} style={style.more}>
          <Text style={{ color: t.accent, fontWeight: '600' }}>{expand ? '收起' : '查看全文'}</Text>
        </Pressable>
      )}
      {!!entry.tags.length && (
        <View style={s.wrap}>
          {entry.tags.map((tag) => (
            <Badge key={tag} text={tag} />
          ))}
        </View>
      )}
      {open && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={'查看作品 ' + row.title}
          style={[style.source, { borderColor: t.border }]}
          onPress={() => open(row)}
        >
          <Text numberOfLines={2} style={[s.note, { color: t.accent }]}>
            {row.title} ›
          </Text>
        </Pressable>
      )}
    </Panel>
  );
}

export function Comments({
  board,
  rows,
  open,
}: {
  board: VideoBoard;
  rows: Work[];
  open?: (w: Work) => void;
}) {
  const [mode, choose] = useState<'all' | 'viewer' | 'other'>('all');
  const [limit, more] = useState(12);
  const t = useTheme();
  const reported = totals(rows, 'latest', 'comments');
  const stored = rows.reduce((a, w) => a + (w.comments?.stored ?? 0), 0);
  const viewers = rows.reduce((a, w) => a + (w.comments?.viewers ?? 0), 0);
  const entries = rows
    .flatMap((w) => (w.comments?.items ?? []).map((c) => ({ w, c })))
    .sort((a, b) => Date.parse(b.c.at) - Date.parse(a.c.at));
  const shown = entries.filter(
    ({ c }) => mode === 'all' || (mode === 'viewer' ? c.kind === 'viewer' : c.kind !== 'viewer')
  );
  return (
    <>
      <Panel>
        <Label title>评论明细</Label>
        <View style={s.grid}>
          {[reported, stored, viewers].map((v, i) => (
            <View key={i} style={s.cell}>
              <Label>{['平台评论数', '已收录', '观众留言'][i]}</Label>
              <Text style={[s.number, { color: t.text }]}>{display(v)}</Text>
            </View>
          ))}
        </View>
        <Label>
          {reported != null && reported > stored ? '有 ' + (reported - stored) + ' 条未取得可核实正文。' : ''}
          {entries.length < stored ? '显示最近 ' + entries.length + ' 条。' : ''}
          已隐藏账号和链接，仅观众留言参与需求统计。
        </Label>
      </Panel>
      {!!stored && (
        <Options
          label="按互动类型筛选"
          value={mode}
          choices={modes}
          set={(v) => {
            choose(v);
            more(12);
          }}
        />
      )}
      {shown.slice(0, limit).map(({ w, c }, i) => (
        <CommentCard
          key={[w.episode, w.platform, c.at, c.kind, i].join('-')}
          row={w}
          entry={c}
          channel={board.channels.find((ch) => ch.key === w.platform)?.label ?? ''}
          open={open}
        />
      ))}
      {!shown.length && <Label>当前范围暂无可读评论。</Label>}
      {shown.length > 12 && (
        <Pressable
          accessibilityRole="button"
          onPress={() => more(limit >= shown.length ? 12 : limit + 12)}
          style={style.more}
        >
          <Text style={{ color: t.accent }}>{limit >= shown.length ? '收起' : '查看更多'}</Text>
        </Pressable>
      )}
    </>
  );
}
const style = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 25 },
  source: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 11, minHeight: 36 },
  more: { minHeight: 34, justifyContent: 'center', alignSelf: 'flex-start' },
});
