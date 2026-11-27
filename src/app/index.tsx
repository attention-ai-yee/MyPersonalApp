import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { type SFSymbol, SymbolView } from 'expo-symbols';
import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatMarkdown } from '@/components/chat-markdown';
import { BottomTabInset, Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  cancelBridgeRun,
  checkBridgeHealth,
  clearBridgeConfig,
  createBridgeSession,
  deleteBridgeSession,
  fetchBridgeInfo,
  getBridgeSession,
  listBridgeSessions,
  loadBridgeConfig,
  normalizeBridgeUrl,
  parsePairingText,
  pollBridgeRun,
  saveBridgeConfig,
  sendBridgeMessage,
  updateBridgeSession,
  type BridgeConfig,
  type BridgeInfo,
  type BridgeMessage,
  type BridgeMode,
  type BridgeSession,
  type BridgeSessionSummary,
  type BridgeToolCall,
} from '@/db/bridge-client';
import { checkAndApplyOtaUpdate, syncOtaEndpointFromBridge } from '@/db/ota-client';
import { useTheme } from '@/hooks/use-theme';

const MODE_OPTIONS: ReadonlyArray<{ value: BridgeMode; short: string; label: string; desc: string }> = [
  {
    value: 'balanced',
    short: '平衡',
    label: '🛡️ 平衡模式（推荐）',
    desc: '工作区内可自由读写改代码；受限终端命令会自动拦截并提示，兼顾效率与安全。',
  },
  {
    value: 'plan',
    short: '规划',
    label: '🧭 规划模式（只读）',
    desc: '只做代码分析、排查和方案设计，不直接修改文件或执行写命令。',
  },
  {
    value: 'full',
    short: '全自动',
    label: '🚀 全自动模式',
    desc: '自动批准文件修改与终端命令，适合信任任务（如跑测试、编译部署、Git 操作）。',
  },
];

const QUICK_PROMPTS = [
  '查看当前项目 git 状态和近期改动',
  '列出工作区里的所有项目目录',
  '检查 MyPersonalApp 代码有无潜在问题',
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
    return (
      <SymbolView
        name={name}
        size={size}
        tintColor={color}
        weight="medium"
        fallback={<Text style={{ color, fontSize: size * 0.85, fontWeight: '600' }}>{fallback}</Text>}
      />
    );
  }
  return <Text style={{ color, fontSize: size * 0.88, fontWeight: '600' }}>{fallback}</Text>;
}

