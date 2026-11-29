import type { BridgeConfig } from '@/db/bridge-client';

export const DEFAULT_USER_NAME = 'Ian';

const DEFAULT_TIMEOUT_MS = 18000;
const CHAT_TIMEOUT_MS = 135000;

export type AgentTaskState =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'canceled';

export interface AgentProject {
  name: string;
  path: string;
}

export interface AgentStatus {
  ok: boolean;
  online: boolean;
  paused: boolean;
  version: string;
  agy_version: string;
  user_name?: string;
  default_model?: string;
  concurrency: number;
  auto_approve?: boolean;
  running_tasks: number;
  queued_tasks: number;
  waiting_approval_tasks: number;
  pending_approvals: number;
  desktop_plugin_online: boolean;
  projects: AgentProject[];
}

export interface ChatAttachment {
  id: string;
  filename: string;
  content_type: string;
  size?: number;
  localUri?: string;
  localFile?: File;
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'agent' | string;
  attachments?: ChatAttachment[];
  text: string;
  route_action?: string | null;
  process_summary?: string | null;
  task_id?: string | null;
  conversation_id?: string | null;
  at: string;
}

export interface AgentConversation {
  id: string;
  title: string;
  started_at: string;
  updated_at: string;
  closed_at?: string | null;
  message_count: number;
  preview?: string | null;
}

export interface AgentTask {
  id: string;
  title: string;
  project: string;
  prompt: string;
  chat_conversation_id?: string | null;
  state: AgentTaskState;
  conversation_id?: string | null;
  result_summary?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentTaskStep {
  id: number;
  task_id: string;
  seq: number;
  text: string;
  at: string;
}

export interface AgentApproval {
  id: string;
  task_id?: string | null;
  tool: string;
  detail: string;
  allow_rule?: string | null;
  options_json?: string | null;
  state: 'pending' | 'approved' | 'denied' | 'timeout' | string;
  decision?: string | null;
  created_at: string;
  resolved_at?: string | null;
}

export interface AgentFeedItem {
  id: string;
  kind: 'task' | 'file' | 'notify' | string;
  title: string;
  body: string;
  ref?: string | null;
  at: string;
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  token: string,
  options: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<T> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) throw new Error('未配置 Agent 地址');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cleanBase}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'ngrok-skip-browser-warning': 'true',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      if (res.status === 401) throw new Error('鉴权失败：请核对配对 Token');
      throw new Error(parsed?.detail || parsed?.error || `HTTP ${res.status}`);
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('请求超时，请检查电脑端服务与网络');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkAgentHealth(url: string): Promise<void> {
  await requestJson<{ ok: boolean }>(url, '/health', '', { method: 'GET' }, 10000);
}

export async function fetchAgentStatus(cfg: Pick<BridgeConfig, 'url' | 'token'>): Promise<AgentStatus> {
  return requestJson<AgentStatus>(cfg.url, '/api/status', cfg.token, { method: 'GET' });
}

export async function listAgentConversations(
  cfg: Pick<BridgeConfig, 'url' | 'token'>
): Promise<AgentConversation[]> {
  const res = await requestJson<{ ok: boolean; conversations: AgentConversation[] }>(
    cfg.url,
    '/api/conversations',
    cfg.token,
    { method: 'GET' }
  );
  return res.conversations ?? [];
}

export async function listAgentChat(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  limit = 60,
  conversationId?: string | null
): Promise<AgentChatMessage[]> {
  const q = conversationId
    ? `/api/chat?limit=${limit}&conversation_id=${encodeURIComponent(conversationId)}`
    : `/api/chat?limit=${limit}`;
  const res = await requestJson<{ ok: boolean; messages: AgentChatMessage[] }>(
    cfg.url,
    q,
    cfg.token,
    { method: 'GET' }
  );
  return res.messages ?? [];
}

