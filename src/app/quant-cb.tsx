import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HeaderAction, PageHeader } from '@/components/page-header';
import { C4Screen } from '@/components/quant-board/c4';
import { Holdings, Ledger, type LedgerFilter } from '@/components/quant-board/ledger';
import { Model, SystemStatus, healthState } from '@/components/quant-board/monitor';
import { Overview, Risks } from '@/components/quant-board/overview';
import { Action, Caption, Legend, Options, Panel, s } from '@/components/quant-board/ui';
import { useBoard } from '@/components/quant-board/use-board';
import { WatchBanner, WatchPanel } from '@/components/quant-board/warnings';
import { MaxContentWidth } from '@/constants/theme';
import {
  accountId,
  strategies,
  overviewAccount,
  overviewChoices,
  type C4Id,
  type OverviewChoice,
  type Capital,
  type Strategy,
} from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';

const sections = {
  overview: '总览',
  c4: 'C4',
  holdings: '持仓',
  ledger: '交易',
  model: '模型',
  risk: '风险',
  system: '系统',
};
type Section = keyof typeof sections;
const options = strategies.map((k) => [k, k] as const);
const overviewOptions = overviewChoices.map((k) => [k, k] as const);
const backRoutes = ['/', '/workbench', '/notes', '/explore', '/memory', '/agent-activity'];

