import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { deleteAppMetaValue, getAppMetaValue, setAppMetaValue } from '@/db/database';

const BRIDGE_CONFIG_KEY = 'mypersonalapp.bridge_config';
const REQUEST_TIMEOUT_MS = 15000;

export type BridgeMode = 'balanced' | 'plan' | 'full';

export interface BridgeConfig {
  url: string;
  token: string;
  defaultModel: string;
  defaultMode: BridgeMode;
  defaultCwd: string;
}

export interface BridgeWorkspace {
  name: string;
  path: string;
  isRoot: boolean;
}

export interface BridgeModel {
  slug: string;
  label: string;
  tier: 'fast' | 'pro' | string;
}

export interface BridgeInfo {
  ok: boolean;
  hostName: string;
  lanIp: string;
  port: number;
  agyVersion: string;
  workspaceRoot: string;
  defaultCwd: string;
  workspaces: BridgeWorkspace[];
  models: BridgeModel[];
  activeRuns: Array<{ runId: string; sessionId: string; startedAt: string }>;
}

export interface BridgeToolCall {
  stepIndex: number;
  name: string;
  state: 'ACTIVE' | 'DONE' | string;
  paramsSummary: string;
  outputPreview: string;
  error: string | null;
  durationSeconds: number | null;
}

export interface BridgeUsage {
  input_tokens?: number;
  output_tokens?: number;
  thinking_tokens?: number;
  cache_read_tokens?: number;
  total_tokens?: number;
}

export interface BridgeMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  updatedAt?: string;
  status?: 'RUNNING' | 'SUCCESS' | 'ERROR' | 'CANCELED' | 'INTERRUPTED' | string;
  model?: string;
  mode?: BridgeMode;
  tools?: BridgeToolCall[];
  warnings?: string[];
  error?: string | null;
  durationSeconds?: number | null;
  usage?: BridgeUsage | null;
}

export interface BridgeSessionSummary {
  id: string;
  agyConversationId: string | null;
  title: string;
  cwd: string;
  cwdName: string;
  model: string;
  mode: BridgeMode;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  isRunning: boolean;
  activeRunId: string | null;
  lastPreview: string;
}

export interface BridgeSession {
  id: string;
  agyConversationId: string | null;
  title: string;
  cwd: string;
  model: string;
  mode: BridgeMode;
  createdAt: string;
  updatedAt: string;
  messages: BridgeMessage[];
  lastUsage: BridgeUsage | null;
}

export interface BridgeRunSnapshot {
  id: string;
  sessionId: string;
  status: 'RUNNING' | 'SUCCESS' | 'ERROR' | 'CANCELED' | 'INTERRUPTED' | string;
  seq: number;
  startedAt: string;
  finishedAt: string | null;
  assistantMessage: BridgeMessage | null;
  agyConversationId: string | null;
}

const DEFAULT_CONFIG: BridgeConfig = {
  url: '',
  token: '',
  defaultModel: 'gemini-3.8-flash-medium',
  defaultMode: 'full',
  defaultCwd: '',
};

let webMemoryConfig: string | null = null;

function parseSerializedBridgeConfig(raw: string | null): BridgeConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BridgeConfig>;
    const url = typeof parsed.url === 'string' ? normalizeBridgeUrl(parsed.url) : '';
    const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
    if (!url && !token) return null;
    return {
      url,
      token,
      defaultModel:
        typeof parsed.defaultModel === 'string' && parsed.defaultModel
          ? parsed.defaultModel
          : DEFAULT_CONFIG.defaultModel,
      defaultMode:
        parsed.defaultMode === 'plan' ||
        parsed.defaultMode === 'full' ||
        parsed.defaultMode === 'balanced'
          ? parsed.defaultMode
          : 'balanced',
      defaultCwd: typeof parsed.defaultCwd === 'string' ? parsed.defaultCwd : '',
    };
  } catch {
    return null;
  }
}

export function normalizeBridgeUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.includes('trycloudflare.com') || trimmed.includes('ngrok')) {
    return `https://${trimmed}`;
  }
  return `http://${trimmed}`;
}