export async function sendAgentChat(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  text: string,
  conversationId?: string | null,
  requestId?: string,
  fileIds?: string[],
  attachmentProject?: string | null
): Promise<{
  ok: boolean;
  conversation_id?: string;
  user_message: AgentChatMessage;
  agent_message: AgentChatMessage;
  task: AgentTask | null;
}> {
  return requestJson(
    cfg.url,
    '/api/chat',
    cfg.token,
    { method: 'POST', body: JSON.stringify({ text, conversation_id: conversationId ?? undefined, request_id: requestId,
      file_ids: fileIds, attachment_project: attachmentProject ?? undefined }) },
    CHAT_TIMEOUT_MS
  );
}

export async function startNewAgentChat(
  cfg: Pick<BridgeConfig, 'url' | 'token'>
): Promise<{ ok: boolean; conversation: AgentConversation }> {
  return requestJson(cfg.url, '/api/chat/new', cfg.token, { method: 'POST' });
}

export async function deleteAgentConversation(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  convId: string
): Promise<{ ok: boolean; deleted: string }> {
  return requestJson(
    cfg.url,
    `/api/conversations/${encodeURIComponent(convId)}`,
    cfg.token,
    { method: 'DELETE' }
  );
}

export async function clearAgentChat(
  cfg: Pick<BridgeConfig, 'url' | 'token'>
): Promise<{ ok: boolean; deleted: number }> {
  return requestJson(cfg.url, '/api/chat', cfg.token, { method: 'DELETE' });
}

export async function listAgentTasks(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  state?: string
): Promise<AgentTask[]> {
  const q = state ? `?state=${encodeURIComponent(state)}` : '';
  const res = await requestJson<{ ok: boolean; tasks: AgentTask[] }>(
    cfg.url,
    `/api/tasks${q}`,
    cfg.token,
    { method: 'GET' }
  );
  return res.tasks ?? [];
}

export async function getAgentTaskDetail(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  taskId: string
): Promise<{ task: AgentTask; steps: AgentTaskStep[]; approvals: AgentApproval[] }> {
  const res = await requestJson<{
    ok: boolean;
    task: AgentTask;
    steps: AgentTaskStep[];
    approvals: AgentApproval[];
  }>(cfg.url, `/api/tasks/${encodeURIComponent(taskId)}`, cfg.token, { method: 'GET' });
  return { task: res.task, steps: res.steps ?? [], approvals: res.approvals ?? [] };
}

export async function sendAgentTaskFollowup(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  taskId: string,
  text: string
): Promise<AgentTask> {
  const res = await requestJson<{ ok: boolean; task: AgentTask }>(
    cfg.url,
    `/api/tasks/${encodeURIComponent(taskId)}/message`,
    cfg.token,
    { method: 'POST', body: JSON.stringify({ text }) }
  );
  return res.task;
}

export async function cancelAgentTask(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  taskId: string
): Promise<AgentTask> {
  const res = await requestJson<{ ok: boolean; task: AgentTask }>(
    cfg.url,
    `/api/tasks/${encodeURIComponent(taskId)}/cancel`,
    cfg.token,
    { method: 'POST' }
  );
  return res.task;
}

export async function listAgentApprovals(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  state = 'pending'
): Promise<AgentApproval[]> {
  const res = await requestJson<{ ok: boolean; approvals: AgentApproval[] }>(
    cfg.url,
    `/api/approvals?state=${encodeURIComponent(state)}`,
    cfg.token,
    { method: 'GET' }
  );
  return res.approvals ?? [];
}

export async function resolveAgentApproval(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  approvalId: string,
  decision: string
): Promise<AgentApproval> {
  const res = await requestJson<{ ok: boolean; approval: AgentApproval }>(
    cfg.url,
    `/api/approvals/${encodeURIComponent(approvalId)}`,
    cfg.token,
    { method: 'POST', body: JSON.stringify({ decision }) }
  );
  return res.approval;
}

export async function getAgentMemory(cfg: Pick<BridgeConfig, 'url' | 'token'>): Promise<string> {
  const res = await requestJson<{ ok: boolean; content: string }>(
    cfg.url,
    '/api/memory',
    cfg.token,
    { method: 'GET' }
  );
  return res.content ?? '';
}