export default function QuantBoardScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { from } = useLocalSearchParams<{ from?: string }>();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const [page, setPage] = useState<Section>('overview');
  const [kind, choose] = useState<Strategy>('C1');
  const [capital, setCapital] = useState<Capital>(20);
  const [c4Id, setC4Id] = useState<C4Id>('C4-40k');
  const [inC4, setInC4] = useState(false);
  const inline = page === 'overview' && inC4;
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState<LedgerFilter>('all');
  useFocusEffect(
    useCallback(() => {
      setPage('overview');
      setAll(false);
      setFilter('all');
      scroll.current?.scrollTo({ y: 0, animated: false });
    }, []),
  );
  const { bundle, refresh, refreshing, pairing, error } = useBoard();
  const board = bundle?.board;
  const key = accountId(kind, capital);
  const showStrategies = page !== 'c4' && page !== 'system' && page !== 'model' && !(page === 'ledger' && all);
  const showCapital = !inline && (page === 'model' || showStrategies);
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  function selectC4(id: C4Id) {
    setC4Id(id);
    setInC4(true);
    top();
  }
  function selectOverview(k: OverviewChoice) {
    const choice = overviewAccount(k, capital);
    if (choice.group === 'c4') return selectC4(choice.id);
    setInC4(false);
    choose(choice.kind);
    top();
  }
  function go(next: Section, pending = false) {
    if (next !== 'overview' && next !== 'c4') setInC4(false);
    if (next === 'ledger') {
      setAll(pending);
      setFilter(pending ? 'pending' : 'all');
    }
    setPage(next);
    top();
  }
  const back = () => router.navigate((from && backRoutes.includes(from) ? from : '/workbench') as Href);
  const state = healthState(bundle?.health ?? null);

  return (
    <View style={[s.flex, { backgroundColor: t.background }]}>
      <PageHeader
        title="转债看板"
        subtitle={board ? `前向模拟 · ${board.through}` : '前向模拟 · 只读'}
        onBack={back}
        trailing={
          <HeaderAction label="刷新看板" icon="arrow.clockwise" fallback="↻" disabled={refreshing} onPress={refresh} />
        }
      />
      {board && (
        <View
          style={{
            backgroundColor: t.backgroundElement,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: t.border,
          }}
        >
          <View style={styles.nav}>
            {(Object.keys(sections) as Section[]).map((k) => (
              <Pressable
                key={k}
                accessibilityRole="tab"
                accessibilityState={{ selected: k === page }}
                onPress={() => go(k)}
                style={({ pressed }) => [
                  styles.tab,
                  { opacity: pressed ? 0.6 : 1, borderColor: k === page ? t.accent : 'transparent' },
                ]}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  style={{
                    fontSize: 15,
                    fontWeight: page === k ? '700' : '500',
                    color: page === k ? t.accent : t.textSecondary,
                  }}
                >
                  {sections[k]}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
      <ScrollView
        ref={scroll}
        style={s.flex}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        refreshControl={
          <RefreshControl
            refreshing={refreshing && !!board}
            tintColor={t.accent}
            colors={[t.accent]}
            onRefresh={refresh}
          />
        }
        contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom + 20, 38) }]}
      >
        {!board && !error && (
          <View style={styles.loading}>
            <ActivityIndicator color={t.accent} />
            <Caption>正在核对模拟账本…</Caption>
          </View>
        )}
        {!!error && (
          <Panel title={pairing ? '需要配对' : board ? '当前显示上次读取的数据' : '暂时无法读取'}>
            <Caption>{error}</Caption>
            <View style={s.between}>
              <Action label="重新读取" onPress={refresh} />
              {pairing && <Action label="前往对话页配对" onPress={() => router.navigate('/')} />}
            </View>
          </Panel>
        )}
        {board && (
          <>
            {page === 'overview' && (
              <Options
                items={overviewOptions}
                accessibilityLabel="总览策略"
                selected={inline ? (c4Id === 'C4-40k' ? 'C4' : 'C4-W') : kind}
                set={selectOverview}
              />
            )}
            {showCapital && (
              <View style={s.row}>
                <View style={[s.flex, { flexGrow: 2.2 }]}>
                  {page === 'overview' ? (
                    <Text style={[s.strong, { color: t.text }]}>模拟本金</Text>
                  ) : showStrategies ? (
                    <Options items={options} accessibilityLabel="模拟策略" selected={kind} set={choose} />
                  ) : (
                    <Text style={[s.strong, { color: t.text }]}>同本金 C3 对照 C1</Text>
                  )}
                </View>
                <View style={[s.flex, { minWidth: 98 }]}>
                  <Options
                    accessibilityLabel="初始本金"
                    items={[
                      ['20', '2 万'],
                      ['40', '4 万'],
                    ]}
                    selected={capital === 20 ? '20' : '40'}
                    set={(v) => setCapital(v === '20' ? 20 : 40)}
                  />
                </View>
              </View>
            )}
            {page !== 'system' && state !== '运行正常' && (
              <Pressable style={s.between} onPress={() => go('system')} accessibilityRole="button">
                <Legend text={state} tone="amber" />
                <Caption>查看系统状态 ›</Caption>
              </Pressable>
            )}
            {(page === 'c4' || inline) && (
              <C4Screen
                view={bundle?.health?.c4}
                through={board.through}
                selected={c4Id}
                choose={selectC4}
                inline={inline}
              />
            )}
            {page === 'overview' && !inline && <WatchBanner board={board} onPress={() => go('risk')} />}
            {page === 'overview' && !inline && (
              <Overview
                c4={bundle?.health?.c4}
                openC4={selectC4}
                board={board}
                capital={capital}
                kind={kind}
                pick={(k) => {
                  choose(k);
                  top();
                }}
                holdings={() => go('holdings')}
                pending={() => go('ledger', true)}
              />
            )}
            {page === 'holdings' && <Holdings key={key} account={board.accounts[key]} />}
            {page === 'ledger' && (
              <Ledger key={key + filter} selected={key} board={board} all={all} changeAll={setAll} initial={filter} />
            )}
            {page === 'model' && <Model board={board} capital={capital} />}
            {page === 'risk' && <WatchPanel board={board} selected={key} />}
            {page === 'risk' && <Risks board={board} account={board.accounts[key]} />}
            {page === 'system' && <SystemStatus board={board} health={bundle?.health ?? null} />}
            <View style={styles.footer}>
              <Caption>
                {page === 'c4' || inline
                  ? 'C4 独立模拟 · 不接入实盘'
                  : '前向第 ' + board.days.length + ' 个交易日 · 仅模拟，无实盘交易'}
              </Caption>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  nav: { maxWidth: MaxContentWidth, width: '100%', alignSelf: 'center', flexDirection: 'row', paddingHorizontal: 10 },
  tab: { flex: 1, minHeight: 46, borderBottomWidth: 2, alignItems: 'center', justifyContent: 'center' },
  body: { maxWidth: MaxContentWidth, width: '100%', alignSelf: 'center', padding: 14, gap: 14 },
  loading: { paddingVertical: 70, alignItems: 'center', gap: 15 },
  footer: { alignItems: 'center', paddingVertical: 6 },
});
