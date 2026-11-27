import * as Clipboard from 'expo-clipboard';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { type ComponentRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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

import { ChatMarkdown } from '@/components/chat-markdown';
import { BottomTabInset, Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  cancelAgentTask,
  connectAgentWebSocket,
  fetchAgentStatus,
  getAgentMemory,
  getAgentTaskDetail,
  listAgentChat,
  listAgentTasks,
  resolveAgentApproval,
  saveAgentMemory,
  sendAgentChat,
  sendAgentTaskFollowup,
  type AgentApproval,
  type AgentChatMessage,
  type AgentStatus,
  type AgentTask,
  type AgentTaskStep,
} from '@/db/agent-client';
import {
  clearBridgeConfig,
  loadBridgeConfig,
  normalizeBridgeUrl,
  parsePairingText,
  saveBridgeConfig,
  type BridgeConfig,
} from '@/db/bridge-client';
import {
  checkAndApplyOtaUpdate,
  getOtaSnapshot,
  syncOtaEndpointFromBridge,
} from '@/db/ota-client';
import { useTheme } from '@/hooks/use-theme';

type ConnectionState = 'unconfigured' | 'connecting' | 'online' | 'error';

const QUICK_PROMPTS = [
  '查看当前电脑工作区状态与最近改动',
  '帮我在 workbench 里排查最近的日志或异常',
  '总结一下我们今天的开发目标（写入长期记忆）',
  '检查 MyPersonalApp 的 TypeScript 类型错误',
];

function NavIcon({
  name,
  fallback,
  size = 18,
  color,
}: {
  name: SFSymbol;
  fallback: string;
  size?: number;
  color: string;
}) {
  if (Platform.OS === 'ios') {
    return <SymbolView name={name} size={size} tintColor={color} />;
  }
  return <Text style={{ color, fontSize: size - 1, fontWeight: '600' }}>{fallback}</Text>;
}

function formatClock(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function taskStateBadge(state?: string) {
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
      return { label: state || '未知', tone: 'muted' as const };
  }
}

function parseApprovalOptions(optionsJson?: string | null): string[] {
  if (!optionsJson) return [];
  try {
    const parsed = JSON.parse(optionsJson);
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x)).filter(Boolean);
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function routeLabel(route?: string | null): string | null {
  switch (route) {
    case 'reply':
    case 'reply_directly':
      return '直接对话';
    case 'new_task':
    case 'dispatch_task':
      return '已派发后台任务';
    case 'add_to_task':
    case 'reply_to_task':
      return '已追加到任务';
    case 'ask_user':
      return '待你确认';
    case 'control_command':
      return '控制指令';
    default:
      return null;
  }
}

export default function AgentChatScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const wsCleanupRef = useRef<(() => void) | null>(null);
  const detailTaskIdRef = useRef<string | null>(null);

  const [config, setConfig] = useState<BridgeConfig>({
    url: '',
    token: '',
    defaultModel: 'inherit',
    defaultMode: 'balanced',
    defaultCwd: '',
  });
  const [connState, setConnState] = useState<ConnectionState>('unconfigured');
  const [connError, setConnError] = useState<string | null>(null);
  const [status, setStatus] = useState<AgentStatus | null>(null);

  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const [draftPrompt, setDraftPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Left drawer
  const [drawerVisible, setDrawerVisible] = useState(false);

  // Pairing modal
  const [pairingVisible, setPairingVisible] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingFeedback, setPairingFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);

  // Task detail modal
  const [detailVisible, setDetailVisible] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTask, setDetailTask] = useState<AgentTask | null>(null);
  const [detailSteps, setDetailSteps] = useState<AgentTaskStep[]>([]);
  const [detailApprovals, setDetailApprovals] = useState<AgentApproval[]>([]);
  const [followupInput, setFollowupInput] = useState('');
  const [detailBusy, setDetailBusy] = useState(false);

  // Memory editor modal
  const [memoryVisible, setMemoryVisible] = useState(false);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryText, setMemoryText] = useState('');
  const [memorySaving, setMemorySaving] = useState(false);

  // OTA state
  const [otaBusy, setOtaBusy] = useState(false);
  const [otaStatusText, setOtaStatusText] = useState<string | null>(null);
  const otaMeta = getOtaSnapshot();

  const tasksMap = useMemo(() => {
    const map: Record<string, AgentTask> = {};
    for (const t of tasks) {
      map[t.id] = t;
    }
    return map;
  }, [tasks]);

  const scrollToBottom = useCallback((animated = true) => {
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated });
    }, 60);
  }, []);

  const refreshTaskDetail = useCallback(async (cfg: BridgeConfig, taskId: string) => {
    const detail = await getAgentTaskDetail(cfg, taskId);
    if (detailTaskIdRef.current === taskId) {
      setDetailTask(detail.task);
      setDetailSteps(detail.steps);
      setDetailApprovals(detail.approvals);
    }
  }, []);

  const syncAll = useCallback(async (cfg: BridgeConfig, silent = false) => {
    if (!cfg.url || !cfg.token) {
      setConnState('unconfigured');
      setStatus(null);
      setMessages([]);
      setTasks([]);
      return false;
    }
    if (!silent) {
      setConnState('connecting');
      setConnError(null);
    }
    try {
      const [nextStatus, nextChat, nextTasks] = await Promise.all([
        fetchAgentStatus(cfg),
        listAgentChat(cfg, 80),
        listAgentTasks(cfg),
      ]);
      setStatus(nextStatus);
      setMessages(nextChat);
      setTasks(nextTasks);
      setConnState('online');
      setConnError(null);
      syncOtaEndpointFromBridge(cfg);
      return true;
    } catch (e) {
      setConnState('error');
      setConnError(e instanceof Error ? e.message : '无法连接到个人 Agent');
      return false;
    }
  }, []);

  const bindWebSocket = useCallback(
    (cfg: BridgeConfig) => {
      if (wsCleanupRef.current) {
        wsCleanupRef.current();
        wsCleanupRef.current = null;
      }
      if (!cfg.url || !cfg.token) return;

      wsCleanupRef.current = connectAgentWebSocket(cfg, (event, payload) => {
        const data = (payload ?? {}) as Record<string, unknown>;
        if (event === 'chat') {
          const msg = (data.message ?? data) as AgentChatMessage;
          if (msg?.id && msg?.text !== undefined) {
            setMessages((prev) => {
              if (prev.some((m) => m.id === msg.id)) return prev;
              return [...prev, msg];
            });
            scrollToBottom(true);
          }
        } else if (event === 'task.created' || event === 'task.updated') {
          const task = (data.task ?? data) as AgentTask;
          if (task?.id) {
            setTasks((prev) => {
              const idx = prev.findIndex((t) => t.id === task.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = task;
                return next;
              }
              return [task, ...prev];
            });
            if (detailTaskIdRef.current === task.id) {
              setDetailTask(task);
              void refreshTaskDetail(cfg, task.id).catch(() => undefined);
            }
          }
          void fetchAgentStatus(cfg)
            .then(setStatus)
            .catch(() => undefined);
        } else if (event === 'task.step') {
          const step = data.step as AgentTaskStep | undefined;
          const taskId = String(data.task_id ?? step?.task_id ?? '');
          if (taskId && detailTaskIdRef.current === taskId && step) {
            setDetailSteps((prev) => {
              if (prev.some((s) => s.id === step.id)) return prev;
              return [...prev, step];
            });
          }
        } else if (
          event === 'approval.created' ||
          event === 'approval.resolved' ||
          event === 'status'
        ) {
          void fetchAgentStatus(cfg)
            .then(setStatus)
            .catch(() => undefined);
          if (detailTaskIdRef.current) {
            void refreshTaskDetail(cfg, detailTaskIdRef.current).catch(() => undefined);
          }
        }
      });
    },
    [refreshTaskDetail, scrollToBottom],
  );

  useEffect(() => {
    let active = true;
    (async () => {
      const saved = await loadBridgeConfig();
      if (!active) return;
      setConfig(saved);
      const ok = await syncAll(saved);
      if (ok && active) {
        bindWebSocket(saved);
        scrollToBottom(false);
      }
    })();
    return () => {
      active = false;
      wsCleanupRef.current?.();
      wsCleanupRef.current = null;
    };
  }, [bindWebSocket, scrollToBottom, syncAll]);

  useFocusEffect(
    useCallback(() => {
      if (config.url && config.token) {
        void syncAll(config, true);
      }
    }, [config, syncAll]),
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    const ok = await syncAll(config, true);
    if (ok) bindWebSocket(config);
    setRefreshing(false);
  }, [bindWebSocket, config, syncAll]);

  const openPairingModal = () => {
    setUrlInput(config.url || 'http://8.153.102.156/agent');
    setTokenInput(config.token);
    setPairingFeedback(null);
    setPairingVisible(true);
  };

  const handlePastePairing = async () => {
    const raw = await Clipboard.getStringAsync();
    if (!raw.trim()) {
      setPairingFeedback({ ok: false, text: '剪贴板为空，请先复制配对 JSON 或 URL' });
      return;
    }
    const parsed = parsePairingText(raw);
    if (!parsed) {
      setPairingFeedback({ ok: false, text: '未能从剪贴板解析有效配对信息' });
      return;
    }
    if (parsed.url) setUrlInput(parsed.url);
    if (parsed.token) setTokenInput(parsed.token);
    if (parsed.url && parsed.token) {
      setPairingFeedback({ ok: true, text: '已识别服务器地址与 Token，点击保存即可连接' });
    } else if (parsed.url) {
      setPairingFeedback({ ok: true, text: '已填入服务器地址，请确认 Token' });
    } else {
      setPairingFeedback({ ok: false, text: '未能从剪贴板解析有效配对信息' });
    }
  };

  const handleSavePairing = async () => {
    const cleanUrl = normalizeBridgeUrl(urlInput);
    const cleanToken = tokenInput.trim();
    if (!cleanUrl || !cleanToken) {
      setPairingFeedback({ ok: false, text: '请填写完整的 Agent 服务地址和 Token' });
      return;
    }
    setPairingBusy(true);
    setPairingFeedback(null);
    const nextCfg: BridgeConfig = {
      ...config,
      url: cleanUrl,
      token: cleanToken,
    };
    try {
      const nextStatus = await fetchAgentStatus(nextCfg);
      await saveBridgeConfig(nextCfg);
      setConfig(nextCfg);
      setStatus(nextStatus);
      await syncAll(nextCfg, true);
      bindWebSocket(nextCfg);
      setPairingVisible(false);
    } catch (e) {
      setPairingFeedback({
        ok: false,
        text: e instanceof Error ? e.message : '连接验证失败',
      });
    } finally {
      setPairingBusy(false);
    }
  };

  const handleClearPairing = () => {
    Alert.alert('清除连接配置？', '仅删除本机保存的地址和 Token，不会影响电脑端 Agent。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清除',
        style: 'destructive',
        onPress: async () => {
          await clearBridgeConfig();
          wsCleanupRef.current?.();
          wsCleanupRef.current = null;
          setConfig({
            url: '',
            token: '',
            defaultModel: 'inherit',
            defaultMode: 'balanced',
            defaultCwd: '',
          });
          setConnState('unconfigured');
          setStatus(null);
          setMessages([]);
          setTasks([]);
          setPairingVisible(false);
        },
      },
    ]);
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? draftPrompt).trim();
    if (!text || sending) return;
    if (!config.url || !config.token || connState !== 'online') {
      openPairingModal();
      return;
    }

    if (!overrideText) setDraftPrompt('');
    setSending(true);
    const tempId = `temp-user-${Date.now()}`;
    const optimisticMsg: AgentChatMessage = {
      id: tempId,
      role: 'user',
      text,
      at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);
    scrollToBottom(true);

    try {
      const res = await sendAgentChat(config, text);
      setMessages((prev) => {
        const filtered = prev.filter(
          (m) => m.id !== tempId && m.id !== res.user_message.id && m.id !== res.agent_message.id,
        );
        return [...filtered, res.user_message, res.agent_message];
      });
      if (res.task) {
        const task = res.task;
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === task.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = task;
            return next;
          }
          return [task, ...prev];
        });
      }
      void fetchAgentStatus(config)
        .then(setStatus)
        .catch(() => undefined);
      scrollToBottom(true);
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      if (!overrideText) setDraftPrompt(text);
      Alert.alert('发送失败', e instanceof Error ? e.message : '请检查网络或 Agent 服务状态');
    } finally {
      setSending(false);
    }
  };

  const handleCopyMessage = async (msg: AgentChatMessage) => {
    await Clipboard.setStringAsync(msg.text);
    setCopiedId(msg.id);
    setTimeout(() => {
      setCopiedId((cur) => (cur === msg.id ? null : cur));
    }, 1500);
  };

  const openTaskDetail = async (taskId: string) => {
    if (!config.url || !config.token) return;
    detailTaskIdRef.current = taskId;
    const cached = tasksMap[taskId] ?? null;
    setDetailTask(cached);
    setDetailSteps([]);
    setDetailApprovals([]);
    setFollowupInput('');
    setDetailVisible(true);
    setDetailLoading(true);
    try {
      await refreshTaskDetail(config, taskId);
    } catch (e) {
      Alert.alert('加载任务失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setDetailLoading(false);
    }
  };

  const closeTaskDetail = () => {
    detailTaskIdRef.current = null;
    setDetailVisible(false);
  };

  const handleResolveApproval = async (approvalId: string, decision: string) => {
    if (!config.url || !config.token) return;
    setDetailBusy(true);
    try {
      await resolveAgentApproval(config, approvalId, decision);
      if (detailTaskIdRef.current) {
        await refreshTaskDetail(config, detailTaskIdRef.current);
      }
      await syncAll(config, true);
    } catch (e) {
      Alert.alert('审批失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleSendFollowup = async () => {
    if (!detailTask || !followupInput.trim()) return;
    setDetailBusy(true);
    try {
      const updated = await sendAgentTaskFollowup(config, detailTask.id, followupInput.trim());
      setDetailTask(updated);
      setFollowupInput('');
      await refreshTaskDetail(config, detailTask.id);
      await syncAll(config, true);
    } catch (e) {
      Alert.alert('追问失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const handleCancelTask = async () => {
    if (!detailTask) return;
    setDetailBusy(true);
    try {
      const updated = await cancelAgentTask(config, detailTask.id);
      setDetailTask(updated);
      await refreshTaskDetail(config, detailTask.id);
      await syncAll(config, true);
    } catch (e) {
      Alert.alert('取消失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setDetailBusy(false);
    }
  };

  const openMemoryModal = async () => {
    setDrawerVisible(false);
    setMemoryVisible(true);
    setMemoryLoading(true);
    try {
      const content = await getAgentMemory(config);
      setMemoryText(content);
    } catch (e) {
      Alert.alert('读取记忆失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setMemoryLoading(false);
    }
  };

  const handleSaveMemory = async () => {
    setMemorySaving(true);
    try {
      const saved = await saveAgentMemory(config, memoryText);
      setMemoryText(saved);
      setMemoryVisible(false);
    } catch (e) {
      Alert.alert('保存失败', e instanceof Error ? e.message : '未知错误');
    } finally {
      setMemorySaving(false);
    }
  };

  const handleCheckOta = async () => {
    if (!config.url || !config.token) {
      setOtaStatusText('请先配对 Agent 服务后再检查热更新');
      return;
    }
    setOtaBusy(true);
    setOtaStatusText('正在检查热更新…');
    try {
      const res = await checkAndApplyOtaUpdate(config, (msg) => setOtaStatusText(msg));
      setOtaStatusText(res.message);
      if (res.status === 'updated') {
        Alert.alert('热更新已下载', res.message);
      }
    } catch (e) {
      setOtaStatusText(e instanceof Error ? e.message : '热更新检查失败');
    } finally {
      setOtaBusy(false);
    }
  };

  const isDark = theme.background === '#000000';
  const canvasBg = theme.background;
  const surfaceBg = theme.backgroundElement;
  const surfaceBorder = theme.border;
  const userBubbleBg = theme.backgroundSelected;
  const sendBg = theme.text;
  const sendFg = theme.background;
  const topPadding = Platform.OS === 'ios' ? insets.top : Math.max(insets.top, 8);
  const iosTabClearance =
    Platform.OS === 'ios' ? Math.max(insets.bottom + 54, 86) : insets.bottom + BottomTabInset + 8;

  const statusDotColor =
    connState === 'online'
      ? status?.paused
        ? theme.warning
        : theme.success
      : connState === 'connecting'
        ? theme.warning
        : connState === 'error'
          ? theme.danger
          : theme.textSecondary;

  const centerPillLabel =
    connState === 'online'
      ? status?.paused
        ? 'Agent 已暂停 · 查看工作台'
        : `个人 Agent · ${status?.running_tasks ?? 0} 运行`
      : connState === 'connecting'
        ? '正在连接 Agent…'
        : connState === 'error'
          ? '连接异常 · 重试'
          : '未配对 · 点击连接';

  const canSend = Boolean(draftPrompt.trim()) && !sending;
  const pendingApprovalsCount = status?.pending_approvals ?? 0;

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: canvasBg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.flex, { paddingTop: topPadding }]}>
        {/* Minimal Top Bar */}
        <View style={[styles.topBar, { borderBottomColor: theme.border }]}>
          <Pressable
            onPress={() => {
              Keyboard.dismiss();
              setDrawerVisible(true);
            }}
            hitSlop={6}
            style={({ pressed }) => [
              styles.iconCircleBtn,
              { backgroundColor: surfaceBg, opacity: pressed ? 0.65 : 1 },
            ]}>
            <NavIcon name="line.3.horizontal" fallback="☰" size={18} color={theme.text} />
            <View
              style={[styles.drawerDot, { backgroundColor: statusDotColor, borderColor: canvasBg }]}
            />
          </Pressable>

          <Pressable
            onPress={() => {
              if (connState === 'online') {
                router.push('/workbench' as Href);
              } else {
                openPairingModal();
              }
            }}
            style={({ pressed }) => [
              styles.modelPill,
              {
                backgroundColor:
                  connState === 'error'
                    ? theme.dangerSoft
                    : pendingApprovalsCount > 0
                      ? theme.warningSoft
                      : surfaceBg,
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            {connState === 'online' ? (
              <NavIcon
                name="sparkles"
                fallback="✦"
                size={14}
                color={pendingApprovalsCount > 0 ? theme.warning : theme.accent}
              />
            ) : connState === 'connecting' ? (
              <ActivityIndicator size="small" color={theme.warning} />
            ) : (
              <NavIcon
                name="wifi.slash"
                fallback="!"
                size={14}
                color={connState === 'error' ? theme.danger : theme.textSecondary}
              />
            )}
            <Text
              style={[
                styles.modelPillText,
                { color: connState === 'error' ? theme.danger : theme.text },
              ]}
              numberOfLines={1}>
              {pendingApprovalsCount > 0 ? `${pendingApprovalsCount} 项待审批 · 点击处理` : centerPillLabel}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              if (connState === 'online') {
                void openMemoryModal();
              } else {
                openPairingModal();
              }
            }}
            hitSlop={6}
            style={({ pressed }) => [
              styles.iconCircleBtn,
              { backgroundColor: surfaceBg, opacity: pressed ? 0.65 : 1 },
            ]}>
            <NavIcon name="brain" fallback="🧠" size={17} color={theme.text} />
          </Pressable>
        </View>

        {/* Pending Approvals Quick Banner */}
        {pendingApprovalsCount > 0 && connState === 'online' ? (
          <Pressable
            onPress={() => router.push('/workbench' as Href)}
            style={[styles.alertBanner, { backgroundColor: theme.warningSoft }]}>
            <Text style={[styles.alertBannerText, { color: theme.warning }]}>
              ⚠ 有 {pendingApprovalsCount} 项操作等待你审批（点击前往工作台或打开对应任务卡片）
            </Text>
          </Pressable>
        ) : null}

        {/* Chat Canvas */}
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void onRefresh()}
              tintColor={theme.accent}
            />
          }
          contentContainerStyle={styles.chatScrollContent}>
          <View style={styles.chatInner}>
            {connState !== 'online' ? (
              <Pressable onPress={Keyboard.dismiss} style={styles.emptyStage}>
                <View style={[styles.heroEmblem, { backgroundColor: theme.accentSoft }]}>
                  <NavIcon
                    name={connState === 'error' ? 'wifi.slash' : 'sparkles'}
                    fallback="✦"
                    size={26}
                    color={connState === 'error' ? theme.danger : theme.accent}
                  />
                </View>
                <Text style={[styles.heroTitle, { color: theme.text }]}>
                  {connState === 'connecting'
                    ? '正在连接个人 Agent…'
                    : connState === 'error'
                      ? '无法连接到个人 Agent'
                      : '连接电脑，手机随时对话与派发任务'}
                </Text>
                <Text style={[styles.heroSub, { color: theme.textSecondary }]}>
                  {connError
                    ? connError
                    : '通过自建国内 frp 中转直连电脑 Agent（8.153.102.156/agent），统一管理对话、后台任务与权限审批。'}
                </Text>

                <View style={styles.emptyActions}>
                  <Pressable
                    onPress={openPairingModal}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      { backgroundColor: sendBg, opacity: pressed ? 0.78 : 1 },
                    ]}>
                    <Text style={[styles.primaryButtonText, { color: sendFg }]}>
                      配置连接 / 一键粘贴配对码
                    </Text>
                  </Pressable>

                  {config.url && config.token ? (
                    <Pressable
                      onPress={() => void onRefresh()}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        {
                          backgroundColor: surfaceBg,
                          borderColor: surfaceBorder,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}>
                      <Text style={[styles.secondaryButtonText, { color: theme.text }]}>
                        重新连接
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </Pressable>
            ) : messages.length === 0 ? (
              <Pressable onPress={Keyboard.dismiss} style={styles.emptyStage}>
                <View style={[styles.heroEmblem, { backgroundColor: theme.accentSoft }]}>
                  <NavIcon name="sparkles" fallback="✦" size={28} color={theme.accent} />
                </View>
                <Text style={[styles.heroTitle, { color: theme.text }]}>有什么可以帮你的？</Text>
                <Text style={[styles.heroMeta, { color: theme.textSecondary }]} numberOfLines={1}>
                  个人总控 Agent · 已配置 {(status?.projects ?? []).length} 个项目工作区
                </Text>

                <View style={styles.suggestionGrid}>
                  {QUICK_PROMPTS.map((q) => (
                    <Pressable
                      key={q}
                      onPress={() => void handleSend(q)}
                      style={({ pressed }) => [
                        styles.suggestionCard,
                        {
                          backgroundColor: surfaceBg,
                          borderColor: surfaceBorder,
                          opacity: pressed ? 0.7 : 1,
                        },
                      ]}>
                      <Text style={[styles.suggestionText, { color: theme.text }]} numberOfLines={2}>
                        {q}
                      </Text>
                      <NavIcon name="arrow.up" fallback="↗" size={14} color={theme.textSecondary} />
                    </Pressable>
                  ))}
                </View>
              </Pressable>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user';
                const linkedTask = msg.task_id ? tasksMap[msg.task_id] : undefined;
                const badge = linkedTask ? taskStateBadge(linkedTask.state) : null;
                const badgeBg =
                  badge?.tone === 'accent'
                    ? theme.accentSoft
                    : badge?.tone === 'warning'
                      ? theme.warningSoft
                      : badge?.tone === 'success'
                        ? theme.successSoft
                        : badge?.tone === 'danger'
                          ? theme.dangerSoft
                          : theme.backgroundSelected;
                const badgeFg =
                  badge?.tone === 'accent'
                    ? theme.accent
                    : badge?.tone === 'warning'
                      ? theme.warning
                      : badge?.tone === 'success'
                        ? theme.success
                        : badge?.tone === 'danger'
                          ? theme.danger
                          : theme.textSecondary;
                const routeTag = routeLabel(msg.route_action);

                if (isUser) {
                  return (
                    <View key={msg.id} style={styles.userRow}>
                      <View style={[styles.userBubble, { backgroundColor: userBubbleBg }]}>
                        <Text selectable style={[styles.userText, { color: theme.text }]}>
                          {msg.text}
                        </Text>
                      </View>
                    </View>
                  );
                }

                return (
                  <View key={msg.id} style={styles.assistantTurn}>
                    <View style={styles.assistantHeader}>
                      <View style={[styles.assistantBadge, { backgroundColor: theme.accentSoft }]}>
                        <NavIcon name="sparkles" fallback="✦" size={12} color={theme.accent} />
                      </View>
                      <Text style={[styles.assistantLabel, { color: theme.textSecondary }]}>
                        个人 Agent
                      </Text>
                      {routeTag ? (
                        <View style={[styles.routePill, { backgroundColor: surfaceBg }]}>
                          <Text style={[styles.routePillText, { color: theme.textSecondary }]}>
                            {routeTag}
                          </Text>
                        </View>
                      ) : null}
                      <Text style={[styles.assistantClock, { color: theme.textSecondary }]}>
                        {formatClock(msg.at)}
                      </Text>
                    </View>

                    {msg.text ? <ChatMarkdown content={msg.text} /> : null}

                    {/* Linked Task Status Card */}
                    {msg.task_id ? (
                      <Pressable
                        onPress={() => void openTaskDetail(msg.task_id!)}
                        style={({ pressed }) => [
                          styles.taskInlineCard,
                          {
                            backgroundColor: surfaceBg,
                            borderColor:
                              linkedTask?.state === 'waiting_approval'
                                ? theme.warning
                                : surfaceBorder,
                            opacity: pressed ? 0.78 : 1,
                          },
                        ]}>
                        <View style={styles.taskInlineTop}>
                          <Text
                            style={[styles.taskInlineTitle, { color: theme.text }]}
                            numberOfLines={1}>
                            {linkedTask?.title ?? `后台任务 ${msg.task_id}`}
                          </Text>
                          {badge ? (
                            <View style={[styles.taskInlineBadge, { backgroundColor: badgeBg }]}>
                              <Text style={[styles.taskInlineBadgeText, { color: badgeFg }]}>
                                {badge.label}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        <Text
                          style={[styles.taskInlineSub, { color: theme.textSecondary }]}
                          numberOfLines={2}>
                          {linkedTask?.result_summary
                            ? linkedTask.result_summary
                            : linkedTask
                              ? `项目：${linkedTask.project} · 点击查看实时步骤、追问或审批`
                              : '点击查看任务详情'}
                        </Text>
                      </Pressable>
                    ) : null}

                    {msg.text ? (
                      <View style={styles.assistantFooter}>
                        <Pressable
                          onPress={() => void handleCopyMessage(msg)}
                          hitSlop={8}
                          style={({ pressed }) => [
                            styles.copyAction,
                            { opacity: pressed ? 0.6 : 1 },
                          ]}>
                          <NavIcon
                            name={copiedId === msg.id ? 'checkmark' : 'doc.on.doc'}
                            fallback={copiedId === msg.id ? '✓' : '❐'}
                            size={13}
                            color={copiedId === msg.id ? theme.success : theme.textSecondary}
                          />
                          <Text
                            style={[
                              styles.copyActionText,
                              { color: copiedId === msg.id ? theme.success : theme.textSecondary },
                            ]}>
                            {copiedId === msg.id ? '已复制' : '复制'}
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}

            {sending ? (
              <View style={styles.thinkingRow}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.thinkingText, { color: theme.textSecondary }]}>
                  Agent 正在理解意图与调度…
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>

        {/* Bottom Composer */}
        <View
          style={{
            paddingBottom: iosTabClearance,
            backgroundColor: canvasBg,
          }}>
          <View
            style={[
              styles.composerPill,
              {
                backgroundColor: isDark ? theme.backgroundElement : '#F7F8FA',
                borderColor: surfaceBorder,
              },
            ]}>
            <TextInput
              value={draftPrompt}
              onChangeText={setDraftPrompt}
              placeholder={
                connState === 'online'
                  ? '给个人 Agent 发消息，自动判断直接回复或派发后台任务…'
                  : '请先点击上方“未配对”完成连接'
              }
              placeholderTextColor={theme.textSecondary}
              multiline
              style={[styles.composerInput, { color: theme.text }]}
              editable={!sending}
            />

            <View style={styles.composerToolbar}>
              <View style={styles.composerLeftChips}>
                <Pressable
                  onPress={() => router.push('/workbench' as Href)}
                  style={({ pressed }) => [
                    styles.miniChip,
                    {
                      backgroundColor: canvasBg,
                      borderColor: surfaceBorder,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}>
                  <NavIcon name="checklist" fallback="☰" size={12} color={theme.accent} />
                  <Text style={[styles.miniChipText, { color: theme.text }]} numberOfLines={1}>
                    工作台 ({status?.running_tasks ?? 0} 运行)
                  </Text>
                </Pressable>

                {pendingApprovalsCount > 0 ? (
                  <Pressable
                    onPress={() => router.push('/workbench' as Href)}
                    style={({ pressed }) => [
                      styles.miniChip,
                      {
                        backgroundColor: theme.warningSoft,
                        borderColor: theme.warning,
                        opacity: pressed ? 0.7 : 1,
                      },
                    ]}>
                    <Text style={[styles.miniChipText, { color: theme.warning }]} numberOfLines={1}>
                      {pendingApprovalsCount} 待审批
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.composerRightActions}>
                <Pressable
                  onPress={Keyboard.dismiss}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.dismissKeyBtn,
                    {
                      backgroundColor: canvasBg,
                      borderColor: surfaceBorder,
                      opacity: pressed ? 0.65 : 1,
                    },
                  ]}>
                  <NavIcon
                    name="keyboard.chevron.compact.down"
                    fallback="⌄"
                    size={16}
                    color={theme.textSecondary}
                  />
                </Pressable>

                <Pressable
                  disabled={!canSend}
                  onPress={() => void handleSend()}
                  style={({ pressed }) => [
                    styles.circleSendBtn,
                    {
                      backgroundColor: canSend ? sendBg : theme.backgroundSelected,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}>
                  {sending ? (
                    <ActivityIndicator size="small" color={sendFg} />
                  ) : (
                    <NavIcon
                      name="arrow.up"
                      fallback="↑"
                      size={16}
                      color={canSend ? sendFg : theme.textSecondary}
                    />
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* Left Drawer Modal */}
      <Modal
        visible={drawerVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setDrawerVisible(false)}>
        <View style={styles.drawerOverlay}>
          <View
            style={[
              styles.drawerPanel,
              {
                backgroundColor: surfaceBg,
                paddingTop: Math.max(insets.top + 8, 24),
                paddingBottom: Math.max(insets.bottom + 14, 24),
              },
            ]}>
            <View style={styles.drawerHeader}>
              <Text style={[styles.drawerTitle, { color: theme.text }]}>个人 Agent</Text>
              <Pressable
                onPress={() => void onRefresh()}
                style={({ pressed }) => [
                  styles.drawerNewBtn,
                  { backgroundColor: sendBg, opacity: pressed ? 0.75 : 1 },
                ]}>
                <Text style={[styles.drawerNewBtnText, { color: sendFg }]}>刷新</Text>
              </Pressable>
            </View>

            <View style={styles.drawerShortcuts}>
              <Pressable
                onPress={() => void openMemoryModal()}
                style={[styles.drawerShortcutBtn, { backgroundColor: canvasBg, borderColor: surfaceBorder }]}>
                <Text style={[styles.drawerShortcutText, { color: theme.text }]}>🧠 长期记忆</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setDrawerVisible(false);
                  router.push('/workbench' as Href);
                }}
                style={[styles.drawerShortcutBtn, { backgroundColor: canvasBg, borderColor: surfaceBorder }]}>
                <Text style={[styles.drawerShortcutText, { color: theme.text }]}>📋 工作台</Text>
              </Pressable>
            </View>

            <Text style={[styles.drawerSectionTitle, { color: theme.textSecondary }]}>
              最近后台任务 ({tasks.length})
            </Text>

            <ScrollView style={styles.flex} contentContainerStyle={styles.sessionsList}>
              {tasks.length === 0 ? (
                <Text style={[styles.emptyHint, { color: theme.textSecondary }]}>
                  暂无后台任务。直接在对话中让 Agent 查代码、改文件或跑命令即可自动创建。
                </Text>
              ) : (
                tasks.slice(0, 20).map((t) => {
                  const badge = taskStateBadge(t.state);
                  return (
                    <Pressable
                      key={t.id}
                      onPress={() => {
                        setDrawerVisible(false);
                        void openTaskDetail(t.id);
                      }}
                      style={({ pressed }) => [
                        styles.sessionRow,
                        {
                          backgroundColor: canvasBg,
                          borderColor: surfaceBorder,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}>
                      <View style={styles.taskInlineTop}>
                        <Text
                          style={[styles.sessionRowTitle, { color: theme.text, flex: 1 }]}
                          numberOfLines={1}>
                          {t.title}
                        </Text>
                        <Text style={[styles.sessionRowMeta, { color: theme.accent }]}>
                          {badge.label}
                        </Text>
                      </View>
                      <Text style={[styles.sessionRowMeta, { color: theme.textSecondary }]} numberOfLines={1}>
                        {t.project} · {formatDateTime(t.updated_at)}
                      </Text>
                    </Pressable>
                  );
                })
              )}
            </ScrollView>

            {/* OTA Update Button */}
            <Pressable
              onPress={() => void handleCheckOta()}
              disabled={otaBusy}
              style={({ pressed }) => [
                styles.drawerOtaBtn,
                {
                  backgroundColor: canvasBg,
                  borderColor: surfaceBorder,
                  opacity: pressed || otaBusy ? 0.7 : 1,
                },
              ]}>
              <View style={styles.drawerOtaLeft}>
                {otaBusy ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : (
                  <NavIcon name="arrow.triangle.2.circlepath" fallback="↻" size={14} color={theme.accent} />
                )}
                <Text style={[styles.drawerOtaTitle, { color: theme.text }]}>
                  检查 OTA 热更新
                </Text>
              </View>
              <Text style={[styles.drawerOtaSub, { color: theme.textSecondary }]} numberOfLines={2}>
                {otaStatusText ??
                  `原生 v${otaMeta.runtimeVersion} · ${
                    otaMeta.isEmbeddedLaunch
                      ? '内置包'
                      : `更新 ${(otaMeta.updateId ?? '-').slice(0, 8)}`
                  }`}
              </Text>
            </Pressable>

            {/* Bottom Connection Card */}
            <View style={[styles.drawerConnCard, { borderTopColor: theme.border }]}>
              <View style={styles.drawerConnInfo}>
                <View style={styles.drawerConnStatusRow}>
                  <View style={[styles.connDot, { backgroundColor: statusDotColor }]} />
                  <Text style={[styles.drawerConnTitle, { color: theme.text }]} numberOfLines={1}>
                    {connState === 'online'
                      ? `Agent v${status?.version ?? '0.4'} · ${status?.agy_version ?? 'agy'}`
                      : connState === 'connecting'
                        ? '正在连接…'
                        : connState === 'error'
                          ? '连接异常'
                          : '未配置 Agent'}
                  </Text>
                </View>
                {config.url ? (
                  <Text style={[styles.drawerConnSub, { color: theme.textSecondary }]} numberOfLines={1}>
                    {config.url}
                  </Text>
                ) : null}
              </View>
              <Pressable
                onPress={() => {
                  setDrawerVisible(false);
                  openPairingModal();
                }}
                style={({ pressed }) => [
                  styles.drawerConnBtn,
                  { backgroundColor: canvasBg, borderColor: surfaceBorder, opacity: pressed ? 0.7 : 1 },
                ]}>
                <Text style={[styles.drawerConnBtnText, { color: theme.accent }]}>连接设置</Text>
              </Pressable>
            </View>
          </View>

          <Pressable style={styles.drawerDismissArea} onPress={() => setDrawerVisible(false)} />
        </View>
      </Modal>

      {/* Task Detail Modal */}
      <Modal
        visible={detailVisible}
        animationType="slide"
        transparent
        onRequestClose={closeTaskDetail}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
                {detailTask?.title ?? '任务详情'}
              </Text>
              <Pressable onPress={closeTaskDetail}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.modalScrollContent}>
              {detailLoading && !detailTask ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : null}

              {detailTask ? (
                <>
                  <View style={[styles.detailCard, { backgroundColor: canvasBg, borderColor: surfaceBorder }]}>
                    <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>
                      项目：{detailTask.project} · 状态：{taskStateBadge(detailTask.state).label}
                    </Text>
                    <Text selectable style={[styles.detailPrompt, { color: theme.text }]}>
                      {detailTask.prompt}
                    </Text>
                    {detailTask.result_summary ? (
                      <View style={[styles.detailSummaryBox, { backgroundColor: surfaceBg }]}>
                        <ChatMarkdown content={detailTask.result_summary} />
                      </View>
                    ) : null}
                  </View>

                  {/* Pending Approvals inside Task */}
                  {detailApprovals
                    .filter((a) => a.state === 'pending')
                    .map((app) => {
                      const opts = parseApprovalOptions(app.options_json);
                      const buttons = opts.length > 0 ? opts : ['allow', 'deny'];
                      return (
                        <View
                          key={app.id}
                          style={[
                            styles.detailCard,
                            { backgroundColor: theme.warningSoft, borderColor: theme.warning },
                          ]}>
                          <Text style={[styles.fieldLabel, { color: theme.warning }]}>
                            需要确认：{app.tool}
                          </Text>
                          <Text selectable style={[styles.helperText, { color: theme.text }]}>
                            {app.detail}
                          </Text>
                          {app.allow_rule ? (
                            <Text
                              selectable
                              style={[
                                styles.pickerSub,
                                { color: theme.textSecondary, fontFamily: Fonts.mono },
                              ]}>
                              {app.allow_rule}
                            </Text>
                          ) : null}
                          <View style={styles.approvalBtnRow}>
                            {buttons.map((choice) => {
                              const isDeny = choice === 'deny' || choice === '拒绝';
                              return (
                                <Pressable
                                  key={choice}
                                  disabled={detailBusy}
                                  onPress={() => void handleResolveApproval(app.id, choice)}
                                  style={[
                                    styles.approvalBtn,
                                    {
                                      backgroundColor: isDeny ? theme.dangerSoft : theme.accent,
                                    },
                                  ]}>
                                  <Text
                                    style={[
                                      styles.approvalBtnText,
                                      { color: isDeny ? theme.danger : '#FFFFFF' },
                                    ]}>
                                    {choice === 'allow' ? '允许执行' : choice === 'deny' ? '拒绝' : choice}
                                  </Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        </View>
                      );
                    })}

                  {/* Execution Steps */}
                  <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>
                    执行轨迹 ({detailSteps.length})
                  </Text>
                  {detailSteps.length === 0 ? (
                    <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                      暂无步骤输出…
                    </Text>
                  ) : (
                    detailSteps.map((s) => (
                      <View
                        key={s.id}
                        style={[styles.stepRow, { backgroundColor: canvasBg, borderColor: surfaceBorder }]}>
                        <Text style={[styles.stepMeta, { color: theme.textSecondary }]}>
                          #{s.seq} · {formatClock(s.at)}
                        </Text>
                        <Text selectable style={[styles.stepText, { color: theme.text }]}>
                          {s.text}
                        </Text>
                      </View>
                    ))
                  )}
                </>
              ) : null}
            </ScrollView>

            {detailTask ? (
              <View style={styles.detailFooter}>
                <View style={styles.detailFollowupRow}>
                  <TextInput
                    value={followupInput}
                    onChangeText={setFollowupInput}
                    placeholder="对这个任务继续追问或补充指令…"
                    placeholderTextColor={theme.textSecondary}
                    style={[
                      styles.modalInput,
                      styles.flex,
                      {
                        color: theme.text,
                        borderColor: theme.border,
                        backgroundColor: theme.background,
                      },
                    ]}
                  />
                  <Pressable
                    disabled={!followupInput.trim() || detailBusy}
                    onPress={() => void handleSendFollowup()}
                    style={[
                      styles.followupSendBtn,
                      {
                        backgroundColor: followupInput.trim() ? sendBg : theme.backgroundSelected,
                      },
                    ]}>
                    <Text
                      style={{
                        color: followupInput.trim() ? sendFg : theme.textSecondary,
                        fontWeight: '700',
                        fontSize: 13,
                      }}>
                      发送
                    </Text>
                  </Pressable>
                </View>

                {detailTask.state === 'queued' ||
                detailTask.state === 'running' ||
                detailTask.state === 'waiting_approval' ? (
                  <Pressable
                    disabled={detailBusy}
                    onPress={() => void handleCancelTask()}
                    style={[
                      styles.secondaryButton,
                      { backgroundColor: theme.dangerSoft, borderColor: theme.danger },
                    ]}>
                    <Text style={[styles.secondaryButtonText, { color: theme.danger }]}>
                      取消任务
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Memory Modal */}
      <Modal
        visible={memoryVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setMemoryVisible(false)}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>长期记忆 (memory.md)</Text>
              <Pressable onPress={() => setMemoryVisible(false)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>

            {memoryLoading ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <TextInput
                value={memoryText}
                onChangeText={setMemoryText}
                multiline
                textAlignVertical="top"
                style={[
                  styles.memoryEditor,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  },
                ]}
              />
            )}

            <Pressable
              disabled={memorySaving || memoryLoading}
              onPress={() => void handleSaveMemory()}
              style={[styles.primaryButton, { backgroundColor: sendBg }]}>
              <Text style={[styles.primaryButtonText, { color: sendFg }]}>
                {memorySaving ? '保存中…' : '保存记忆'}
              </Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Pairing / Connection Modal */}
      <Modal
        visible={pairingVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setPairingVisible(false)}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>连接个人 Agent</Text>
              <Pressable onPress={() => setPairingVisible(false)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.modalScrollContent}>
              <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                输入国内中转地址（如 http://8.153.102.156/agent）及 Token，或复制配对 JSON 后点击下方一键识别。
              </Text>

              <Pressable
                onPress={() => void handlePastePairing()}
                style={[
                  styles.secondaryButton,
                  { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                ]}>
                <Text style={[styles.secondaryButtonText, { color: theme.accent }]}>
                  📋 一键粘贴配对信息
                </Text>
              </Pressable>

              <Text style={[styles.fieldLabel, { color: theme.text }]}>Agent 服务地址</Text>
              <TextInput
                value={urlInput}
                onChangeText={setUrlInput}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder="http://8.153.102.156/agent"
                placeholderTextColor={theme.textSecondary}
                style={[
                  styles.modalInput,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  },
                ]}
              />

              <Text style={[styles.fieldLabel, { color: theme.text }]}>访问 Token</Text>
              <TextInput
                value={tokenInput}
                onChangeText={setTokenInput}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                placeholder="agent/.agent-secret.json 中的 token"
                placeholderTextColor={theme.textSecondary}
                style={[
                  styles.modalInput,
                  {
                    color: theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.background,
                  },
                ]}
              />

              {pairingFeedback ? (
                <View
                  style={[
                    styles.feedbackBox,
                    {
                      backgroundColor: pairingFeedback.ok
                        ? theme.successSoft
                        : theme.dangerSoft,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.feedbackText,
                      { color: pairingFeedback.ok ? theme.success : theme.danger },
                    ]}>
                    {pairingFeedback.text}
                  </Text>
                </View>
              ) : null}

              <Pressable
                disabled={pairingBusy}
                onPress={() => void handleSavePairing()}
                style={[styles.primaryButton, { backgroundColor: sendBg }]}>
                <Text style={[styles.primaryButtonText, { color: sendFg }]}>
                  {pairingBusy ? '正在验证连接…' : '保存并测试连接'}
                </Text>
              </Pressable>

              {config.url ? (
                <Pressable
                  onPress={handleClearPairing}
                  style={[
                    styles.secondaryButton,
                    { backgroundColor: theme.dangerSoft, borderColor: theme.danger },
                  ]}>
                  <Text style={[styles.secondaryButtonText, { color: theme.danger }]}>
                    清除本机连接配置
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  topBar: {
    height: 52,
    paddingHorizontal: Spacing.three,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  drawerDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 9,
    height: 9,
    borderRadius: 5,
    borderWidth: 1.5,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    maxWidth: '64%',
  },
  modelPillText: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  alertBanner: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 8,
  },
  alertBannerText: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  chatScrollContent: {
    flexGrow: 1,
    paddingVertical: Spacing.three,
  },
  chatInner: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.three,
    gap: 18,
    flexGrow: 1,
  },
  emptyStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
    gap: 12,
  },
  heroEmblem: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    fontSize: 21,
    fontWeight: '700',
    textAlign: 'center',
  },
  heroSub: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 320,
  },
  heroMeta: {
    fontSize: 13,
    textAlign: 'center',
  },
  emptyActions: {
    marginTop: 8,
    gap: 10,
    width: '100%',
    maxWidth: 280,
  },
  suggestionGrid: {
    width: '100%',
    gap: 8,
    marginTop: 10,
  },
  suggestionCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  suggestionText: {
    fontSize: 14,
    fontWeight: '500',
    flex: 1,
  },
  userRow: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '86%',
    borderRadius: 20,
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  userText: {
    fontSize: 15,
    lineHeight: 22,
  },
  assistantTurn: {
    gap: 8,
  },
  assistantHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  assistantBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  assistantLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  routePill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  routePillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  assistantClock: {
    fontSize: 11,
    marginLeft: 'auto',
  },
  taskInlineCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  taskInlineTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  taskInlineTitle: {
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
  },
  taskInlineBadge: {
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 3,
  },
  taskInlineBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  taskInlineSub: {
    fontSize: 12,
    lineHeight: 17,
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  thinkingText: {
    fontSize: 14,
    fontStyle: 'italic',
  },
  assistantFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingTop: 2,
  },
  copyAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  copyActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  composerPill: {
    alignSelf: 'center',
    width: '94%',
    maxWidth: MaxContentWidth,
    borderRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 8,
    paddingBottom: 8,
    marginTop: 4,
    gap: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  composerInput: {
    fontSize: 16,
    lineHeight: 22,
    minHeight: 34,
    maxHeight: 120,
    paddingHorizontal: 4,
    paddingVertical: 2,
  },
  composerToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  composerLeftChips: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
  },
  miniChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 160,
  },
  miniChipText: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  composerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dismissKeyBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleSendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButton: {
    borderRadius: 999,
    paddingVertical: 14,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.48)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: Spacing.three,
    paddingBottom: 34,
    gap: 12,
  },
  modalTall: {
    maxHeight: '84%',
  },
  modalScrollContent: {
    gap: 12,
    paddingBottom: 8,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  modalClose: {
    fontSize: 15,
    fontWeight: '600',
  },
  helperText: {
    fontSize: 13,
    lineHeight: 19,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  feedbackBox: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  feedbackText: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  drawerOverlay: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  drawerPanel: {
    width: '82%',
    maxWidth: 340,
    paddingHorizontal: Spacing.three,
    gap: 12,
  },
  drawerDismissArea: {
    flex: 1,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  drawerTitle: {
    fontSize: 20,
    fontWeight: '700',
  },
  drawerNewBtn: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  drawerNewBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  drawerShortcuts: {
    flexDirection: 'row',
    gap: 8,
  },
  drawerShortcutBtn: {
    flex: 1,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
    alignItems: 'center',
  },
  drawerShortcutText: {
    fontSize: 13,
    fontWeight: '600',
  },
  drawerSectionTitle: {
    fontSize: 12,
    fontWeight: '600',
  },
  sessionsList: {
    gap: 8,
    paddingBottom: 8,
  },
  emptyHint: {
    fontSize: 13,
    lineHeight: 19,
  },
  sessionRow: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 11,
    gap: 4,
  },
  sessionRowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  sessionRowMeta: {
    fontSize: 11,
  },
  drawerConnCard: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  drawerConnInfo: {
    flex: 1,
    gap: 2,
  },
  drawerConnStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  connDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  drawerConnTitle: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  drawerConnSub: {
    fontSize: 11,
  },
  drawerConnBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drawerConnBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  drawerOtaBtn: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  drawerOtaLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drawerOtaTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  drawerOtaSub: {
    fontSize: 11,
    lineHeight: 15,
  },
  pickerSub: {
    fontSize: 12,
    lineHeight: 17,
  },
  detailCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  detailPrompt: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  detailSummaryBox: {
    borderRadius: 10,
    padding: 10,
  },
  approvalBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  approvalBtn: {
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  approvalBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  stepRow: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
    gap: 4,
  },
  stepMeta: {
    fontSize: 11,
    fontWeight: '600',
  },
  stepText: {
    fontSize: 13,
    lineHeight: 18,
  },
  detailFooter: {
    gap: 8,
    paddingTop: 4,
  },
  detailFollowupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  followupSendBtn: {
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  memoryEditor: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 14,
    lineHeight: 20,
    minHeight: 240,
    maxHeight: 380,
  },
});