export async function saveAgentMemory(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  content: string,
  previous?: string
): Promise<string> {
  const res = await requestJson<{ ok: boolean; content: string }>(
    cfg.url,
    '/api/memory',
    cfg.token,
    { method: 'PUT', body: JSON.stringify({ content, previous }) }
  );
  return res.content ?? '';
}

export interface PrioritySuggestion {
  taskId?: string;
  project?: string;
  context?: string;
  action: string;
  why: string;
  sources: string[];
}

export type DelegatedTask = Pick<AgentTask, 'id' | 'title' | 'project' | 'state' | 'chat_conversation_id'>;

export interface DailyPlan {
  projects?: string[];
  delegated?: DelegatedTask[];
  day: string;
  items: PrioritySuggestion[];
}

export interface PlanNote {
  id: number;
  title: string;
  text: string;
  tag: string;
  pinned: boolean;
  completed: boolean;
  updated: string;
}

export function getDailyPlan(cfg: BridgeConfig, day: string, notes: PlanNote[]): Promise<DailyPlan> {
  return requestJson(cfg.url, '/api/workbench/priorities', cfg.token,
    { method: 'POST', body: JSON.stringify({ day, notes }) }, 110000);
}

export function delegatePriority(cfg: BridgeConfig, day: string, item: PrioritySuggestion, instruction: string, project: string) {
  return requestJson<{ task: DelegatedTask }>(cfg.url, '/api/workbench/delegate', cfg.token, {
    method: 'POST', body: JSON.stringify({ day, original: item.action, why: item.why, sources: item.sources,
      context: item.context ?? '', instruction, project }),
  });
}

export function listDelegatedTasks(cfg: BridgeConfig, day: string) {
  return requestJson<{ tasks: DelegatedTask[] }>(cfg.url, '/api/workbench/tasks?day=' + encodeURIComponent(day), cfg.token);
}

export async function listAgentFeed(cfg: Pick<BridgeConfig, 'url' | 'token'>): Promise<AgentFeedItem[]> {
  const res = await requestJson<{ ok: boolean; feed: AgentFeedItem[] }>(
    cfg.url,
    '/api/feed',
    cfg.token,
    { method: 'GET' }
  );
  return res.feed ?? [];
}

export async function panicAgent(cfg: Pick<BridgeConfig, 'url' | 'token'>): Promise<AgentStatus> {
  return requestJson<AgentStatus>(cfg.url, '/api/panic', cfg.token, { method: 'POST' });
}

export async function resumeAgent(cfg: Pick<BridgeConfig, 'url' | 'token'>): Promise<AgentStatus> {
  return requestJson<AgentStatus>(cfg.url, '/api/panic/resume', cfg.token, { method: 'POST' });
}

export type AgentModel = { slug: string; label: string };

export function listAgentModels(cfg: Pick<BridgeConfig, 'url' | 'token'>) {
  return requestJson<{ models: AgentModel[] }>(cfg.url, '/api/models', cfg.token, {}, 30000);
}

export async function updateAgentConfig(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  patch: { auto_approve?: boolean; default_model?: string }
): Promise<AgentStatus> {
  return requestJson<AgentStatus>(cfg.url, '/api/config', cfg.token, {
    method: 'POST',
    body: JSON.stringify(patch),
  }, patch.default_model ? 30000 : DEFAULT_TIMEOUT_MS);
}

export function connectAgentWebSocket(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  onEvent: (event: string, payload: unknown) => void
): () => void {
  const clean = cfg.url.trim().replace(/\/+$/, '');
  if (!clean || !cfg.token) return () => {};
  const wsUrl = clean.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:') +
    `/ws?token=${encodeURIComponent(cfg.token)}`;

  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let opened = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closedByCaller) return;
    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => {
        if (opened) onEvent('socket.reopened', {});
        opened = true;
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(String(ev.data || '{}'));
          if (data?.event) onEvent(String(data.event), data.payload);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (!closedByCaller) {
          reconnectTimer = setTimeout(connect, 3000);
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
    } catch {
      if (!closedByCaller) {
        reconnectTimer = setTimeout(connect, 4000);
      }
    }
  };

  connect();
  return () => {
    closedByCaller = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
