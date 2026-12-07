import { HeaderAction, PageHeader } from '@/components/page-header';
import * as Clipboard from 'expo-clipboard';
import { type Href, useFocusEffect, usePathname, useRouter } from 'expo-router';
import { ChatSidebar, type AgentNode } from '@/components/chat-sidebar';
import { NavIcon } from '@/components/nav-icon';
import { type ComponentRef, type ReactNode, createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  BackHandler,
  useWindowDimensions,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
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

import { AttachmentChip, ChatToolsMenu, shortModelLabel, type ChatPanel } from '@/components/chat-tools-menu';
import { AttachmentPreview, SentAttachments } from '@/components/sent-attachments';
import { pickChatFiles, uploadChatFile, type AttachmentKind, type DraftFile } from '@/db/chat-attachments';
import { ChatMarkdown } from '@/components/chat-markdown';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  DEFAULT_USER_NAME,
  cancelAgentTask,
  connectAgentWebSocket,
  deleteAgentConversation,
  fetchAgentStatus,
  getAgentTaskDetail,
  listAgentChat,
  listAgentConversations,
  listAgentTasks,
  resolveAgentApproval,
  sendAgentChat,
  sendAgentTaskFollowup,
  startNewAgentChat,
  type AgentApproval,
  type AgentChatMessage,
  type ChatAttachment,
  type AgentConversation,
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
import { syncOtaEndpointFromBridge } from '@/db/ota-client';
import { useTheme } from '@/hooks/use-theme';

type ConnectionState = 'unconfigured' | 'connecting' | 'online' | 'error';

const QUICK_PROMPTS = [
  ['查看工作区', '查看当前电脑工作区状态与最近改动'],
  ['总结今天', '帮我总结今天的开发进展'],
] as const;

function formatClock(iso?: string | null, withSeconds = false): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return withSeconds ? `${time}:${pad(d.getSeconds())}` : time;
}

function detectAgentNode(url: string): AgentNode {
  return url.trim().replace(/\/+$/, '').endsWith('/pc-agent') ? 'pc' : 'cloud';
}

function buildNodeUrl(currentUrl: string, target: AgentNode): string {
  const clean = currentUrl.trim().replace(/\/+$/, '');
  const originMatch = clean.match(/^(https?:\/\/[^/]+)/i);
  const origin = originMatch ? originMatch[1] : 'https://8-153-102-156.sslip.io';
  return `${origin}/${target === 'pc' ? 'pc-agent' : 'agent'}`;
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
    case 'task_completed':
      return '任务完成';
    case 'task_failed':
      return '任务失败';
    case 'task_canceled':
      return '已叫停';
    case 'waiting_approval':
      return '待你确认';
    default:
      return null;
  }
}

const ChatPageContext = createContext<{ content: ReactNode; onFocus: () => void; sendNote: (text: string) => boolean; sendShared: (text: string, files: DraftFile[]) => Promise<boolean>; openTaskChat: (id: string, sent?: boolean) => void } | null>(null);

export function useSendShared() {
  const page = useContext(ChatPageContext);
  if (!page) throw new Error('Sharing requires ChatWorkspace');
  return page.sendShared;
}

export function useOpenTaskChat() {
  const page = useContext(ChatPageContext);
  if (!page) throw new Error('Workbench requires ChatWorkspace');
  return page.openTaskChat;
}

export function useSendNoteToChat() {
  const page = useContext(ChatPageContext);
  if (!page) throw new Error('Notes requires ChatWorkspace');
  return page.sendNote;
}

export function ChatPage() {
  const page = useContext(ChatPageContext);
  if (!page) throw new Error('ChatPage requires ChatWorkspace');
  useFocusEffect(page.onFocus);
  return page.content;
}