export function parsePairingText(raw: string): { url: string; token: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { url?: unknown; token?: unknown };
      if (typeof parsed.url === 'string' && typeof parsed.token === 'string') {
        const url = normalizeBridgeUrl(parsed.url);
        const token = parsed.token.trim();
        if (url && token) return { url, token };
      }
    } catch {
      return null;
    }
  }

  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx > 0) {
    const url = normalizeBridgeUrl(trimmed.slice(0, pipeIdx));
    const token = trimmed.slice(pipeIdx + 1).trim();
    if (url && token) return { url, token };
  }

  return null;
}

export async function loadBridgeConfig(): Promise<BridgeConfig> {
  if (Platform.OS === 'web') {
    let raw: string | null = null;
    try {
      raw =
        typeof window !== 'undefined' && window.localStorage
          ? window.localStorage.getItem(BRIDGE_CONFIG_KEY)
          : webMemoryConfig;
    } catch {
      raw = webMemoryConfig;
    }
    return parseSerializedBridgeConfig(raw) ?? { ...DEFAULT_CONFIG };
  }

  let sqliteRaw: string | null = null;
  let keychainRaw: string | null = null;
  try {
    sqliteRaw = await getAppMetaValue(BRIDGE_CONFIG_KEY);
  } catch {
    sqliteRaw = null;
  }
  try {
    keychainRaw = await SecureStore.getItemAsync(BRIDGE_CONFIG_KEY);
  } catch {
    keychainRaw = null;
  }

  const fromSqlite = parseSerializedBridgeConfig(sqliteRaw);
  const fromKeychain = parseSerializedBridgeConfig(keychainRaw);
  const validSqlite = fromSqlite && fromSqlite.url && fromSqlite.token ? fromSqlite : null;
  const validKeychain = fromKeychain && fromKeychain.url && fromKeychain.token ? fromKeychain : null;

  const chosen = validSqlite ?? validKeychain ?? fromSqlite ?? fromKeychain;
  if (!chosen) return { ...DEFAULT_CONFIG };

  // Auto-heal the sibling store so subsequent OTA reloads always find config in both SQLite and Keychain.
  const serialized = JSON.stringify(chosen);
  if (validKeychain && !validSqlite) {
    void setAppMetaValue(BRIDGE_CONFIG_KEY, serialized).catch(() => undefined);
  } else if (validSqlite && !validKeychain) {
    void SecureStore.setItemAsync(BRIDGE_CONFIG_KEY, serialized, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    }).catch(() => undefined);
  }
  return chosen;
}

export async function saveBridgeConfig(config: BridgeConfig): Promise<BridgeConfig> {
  const sanitized: BridgeConfig = {
    url: normalizeBridgeUrl(config.url),
    token: config.token.trim(),
    defaultModel: config.defaultModel || DEFAULT_CONFIG.defaultModel,
    defaultMode: config.defaultMode || 'balanced',
    defaultCwd: config.defaultCwd || '',
  };
  const serialized = JSON.stringify(sanitized);

  if (Platform.OS === 'web') {
    webMemoryConfig = serialized;
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(BRIDGE_CONFIG_KEY, serialized);
    }
    return sanitized;
  }

  await setAppMetaValue(BRIDGE_CONFIG_KEY, serialized).catch(() => undefined);
  await SecureStore.setItemAsync(BRIDGE_CONFIG_KEY, serialized, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  }).catch(() => undefined);
  return sanitized;
}

