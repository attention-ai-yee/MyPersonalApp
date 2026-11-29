import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  cancelAgentTask,
  connectAgentWebSocket,
  fetchAgentStatus,
  getAgentTaskDetail,
  listAgentApprovals,
  listAgentFeed,
  listAgentTasks,
  panicAgent,
  resolveAgentApproval,
  resumeAgent,
  sendAgentTaskFollowup,
  updateAgentConfig,
  type AgentApproval,
  type AgentFeedItem,
  type AgentStatus,
  type AgentTask,
  type AgentTaskStep,
} from '@/db/agent-client';
import { loadBridgeConfig, type BridgeConfig } from '@/db/bridge-client';
import { formatOtaVersionLabel } from '@/db/ota-client';
import { useTheme } from '@/hooks/use-theme';

const TASK_PAGE_SIZE = 5;
const FEED_PAGE_SIZE = 10;
const TASK_FILTERS = [
  ['all', '全部'],
  ['active', '进行中'],
  ['completed', '已完成'],
  ['error', '异常'],
] as const;
type TaskFilter = (typeof TASK_FILTERS)[number][0];

function stateMeta(state: string) {
  switch (state) {
    case 'running':
      return { label: '运行中', tone: 'accent' as const };
    case 'queued':
      return { label: '排队中', tone: 'warning' as const };
    case 'waiting_approval':
      return { label: '等你确认', tone: 'warning' as const };
    case 'completed':
      return { label: '已完成', tone: 'success' as const };
    case 'failed':
      return { label: '失败', tone: 'danger' as const };
    case 'canceled':
      return { label: '已取消', tone: 'muted' as const };
    default:
      return { label: state, tone: 'muted' as const };
  }
}

function formatTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function WorkbenchScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const cfgRef = useRef<BridgeConfig | null>(null);

  const [configured, setConfigured] = useState(true);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [approvals, setApprovals] = useState<AgentApproval[]>([]);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [feed, setFeed] = useState<AgentFeedItem[]>([]);

  const [detailVisible, setDetailVisible] = useState(false);
  const [detailTask, setDetailTask] = useState<AgentTask | null>(null);
  const [detailSteps, setDetailSteps] = useState<AgentTaskStep[]>([]);
  const [detailApprovals, setDetailApprovals] = useState<AgentApproval[]>([]);
  const [followupInput, setFollowupInput] = useState('');
  const [detailBusy, setDetailBusy] = useState(false);

  const [taskFilter, setTaskFilter] = useState<TaskFilter>('all');
  const [history, setHistory] = useState<'tasks' | 'feed' | null>(null);
  const [latestStepMap, setLatestStepMap] = useState<Record<string, string>>({});
  const [configBusy, setConfigBusy] = useState(false);

  const filteredTasks = useMemo(() => {
    if (taskFilter === 'all') return tasks;
    if (taskFilter === 'active') {
      return tasks.filter((t) => ['queued', 'running', 'waiting_approval'].includes(t.state));
    }
    if (taskFilter === 'completed') {
      return tasks.filter((t) => t.state === 'completed');
    }
    return tasks.filter((t) => ['failed', 'canceled'].includes(t.state));
  }, [taskFilter, tasks]);

  const loadAll = useCallback(async (cfgOverride?: BridgeConfig) => {
    const cfg = cfgOverride ?? (await loadBridgeConfig());
    cfgRef.current = cfg;
    if (!cfg.url || !cfg.token) {
      setConfigured(false);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setConfigured(true);
    try {
      const [st, aprs, tks, fd] = await Promise.all([
        fetchAgentStatus(cfg),
        listAgentApprovals(cfg, 'pending'),
        listAgentTasks(cfg),
        listAgentFeed(cfg),
      ]);
      setStatus(st);
      setApprovals(aprs);
      setTasks(tks);
      setFeed(fd);
      setErrMsg(null);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : '连接工作台失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  const openTaskDetail = useCallback(async (taskId: string) => {
    const cfg = cfgRef.current;
    if (!cfg) return;
    setDetailVisible(true);
    setDetailBusy(true);
    try {
      const res = await getAgentTaskDetail(cfg, taskId);
      setDetailTask(res.task);
      setDetailSteps(res.steps);
      setDetailApprovals(res.approvals.filter((a) => a.state === 'pending'));
    } catch (err) {
      Alert.alert('读取任务失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let disconnectWs: (() => void) | null = null;
      let cancelled = false;

      void (async () => {
        const cfg = await loadBridgeConfig();
        if (cancelled) return;
        await loadAll(cfg);
        if (cfg.url && cfg.token && !cancelled) {
          disconnectWs = connectAgentWebSocket(cfg, (event, payload) => {
            if (event === 'task.step') {
              const data = (payload ?? {}) as Record<string, unknown>;
              const step = (data.step ?? data) as AgentTaskStep | undefined;
              const tid = String(data.task_id ?? step?.task_id ?? '');
              if (tid && step?.text) {
                setLatestStepMap((prev) => ({ ...prev, [tid]: step.text }));
              }
            }
            void loadAll(cfg);
            if (detailTask?.id) {
              void getAgentTaskDetail(cfg, detailTask.id)
                .then((res) => {
                  setDetailTask(res.task);
                  setDetailSteps(res.steps);
                  setDetailApprovals(res.approvals.filter((a) => a.state === 'pending'));
                })
                .catch(() => {});
            }
          });
        }
      })();

      const appSub = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active' && !cancelled) {
          void loadAll();
        }
      });

      return () => {
        cancelled = true;
        appSub.remove();
        disconnectWs?.();
      };
    }, [detailTask?.id, loadAll])
  );

  const handleResolveApproval = async (apr: AgentApproval, decision: string) => {
    const cfg = cfgRef.current;
    if (!cfg) return;
    try {
      await resolveAgentApproval(cfg, apr.id, decision);
      await loadAll(cfg);
      if (detailVisible && detailTask?.id) {
        await openTaskDetail(detailTask.id);
      }
    } catch (err) {
      Alert.alert('审批操作失败', err instanceof Error ? err.message : '未知错误');
    }
  };

  const handleToggleAutoApprove = async () => {
    const cfg = cfgRef.current;
    if (!cfg || configBusy) return;
    setConfigBusy(true);
    try {
      const next = !(status?.auto_approve ?? true);
      const updated = await updateAgentConfig(cfg, { auto_approve: next });
      setStatus(updated);
    } catch (err) {
      Alert.alert('切换失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setConfigBusy(false);
    }
  };

  const handleRetryDetailTask = async () => {
    const cfg = cfgRef.current;
    if (!cfg || !detailTask) return;
    setDetailBusy(true);
    try {
      await sendAgentTaskFollowup(cfg, detailTask.id, '请重新执行一次刚才的任务。');
      await openTaskDetail(detailTask.id);
      await loadAll(cfg);
    } catch (err) {
      Alert.alert('重跑失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleTogglePanic = () => {
    const cfg = cfgRef.current;
    if (!cfg) return;
    if (status?.paused) {
      void resumeAgent(cfg).then(() => loadAll(cfg));
      return;
    }
    Alert.alert('确认急停', '将立刻终止所有正在执行的 agy 进程并暂停接收新任务，确认继续？', [
      { text: '取消', style: 'cancel' },
      {
        text: '立即急停',
        style: 'destructive',
        onPress: () => {
          void panicAgent(cfg).then(() => loadAll(cfg));
        },
      },
    ]);
  };

  const handleSendFollowup = async () => {
    const cfg = cfgRef.current;
    if (!cfg || !detailTask || !followupInput.trim()) return;
    Keyboard.dismiss();
    setDetailBusy(true);
    try {
      await sendAgentTaskFollowup(cfg, detailTask.id, followupInput.trim());
      setFollowupInput('');
      await openTaskDetail(detailTask.id);
      await loadAll(cfg);
    } catch (err) {
      Alert.alert('发送补充失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleCancelDetailTask = async () => {
    const cfg = cfgRef.current;
    if (!cfg || !detailTask) return;
    setDetailBusy(true);
    try {
      await cancelAgentTask(cfg, detailTask.id);
      await openTaskDetail(detailTask.id);
      await loadAll(cfg);
    } catch (err) {
      Alert.alert('叫停失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const topPad = Platform.OS === 'web' ? Spacing.six + Spacing.three : insets.top + Spacing.three;
  const bottomPad = Spacing.four;

  const badgeToneColor = (tone: 'accent' | 'warning' | 'success' | 'danger' | 'muted') => {
    if (tone === 'accent') return { bg: theme.accentSoft, fg: theme.accent };
    if (tone === 'warning') return { bg: theme.warningSoft, fg: theme.warning };
    if (tone === 'success') return { bg: theme.successSoft, fg: theme.success };
    if (tone === 'danger') return { bg: theme.dangerSoft, fg: theme.danger };
    return { bg: theme.background, fg: theme.textSecondary };
  };

  const renderTask = (t: AgentTask) => {
    const meta = stateMeta(t.state);
    const c = badgeToneColor(meta.tone);
    const liveStep = latestStepMap[t.id];
    return (
      <Pressable
        key={t.id}
        onPress={() => void openTaskDetail(t.id)}
        style={({ pressed }) => [
          styles.itemBox,
          {
            backgroundColor: theme.background,
            borderColor: theme.border,
            opacity: pressed ? 0.75 : 1,
          },
        ]}>
        <View style={styles.rowBetween}>
          <Text style={[styles.itemTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
            {t.title}
          </Text>
          <View style={[styles.pill, { backgroundColor: c.bg }]}>
            <Text style={[styles.pillText, { color: c.fg }]}>{meta.label}</Text>
          </View>
        </View>
        <Text style={[styles.subText, { color: theme.textSecondary }]} numberOfLines={1}>
          📁 {t.project} · {formatTime(t.updated_at)}
        </Text>
        {(t.state === 'running' || t.state === 'queued') && liveStep ? (
          <Text style={[styles.subText, { color: theme.accent }]} numberOfLines={1}>
            正在执行：{liveStep}
          </Text>
        ) : t.result_summary ? (
          <Text style={[styles.subText, { color: theme.textSecondary }]} numberOfLines={2}>
            {t.result_summary}
          </Text>
        ) : null}
      </Pressable>
    );
  };

  const renderFeedItem = (f: AgentFeedItem) => (
    <View key={f.id} style={[styles.feedRow, { borderBottomColor: theme.border }]}>
      <View style={styles.rowBetween}>
        <Text style={[styles.itemTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
          {f.title}
        </Text>
        <Text style={[styles.subText, { color: theme.textSecondary }]}>
          {formatTime(f.at)}
        </Text>
      </View>
      <Text style={[styles.subText, { color: theme.textSecondary }]} numberOfLines={3}>
        {f.body}
      </Text>
    </View>
  );

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <ScrollView
        style={styles.flex}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void loadAll();
            }}
          />
        }
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: topPad, paddingBottom: bottomPad },
        ]}>
        <View style={styles.inner}>
          <Pressable
            onPress={() => router.push('/' as Href)}
            hitSlop={10}
            style={({ pressed }) => [
              { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 },
            ]}>
            <Text style={{ color: theme.accent, fontSize: 28, lineHeight: 28, marginTop: -2 }}>‹</Text>
            <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>对话</Text>
          </Pressable>

          {/* Status Card */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <View style={styles.rowBetween}>
              <View style={styles.statusLeft}>
                <View
                  style={[
                    styles.dot,
                    {
                      backgroundColor: !configured
                        ? theme.textSecondary
                        : status?.paused
                          ? theme.warning
                          : errMsg
                            ? theme.danger
                            : theme.success,
                    },
                  ]}
                />
                <View style={styles.flex}>
                  <Text style={[styles.pageTitle, { color: theme.text }]}>个人工作台</Text>
                  <Text style={[styles.subText, { color: theme.textSecondary }]}>
                    {!configured
                      ? '请先在「对话」页配置 Agent 连接'
                      : errMsg
                        ? `连接异常：${errMsg}`
                        : status?.paused
                          ? '已急停暂停 · 点击恢复继续派发任务'
                          : `在线 · 运行 ${status?.running_tasks ?? 0} · 排队 ${status?.queued_tasks ?? 0} · agy ${status?.agy_version ?? ''}`}
                  </Text>
                  <Text style={[styles.subText, { color: theme.textSecondary, marginTop: 2 }]} numberOfLines={1}>
                    {formatOtaVersionLabel()}
                  </Text>
                </View>
              </View>
            </View>

            {configured ? (
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void handleToggleAutoApprove()}
                  disabled={configBusy}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      flex: 1.65,
                      backgroundColor:
                        status?.auto_approve !== false ? theme.successSoft : theme.warningSoft,
                      opacity: pressed || configBusy ? 0.7 : 1,
                    },
                  ]}>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.85}
                    style={[
                      styles.actionBtnText,
                      { color: status?.auto_approve !== false ? theme.success : theme.warning },
                    ]}>
                    {status?.auto_approve !== false ? '⚡ 自动审批: 开' : '🛡 自动审批: 关'}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => router.navigate({ pathname: '/memory', params: { from: '/workbench' } } as Href)}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    { backgroundColor: theme.accentSoft, opacity: pressed ? 0.75 : 1 },
                  ]}>
                  <Text numberOfLines={1} style={[styles.actionBtnText, { color: theme.accent }]}>
                    编辑记忆
                  </Text>
                </Pressable>
                <Pressable
                  onPress={handleTogglePanic}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    {
                      flex: 0.8,
                      backgroundColor: status?.paused ? theme.successSoft : theme.dangerSoft,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.actionBtnText,
                      { color: status?.paused ? theme.success : theme.danger },
                    ]}>
                    {status?.paused ? '恢复' : '急停'}
                  </Text>
                </Pressable>
              </View>
            ) : null}
          </View>

          {loading ? (
            <ActivityIndicator color={theme.accent} style={{ marginVertical: 20 }} />
          ) : null}

          {/* Pending Approvals */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>待你处理</Text>
              <Text style={[styles.countBadge, { color: theme.warning }]}>{approvals.length}</Text>
            </View>
            {approvals.length === 0 ? (
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                暂无需要你确认的高风险操作或提问。
              </Text>
            ) : (
              approvals.map((apr) => {
                let options: string[] | null = null;
                if (apr.options_json) {
                  try {
                    const parsed = JSON.parse(apr.options_json);
                    if (Array.isArray(parsed) && parsed.length > 0) options = parsed.map(String);
                  } catch {
                    options = null;
                  }
                }
                return (
                  <View
                    key={apr.id}
                    style={[
                      styles.itemBox,
                      { backgroundColor: theme.background, borderColor: theme.border },
                    ]}>
                    <Text style={[styles.itemTitle, { color: theme.text }]}>{apr.tool}</Text>
                    <Text style={[styles.subText, { color: theme.textSecondary }]}>{apr.detail}</Text>
                    <View style={styles.actionRow}>
                      {options ? (
                        options.map((opt) => (
                          <Pressable
                            key={opt}
                            onPress={() => void handleResolveApproval(apr, opt)}
                            style={[styles.smallBtn, { backgroundColor: theme.accentSoft }]}>
                            <Text style={[styles.smallBtnText, { color: theme.accent }]}>{opt}</Text>
                          </Pressable>
                        ))
                      ) : (
                        <>
                          <Pressable
                            onPress={() => void handleResolveApproval(apr, 'approve')}
                            style={[styles.smallBtn, { backgroundColor: theme.successSoft }]}>
                            <Text style={[styles.smallBtnText, { color: theme.success }]}>同意放行</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => void handleResolveApproval(apr, 'deny')}
                            style={[styles.smallBtn, { backgroundColor: theme.dangerSoft }]}>
                            <Text style={[styles.smallBtnText, { color: theme.danger }]}>拒绝</Text>
                          </Pressable>
                        </>
                      )}
                    </View>
                  </View>
                );
              })
            )}
          </View>

          {/* Task Queue */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.text }]}>任务队列</Text>
              <Text style={[styles.countBadge, { color: theme.accent }]}>{filteredTasks.length}</Text>
            </View>
            <View style={styles.actionRow}>
              {TASK_FILTERS.map(([key, label]) => {
                const active = taskFilter === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() => setTaskFilter(key)}
                    style={[
                      styles.smallBtn,
                      {
                        backgroundColor: active ? theme.accent : theme.background,
                        borderWidth: StyleSheet.hairlineWidth,
                        borderColor: active ? theme.accent : theme.border,
                      },
                    ]}>
                    <Text
                      style={[
                        styles.smallBtnText,
                        { color: active ? '#FFFFFF' : theme.textSecondary },
                      ]}>
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {filteredTasks.length === 0 ? (
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                {tasks.length === 0
                  ? '暂无任务。在「对话」页直接说想让 Antigravity 干的活即可自动开单。'
                  : '当前筛选条件下暂无任务。'}
              </Text>
            ) : (
              filteredTasks.slice(0, TASK_PAGE_SIZE).map(renderTask)
            )}
            {filteredTasks.length > TASK_PAGE_SIZE && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="查看更多任务"
                onPress={() => setHistory('tasks')}
                style={[styles.smallBtn, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.smallBtnText, { color: theme.accent }]}>查看更多</Text>
              </Pressable>
            )}
          </View>

          {/* Feed */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>动态</Text>
            {feed.length === 0 ? (
              <Text style={[styles.subText, { color: theme.textSecondary }]}>暂无动态消息。</Text>
            ) : (
              feed.slice(0, FEED_PAGE_SIZE).map(renderFeedItem)
            )}
            {feed.length > FEED_PAGE_SIZE && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="查看更多动态"
                onPress={() => setHistory('feed')}
                style={[styles.smallBtn, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.smallBtnText, { color: theme.accent }]}>查看更多</Text>
              </Pressable>
            )}
          </View>
        </View>
      </ScrollView>

      {/* History and task details share one native modal. */}
      <Modal
        visible={history !== null || detailVisible}
        animationType="slide"
        transparent
        onRequestClose={() => {
          Keyboard.dismiss();
          if (detailVisible) setDetailVisible(false);
          else setHistory(null);
        }}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {history && (
            <View style={[styles.modalSheet, styles.historySheet, { backgroundColor: theme.backgroundElement }, detailVisible && styles.hidden]}>
              <View style={styles.rowBetween}>
                <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.text }]}>
                  {history === 'tasks' ? `任务队列 · ${TASK_FILTERS.find(([key]) => key === taskFilter)?.[1]}` : '动态'}
                </Text>
                <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setHistory(null)}>
                  <Text style={[styles.linkText, { color: theme.accent }]}>收起</Text>
                </Pressable>
              </View>
              {history === 'tasks' ? (
                <FlatList
                  data={filteredTasks}
                  keyExtractor={(item) => item.id}
                  contentContainerStyle={styles.historyRows}
                  renderItem={({ item }) => renderTask(item)}
                  ListEmptyComponent={<Text style={{ color: theme.textSecondary }}>当前筛选条件下暂无任务。</Text>}
                />
              ) : (
                <FlatList
                  data={feed}
                  keyExtractor={(item) => item.id}
                  renderItem={({ item }) => renderFeedItem(item)}
                  ListEmptyComponent={<Text style={{ color: theme.textSecondary }}>暂无动态消息。</Text>}
                />
              )}
            </View>
          )}
          <View style={[styles.modalSheet, { backgroundColor: theme.backgroundElement }, !detailVisible && styles.hidden]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.sectionTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                {detailTask?.title ?? '任务详情'}
              </Text>
              <Pressable
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => {
                  Keyboard.dismiss();
                  setDetailVisible(false);
                }}>
                <Text style={[styles.linkText, { color: theme.accent }]}>{history ? '返回列表' : '关闭'}</Text>
              </Pressable>
            </View>

            {detailTask ? (
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                📁 {detailTask.project} · 状态：{stateMeta(detailTask.state).label} · {detailTask.id}
              </Text>
            ) : null}

            <ScrollView
              style={styles.modalScroll}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled">
              {detailBusy && detailSteps.length === 0 ? (
                <ActivityIndicator color={theme.accent} />
              ) : null}

              {detailApprovals.map((apr) => (
                <View
                  key={apr.id}
                  style={[
                    styles.itemBox,
                    { backgroundColor: theme.warningSoft, borderColor: theme.warning, marginBottom: 10 },
                  ]}>
                  <Text style={[styles.itemTitle, { color: theme.warning }]}>待审批：{apr.tool}</Text>
                  <Text style={[styles.subText, { color: theme.text }]}>{apr.detail}</Text>
                  <View style={styles.actionRow}>
                    <Pressable
                      onPress={() => void handleResolveApproval(apr, 'approve')}
                      style={[styles.smallBtn, { backgroundColor: theme.successSoft }]}>
                      <Text style={[styles.smallBtnText, { color: theme.success }]}>同意放行</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handleResolveApproval(apr, 'deny')}
                      style={[styles.smallBtn, { backgroundColor: theme.dangerSoft }]}>
                      <Text style={[styles.smallBtnText, { color: theme.danger }]}>拒绝</Text>
                    </Pressable>
                  </View>
                </View>
              ))}

              {detailSteps.map((s) => (
                <View key={s.id} style={[styles.stepRow, { borderLeftColor: theme.border }]}>
                  <Text style={[styles.subText, { color: theme.text }]}>
                    #{s.seq} {s.text}
                  </Text>
                </View>
              ))}

              {detailTask?.result_summary ? (
                <View
                  style={[
                    styles.itemBox,
                    { backgroundColor: theme.background, borderColor: theme.border, marginTop: 10 },
                  ]}>
                  <Text style={[styles.itemTitle, { color: theme.text }]}>执行结果</Text>
                  <Text style={[styles.subText, { color: theme.text }]} selectable>
                    {detailTask.result_summary}
                  </Text>
                </View>
              ) : null}
            </ScrollView>

            <View style={styles.followupRow}>
              <TextInput
                value={followupInput}
                onChangeText={setFollowupInput}
                placeholder="给这个任务补充要求..."
                placeholderTextColor={theme.textSecondary}
                style={[
                  styles.followupInput,
                  { color: theme.text, backgroundColor: theme.background, borderColor: theme.border },
                ]}
              />
              <Pressable
                onPress={() => void handleSendFollowup()}
                disabled={detailBusy || !followupInput.trim()}
                style={[styles.smallBtn, { backgroundColor: theme.accent }]}>
                <Text style={[styles.smallBtnText, { color: '#FFFFFF' }]}>补充</Text>
              </Pressable>
              {detailTask && ['queued', 'running', 'waiting_approval'].includes(detailTask.state) ? (
                <Pressable
                  onPress={() => void handleCancelDetailTask()}
                  style={[styles.smallBtn, { backgroundColor: theme.dangerSoft }]}>
                  <Text style={[styles.smallBtnText, { color: theme.danger }]}>叫停</Text>
                </Pressable>
              ) : detailTask && ['failed', 'canceled'].includes(detailTask.state) ? (
                <Pressable
                  onPress={() => void handleRetryDetailTask()}
                  disabled={detailBusy}
                  style={[styles.smallBtn, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.smallBtnText, { color: theme.accent }]}>重跑</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scrollContent: { alignItems: 'center', paddingHorizontal: Spacing.three },
  inner: { width: '100%', maxWidth: MaxContentWidth, gap: Spacing.three },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: 10,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  statusLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  dot: { width: 10, height: 10, borderRadius: 5 },
  pageTitle: { fontSize: 22, fontWeight: '700' },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  countBadge: { fontSize: 14, fontWeight: '700' },
  subText: { fontSize: 13, lineHeight: 19 },
  actionRow: { flexDirection: 'row', flexWrap: 'nowrap', gap: 8, marginTop: 4 },
  actionBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBtnText: { fontSize: 13, fontWeight: '700' },
  itemBox: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, gap: 6 },
  itemTitle: { fontSize: 14, fontWeight: '700' },
  pill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  pillText: { fontSize: 11, fontWeight: '700' },
  smallBtn: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, alignItems: 'center', justifyContent: 'center' },
  smallBtnText: { fontSize: 13, fontWeight: '700' },
  feedRow: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, gap: 3 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.48)', justifyContent: 'flex-end' },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: Spacing.three,
    paddingBottom: 34,
    gap: 12,
    maxHeight: '84%',
  },
  historySheet: { height: '80%' },
  historyRows: { gap: 10 },
  hidden: { display: 'none' },
  modalScroll: { maxHeight: 340 },
  stepRow: { borderLeftWidth: 2, paddingLeft: 10, paddingVertical: 4 },
  followupRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  followupInput: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  linkText: { fontSize: 15, fontWeight: '600' },
});