function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getBaseName(p: string): string {
  if (!p) return '默认工作区';
  const cleaned = p.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

function getShortModelLabel(slug: string, models: BridgeInfo['models']): string {
  const found = models.find((m) => m.slug === slug);
  const label = found?.label ?? slug;
  return label.replace(/^Gemini\s+/i, '').replace(/^Claude\s+/i, '');
}

function getModeMeta(mode: BridgeMode) {
  return MODE_OPTIONS.find((m) => m.value === mode) ?? MODE_OPTIONS[0];
}

export default function RemoteControlScreen() {
  const theme = useTheme();
  const scheme = useColorScheme();
  const isDark = scheme === 'dark';
  const insets = useSafeAreaInsets();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [config, setConfig] = useState<BridgeConfig>({
    url: '',
    token: '',
    defaultModel: 'gemini-3.8-flash-medium',
    defaultMode: 'balanced',
    defaultCwd: '',
  });
  const [connState, setConnState] = useState<'unconfigured' | 'connecting' | 'online' | 'error'>(
    'connecting'
  );
  const [connError, setConnError] = useState<string | null>(null);
  const [bridgeInfo, setBridgeInfo] = useState<BridgeInfo | null>(null);

  const [sessions, setSessions] = useState<BridgeSessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<BridgeSession | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const activeRunSeqRef = useRef<number>(0);

  const [draftPrompt, setDraftPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [expandedToolGroups, setExpandedToolGroups] = useState<Record<string, boolean>>({});
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});

  // Modals
  const [pairingVisible, setPairingVisible] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingFeedback, setPairingFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [sessionsVisible, setSessionsVisible] = useState(false);
  const [pickerType, setPickerType] = useState<'workspace' | 'model' | 'mode' | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [otaChecking, setOtaChecking] = useState(false);
  const [otaStatusText, setOtaStatusText] = useState<string | null>(null);

  const canvasBg = isDark ? '#0D0D0F' : '#FFFFFF';
  const surfaceBg = isDark ? '#1C1C1E' : '#F4F4F6';
  const surfaceBorder = isDark ? '#2C2C2E' : '#E5E7EB';
  const userBubbleBg = isDark ? '#2A2A2E' : '#F2F4F7';
  const sendBg = isDark ? '#FFFFFF' : '#111827';
  const sendFg = isDark ? '#111827' : '#FFFFFF';

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const scrollToBottom = useCallback((animated = true) => {
    setTimeout(() => {
      scrollRef.current?.scrollToEnd({ animated });
    }, 80);
  }, []);

  const refreshSessionsList = useCallback(async (cfg: BridgeConfig) => {
    const list = await listBridgeSessions(cfg);
    setSessions(list);
    return list;
  }, []);

  const attachPolling = useCallback(
    (cfg: BridgeConfig, runId: string, sessionId: string) => {
      stopPolling();
      setActiveRunId(runId);

      const pollOnce = async () => {
        try {
          const snapshot = await pollBridgeRun(cfg, runId, activeRunSeqRef.current);
          activeRunSeqRef.current = snapshot.seq;

          if (snapshot.assistantMessage) {
            const incomingMsg = snapshot.assistantMessage;
            setActiveSession((prev) => {
              if (!prev || prev.id !== sessionId) return prev;
              const idx = prev.messages.findIndex((m) => m.id === incomingMsg.id);
              const nextMessages = [...prev.messages];
              if (idx >= 0) {
                nextMessages[idx] = incomingMsg;
              } else {
                nextMessages.push(incomingMsg);
              }
              return {
                ...prev,
                agyConversationId: snapshot.agyConversationId ?? prev.agyConversationId,
                messages: nextMessages,
              };
            });
            scrollToBottom(false);
          }

          if (snapshot.status !== 'RUNNING') {
            stopPolling();
            setActiveRunId(null);
            void refreshSessionsList(cfg).catch(() => {});
          }
        } catch (err) {
          // Transient poll hiccups (e.g. brief lock screen wake) are tolerated unless auth fails
          if (err instanceof Error && err.message.includes('Token')) {
            stopPolling();
            setActiveRunId(null);
            setConnState('error');
            setConnError(err.message);
          }
        }
      };

      void pollOnce();
      pollTimerRef.current = setInterval(() => {
        void pollOnce();
      }, 450);
    },
    [refreshSessionsList, scrollToBottom, stopPolling]
  );

  const openSessionById = useCallback(
    async (cfg: BridgeConfig, sessionId: string) => {
      const detail = await getBridgeSession(cfg, sessionId);
      setActiveSession(detail.session);
      if (detail.activeRun && detail.activeRun.status === 'RUNNING') {
        activeRunSeqRef.current = 0;
        attachPolling(cfg, detail.activeRun.id, detail.session.id);
      } else {
        stopPolling();
        setActiveRunId(null);
      }
      scrollToBottom(false);
    },
    [attachPolling, scrollToBottom, stopPolling]
  );

  const connectAndSync = useCallback(
    async (cfg: BridgeConfig, preferredSessionId?: string) => {
      if (!cfg.url || !cfg.token) {
        setConnState('unconfigured');
        setConnError(null);
        setBridgeInfo(null);
        return;
      }

      setConnState('connecting');
      setConnError(null);
      try {
        const [info, list] = await Promise.all([
          fetchBridgeInfo(cfg),
          listBridgeSessions(cfg),
        ]);
        setBridgeInfo(info);
        setSessions(list);
        setConnState('online');

        const targetId =
          preferredSessionId && list.some((s) => s.id === preferredSessionId)
            ? preferredSessionId
            : list[0]?.id;

        if (targetId) {
          await openSessionById(cfg, targetId);
        } else {
          const created = await createBridgeSession(cfg, {
            cwd: cfg.defaultCwd || info.defaultCwd,
            model: cfg.defaultModel,
            mode: cfg.defaultMode,
          });
          setActiveSession(created);
          setSessions(await listBridgeSessions(cfg));
        }
      } catch (err) {
        setConnState('error');
        setConnError(err instanceof Error ? err.message : '连接 Bridge 失败');
      }
    },
    [openSessionById]
  );

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void (async () => {
        const loaded = await loadBridgeConfig();
        if (cancelled) return;
        setConfig(loaded);
        setUrlInput(loaded.url);
        setTokenInput(loaded.token);
        syncOtaEndpointFromBridge(loaded);
        await connectAndSync(loaded, activeSession?.id);
      })();

      return () => {
        cancelled = true;
        stopPolling();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
  );

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
      stopPolling();
    };
  }, [stopPolling]);

  const openPairingModal = () => {
    Keyboard.dismiss();
    setPairingFeedback(null);
    setPairingVisible(true);
  };

  const openSessionsDrawer = () => {
    Keyboard.dismiss();
    setOtaStatusText(null);
    setSessionsVisible(true);
  };

  const handleCheckOta = async () => {
    if (otaChecking) return;
    setOtaChecking(true);
    setOtaStatusText('检查更新中…');
    const result = await checkAndApplyOtaUpdate(config, (msg) => setOtaStatusText(msg));
    setOtaChecking(false);
    setOtaStatusText(result.message);
  };

  const openPickerModal = (type: 'workspace' | 'model' | 'mode') => {
    Keyboard.dismiss();
    setPickerType(type);
  };

  const handleCreateSession = async () => {
    Keyboard.dismiss();
    if (connState !== 'online') {
      openPairingModal();
      return;
    }
    try {
      stopPolling();
      setActiveRunId(null);
      const created = await createBridgeSession(config, {
        cwd: activeSession?.cwd || config.defaultCwd || bridgeInfo?.defaultCwd,
        model: activeSession?.model || config.defaultModel,
        mode: activeSession?.mode || config.defaultMode,
      });
      setActiveSession(created);
      await refreshSessionsList(config);
      setSessionsVisible(false);
    } catch (err) {
      Alert.alert('新建会话失败', err instanceof Error ? err.message : '未知错误');
    }
  };

  const handleDeleteSession = (item: BridgeSessionSummary) => {
    const runDelete = async () => {
      try {
        await deleteBridgeSession(config, item.id);
        const remaining = await refreshSessionsList(config);
        if (activeSession?.id === item.id) {
          if (remaining[0]) {
            await openSessionById(config, remaining[0].id);
          } else {
            const created = await createBridgeSession(config, {
              cwd: config.defaultCwd || bridgeInfo?.defaultCwd,
              model: config.defaultModel,
              mode: config.defaultMode,
            });
            setActiveSession(created);
            await refreshSessionsList(config);
          }
        }
      } catch (err) {
        Alert.alert('删除失败', err instanceof Error ? err.message : '未知错误');
      }
    };

    if (Platform.OS === 'web') {
      void runDelete();
      return;
    }
    Alert.alert('删除会话', `确认删除「${item.title}」吗？`, [
      { text: '取消', style: 'cancel' },
      { text: '删除', style: 'destructive', onPress: () => void runDelete() },
    ]);
  };

  const handleSend = async (overrideText?: string) => {
    const text = (overrideText ?? draftPrompt).trim();
    if (!text) return;

    Keyboard.dismiss();

    if (connState !== 'online') {
      openPairingModal();
      return;
    }
    if (activeRunId || sending) return;

    setSending(true);
    if (!overrideText) setDraftPrompt('');

    try {
      let targetSession = activeSession;
      if (!targetSession) {
        targetSession = await createBridgeSession(config, {
          cwd: config.defaultCwd || bridgeInfo?.defaultCwd,
          model: config.defaultModel,
          mode: config.defaultMode,
        });
      }

      const resp = await sendBridgeMessage(config, targetSession.id, {
        content: text,
        model: targetSession.model,
        mode: targetSession.mode,
        cwd: targetSession.cwd,
      });

      activeRunSeqRef.current = 0;
      setActiveSession((prev) => {
        const base = prev && prev.id === resp.sessionId ? prev : targetSession;
        return {
          ...base,
          title:
            base.messages.length === 0 && base.title === '新任务会话'
              ? text.slice(0, 28)
              : base.title,
          messages: [...base.messages, resp.userMessage, resp.assistantMessage],
        };
      });
      scrollToBottom(true);
      attachPolling(config, resp.runId, resp.sessionId);
    } catch (err) {
      if (!overrideText) setDraftPrompt(text);
      Alert.alert('发送指令失败', err instanceof Error ? err.message : '未知错误');
    } finally {
      setSending(false);
    }
  };

  const handleCancelRun = async () => {
    if (!activeRunId) return;
    try {
      await cancelBridgeRun(config, activeRunId);
    } catch (err) {
      Alert.alert('停止失败', err instanceof Error ? err.message : '未知错误');
    }
  };

  const handleUpdateSessionConfig = async (
    patch: Partial<Pick<BridgeSession, 'cwd' | 'model' | 'mode'>>
  ) => {
    setPickerType(null);
    const nextCfg: BridgeConfig = {
      ...config,
      defaultCwd: patch.cwd ?? config.defaultCwd,
      defaultModel: patch.model ?? config.defaultModel,
      defaultMode: patch.mode ?? config.defaultMode,
    };
    setConfig(nextCfg);
    void saveBridgeConfig(nextCfg);

    if (!activeSession) return;
    try {
      const updated = await updateBridgeSession(nextCfg, activeSession.id, patch);
      setActiveSession(updated);
      void refreshSessionsList(nextCfg).catch(() => {});
    } catch (err) {
      Alert.alert('更新配置失败', err instanceof Error ? err.message : '未知错误');
    }
  };

  const handlePastePairingFromClipboard = async () => {
    Keyboard.dismiss();
    try {
      const clip = await Clipboard.getStringAsync();
      const parsed = parsePairingText(clip);
      if (!parsed) {
        setPairingFeedback({
          kind: 'error',
          text: '剪贴板未识别到配对 JSON（需包含 url 和 token 字段）。',
        });
        return;
      }
      setUrlInput(parsed.url);
      setTokenInput(parsed.token);
      setPairingFeedback({
        kind: 'success',
        text: '已从剪贴板填入地址和 Token，请点击「测试并保存」。',
      });
    } catch (err) {
      setPairingFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '读取剪贴板失败',
      });
    }
  };

  const handleTestAndSavePairing = async () => {
    Keyboard.dismiss();
    const cleanUrl = normalizeBridgeUrl(urlInput);
    const cleanToken = tokenInput.trim();
    if (!cleanUrl || !cleanToken) {
      setPairingFeedback({ kind: 'error', text: '请填写 Bridge 地址与配对 Token。' });
      return;
    }

    setPairingBusy(true);
    setPairingFeedback(null);
    try {
      await checkBridgeHealth(cleanUrl);
      const info = await fetchBridgeInfo({ url: cleanUrl, token: cleanToken });
      const saved = await saveBridgeConfig({
        ...config,
        url: cleanUrl,
        token: cleanToken,
        defaultCwd: config.defaultCwd || info.defaultCwd,
      });
      setConfig(saved);
      syncOtaEndpointFromBridge(saved);
      setPairingFeedback({
        kind: 'success',
        text: `连接成功！主机 ${info.hostName} · agy v${info.agyVersion}`,
      });
      await connectAndSync(saved);
      setPairingVisible(false);
    } catch (err) {
      setPairingFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : '连接测试失败',
      });
    } finally {
      setPairingBusy(false);
    }
  };

  const handleClearPairing = async () => {
    Keyboard.dismiss();
    await clearBridgeConfig();
    stopPolling();
    setActiveRunId(null);
    setActiveSession(null);
    setSessions([]);
    setBridgeInfo(null);
    setUrlInput('');
    setTokenInput('');
    setConfig({
      url: '',
      token: '',
      defaultModel: 'gemini-3.8-flash-medium',
      defaultMode: 'balanced',
      defaultCwd: '',
    });
    setConnState('unconfigured');
    setConnError(null);
    setPairingFeedback(null);
    setPairingVisible(false);
  };

  const toggleToolGroup = (msgId: string) => {
    setExpandedToolGroups((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const toggleToolExpand = (key: string) => {
    setExpandedTools((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const currentCwd = activeSession?.cwd || config.defaultCwd || bridgeInfo?.defaultCwd || '';
  const currentModel = activeSession?.model || config.defaultModel || 'gemini-3.8-flash-medium';
  const currentMode: BridgeMode = activeSession?.mode || config.defaultMode || 'balanced';
  const modeMeta = getModeMeta(currentMode);

  const modelsList = bridgeInfo?.models ?? [
    { slug: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)', tier: 'fast' },
    { slug: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', tier: 'pro' },
  ];

  const topPadding = Platform.OS === 'web' ? Spacing.six + Spacing.one : insets.top + 6;
  const iosTabClearance =
    insets.bottom >= 60 ? insets.bottom + 8 : Math.max(insets.bottom, 16) + 54;
  const composerBottomSpacing =
    Platform.OS === 'web'
      ? 12
      : keyboardVisible
        ? 8
        : Platform.OS === 'ios'
          ? iosTabClearance
          : insets.bottom + BottomTabInset + 8;

  const statusDotColor =
    connState === 'online'
      ? theme.success
      : connState === 'connecting'
        ? theme.warning
        : connState === 'error'
          ? theme.danger
          : theme.textSecondary;

  const centerPillLabel =
    connState === 'online'
      ? getShortModelLabel(currentModel, modelsList)
      : connState === 'connecting'
        ? '连接中…'
        : connState === 'error'
          ? '连接异常 · 重试'
          : '未配对 · 点击连接';

  const canSend = Boolean(draftPrompt.trim()) && !sending;

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: canvasBg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.flex, { paddingTop: topPadding }]}>
        {/* Minimal Single-Row Header (ChatGPT / Gemini style) */}
        <View style={[styles.topBar, { borderBottomColor: theme.border }]}>
          <Pressable
            onPress={openSessionsDrawer}
            hitSlop={6}
            style={({ pressed }) => [
              styles.iconCircleBtn,
              {
                backgroundColor: surfaceBg,
                opacity: pressed ? 0.65 : 1,
              },
            ]}>
            <NavIcon name="line.3.horizontal" fallback="☰" size={18} color={theme.text} />
            <View
              style={[
                styles.drawerDot,
                { backgroundColor: statusDotColor, borderColor: canvasBg },
              ]}
            />
          </Pressable>

          <Pressable
            onPress={() => {
              if (connState === 'online') {
                openPickerModal('model');
              } else {
                openPairingModal();
              }
            }}
            style={({ pressed }) => [
              styles.modelPill,
              {
                backgroundColor: connState === 'error' ? theme.dangerSoft : surfaceBg,
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            {connState === 'online' ? (
              <NavIcon name="sparkles" fallback="✦" size={14} color={theme.accent} />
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
              {centerPillLabel}
            </Text>
            <NavIcon
              name="chevron.down"
              fallback="▾"
              size={12}
              color={connState === 'error' ? theme.danger : theme.textSecondary}
            />
          </Pressable>

          <Pressable
            onPress={() => void handleCreateSession()}
            hitSlop={6}
            style={({ pressed }) => [
              styles.iconCircleBtn,
              {
                backgroundColor: surfaceBg,
                opacity: pressed ? 0.65 : 1,
              },
            ]}>
            <NavIcon name="square.and.pencil" fallback="✎" size={18} color={theme.text} />
          </Pressable>
        </View>

        {/* Chat Canvas */}
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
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
                    ? '正在连接电脑…'
                    : connState === 'error'
                      ? '无法连接到电脑 Bridge'
                      : '连接电脑，手机随时驱动 Antigravity'}
                </Text>
                <Text style={[styles.heroSub, { color: theme.textSecondary }]}>
                  {connError
                    ? connError
                    : '支持一键粘贴配对串，在公司 5G 或家里 Wi-Fi 下像原生 AI 应用一样对话。'}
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
                      onPress={() => void connectAndSync(config, activeSession?.id)}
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
            ) : !activeSession || activeSession.messages.length === 0 ? (
              <Pressable onPress={Keyboard.dismiss} style={styles.emptyStage}>
                <View style={[styles.heroEmblem, { backgroundColor: theme.accentSoft }]}>
                  <NavIcon name="sparkles" fallback="✦" size={28} color={theme.accent} />
                </View>
                <Text style={[styles.heroTitle, { color: theme.text }]}>有什么可以帮你的？</Text>
                <Text style={[styles.heroMeta, { color: theme.textSecondary }]} numberOfLines={1}>
                  📁 {getBaseName(currentCwd)} · {modeMeta.short}模式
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
              activeSession.messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  userBubbleBg={userBubbleBg}
                  surfaceBg={surfaceBg}
                  surfaceBorder={surfaceBorder}
                  groupExpanded={Boolean(expandedToolGroups[msg.id])}
                  onToggleGroup={() => toggleToolGroup(msg.id)}
                  expandedTools={expandedTools}
                  onToggleTool={toggleToolExpand}
                />
              ))
            )}
          </View>
        </ScrollView>

        {/* Floating ChatGPT / Gemini Pill Composer */}
        <View
          style={[
            styles.composerPill,
            {
              backgroundColor: surfaceBg,
              borderColor: surfaceBorder,
              marginBottom: composerBottomSpacing,
            },
          ]}>
          <TextInput
            value={draftPrompt}
            onChangeText={setDraftPrompt}
            placeholder={
              connState === 'online'
                ? '给 Antigravity 发消息…'
                : '点上方「未配对」完成连接后即可对话'
            }
            placeholderTextColor={theme.textSecondary}
            multiline
            maxLength={4000}
            style={[styles.composerInput, { color: theme.text }]}
          />

          <View style={styles.composerToolbar}>
            <View style={styles.composerLeftChips}>
              <Pressable
                onPress={() => connState === 'online' && openPickerModal('workspace')}
                style={({ pressed }) => [
                  styles.miniChip,
                  {
                    backgroundColor: canvasBg,
                    borderColor: surfaceBorder,
                    opacity: pressed ? 0.7 : connState === 'online' ? 1 : 0.5,
                  },
                ]}>
                <NavIcon name="folder" fallback="📁" size={12} color={theme.textSecondary} />
                <Text style={[styles.miniChipText, { color: theme.text }]} numberOfLines={1}>
                  {getBaseName(currentCwd)}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => openPickerModal('mode')}
                style={({ pressed }) => [
                  styles.miniChip,
                  {
                    backgroundColor: canvasBg,
                    borderColor: surfaceBorder,
                    opacity: pressed ? 0.7 : 1,
                  },
                ]}>
                <NavIcon name="shield" fallback="🛡" size={12} color={theme.accent} />
                <Text style={[styles.miniChipText, { color: theme.text }]} numberOfLines={1}>
                  {modeMeta.short}
                </Text>
              </Pressable>
            </View>

            <View style={styles.composerRightActions}>
              {keyboardVisible ? (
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
              ) : null}

              {activeRunId ? (
                <Pressable
                  onPress={() => void handleCancelRun()}
                  style={({ pressed }) => [
                    styles.circleSendBtn,
                    { backgroundColor: theme.danger, opacity: pressed ? 0.75 : 1 },
                  ]}>
                  <NavIcon name="stop.fill" fallback="■" size={13} color="#FFFFFF" />
                </Pressable>
              ) : (
                <Pressable
                  onPress={() => void handleSend()}
                  disabled={!canSend}
                  style={({ pressed }) => [
                    styles.circleSendBtn,
                    {
                      backgroundColor: canSend ? sendBg : theme.border,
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
              )}
            </View>
          </View>
        </View>
      </View>

      {/* Pairing / Connection Modal */}
      <Modal
        visible={pairingVisible}
        animationType="slide"
        transparent
        onRequestClose={() => {
          Keyboard.dismiss();
          setPairingVisible(false);
        }}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <ScrollView
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.modalScrollContent}>
              <View style={styles.modalHeader}>
                <Text style={[styles.modalTitle, { color: theme.text }]}>Bridge 连接与配对</Text>
                <Pressable
                  onPress={() => {
                    Keyboard.dismiss();
                    setPairingVisible(false);
                  }}>
                  <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
                </Pressable>
              </View>

              <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                支持局域网（`http://192.168.x.x:8787`）或公网 HTTPS 隧道（`https://xxx.ngrok-free.app`）。凭据加密保存在本机 iOS Keychain。
              </Text>

              <Pressable
                onPress={() => void handlePastePairingFromClipboard()}
                style={({ pressed }) => [
                  styles.secondaryButton,
                  {
                    backgroundColor: theme.accentSoft,
                    borderColor: theme.accentSoft,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}>
                <Text style={[styles.secondaryButtonText, { color: theme.accent }]}>
                  从剪贴板一键粘贴配对 JSON
                </Text>
              </Pressable>

              <Text style={[styles.fieldLabel, { color: theme.text }]}>Bridge 地址</Text>
              <TextInput
                value={urlInput}
                onChangeText={setUrlInput}
                placeholder="https://xxx.ngrok-free.app 或 http://192.168.31.124:8787"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="done"
                onSubmitEditing={Keyboard.dismiss}
                style={[
                  styles.modalInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.background,
                    borderColor: theme.border,
                  },
                ]}
              />

              <View style={styles.fieldLabelRow}>
                <Text style={[styles.fieldLabel, { color: theme.text }]}>配对 Token</Text>
                <Pressable onPress={() => setShowToken((v) => !v)}>
                  <Text style={[styles.linkText, { color: theme.accent }]}>
                    {showToken ? '隐藏' : '显示'}
                  </Text>
                </Pressable>
              </View>
              <TextInput
                value={tokenInput}
                onChangeText={setTokenInput}
                placeholder="agy_..."
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry={!showToken}
                returnKeyType="done"
                onSubmitEditing={Keyboard.dismiss}
                style={[
                  styles.modalInput,
                  {
                    color: theme.text,
                    backgroundColor: theme.background,
                    borderColor: theme.border,
                    fontFamily: Fonts.mono,
                  },
                ]}
              />

              {pairingFeedback ? (
                <View
                  style={[
                    styles.feedbackBox,
                    {
                      backgroundColor:
                        pairingFeedback.kind === 'success' ? theme.successSoft : theme.dangerSoft,
                    },
                  ]}>
                  <Text
                    style={[
                      styles.feedbackText,
                      { color: pairingFeedback.kind === 'success' ? theme.success : theme.danger },
                    ]}>
                    {pairingFeedback.text}
                  </Text>
                </View>
              ) : null}

              <Pressable
                onPress={() => void handleTestAndSavePairing()}
                disabled={pairingBusy}
                style={({ pressed }) => [
                  styles.primaryButton,
                  { backgroundColor: theme.accent, opacity: pressed || pairingBusy ? 0.7 : 1 },
                ]}>
                <Text style={[styles.primaryButtonText, { color: '#FFFFFF' }]}>
                  {pairingBusy ? '测试连接中...' : '测试并保存连接'}
                </Text>
              </Pressable>

              {config.url || config.token ? (
                <Pressable
                  onPress={() => void handleClearPairing()}
                  style={({ pressed }) => [
                    styles.secondaryButton,
                    {
                      backgroundColor: theme.dangerSoft,
                      borderColor: theme.dangerSoft,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}>
                  <Text style={[styles.secondaryButtonText, { color: theme.danger }]}>
                    清除已保存的配对信息
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ChatGPT-style Left Sessions Drawer */}
      <Modal
        visible={sessionsVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setSessionsVisible(false)}>
        <View style={styles.drawerBackdrop}>
          <View
            style={[
              styles.drawerPanel,
              {
                backgroundColor: canvasBg,
                borderRightColor: theme.border,
                paddingTop: Math.max(insets.top, 16) + 8,
                paddingBottom: Math.max(insets.bottom, 16) + 8,
              },
            ]}>
            <View style={styles.drawerHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>对话历史</Text>
              <View style={styles.modalHeaderRight}>
                <Pressable
                  onPress={() => void handleCreateSession()}
                  style={({ pressed }) => [
                    styles.drawerNewBtn,
                    { backgroundColor: surfaceBg, opacity: pressed ? 0.7 : 1 },
                  ]}>
                  <NavIcon name="plus" fallback="+" size={14} color={theme.text} />
                  <Text style={[styles.drawerNewText, { color: theme.text }]}>新对话</Text>
                </Pressable>
                <Pressable onPress={() => setSessionsVisible(false)} hitSlop={8}>
                  <Text style={[styles.modalClose, { color: theme.textSecondary }]}>关闭</Text>
                </Pressable>
              </View>
            </View>

            <ScrollView
              style={styles.flex}
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.sessionsList}>
              {sessions.length === 0 ? (
                <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                  暂无对话记录，点击「+ 新对话」开始。
                </Text>
              ) : (
                sessions.map((item) => {
                  const selected = activeSession?.id === item.id;
                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.sessionRow,
                        {
                          backgroundColor: selected ? surfaceBg : 'transparent',
                          borderColor: selected ? surfaceBorder : 'transparent',
                        },
                      ]}>
                      <Pressable
                        onPress={() => {
                          setSessionsVisible(false);
                          void openSessionById(config, item.id);
                        }}
                        style={styles.sessionMain}>
                        <View style={styles.sessionTitleRow}>
                          {item.isRunning ? (
                            <View style={[styles.liveDot, { backgroundColor: theme.success }]} />
                          ) : null}
                          <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>
                            {item.title}
                          </Text>
                        </View>
                        <Text style={[styles.sessionMeta, { color: theme.textSecondary }]} numberOfLines={1}>
                          {item.cwdName} · {item.messageCount} 条 · {formatShortTime(item.updatedAt)}
                        </Text>
                      </Pressable>

                      <Pressable
                        onPress={() => handleDeleteSession(item)}
                        hitSlop={6}
                        style={({ pressed }) => [
                          styles.deleteIconBtn,
                          { opacity: pressed ? 0.55 : 1 },
                        ]}>
                        <NavIcon name="trash" fallback="删" size={14} color={theme.textSecondary} />
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>

            <Pressable
              onPress={() => void handleCheckOta()}
              disabled={otaChecking}
              style={({ pressed }) => [
                styles.drawerOtaBtn,
                {
                  backgroundColor: surfaceBg,
                  borderColor: surfaceBorder,
                  opacity: pressed || otaChecking ? 0.7 : 1,
                },
              ]}>
              <View style={styles.drawerOtaLeft}>
                <NavIcon name="arrow.triangle.2.circlepath" fallback="↻" size={14} color={theme.accent} />
                <Text style={[styles.drawerOtaTitle, { color: theme.text }]} numberOfLines={1}>
                  {otaChecking ? '检查热更新中…' : '检查热更新 (OTA)'}
                </Text>
              </View>
              {otaStatusText ? (
                <Text style={[styles.drawerOtaSub, { color: theme.textSecondary }]} numberOfLines={2}>
                  {otaStatusText}
                </Text>
              ) : null}
            </Pressable>

            <View
              style={[
                styles.drawerFooterCard,
                { backgroundColor: surfaceBg, borderColor: surfaceBorder },
              ]}>
              <View style={styles.drawerFooterInfo}>
                <View style={styles.drawerConnRow}>
                  <View style={[styles.connDot, { backgroundColor: statusDotColor }]} />
                  <Text style={[styles.drawerConnTitle, { color: theme.text }]} numberOfLines={1}>
                    {connState === 'online'
                      ? `${bridgeInfo?.hostName ?? 'PC'} · agy v${bridgeInfo?.agyVersion ?? ''}`
                      : connState === 'connecting'
                        ? '正在连接…'
                        : connState === 'error'
                          ? '连接异常'
                          : '未配置 Bridge'}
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
                  setSessionsVisible(false);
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

          <Pressable style={styles.drawerDismissArea} onPress={() => setSessionsVisible(false)} />
        </View>
      </Modal>

      {/* Picker Modal (Workspace / Model / Mode) */}
      <Modal
        visible={pickerType !== null}
        animationType="slide"
        transparent
        onRequestClose={() => setPickerType(null)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>
                {pickerType === 'workspace'
                  ? '选择电脑工作目录'
                  : pickerType === 'model'
                    ? '选择执行模型'
                    : '选择执行权限模式'}
              </Text>
              <Pressable onPress={() => setPickerType(null)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.sessionsList}>
              {pickerType === 'workspace' &&
                (bridgeInfo?.workspaces ?? []).map((ws) => {
                  const selected = currentCwd === ws.path;
                  return (
                    <Pressable
                      key={ws.path}
                      onPress={() => void handleUpdateSessionConfig({ cwd: ws.path })}
                      style={[
                        styles.pickerItem,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.background,
                          borderColor: selected ? theme.accent : theme.border,
                        },
                      ]}>
                      <Text style={[styles.pickerTitle, { color: theme.text }]}>
                        {ws.isRoot ? `🗂️ ${ws.name} (工作区根目录)` : `📁 ${ws.name}`}
                      </Text>
                      <Text style={[styles.pickerSub, { color: theme.textSecondary }]}>{ws.path}</Text>
                    </Pressable>
                  );
                })}

              {pickerType === 'model' &&
                modelsList.map((m) => {
                  const selected = currentModel === m.slug;
                  return (
                    <Pressable
                      key={m.slug}
                      onPress={() => void handleUpdateSessionConfig({ model: m.slug })}
                      style={[
                        styles.pickerItem,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.background,
                          borderColor: selected ? theme.accent : theme.border,
                        },
                      ]}>
                      <Text style={[styles.pickerTitle, { color: theme.text }]}>{m.label}</Text>
                      <Text
                        style={[
                          styles.pickerSub,
                          { color: theme.textSecondary, fontFamily: Fonts.mono },
                        ]}>
                        {m.slug}
                      </Text>
                    </Pressable>
                  );
                })}

              {pickerType === 'mode' &&
                MODE_OPTIONS.map((opt) => {
                  const selected = currentMode === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => void handleUpdateSessionConfig({ mode: opt.value })}
                      style={[
                        styles.pickerItem,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.background,
                          borderColor: selected ? theme.accent : theme.border,
                        },
                      ]}>
                      <Text style={[styles.pickerTitle, { color: theme.text }]}>{opt.label}</Text>
                      <Text style={[styles.pickerSub, { color: theme.textSecondary }]}>{opt.desc}</Text>
                    </Pressable>
                  );
                })}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

function MessageBubble({
  message,
  userBubbleBg,
  surfaceBg,
  surfaceBorder,
  groupExpanded,
  onToggleGroup,
  expandedTools,
  onToggleTool,
}: {
  message: BridgeMessage;
  userBubbleBg: string;
  surfaceBg: string;
  surfaceBorder: string;
  groupExpanded: boolean;
  onToggleGroup: () => void;
  expandedTools: Record<string, boolean>;
  onToggleTool: (key: string) => void;
}) {
  const theme = useTheme();
  const [copiedMsg, setCopiedMsg] = useState(false);

  if (message.role === 'user') {
    return (
      <View style={styles.userRow}>
        <View style={[styles.userBubble, { backgroundColor: userBubbleBg }]}>
          <Text style={[styles.userText, { color: theme.text }]} selectable>
            {message.content}
          </Text>
        </View>
      </View>
    );
  }

  const isRunning = message.status === 'RUNNING';
  const tools = message.tools ?? [];
  const warnings = message.warnings ?? [];
  const lastTool = tools.length > 0 ? tools[tools.length - 1] : null;

  const handleCopyAssistant = async () => {
    if (!message.content) return;
    await Clipboard.setStringAsync(message.content);
    setCopiedMsg(true);
    setTimeout(() => setCopiedMsg(false), 1500);
  };

  return (
    <View style={styles.assistantProse}>
      {/* Assistant Header + Collapsed Tool Disclosure */}
      <View style={styles.assistantTopRow}>
        <View style={[styles.assistantAvatar, { backgroundColor: theme.accentSoft }]}>
          <NavIcon name="sparkles" fallback="✦" size={13} color={theme.accent} />
        </View>

        {isRunning || tools.length > 0 ? (
          <Pressable
            onPress={onToggleGroup}
            style={({ pressed }) => [
              styles.toolSummaryPill,
              {
                backgroundColor: surfaceBg,
                borderColor: surfaceBorder,
                opacity: pressed ? 0.7 : 1,
              },
            ]}>
            {isRunning ? <ActivityIndicator size="small" color={theme.accent} /> : null}
            <Text style={[styles.toolSummaryText, { color: theme.textSecondary }]} numberOfLines={1}>
              {isRunning
                ? lastTool
                  ? `正在执行 ${lastTool.name}…`
                  : '思考并准备工具…'
                : `已执行 ${tools.length} 个步骤`}
            </Text>
            {tools.length > 0 ? (
              <NavIcon
                name={groupExpanded ? 'chevron.up' : 'chevron.down'}
                fallback={groupExpanded ? '▴' : '▾'}
                size={11}
                color={theme.textSecondary}
              />
            ) : null}
          </Pressable>
        ) : (
          <Text style={[styles.assistantBrand, { color: theme.textSecondary }]}>Antigravity</Text>
        )}
      </View>

      {/* Expandable Tool Timeline */}
      {groupExpanded && tools.length > 0 ? (
        <View style={styles.toolsWrap}>
          {tools.map((tool: BridgeToolCall) => {
            const key = `${message.id}-${tool.stepIndex}`;
            const expanded = Boolean(expandedTools[key]);
            const icon = tool.error ? '❌' : tool.state === 'DONE' ? '✅' : '⏳';
            return (
              <Pressable
                key={key}
                onPress={() => onToggleTool(key)}
                style={[
                  styles.toolCard,
                  { backgroundColor: surfaceBg, borderColor: surfaceBorder },
                ]}>
                <View style={styles.toolHeader}>
                  <Text style={[styles.toolTitle, { color: theme.text }]}>
                    {icon} {tool.name}
                  </Text>
                  <Text style={[styles.toolDuration, { color: theme.textSecondary }]}>
                    {tool.durationSeconds !== null ? `${tool.durationSeconds.toFixed(1)}s` : '运行中'}
                    {expanded ? ' ▲' : ' ▼'}
                  </Text>
                </View>
                {expanded ? (
                  <View style={styles.toolDetail}>
                    {tool.paramsSummary ? (
                      <Text
                        style={[
                          styles.toolDetailText,
                          { color: theme.textSecondary, fontFamily: Fonts.mono },
                        ]}>
                        参数：{tool.paramsSummary}
                      </Text>
                    ) : null}
                    {tool.outputPreview ? (
                      <Text
                        style={[
                          styles.toolDetailText,
                          { color: theme.textSecondary, fontFamily: Fonts.mono },
                        ]}>
                        输出：{tool.outputPreview}
                      </Text>
                    ) : null}
                    {tool.error ? (
                      <Text style={[styles.toolDetailText, { color: theme.danger }]}>
                        错误：{tool.error}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Editorial Markdown Prose */}
      {message.content ? (
        <ChatMarkdown content={message.content} />
      ) : isRunning ? (
        <Text style={[styles.thinkingText, { color: theme.textSecondary }]}>思考中…</Text>
      ) : null}

      {warnings.length > 0 ? (
        <View style={[styles.noticeBox, { backgroundColor: theme.warningSoft }]}>
          <Text style={[styles.noticeText, { color: theme.warning }]}>
            {warnings.join('\n')}
            {warnings.some((w) => /denied|permission/i.test(w))
              ? '\n提示：如该任务需自动执行受限命令，可在底部将模式切换为「全自动」。'
              : ''}
          </Text>
        </View>
      ) : null}

      {message.error ? (
        <View style={[styles.noticeBox, { backgroundColor: theme.dangerSoft }]}>
          <Text style={[styles.noticeText, { color: theme.danger }]}>{message.error}</Text>
        </View>
      ) : null}

      {/* Subtle Footer Actions */}
      {!isRunning ? (
        <View style={styles.assistantFooter}>
          {message.content ? (
            <Pressable
              onPress={() => void handleCopyAssistant()}
              hitSlop={8}
              style={({ pressed }) => [styles.copyAction, { opacity: pressed ? 0.6 : 1 }]}>
              <NavIcon
                name={copiedMsg ? 'checkmark' : 'doc.on.doc'}
                fallback={copiedMsg ? '✓' : '❐'}
                size={12}
                color={theme.textSecondary}
              />
              <Text style={[styles.copyActionText, { color: theme.textSecondary }]}>
                {copiedMsg ? '已复制' : '复制'}
              </Text>
            </Pressable>
          ) : null}

          <Text style={[styles.assistantMeta, { color: theme.textSecondary }]}>
            {message.status === 'CANCELED' ? '已停止' : message.status === 'ERROR' ? '异常结束' : '已完成'}
            {message.durationSeconds !== null && message.durationSeconds !== undefined
              ? ` · ${message.durationSeconds}s`
              : ''}
            {message.usage?.total_tokens ? ` · ${message.usage.total_tokens} tokens` : ''}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  topBar: {
    height: 50,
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
    top: 6,
    right: 6,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    maxWidth: '64%',
  },
  modelPillText: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1,
  },
  chatScrollContent: {
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three,
    paddingBottom: 12,
    alignItems: 'center',
    flexGrow: 1,
  },
  chatInner: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: 20,
    flexGrow: 1,
  },
  emptyStage: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: Spacing.four,
    gap: 12,
  },
  heroEmblem: {
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  heroTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.3,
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
    fontWeight: '500',
  },
  emptyActions: {
    width: '100%',
    maxWidth: 320,
    gap: 10,
    marginTop: 8,
  },
  suggestionGrid: {
    width: '100%',
    gap: 10,
    marginTop: 12,
  },
  suggestionCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  suggestionText: {
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 21,
    flex: 1,
  },
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  userBubble: {
    maxWidth: '82%',
    borderRadius: 22,
    borderBottomRightRadius: 6,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  userText: {
    fontSize: 16,
    lineHeight: 23,
  },
  assistantProse: {
    width: '100%',
    gap: 10,
  },
  assistantTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  assistantAvatar: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  assistantBrand: {
    fontSize: 13,
    fontWeight: '600',
  },
  toolSummaryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '86%',
  },
  toolSummaryText: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  toolsWrap: {
    gap: 6,
  },
  toolCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 6,
  },
  toolHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  toolTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  toolDuration: {
    fontSize: 11,
  },
  toolDetail: {
    gap: 4,
  },
  toolDetailText: {
    fontSize: 11,
    lineHeight: 16,
  },
  thinkingText: {
    fontSize: 15,
    fontStyle: 'italic',
  },
  noticeBox: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  noticeText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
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
  assistantMeta: {
    fontSize: 12,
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
    maxWidth: 148,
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
    maxHeight: '80%',
  },
  modalScrollContent: {
    gap: 12,
    paddingBottom: 8,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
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
  fieldLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  linkText: {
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
  drawerBackdrop: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: 'rgba(0,0,0,0.42)',
  },
  drawerPanel: {
    width: '84%',
    maxWidth: 360,
    height: '100%',
    paddingHorizontal: Spacing.three,
    borderRightWidth: StyleSheet.hairlineWidth,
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
  drawerNewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  drawerNewText: {
    fontSize: 13,
    fontWeight: '600',
  },
  sessionsList: {
    gap: 6,
    paddingBottom: 16,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  sessionMain: {
    flex: 1,
    gap: 2,
  },
  sessionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  sessionTitle: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1,
  },
  sessionMeta: {
    fontSize: 12,
  },
  deleteIconBtn: {
    padding: 6,
  },
  drawerFooterCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  drawerFooterInfo: {
    flex: 1,
    gap: 2,
  },
  drawerConnRow: {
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
  pickerItem: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  pickerTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  pickerSub: {
    fontSize: 12,
    lineHeight: 17,
  },
});