export async function clearBridgeConfig(): Promise<void> {
  if (Platform.OS === 'web') {
    webMemoryConfig = null;
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(BRIDGE_CONFIG_KEY);
    }
    return;
  }
  await deleteAppMetaValue(BRIDGE_CONFIG_KEY).catch(() => undefined);
  await SecureStore.deleteItemAsync(BRIDGE_CONFIG_KEY).catch(() => undefined);
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    token?: string;
    body?: unknown;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const cleanBase = normalizeBridgeUrl(baseUrl);
  if (!cleanBase) {
    throw new Error('请先配置 Bridge 连接地址');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'ngrok-skip-browser-warning': 'true',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const resp = await fetch(`${cleanBase}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const text = await resp.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (resp.status === 401) {
      throw new Error('配对 Token 无效或已过期，请核对后重新粘贴');
    }
    if (!resp.ok) {
      const serverErr = parsed && typeof parsed.error === 'string' ? parsed.error : null;
      throw new Error(serverErr || `服务返回错误 (HTTP ${resp.status})`);
    }
    if (!parsed) {
      throw new Error('服务返回了非 JSON 响应（请检查连接地址是否正确）');
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof Error) {
      if (err.name === 'AbortError') {
        throw new Error('连接 Bridge 超时，请确认电脑在线且 Bridge 服务正在运行');
      }
      if (/Network request failed|Failed to fetch/i.test(err.message)) {
        throw new Error('无法连接 Bridge（请检查网络、电脑是否休眠或隧道是否开启）');
      }
      throw err;
    }
    throw new Error('网络请求失败');
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkBridgeHealth(url: string): Promise<{
  ok: boolean;
  agyVersion: string;
  lanIp: string;
  port: number;
}> {
  return requestJson(url, '/health');
}

export async function fetchBridgeInfo(config: Pick<BridgeConfig, 'url' | 'token'>): Promise<BridgeInfo> {
  return requestJson<BridgeInfo>(config.url, '/api/info', { token: config.token });
}

export async function listBridgeSessions(
  config: Pick<BridgeConfig, 'url' | 'token'>
): Promise<BridgeSessionSummary[]> {
  const data = await requestJson<{ ok: boolean; sessions: BridgeSessionSummary[] }>(
    config.url,
    '/api/sessions',
    { token: config.token }
  );
  return data.sessions ?? [];
}

export async function createBridgeSession(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  params: { title?: string; cwd?: string; model?: string; mode?: BridgeMode } = {}
): Promise<BridgeSession> {
  const data = await requestJson<{ ok: boolean; session: BridgeSession }>(
    config.url,
    '/api/sessions',
    { method: 'POST', token: config.token, body: params }
  );
  return data.session;
}

export async function getBridgeSession(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  sessionId: string
): Promise<{
  session: BridgeSession;
  activeRun: { id: string; status: string; seq: number; startedAt: string } | null;
}> {
  return requestJson(config.url, `/api/sessions/${encodeURIComponent(sessionId)}`, {
    token: config.token,
  });
}

export async function updateBridgeSession(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  sessionId: string,
  patch: Partial<Pick<BridgeSession, 'title' | 'cwd' | 'model' | 'mode'>>
): Promise<BridgeSession> {
  const data = await requestJson<{ ok: boolean; session: BridgeSession }>(
    config.url,
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'PATCH', token: config.token, body: patch }
  );
  return data.session;
}

export async function deleteBridgeSession(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  sessionId: string
): Promise<void> {
  await requestJson(config.url, `/api/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
    token: config.token,
  });
}

export async function sendBridgeMessage(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  sessionId: string,
  payload: { content: string; model?: string; mode?: BridgeMode; cwd?: string }
): Promise<{
  runId: string;
  sessionId: string;
  userMessage: BridgeMessage;
  assistantMessage: BridgeMessage;
}> {
  return requestJson(config.url, `/api/sessions/${encodeURIComponent(sessionId)}/message`, {
    method: 'POST',
    token: config.token,
    body: payload,
  });
}

export async function pollBridgeRun(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  runId: string,
  afterSeq = 0
): Promise<BridgeRunSnapshot> {
  const data = await requestJson<{ ok: boolean; run: BridgeRunSnapshot }>(
    config.url,
    `/api/runs/${encodeURIComponent(runId)}?after=${afterSeq}`,
    { token: config.token, timeoutMs: 10000 }
  );
  return data.run;
}

export async function cancelBridgeRun(
  config: Pick<BridgeConfig, 'url' | 'token'>,
  runId: string
): Promise<void> {
  await requestJson(config.url, `/api/runs/${encodeURIComponent(runId)}/cancel`, {
    method: 'POST',
    token: config.token,
  });
}