export function ChatWorkspace({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const followingReply = useRef(true);
  const wsCleanupRef = useRef<(() => void) | null>(null);
  const detailTaskIdRef = useRef<string | null>(null);
  const activeConvIdRef = useRef<string | null>(null);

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

  const syncGeneration = useRef(0);
  const noteRequest = useRef<string | null>(null);
  const [receipt, setReceipt] = useState(0);
  const showReceipt = useCallback(() => setReceipt(n => n + 1), []);
  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(0), 2500);
    return () => clearTimeout(timer);
  }, [receipt]);
  const [messages, setMessages] = useState<AgentChatMessage[]>([]);
  const [conversations, setConversations] = useState<AgentConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const [draftPrompt, setDraftPrompt] = useState('');
  const [chatPanel, setChatPanel] = useState<ChatPanel>(null);
  const [preview, setPreview] = useState<ChatAttachment | null>(null);
  const closePreview = useCallback(() => setPreview(null), []);
  useEffect(() => { setPreview(null); setChatPanel(null); }, [pathname, activeConvId, config.url, config.token]);
  const [fileDraft, setFileDraft] = useState<{ owner: string; items: DraftFile[] } | null>(null);
  const [fileError, setFileError] = useState<{ owner: string; text: string } | null>(null);
  const draftOwner = JSON.stringify([config.url, config.token, activeConvId]);
  const draftFiles = fileDraft?.owner === draftOwner ? fileDraft.items : [];
  const [pendingTurn, setPendingTurn] = useState<{ id: string; conversationId: string | null; detail: string; preview?: string; delivered?: boolean } | null>(null);
  const [expandedProcess, setExpandedProcess] = useState<string | null>(null);
  const sending = pendingTurn !== null;
  const sendInFlight = useRef(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [pinnedProject, setPinnedProject] = useState<string | null>(null);
  const [projectPickerVisible, setProjectPickerVisible] = useState(false);
  const [taskSteps, setTaskSteps] = useState<Record<string, AgentTaskStep[]>>({});
  const mergeSteps = useCallback((taskId: string, incoming: AgentTaskStep[]) => {
    setTaskSteps(prev => {
      const bySeq = new Map((prev[taskId] ?? []).map(step => [step.seq, step]));
      for (const step of incoming) bySeq.set(step.seq, step);
      return { ...prev, [taskId]: [...bySeq.values()].sort((a, b) => a.seq - b.seq) };
    });
  }, []);
  const activityOwner = useMemo(() => {
    const owners = new Map<string, string>();
    for (const msg of messages) {
      if (msg.task_id && (!owners.has(msg.task_id) || ['new_task', 'add_to_task'].includes(msg.route_action ?? ''))) {
        owners.set(msg.task_id, msg.id);
      }
    }
    return owners;
  }, [messages]);

  const [drawerVisible, setDrawerVisible] = useState(false);
  useEffect(() => setDrawerVisible(false), [pathname]);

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
    mergeSteps(taskId, detail.steps);
    if (detailTaskIdRef.current === taskId) {
      setDetailTask(detail.task);
      setDetailSteps(detail.steps);
      setDetailApprovals(detail.approvals);
    }
  }, [mergeSteps]);

  useEffect(() => {
    if (!config.url || !config.token) return;
    const ids = [...activityOwner].filter(([taskId, msgId]) =>
      expandedProcess === msgId || ['running', 'queued'].includes(tasksMap[taskId]?.state)
    ).map(([taskId]) => taskId);
    for (const taskId of ids) void refreshTaskDetail(config, taskId).catch(() => undefined);
  }, [activityOwner, config, expandedProcess, refreshTaskDetail, tasksMap]);

  const syncAll = useCallback(async (cfg: BridgeConfig, silent = false, convOverride?: string | null) => {
    const generation = ++syncGeneration.current;
    if (!cfg.url || !cfg.token) {
      setConnState('unconfigured');
      setStatus(null);
      setMessages([]);
      setConversations([]);
      setActiveConvId(null);
      activeConvIdRef.current = null;
      setTasks([]);
      return false;
    }
    if (!silent) {
      setConnState('connecting');
      setConnError(null);
    }
    try {
      const [nextStatus, nextConvs, nextTasks] = await Promise.all([
        fetchAgentStatus(cfg),
        listAgentConversations(cfg),
        listAgentTasks(cfg),
      ]);
      if (generation !== syncGeneration.current) return true;
      const currentTarget =
        convOverride !== undefined
          ? convOverride
          : activeConvIdRef.current && (activeConvIdRef.current.startsWith('main_wb_') || nextConvs.some((c) => c.id === activeConvIdRef.current))
            ? activeConvIdRef.current
            : nextConvs[0]?.id ?? null;
      activeConvIdRef.current = currentTarget;
      setActiveConvId(currentTarget);
      const nextChat = await listAgentChat(cfg, 80, currentTarget);
      if (generation !== syncGeneration.current || activeConvIdRef.current !== currentTarget) return true;
      setStatus(nextStatus);
      setConversations(nextConvs);
      setMessages(prev => {
        const latest = nextChat[nextChat.length - 1]?.at ?? '';
        const newer = prev.filter(m => m.conversation_id === currentTarget && m.at >= latest
          && !nextChat.some(row => row.id === m.id || (m.id.startsWith('temp-user-') && row.role === 'user' && row.text === m.text)));
        return [...nextChat, ...newer];
      });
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
        if (event === 'socket.reopened') {
          void syncAll(cfg, true);
        } else if (event === 'chat.progress') {
          const detail = data.text;
          if (typeof detail === 'string') setPendingTurn(turn => turn && turn.id === data.request_id ? { ...turn, detail } : turn);
        } else if (event === 'chat.preview') {
          const previewText = data.text;
          if (typeof previewText === 'string') setPendingTurn(turn =>
            turn && turn.id === data.request_id ? { ...turn, preview: previewText } : turn);
        } else if (event === 'chat' || event === 'chat.message') {
          const msg = (data.message ?? data) as AgentChatMessage;
          if (msg?.id && msg?.text !== undefined) {
            if (msg.role === 'agent' && data.request_id) {
              setPendingTurn(turn => turn && turn.id === data.request_id ? { ...turn, delivered: true } : turn);
            }
            if (msg.role === 'user' && noteRequest.current && data.request_id === noteRequest.current) {
              noteRequest.current = null;
              showReceipt();
            }
            if (
              !msg.conversation_id ||
              !activeConvIdRef.current ||
              msg.conversation_id === activeConvIdRef.current
            ) {
              setMessages((prev) => {
                if (prev.some((m) => m.id === msg.id)) return prev;
                if (msg.role === 'user') {
                  const tempIdx = prev.findIndex(
                    (m) => m.id.startsWith('temp-user-') && m.text.trim() === msg.text.trim(),
                  );
                  if (tempIdx >= 0) {
                    const next = [...prev];
                    next[tempIdx] = msg;
                    return next;
                  }
                }
                return [...prev, msg];
              });
              scrollToBottom(true);
            }
            void listAgentConversations(cfg)
              .then(setConversations)
              .catch(() => undefined);
          }
        } else if (event === 'conversation.created' || event === 'conversation.deleted') {
          void listAgentConversations(cfg)
            .then(setConversations)
            .catch(() => undefined);
        } else if (event === 'chat.cleared') {
          setMessages([]);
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
          const step = (data.step ?? data) as AgentTaskStep | undefined;
          const taskId = String(data.task_id ?? step?.task_id ?? '');
          if (taskId && step?.text) {
            mergeSteps(taskId, [step]);
          }
          if (taskId && detailTaskIdRef.current === taskId && step && step.seq !== undefined) {
            setDetailSteps((prev) => {
              if (prev.some((s) => s.id === step.id)) return prev;
              return [...prev, step];
            });
          }
        } else if (
          event === 'approval.created' ||
          event === 'approval.resolved' ||
          event === 'status' ||
          event === 'status.changed'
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
    [mergeSteps, refreshTaskDetail, scrollToBottom, showReceipt, syncAll],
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
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void loadBridgeConfig().then(async (saved) => {
          if (!active || !saved.url || !saved.token) return;
          setConfig(saved);
          const ok = await syncAll(saved, true);
          if (ok && active) {
            bindWebSocket(saved);
          }
        });
      }
    });
    return () => {
      active = false;
      appStateSub.remove();
      wsCleanupRef.current?.();
      wsCleanupRef.current = null;
    };
  }, [bindWebSocket, scrollToBottom, syncAll]);

  const onChatFocus = useCallback(() => {
    if (sendInFlight.current && !activeConvIdRef.current?.startsWith('main_wb_')) return;
    if (config.url && config.token) {
      void syncAll(config, true);
    } else {
      void loadBridgeConfig().then(async (saved) => {
        if (saved.url && saved.token) {
          setConfig(saved);
          const ok = await syncAll(saved, true);
          if (ok) bindWebSocket(saved);
        }
      });
    }
  }, [bindWebSocket, config, syncAll]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    const ok = await syncAll(config, true);
    if (ok) bindWebSocket(config);
    setRefreshing(false);
  }, [bindWebSocket, config, syncAll]);

  const openPairingModal = () => {
    setUrlInput(config.url || 'https://8-153-102-156.sslip.io/agent');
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

  const pickAttachments = async (kind: AttachmentKind) => {
    setFileError(null);
    try {
      const items = await pickChatFiles(kind);
      if (items.length) setFileDraft(prev => ({
        owner: draftOwner, items: [...(prev?.owner === draftOwner ? prev.items : []), ...items],
      }));
    } catch (err) {
      setFileError({ owner: draftOwner, text: err instanceof Error ? err.message : '选择附件失败，请重试' });
    }
  };

  const handleSend = async (overrideText?: string, fromNote = false, sharedFiles?: DraftFile[]) => {
    const files = sharedFiles ?? (overrideText === undefined ? draftFiles : []);
    const originalText = (overrideText ?? draftPrompt).trim();
    const text = originalText || (files.length ? '请查看附件。' : '');
    if (!text || sendInFlight.current) return false;
    if (!config.url || !config.token || connState !== 'online') {
      openPairingModal();
      return false;
    }

    sendInFlight.current = true;
    followingReply.current = true;
    setFileError(null);
    if (overrideText === undefined) setDraftPrompt('');
    const outboundText = pinnedProject ? `[指定项目: ${pinnedProject}] ${text}` : text;
    const originalConversation = activeConvIdRef.current;
    const tempId = `temp-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (fromNote) noteRequest.current = tempId;
    setPendingTurn({ id: tempId, conversationId: originalConversation, detail: files.length ? '正在上传附件' : '正在发送消息' });
    const optimisticMsg: AgentChatMessage = {
      id: tempId,
      role: 'user',
      conversation_id: originalConversation,
      text: [outboundText, ...files.map(f => '📎 ' + f.name)].join('\n'),
      attachments: files.map((f, i) => ({ id: tempId + '-' + i, filename: f.name, content_type: f.type,
        localUri: f.uri, localFile: f.file })),
      at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);
    scrollToBottom(true);

    try {
      const ids: string[] = [];
      for (const file of files) ids.push(await uploadChatFile(config, file));
      const res = await sendAgentChat(config, outboundText, originalConversation, tempId, ids.length ? ids : undefined,
        ids.length ? pinnedProject : undefined);
      if (files.length) setFileDraft(prev => prev?.owner === draftOwner
        ? { ...prev, items: prev.items.filter(f => !files.includes(f)) } : prev);
      if (noteRequest.current === tempId) { noteRequest.current = null; showReceipt(); }
      if (activeConvIdRef.current !== originalConversation && activeConvIdRef.current !== res.conversation_id) return true;
      setExpandedProcess(id => id === tempId ? res.agent_message.id : id);
      if (res.conversation_id && res.conversation_id !== activeConvIdRef.current) {
        activeConvIdRef.current = res.conversation_id;
        setActiveConvId(res.conversation_id);
      }
      setMessages((prev) => {
        let next = prev.filter((m) => m.id !== tempId);
        if (!next.some((m) => m.id === res.user_message.id)) {
          next = [...next, res.user_message];
        }
        if (!next.some((m) => m.id === res.agent_message.id)) {
          next = [...next, res.agent_message];
        }
        return next;
      });
      if (res.task) {
        const task = res.task;
        setTasks((prev) => {
          const idx = prev.findIndex((t) => t.id === task.id);
          if (idx >= 0) {
            const next = [...prev];
            if (prev[idx].updated_at > task.updated_at) return prev;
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
      return true;
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      if (!overrideText && activeConvIdRef.current === originalConversation) setDraftPrompt(originalText);
      const reason = e instanceof Error ? e.message : '请检查网络或 Agent 服务状态';
      if (files.length && !sharedFiles) setFileError({ owner: draftOwner, text: '发送失败：' + reason });
      else Alert.alert('发送失败', reason);
      return false;
    } finally {
      if (noteRequest.current === tempId) noteRequest.current = null;
      sendInFlight.current = false;
      setPendingTurn(null);
    }
  };

  const openTaskChat = (conversationId: string, sent = false) => {
    if (activeConvIdRef.current !== conversationId) {
      ++syncGeneration.current;
      setMessages([]);
      setDraftPrompt('');
      setPinnedProject(null);
    }
    activeConvIdRef.current = conversationId;
    setActiveConvId(conversationId);
    setExpandedProcess(conversationId);
    router.navigate('/');
    if (sent) showReceipt();
  };

  const sendNote = (text: string) => {
    if (sendInFlight.current) {
      Alert.alert('当前对话正在处理上一条消息', '等这条回复结束后即可发送笔记。');
      return false;
    }
    if (connState !== 'online' || !config.token || !config.url) {
      Alert.alert('暂时无法发送笔记', '请先在对话页连接个人 Agent。');
      return false;
    }
    void handleSend(text, true);
    router.navigate('/');
    return true;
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

  const handleNewChat = async () => {
    if (!config.url || !config.token || connState !== 'online') {
      openPairingModal();
      return;
    }
    try {
      const res = await startNewAgentChat(config);
      activeConvIdRef.current = res.conversation.id;
      setActiveConvId(res.conversation.id);
      setMessages([]);
      setConversations((prev) => [
        res.conversation,
        ...prev.filter((c) => c.id !== res.conversation.id),
      ]);
      setDrawerVisible(false);
    } catch (e) {
      Alert.alert('开启新对话失败', e instanceof Error ? e.message : '未知错误');
    }
  };

  const handleSelectConversation = async (conv: AgentConversation) => {
    if (!config.url || !config.token) return;
    activeConvIdRef.current = conv.id;
    setActiveConvId(conv.id);
    setDrawerVisible(false);
    try {
      const nextMsgs = await listAgentChat(config, 80, conv.id);
      if (activeConvIdRef.current !== conv.id) return;
      setMessages(nextMsgs);
      scrollToBottom(false);
    } catch (e) {
      Alert.alert('切换对话失败', e instanceof Error ? e.message : '未知错误');
    }
  };

  const handleDeleteConversation = (conv: AgentConversation) => {
    if (!config.url || !config.token) return;
    Alert.alert('删除对话', `确认删除「${conv.title || '新对话'}」？删除后不可恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteAgentConversation(config, conv.id);
            const remaining = conversations.filter((c) => c.id !== conv.id);
            setConversations(remaining);
            if (activeConvIdRef.current === conv.id) {
              const fallbackId = remaining[0]?.id ?? null;
              activeConvIdRef.current = fallbackId;
              setActiveConvId(fallbackId);
              if (fallbackId) {
                const nextMsgs = await listAgentChat(config, 80, fallbackId);
                setMessages(nextMsgs);
              } else {
                setMessages([]);
              }
            }
          } catch (e) {
            Alert.alert('删除失败', e instanceof Error ? e.message : '未知错误');
          }
        },
      },
    ]);
  };

  const canvasBg = theme.background;
  const surfaceBg = theme.backgroundElement;
  const surfaceBorder = theme.border;
  const userBubbleBg = theme.accentSoft;
  const sendBg = theme.accent;
  const sendFg = theme.onAccent;
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    const showEvt = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvt = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEvt, () => setKeyboardVisible(true));
    const s2 = Keyboard.addListener(hideEvt, () => setKeyboardVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  const { width } = useWindowDimensions();
  const drawerWidth = Math.min(360, Math.round(width * 0.85));
  const drawerX = useRef(new Animated.Value(-drawerWidth)).current;
  const backdropOpacity = drawerX.interpolate({
    inputRange: [-drawerWidth, 0],
    outputRange: [0, 0.46],
    extrapolate: 'clamp',
  });

  const openDrawer = useCallback(() => {
    Keyboard.dismiss();
    setDrawerVisible(true);
    Animated.spring(drawerX, {
      toValue: 0,
      useNativeDriver: true,
      damping: 26,
      stiffness: 280,
      mass: 0.9,
    }).start();
  }, [drawerX]);

  const closeDrawer = useCallback(() => {
    Keyboard.dismiss();
    Animated.timing(drawerX, {
      toValue: -drawerWidth,
      duration: 210,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        setDrawerVisible(false);
      }
    });
  }, [drawerWidth, drawerX]);

  useEffect(() => {
    if (!drawerVisible) {
      drawerX.setValue(-drawerWidth);
    }
  }, [drawerVisible, drawerWidth, drawerX]);

  // Accept inward swipes from either edge without intercepting vertical page scrolling.
  const touchStartX = useRef(0);
  const edgePanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: (event) => {
      touchStartX.current = event.nativeEvent.pageX;
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_, g) =>
      Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6 &&
      ((touchStartX.current <= 36 && g.dx > 0) || (touchStartX.current >= width - 36 && g.dx < 0)),
    onPanResponderGrant: () => {
      Keyboard.dismiss();
      setDrawerVisible(true);
    },
    onPanResponderMove: (_, g) => drawerX.setValue(Math.min(0, -drawerWidth + Math.abs(g.dx))),
    onPanResponderRelease: (_, g) => {
      if (Math.abs(g.dx) > drawerWidth * 0.25 || Math.abs(g.vx) > 0.45) openDrawer();
      else closeDrawer();
    },
    onPanResponderTerminate: closeDrawer,
  }), [width, drawerWidth, drawerX, openDrawer, closeDrawer]);

  const drawerPanResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, g) => g.dx < -12 && -g.dx > Math.abs(g.dy) * 1.6,
    onPanResponderMove: (_, g) => drawerX.setValue(Math.max(-drawerWidth, Math.min(0, g.dx))),
    onPanResponderRelease: (_, g) => {
      if (g.dx < -drawerWidth * 0.25 || g.vx < -0.45) closeDrawer();
      else openDrawer();
    },
    onPanResponderTerminate: openDrawer,
  }), [drawerWidth, drawerX, openDrawer, closeDrawer]);

  useEffect(() => {
    if (!drawerVisible) return;
    if (Platform.OS === 'web') {
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeDrawer();
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeDrawer();
      return true;
    });
    return () => sub.remove();
  }, [drawerVisible, closeDrawer]);

  const composerBottomPadding =
    Platform.OS === 'web' ? 12 : keyboardVisible ? 6 : Math.max(insets.bottom, 12);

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

  const activeNode = detectAgentNode(config.url);
  const nodeLabel = activeNode === 'pc' ? '电脑 agy' : '云端 IanBot';

  const handleSwitchNode = useCallback(
    async (target: AgentNode) => {
      Keyboard.dismiss();
      if (target === activeNode) {
        setDrawerVisible(false);
        return;
      }
      const nextCfg: BridgeConfig = {
        ...config,
        url: buildNodeUrl(config.url, target),
      };
      await saveBridgeConfig(nextCfg);
      wsCleanupRef.current?.();
      wsCleanupRef.current = null;
      activeConvIdRef.current = null;
      setActiveConvId(null);
      setMessages([]);
      setConversations([]);
      setTasks([]);
      setStatus(null);
      setPendingTurn(null);
      setConnState('connecting');
      setConnError(null);
      setConfig(nextCfg);
      setDrawerVisible(false);
      if (pathname !== '/') router.navigate('/');
      const ok = await syncAll(nextCfg);
      if (ok) bindWebSocket(nextCfg);
    },
    [activeNode, bindWebSocket, config, pathname, router, syncAll],
  );

  const connectionLabel = connState === 'online' ? (status?.paused ? '已暂停' : '已连接')
    : connState === 'connecting' ? '连接中' : connState === 'error' ? '连接异常' : '未配对';
  const headerSubtitle = `${nodeLabel} · ${connectionLabel}`;
  const canSend = (Boolean(draftPrompt.trim()) || draftFiles.length > 0) && !sending;
  const pendingApprovalsCount = status?.pending_approvals ?? 0;

  const chatPage = (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: canvasBg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.flex}>
        <PageHeader title={connState === 'online' && status?.default_model ? shortModelLabel(status.default_model) : nodeLabel} subtitle={headerSubtitle}
          onTitlePress={() => connState === 'online' && status?.default_model ? setChatPanel('models') : openPairingModal()}
          leading={<HeaderAction label="打开侧栏" icon="sidebar.left" fallback="☰" onPress={openDrawer} />}
          trailing={<HeaderAction label="新对话" icon="square.and.pencil" fallback="✎" onPress={() => void handleNewChat()} />} />

        {/* Pending Approvals Quick Banner */}
        {pendingApprovalsCount > 0 && connState === 'online' ? (
          <Pressable
            onPress={() => router.push('/agent-activity' as Href)}
            style={[styles.alertBanner, { backgroundColor: theme.warningSoft }]}>
            <Text style={[styles.alertBannerText, { color: theme.warning }]}>
              {pendingApprovalsCount} 项操作待审批　›
            </Text>
          </Pressable>
        ) : null}

        {/* Chat Canvas */}
        <ScrollView
          ref={scrollRef}
          scrollEventThrottle={100}
          onScroll={({ nativeEvent }) => {
            followingReply.current = nativeEvent.contentSize.height - nativeEvent.contentOffset.y - nativeEvent.layoutMeasurement.height < 80;
          }}
          onContentSizeChange={() => {
            if (pendingTurn?.preview && followingReply.current) scrollRef.current?.scrollToEnd({ animated: false });
          }}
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
                      : '连接你的个人 Agent'}
                </Text>
                <Text style={[styles.heroSub, { color: theme.textSecondary }]}>
                  {connError
                    ? connError
                    : '粘贴电脑上的配对信息，即可开始对话。'}
                </Text>

                <View style={styles.emptyActions}>
                  <Pressable
                    onPress={openPairingModal}
                    style={({ pressed }) => [
                      styles.primaryButton,
                      { backgroundColor: sendBg, opacity: pressed ? 0.78 : 1 },
                    ]}>
                    <Text style={[styles.primaryButtonText, { color: sendFg }]}>
                      配对连接
                    </Text>
                  </Pressable>

                  {activeNode === 'pc' && connState === 'error' ? (
                    <Pressable
                      onPress={() => void handleSwitchNode('cloud')}
                      style={({ pressed }) => [
                        styles.secondaryButton,
                        {
                          backgroundColor: theme.accentSoft,
                          borderColor: theme.accent,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}>
                      <Text style={[styles.secondaryButtonText, { color: theme.accent }]}>
                        ☁️ 切回云端 IanBot
                      </Text>
                    </Pressable>
                  ) : null}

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
              <View style={styles.emptyStage}>
                <Text style={[styles.heroTitle, { color: theme.text }]}>有什么可以帮你的？</Text>
                {!keyboardVisible && <View style={styles.suggestionGrid}>
                  {QUICK_PROMPTS.map(([label, prompt]) => (
                    <Pressable key={label} accessibilityRole="button" onPress={() => void handleSend(prompt)}
                      style={({ pressed }) => [styles.suggestionCard, { borderColor: surfaceBorder, backgroundColor: pressed ? userBubbleBg : canvasBg }]}>
                      <Text style={{ fontSize: 14, color: theme.textSecondary }}>{label}</Text>
                    </Pressable>
                  ))}
                </View>}
              </View>
            ) : (
              messages.map((msg) => {
                const isUser = msg.role === 'user';
                const linkedTask = msg.task_id ? tasksMap[msg.task_id] : undefined;
                const showsTaskActivity = !!msg.task_id && activityOwner.get(msg.task_id) === msg.id;
                const steps = showsTaskActivity ? taskSteps[msg.task_id!] ?? [] : [];
                const executing = showsTaskActivity && (linkedTask?.state === 'running' || linkedTask?.state === 'queued');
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
                  const attachments = msg.attachments ?? [];
                  const suffix = '\n' + attachments.map(f => '📎 ' + f.filename).join('\n');
                  const caption = attachments.length && msg.text.endsWith(suffix) ? msg.text.slice(0, -suffix.length) : msg.text;
                  return (
                    <View key={msg.id} style={styles.userRow}>
                      <Text style={{ fontSize: 12, marginBottom: 3, color: theme.textSecondary }}>{status?.user_name || DEFAULT_USER_NAME}</Text>
                      {attachments.length > 0 && <SentAttachments cfg={config} files={attachments} onOpen={setPreview} />}
                      {!!caption && <Pressable
                        onLongPress={() => void handleCopyMessage(msg)}
                        style={({ pressed }) => [
                          styles.userBubble,
                          { backgroundColor: userBubbleBg, opacity: pressed ? 0.85 : 1 },
                        ]}>
                        <Text selectable style={[styles.userText, { color: theme.text }]}>
                          {caption}
                        </Text>
                      </Pressable>}
                      {copiedId === msg.id ? (
                        <Text style={[styles.copyActionText, { color: theme.success, marginTop: 2 }]}>
                          已复制
                        </Text>
                      ) : null}
                    </View>
                  );
                }

                return (
                  <View key={msg.id} style={styles.assistantTurn}>
                    {routeTag && <Text style={[styles.routePillText, { color: theme.textSecondary }]}>{routeTag}</Text>}

                    {(msg.process_summary || showsTaskActivity) && <TurnProcess
                      detail={msg.process_summary ?? ''} steps={steps} pending={executing}
                      fallback={showsTaskActivity ? badge?.label : undefined} expanded={expandedProcess === msg.id || (showsTaskActivity && expandedProcess === activeConvId && !!activeConvId)}
                      onToggle={() => setExpandedProcess(id => id === msg.id || (showsTaskActivity && id === activeConvId) ? null : msg.id)} />}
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
                          {linkedTask?.state === 'running' || linkedTask?.state === 'queued' ? (
                            <ActivityIndicator size="small" color={theme.accent} />
                          ) : null}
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
                                ? `项目：${linkedTask.project} · 查看详情`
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

            {pendingTurn && !pendingTurn.delivered && pendingTurn.conversationId === activeConvId ? (
              <View>
                <TurnProcess pending detail={pendingTurn.detail} expanded={expandedProcess === pendingTurn.id}
                  onToggle={() => setExpandedProcess(id => id === pendingTurn.id ? null : pendingTurn.id)} />
                {pendingTurn.preview ? <Text selectable style={{ color: theme.text, fontSize: 16, lineHeight: 24 }}>{pendingTurn.preview}</Text> : null}
              </View>
            ) : null}
          </View>
        </ScrollView>

        <View style={{ paddingBottom: composerBottomPadding }}>
          {fileError?.owner === draftOwner && <Text accessibilityLiveRegion="polite" style={{ paddingHorizontal: 12, color: theme.danger }}>{fileError.text}</Text>}
          {draftFiles.length > 0 && <ScrollView horizontal keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 12, gap: 8 }}>
            {draftFiles.map((f, i) => <AttachmentChip key={i + f.name} file={f} disabled={sending}
              onRemove={() => setFileDraft({ owner: draftOwner, items: draftFiles.filter((_, index) => index !== i) })} />)}
          </ScrollView>}
          {pinnedProject && <Pressable accessibilityRole="button" accessibilityLabel="更改目标工作区"
            style={styles.projectTag} onPress={() => setProjectPickerVisible(true)}>
            <NavIcon name="folder" fallback="▱" size={13} color={theme.textSecondary} />
            <Text numberOfLines={1} style={{ color: theme.textSecondary, flexShrink: 1 }}>{pinnedProject}</Text>
          </Pressable>}
          <View style={styles.composerRow}>
            {connState === 'online' && status?.default_model && <ChatToolsMenu key={config.url}
              config={config} current={status.default_model} panel={chatPanel} setPanel={setChatPanel}
              activeNode={activeNode} onSwitchNode={(node) => void handleSwitchNode(node)}
              onSaved={setStatus} onPick={kind => void pickAttachments(kind)} />}
            <View style={[styles.composerPill, { backgroundColor: surfaceBg, borderColor: surfaceBorder, borderWidth: StyleSheet.hairlineWidth }]}>
              <TextInput value={draftPrompt} onChangeText={setDraftPrompt} accessibilityLabel="输入消息"
                placeholder={activeConvId?.startsWith('main_wb_') ? '补充任务要求' : '发送消息'} placeholderTextColor={theme.textSecondary} multiline editable={!sending}
                style={[styles.composerInput, { color: theme.text }]} />
              {keyboardVisible && !draftPrompt.trim() && !draftFiles.length && !sending ? (
                <Pressable accessibilityRole="button" accessibilityLabel="收起键盘" onPress={Keyboard.dismiss} style={styles.circleSendBtn}>
                  <NavIcon name="keyboard.chevron.compact.down" fallback="⌄" color={theme.textSecondary} />
                </Pressable>
              ) : (
                <Pressable accessibilityRole="button" accessibilityLabel="发送消息" disabled={!canSend}
                  accessibilityState={{ disabled: !canSend }} onPress={() => void handleSend()}
                  style={[styles.circleSendBtn, { backgroundColor: sendBg, opacity: sending || canSend ? 1 : 0.35 }]}>
                  {sending ? <ActivityIndicator size="small" color={sendFg} /> : <NavIcon name="arrow.up" fallback="↑" size={18} color={sendFg} />}
                </Pressable>
              )}
            </View>
          </View>
        </View>
      </View>

    </KeyboardAvoidingView>
  );

  return (
    <View style={styles.flex}>
      <View {...edgePanResponder.panHandlers} style={styles.flex}
        accessibilityElementsHidden={drawerVisible} importantForAccessibility={drawerVisible ? 'no-hide-descendants' : 'auto'}>
        <ChatPageContext.Provider value={{ content: chatPage, onFocus: onChatFocus, sendNote, openTaskChat,
          sendShared: (text, files) => handleSend(text, true, files) }}>
          {children}
        </ChatPageContext.Provider>
      </View>

      {preview && <AttachmentPreview key={preview.id} cfg={config} file={preview} onClose={closePreview} />}
      {!!receipt && <View pointerEvents="none" accessibilityLiveRegion="polite"
        style={{ position: 'absolute', alignSelf: 'center', top: insets.top + 48, zIndex: 65,
          borderRadius: 18, paddingVertical: 9, paddingHorizontal: 18, backgroundColor: theme.success }}>
        <Text style={{ color: theme.background, fontWeight: '600' }}>已发送给 Agent</Text>
      </View>}
      {drawerVisible ? (
        <View
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 60,
          }}
          accessibilityViewIsModal onAccessibilityEscape={closeDrawer} pointerEvents="box-none">
          <Animated.View
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              backgroundColor: '#000000',
              opacity: backdropOpacity,
            }}>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭侧栏" style={{ flex: 1 }} onPress={closeDrawer} />
          </Animated.View>

          <Animated.View
            {...drawerPanResponder.panHandlers}
            style={[
              styles.drawerPanel,
              {
                width: drawerWidth,
                maxWidth: drawerWidth,
                height: '100%',
                backgroundColor: surfaceBg,
                paddingTop: Math.max(insets.top + 8, 24),
                paddingBottom: Math.max(insets.bottom + 10, 20),
                transform: [{ translateX: drawerX }],
              },
            ]}>
            <ChatSidebar conversations={conversations} activeId={activeConvId}
              activeNode={activeNode} onSwitchNode={(node) => void handleSwitchNode(node)}
              onSelect={conversation => {
                if (pathname !== '/') router.navigate('/');
                void handleSelectConversation(conversation);
              }} onDelete={handleDeleteConversation}
              onClose={closeDrawer} refreshing={refreshing} onRefresh={onRefresh}
              statusColor={statusDotColor} statusText={connectionLabel}
              workload={pendingApprovalsCount ? `${pendingApprovalsCount} 待审批` : status?.running_tasks ? `${status.running_tasks} 运行中` : ''}
              onAction={action => {
                Keyboard.dismiss();
                setDrawerVisible(false);
                if ((action === 'new' || action === 'project') && pathname !== '/') router.navigate('/');
                if (action === 'new') void handleNewChat();
                else if (action === 'project') setProjectPickerVisible(true);
                else router.navigate(({ workbench: '/workbench', notes: '/notes', profile: '/explore' } as const)[action] as Href);
              }}
            />
          </Animated.View>
        </View>
      ) : null}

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
                                      { color: isDeny ? theme.danger : theme.onAccent },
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


      {/* Project Picker Modal */}
      <Modal
        visible={projectPickerVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setProjectPickerVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.backgroundElement }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>选择目标工作区</Text>
              <Pressable onPress={() => setProjectPickerVisible(false)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>关闭</Text>
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.modalScrollContent}>
              <Pressable
                onPress={() => {
                  setPinnedProject(null);
                  setProjectPickerVisible(false);
                }}
                style={[
                  styles.stepRow,
                  {
                    backgroundColor: pinnedProject === null ? theme.accentSoft : canvasBg,
                    borderColor: pinnedProject === null ? theme.accent : surfaceBorder,
                    padding: 12,
                  },
                ]}>
                <Text style={[styles.taskInlineTitle, { color: theme.text }]}>✨ 自动路由（推荐）</Text>
                <Text style={[styles.helperText, { color: theme.textSecondary }]}>
                  由个人 Agent 根据对话内容自动判断直接回复或派发到对应项目
                </Text>
              </Pressable>
              {(status?.projects ?? []).map((proj) => {
                const active = pinnedProject === proj.name;
                return (
                  <Pressable
                    key={proj.name}
                    onPress={() => {
                      setPinnedProject(proj.name);
                      setProjectPickerVisible(false);
                    }}
                    style={[
                      styles.stepRow,
                      {
                        backgroundColor: active ? theme.accentSoft : canvasBg,
                        borderColor: active ? theme.accent : surfaceBorder,
                        padding: 12,
                      },
                    ]}>
                    <Text style={[styles.taskInlineTitle, { color: theme.text }]}>
                      {proj.name === 'Desktop' ? '🖥 Desktop（电脑桌面软件）' : `📁 ${proj.name}`}
                    </Text>
                    <Text style={[styles.stepMeta, { color: theme.textSecondary }]} numberOfLines={1}>
                      {proj.path}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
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
                输入国内中转 HTTPS 地址（如 https://8-153-102-156.sslip.io/agent）及 Token，或复制配对 JSON 后点击下方一键识别。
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
                placeholder="https://8-153-102-156.sslip.io/agent"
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
    </View>
  );
}

function TurnProcess({ detail, steps = [], expanded, onToggle, pending = false, fallback }: {
  detail: string; steps?: AgentTaskStep[]; expanded: boolean; onToggle: () => void; pending?: boolean; fallback?: string;
}) {
  const theme = useTheme();
  const lines = detail.split('\n').filter(Boolean);
  if (lines.length > 1 && lines[0].startsWith('正在判断「')) lines[0] = '已接收请求';
  const last = steps.length ? steps[steps.length - 1].text : lines[lines.length - 1];
  const label = pending ? last || fallback || '正在发送消息' : '处理过程';
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} aria-expanded={expanded}
      onPress={onToggle} style={styles.thinkingRow}>
      {pending && <ActivityIndicator size="small" color={theme.accent} />}
      <Text numberOfLines={2} style={[styles.thinkingText, { flexShrink: 1, color: theme.textSecondary }]}>{label}</Text>
      <NavIcon name={expanded ? 'chevron.up' : 'chevron.down'} fallback={expanded ? '⌃' : '⌄'} size={12} color={theme.textSecondary} />
    </Pressable>
    {expanded && <View style={[styles.processDetail, { borderColor: theme.border }]}>
      {lines.map((line, index) => <Text key={index} selectable style={{ color: theme.textSecondary }}>{line}</Text>)}
      {steps.map(step => <View key={step.seq} style={styles.processStep}>
        <Text style={{ color: theme.textSecondary, fontVariant: ['tabular-nums'], fontSize: 12 }}>{formatClock(step.at, true)}</Text>
        <Text selectable style={{ color: theme.text, flex: 1, lineHeight: 20 }}>{step.text}</Text>
      </View>)}
      {!lines.length && !steps.length && <Text style={{ color: theme.textSecondary }}>{fallback || '暂无步骤'}</Text>}
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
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
    paddingTop: 10,
    paddingBottom: 8,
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
    fontSize: 26,
    fontWeight: '700',
    textAlign: 'center',
  },
  heroSub: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 320,
  },
  emptyActions: {
    marginTop: 8,
    gap: 10,
    width: '100%',
    maxWidth: 280,
  },
  suggestionGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 6 },
  suggestionCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 9 },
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
  routePill: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  routePillText: {
    fontSize: 11,
    fontWeight: '600',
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
  processDetail: { borderLeftWidth: 2, paddingHorizontal: 12, marginVertical: 6, gap: 8 },
  processStep: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  thinkingRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  thinkingText: {
    fontSize: 14,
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
  composerRow: {
    width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center', paddingHorizontal: 12,
    paddingTop: 6, flexDirection: 'row', alignItems: 'flex-end', gap: 8,
  },
  composerPill: { flex: 1, borderRadius: 24, padding: 6, paddingLeft: 14, flexDirection: 'row', alignItems: 'flex-end', gap: 4 },
  composerInput: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 22, paddingVertical: 7, minHeight: 36, maxHeight: 120 },
  projectTag: { alignSelf: 'center', maxWidth: '85%', flexDirection: 'row', gap: 6, alignItems: 'center', padding: 4 },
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
  drawerPanel: { paddingHorizontal: 14 },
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
});
