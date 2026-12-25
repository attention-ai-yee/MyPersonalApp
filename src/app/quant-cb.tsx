import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { HeaderAction, PageHeader } from '@/components/page-header';
import { C6Screen } from '@/components/quant-board/c6';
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
  overviewAccount,
  overviewChoices,
  type C4Id,
  type C6Id,
  type OverviewChoice,
  type Capital,
  type Strategy,
} from '@/db/quant-board';
import { useTheme } from '@/hooks/use-theme';

const sections = {
  overview: '总览',
  c4: 'C4',
  c6: 'C6',
  holdings: '持仓',
  ledger: '交易',
  model: '模型',
  risk: '风险',
  system: '系统',
};
type Section = keyof typeof sections;
const modelOptions = (['C3', 'C4', 'C4-W', 'C6'] as const).map((k) => [k, k] as const);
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
  const [c6Id, setC6Id] = useState<C6Id>('C6-1');
  const [family, setFamily] = useState<'original' | 'c4' | 'c6'>('original');
  const c4Mode = family === 'c4' && page !== 'system' && page !== 'c6';
  const c6Mode = family === 'c6' && page !== 'system' && page !== 'c4';
  const original = !c4Mode && !c6Mode;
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
  const showStrategies = page !== 'c4' && page !== 'c6' && page !== 'system' && !(page === 'ledger' && all && original);
  const showCapital = showStrategies && original;
  const top = () => scroll.current?.scrollTo({ y: 0, animated: false });
  function selectC4(id: C4Id) {
    setC4Id(id);
    setFamily('c4');
    top();
  }
  function selectC6(id: C6Id) {
    setC6Id(id);
    setFamily('c6');
    top();
  }
  function selectOverview(k: OverviewChoice) {
    const choice = overviewAccount(k, capital);
    if (choice.group === 'c4') return selectC4(choice.id);
    if (choice.group === 'c6') return selectC6(c6Id);
    setFamily('original');
    choose(choice.kind);
    top();
  }
  function go(next: Section, pending = false) {
    if (next === 'c4' || next === 'c6') setFamily(next);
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
            {showStrategies && (
              <Options<OverviewChoice>
                items={page === 'model' ? modelOptions : overviewOptions}
                accessibilityLabel="查看策略"
                selected={c6Mode ? 'C6' : c4Mode ? (c4Id === 'C4-40k' ? 'C4' : 'C4-W') : page === 'model' ? 'C3' : kind}
                set={selectOverview}
              />
            )}
            {showCapital && (
              <View style={s.row}>
                <View style={[s.flex, { flexGrow: 2.2 }]}>
                  <Text style={[s.strong, { color: t.text }]}>
                    {page === 'model' ? '同本金 C3 对照 C1' : '模拟本金'}
                  </Text>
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
            {c6Mode && (
              <C6Screen
                view={bundle?.health?.c6}
                board={board}
                selected={c6Id}
                choose={selectC6}
                section={page === 'c6' ? 'overview' : page}
                initial={filter}
                go={go}
              />
            )}
            {c4Mode && (
              <C4Screen
                view={bundle?.health?.c4}
                selected={c4Id}
                choose={selectC4}
                section={page === 'c4' ? 'overview' : page}
                standalone={page === 'c4'}
                go={go}
                board={board}
                initial={filter}
              />
            )}
            {page === 'overview' && original && <WatchBanner board={board} onPress={() => go('risk')} />}
            {page === 'overview' && original && (
              <Overview
                c4={bundle?.health?.c4}
                openC4={selectC4}
                c6={bundle?.health?.c6}
                openC6={() => selectC6(c6Id)}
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
            {original && page === 'holdings' && <Holdings key={key} account={board.accounts[key]} />}
            {original && page === 'ledger' && (
              <Ledger key={key + filter} selected={key} board={board} all={all} changeAll={setAll} initial={filter} />
            )}
            {original && page === 'model' && <Model board={board} capital={capital} />}
            {original && page === 'risk' && <WatchPanel board={board} selected={key} />}
            {original && page === 'risk' && <Risks board={board} account={board.accounts[key]} />}
            {page === 'system' && <SystemStatus board={board} health={bundle?.health ?? null} />}
            <View style={styles.footer}>
              <Caption>
                {c6Mode
                  ? 'C6 独立模拟 · 不接入实盘'
                  : c4Mode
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
