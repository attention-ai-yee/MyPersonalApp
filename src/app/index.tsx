import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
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
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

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

  const handleCreateSession = async () => {
    if (connState !== 'online') {
      setPairingVisible(true);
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

    if (connState !== 'online') {
      setPairingVisible(true);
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

  const topPadding = Platform.OS === 'web' ? Spacing.six + Spacing.two : insets.top + Spacing.two;
  const composerBottomSpacing =
    Platform.OS === 'web'
      ? 12
      : keyboardVisible
        ? 8
        : Platform.OS === 'ios'
          ? Math.max(insets.bottom, 20) + BottomTabInset
          : insets.bottom + BottomTabInset + 8;

  const badgeProps =
    connState === 'online'
      ? { bg: theme.successSoft, fg: theme.success, text: `已连接 · ${bridgeInfo?.hostName ?? 'PC'}` }
      : connState === 'connecting'
        ? { bg: theme.warningSoft, fg: theme.warning, text: '连接中...' }
        : connState === 'error'
          ? { bg: theme.dangerSoft, fg: theme.danger, text: '连接异常' }
          : { bg: theme.accentSoft, fg: theme.accent, text: '未配对' };

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.flex, { paddingTop: topPadding }]}>
        {/* Top Bar */}
        <View style={[styles.headerContainer, { borderBottomColor: theme.border }]}>
          <View style={styles.headerTopRow}>
            <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
              Antigravity 遥控
            </Text>
            <Pressable
              onPress={() => setPairingVisible(true)}
              style={[styles.statusBadge, { backgroundColor: badgeProps.bg }]}>
              <Text style={[styles.statusBadgeText, { color: badgeProps.fg }]} numberOfLines={1}>
                {badgeProps.text}
              </Text>
            </Pressable>
          </View>

          <View style={styles.headerActions}>
            <Pressable
              onPress={() => setSessionsVisible(true)}
              style={({ pressed }) => [
                styles.headerBtn,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}>
              <Text style={[styles.headerBtnText, { color: theme.text }]}>
                会话{sessions.length > 0 ? `(${sessions.length})` : ''}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => void handleCreateSession()}
              style={({ pressed }) => [
                styles.headerBtn,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}>
              <Text style={[styles.headerBtnText, { color: theme.accent }]}>+ 新建会话</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setPairingFeedback(null);
                setPairingVisible(true);
              }}
              style={({ pressed }) => [
                styles.headerBtn,
                {
                  backgroundColor: theme.backgroundElement,
                  borderColor: theme.border,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}>
              <Text style={[styles.headerBtnText, { color: theme.textSecondary }]}>连接配置</Text>
            </Pressable>
          </View>

          {/* Config Chips Strip */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsScroll}>
            <Pressable
              onPress={() => connState === 'online' && setPickerType('workspace')}
              style={[
                styles.configChip,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.configChipText, { color: theme.text }]} numberOfLines={1}>
                📁 {getBaseName(currentCwd)}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => connState === 'online' && setPickerType('model')}
              style={[
                styles.configChip,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.configChipText, { color: theme.accent }]} numberOfLines={1}>
                ✨ {getShortModelLabel(currentModel, modelsList)}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setPickerType('mode')}
              style={[
                styles.configChip,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.configChipText, { color: theme.text }]} numberOfLines={1}>
                {currentMode === 'plan' ? '🧭 规划' : currentMode === 'full' ? '🚀 全自动' : '🛡️ 平衡'}
              </Text>
            </Pressable>
          </ScrollView>
        </View>

        {/* Chat / Onboarding Body */}
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.chatScrollContent}>
          <View style={styles.chatInner}>
            {connState !== 'online' ? (
              <View
                style={[
                  styles.onboardingCard,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <Text style={[styles.onboardingTitle, { color: theme.text }]}>
                  {connState === 'connecting'
                    ? '正在连接电脑端 Antigravity Bridge...'
                    : connState === 'error'
                      ? '无法连接到你的电脑'
                      : '配对电脑，手机远程让我干活'}
                </Text>
                <Text style={[styles.onboardingDesc, { color: theme.textSecondary }]}>
                  {connError
                    ? connError
                    : '支持家里 Wi-Fi 局域网，也支持通过 Cloudflare HTTPS 隧道在公司 5G/Wi-Fi 下安全控制家里的电脑。'}
                </Text>

                <View style={styles.onboardingBtns}>
                  <Pressable
                    onPress={() => {
                      setPairingFeedback(null);
                      setPairingVisible(true);
                    }}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      { backgroundColor: theme.accent, opacity: pressed ? 0.75 : 1 },
                    ]}>
                    <Text style={styles.primaryButtonText}>配置连接 / 一键粘贴配对码</Text>
                  </Pressable>

                  {config.url && config.token ? (
                    <Pressable
                      onPress={() => void connectAndSync(config, activeSession?.id)}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        {
                          backgroundColor: theme.background,
                          borderColor: theme.border,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}>
                      <Text style={[styles.secondaryButtonText, { color: theme.text }]}>
                        重新连接
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : !activeSession || activeSession.messages.length === 0 ? (
              <View
                style={[
                  styles.onboardingCard,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <Text style={[styles.onboardingTitle, { color: theme.text }]}>
                  已就绪 · 等待你的指令
                </Text>
                <Text style={[styles.onboardingDesc, { color: theme.textSecondary }]}>
                  当前目录：{currentCwd || '默认工作区'}
                  {'\n'}
                  {modeMeta.label}：{modeMeta.desc}
                </Text>

                <Text style={[styles.quickLabel, { color: theme.textSecondary }]}>
                  点一下直接试发：
                </Text>
                <View style={styles.quickList}>
                  {QUICK_PROMPTS.map((q) => (
                    <Pressable
                      key={q}
                      onPress={() => void handleSend(q)}
                      style={({ pressed }) => [
                        styles.quickChip,
                        {
                          backgroundColor: theme.background,
                          borderColor: theme.border,
                          opacity: pressed ? 0.7 : 1,
                        },
                      ]}>
                      <Text style={[styles.quickChipText, { color: theme.accent }]}>↗ {q}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : (
              activeSession.messages.map((msg) => (
                <MessageBubble
                  key={msg.id}
                  message={msg}
                  expandedTools={expandedTools}
                  onToggleTool={toggleToolExpand}
                />
              ))
            )}
          </View>
        </ScrollView>

        {/* Bottom Composer */}
        <View
          style={[
            styles.composerContainer,
            {
              backgroundColor: theme.backgroundElement,
              borderColor: theme.border,
              marginBottom: composerBottomSpacing,
            },
          ]}>
          <View style={styles.composerInner}>
            <TextInput
              value={draftPrompt}
              onChangeText={setDraftPrompt}
              placeholder={
                connState === 'online'
                  ? '给 Antigravity 下达任务或追问…'
                  : '请先点上方「连接配置」完成配对'
              }
              placeholderTextColor={theme.textSecondary}
              multiline
              maxLength={4000}
              style={[
                styles.composerInput,
                {
                  color: theme.text,
                  backgroundColor: theme.background,
                  borderColor: theme.border,
                },
              ]}
            />
            {activeRunId ? (
              <Pressable
                onPress={() => void handleCancelRun()}
                style={({ pressed }) => [
                  styles.sendButton,
                  { backgroundColor: theme.danger, opacity: pressed ? 0.75 : 1 },
                ]}>
                <Text style={styles.sendButtonText}>停止</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => void handleSend()}
                disabled={sending || !draftPrompt.trim()}
                style={({ pressed }) => [
                  styles.sendButton,
                  {
                    backgroundColor: theme.accent,
                    opacity: pressed || sending || !draftPrompt.trim() ? 0.55 : 1,
                  },
                ]}>
                <Text style={styles.sendButtonText}>{sending ? '...' : '发送'}</Text>
              </Pressable>
            )}
          </View>
        </View>
      </View>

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
            <ScrollView
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.modalScrollContent}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>Bridge 连接与配对</Text>
              <Pressable onPress={() => setPairingVisible(false)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>

            <Text style={[styles.helperText, { color: theme.textSecondary }]}>
              可填局域网地址（如 `http://192.168.31.124:8787`），或外网 HTTPS 隧道地址（如
              `https://xxx.trycloudflare.com`）。凭据加密保存在本机 iOS Keychain。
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
              placeholder="https://xxx.trycloudflare.com 或 http://192.168.31.124:8787"
              placeholderTextColor={theme.textSecondary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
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
              <Text style={styles.primaryButtonText}>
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

      {/* Sessions Drawer Modal */}
      <Modal
        visible={sessionsVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setSessionsVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>会话历史</Text>
              <View style={styles.modalHeaderRight}>
                <Pressable onPress={() => void handleCreateSession()}>
                  <Text style={[styles.modalClose, { color: theme.accent }]}>+ 新建</Text>
                </Pressable>
                <Pressable onPress={() => setSessionsVisible(false)}>
                  <Text style={[styles.modalClose, { color: theme.textSecondary }]}>关闭</Text>
                </Pressable>
              </View>
            </View>

            <ScrollView contentContainerStyle={styles.sessionsList}>
              {sessions.length === 0 ? (
                <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                  暂无会话记录，点击「+ 新建」开始。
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
                          backgroundColor: selected ? theme.accentSoft : theme.background,
                          borderColor: selected ? theme.accent : theme.border,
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
                          📁 {item.cwdName} · {item.messageCount} 条 · {formatShortTime(item.updatedAt)}
                        </Text>
                        {item.lastPreview ? (
                          <Text
                            style={[styles.sessionPreview, { color: theme.textSecondary }]}
                            numberOfLines={1}>
                            {item.lastPreview}
                          </Text>
                        ) : null}
                      </Pressable>

                      <Pressable
                        onPress={() => handleDeleteSession(item)}
                        style={[styles.deleteBtn, { backgroundColor: theme.dangerSoft }]}>
                        <Text style={[styles.deleteBtnText, { color: theme.danger }]}>删</Text>
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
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
  expandedTools,
  onToggleTool,
}: {
  message: BridgeMessage;
  expandedTools: Record<string, boolean>;
  onToggleTool: (key: string) => void;
}) {
  const theme = useTheme();

  if (message.role === 'user') {
    return (
      <View style={styles.userRow}>
        <View style={[styles.userBubble, { backgroundColor: theme.accent }]}>
          <Text style={styles.userText} selectable>
            {message.content}
          </Text>
          <Text style={styles.userTime}>{formatShortTime(message.createdAt)}</Text>
        </View>
      </View>
    );
  }

  const isRunning = message.status === 'RUNNING';
  const tools = message.tools ?? [];
  const warnings = message.warnings ?? [];

  return (
    <View style={styles.assistantRow}>
      <View
        style={[
          styles.assistantCard,
          { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        ]}>
        {isRunning ? (
          <View style={styles.runningBanner}>
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={[styles.runningText, { color: theme.accent }]}>
              Antigravity 正在执行任务…
            </Text>
          </View>
        ) : null}

        {tools.length > 0 ? (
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
                    { backgroundColor: theme.background, borderColor: theme.border },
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

        {message.content ? (
          <Text style={[styles.assistantText, { color: theme.text }]} selectable>
            {message.content}
          </Text>
        ) : isRunning ? (
          <Text style={[styles.placeholderText, { color: theme.textSecondary }]}>
            等待模型输出…
          </Text>
        ) : null}

        {warnings.length > 0 ? (
          <View style={[styles.noticeBox, { backgroundColor: theme.warningSoft }]}>
            <Text style={[styles.noticeText, { color: theme.warning }]}>
              {warnings.join('\n')}
              {warnings.some((w) => /denied|permission/i.test(w))
                ? '\n提示：如该任务需自动执行受限命令，可在顶部将模式切换为「全自动」。'
                : ''}
            </Text>
          </View>
        ) : null}

        {message.error ? (
          <View style={[styles.noticeBox, { backgroundColor: theme.dangerSoft }]}>
            <Text style={[styles.noticeText, { color: theme.danger }]}>{message.error}</Text>
          </View>
        ) : null}

        {!isRunning ? (
          <Text style={[styles.assistantMeta, { color: theme.textSecondary }]}>
            {message.status === 'CANCELED' ? '已停止' : message.status === 'ERROR' ? '异常结束' : '已完成'}
            {message.durationSeconds !== null && message.durationSeconds !== undefined
              ? ` · ${message.durationSeconds}s`
              : ''}
            {message.usage?.total_tokens ? ` · ${message.usage.total_tokens} tokens` : ''}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  headerContainer: {
    paddingHorizontal: Spacing.three,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: -0.3,
    flexShrink: 1,
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    flexShrink: 0,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  headerBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  chipsScroll: {
    flexDirection: 'row',
    gap: 8,
  },
  configChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 200,
  },
  configChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  chatScrollContent: {
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.three,
    alignItems: 'center',
    flexGrow: 1,
  },
  chatInner: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: 12,
  },
  onboardingCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: 12,
  },
  onboardingTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  onboardingDesc: {
    fontSize: 14,
    lineHeight: 20,
  },
  onboardingBtns: {
    gap: 10,
    marginTop: 4,
  },
  quickLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  quickList: {
    gap: 8,
  },
  quickChip: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  quickChipText: {
    fontSize: 14,
    fontWeight: '600',
  },
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  userBubble: {
    maxWidth: '86%',
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  userText: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 21,
  },
  userTime: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: 11,
    alignSelf: 'flex-end',
  },
  assistantRow: {
    flexDirection: 'row',
    justifyContent: 'flex-start',
  },
  assistantCard: {
    width: '100%',
    borderRadius: 16,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
  },
  runningBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  runningText: {
    fontSize: 13,
    fontWeight: '600',
  },
  toolsWrap: {
    gap: 6,
  },
  toolCard: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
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
  assistantText: {
    fontSize: 15,
    lineHeight: 22,
  },
  placeholderText: {
    fontSize: 13,
    fontStyle: 'italic',
  },
  noticeBox: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  noticeText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '500',
  },
  assistantMeta: {
    fontSize: 11,
  },
  composerContainer: {
    alignSelf: 'center',
    width: '94%',
    maxWidth: MaxContentWidth,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 6,
  },
  composerInner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
  },
  composerInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 15,
    minHeight: 40,
    maxHeight: 110,
  },
  sendButton: {
    borderRadius: 12,
    paddingHorizontal: 16,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
    minWidth: 66,
  },
  modalScrollContent: {
    gap: 12,
    paddingBottom: 8,
  },
  sendButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  primaryButton: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: Spacing.three,
    paddingBottom: 34,
    gap: 12,
  },
  modalTall: {
    maxHeight: '78%',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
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
  sessionsList: {
    gap: 10,
    paddingBottom: 16,
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  sessionMain: {
    flex: 1,
    gap: 3,
  },
  sessionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sessionTitle: {
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
  },
  sessionMeta: {
    fontSize: 12,
  },
  sessionPreview: {
    fontSize: 12,
  },
  deleteBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  deleteBtnText: {
    fontSize: 12,
    fontWeight: '700',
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
