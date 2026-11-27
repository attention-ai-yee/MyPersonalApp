import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.BRIDGE_PORT || '8787', 10);
const HOST = process.env.BRIDGE_HOST || '0.0.0.0';
const WORKSPACE_ROOT = path.resolve(process.env.BRIDGE_WORKSPACE_ROOT || path.resolve(__dirname, '..', '..'));
const DEFAULT_CWD = path.resolve(process.env.BRIDGE_DEFAULT_CWD || path.resolve(__dirname, '..'));
const AGY_BIN =
  process.env.AGY_BIN ||
  path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');

const SECRET_FILE = path.join(__dirname, '.bridge-secret.json');
const DATA_DIR = path.join(__dirname, 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const OTA_DIR = path.join(__dirname, 'ota');
const APP_JSON_FILE = path.resolve(__dirname, '..', 'app.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadOrCreateToken() {
  if (process.env.BRIDGE_TOKEN && process.env.BRIDGE_TOKEN.trim().length >= 16) {
    return process.env.BRIDGE_TOKEN.trim();
  }
  if (fs.existsSync(SECRET_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(SECRET_FILE, 'utf8'));
      if (parsed && typeof parsed.token === 'string' && parsed.token.length >= 16) {
        return parsed.token;
      }
    } catch {
      // regenerate below
    }
  }
  const token = `agy_${crypto.randomBytes(24).toString('hex')}`;
  fs.writeFileSync(
    SECRET_FILE,
    JSON.stringify({ token, createdAt: new Date().toISOString() }, null, 2),
    { encoding: 'utf8', mode: 0o600 }
  );
  return token;
}

const AUTH_TOKEN = loadOrCreateToken();

function detectLanIp() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const lower = name.toLowerCase();
    if (
      lower.includes('vethernet') ||
      lower.includes('mihomo') ||
      lower.includes('clash') ||
      lower.includes('wsl') ||
      lower.includes('docker') ||
      lower.includes('loopback')
    ) {
      continue;
    }
    for (const addr of addrs) {
      if (
        addr.family === 'IPv4' &&
        !addr.internal &&
        !addr.address.startsWith('169.254.') &&
        !addr.address.startsWith('198.18.')
      ) {
        candidates.push({ name, address: addr.address });
      }
    }
  }
  const preferred = candidates.find((c) => c.address.startsWith('192.168.')) || candidates[0];
  return preferred ? preferred.address : '127.0.0.1';
}

const LAN_IP = process.env.BRIDGE_LAN_IP || detectLanIp();

function safeCompareToken(provided) {
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(AUTH_TOKEN, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedWorkspace(candidatePath) {
  if (!candidatePath || typeof candidatePath !== 'string') return false;
  const resolved = path.resolve(candidatePath);
  const rel = path.relative(WORKSPACE_ROOT, resolved);
  const insideRoot = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  return insideRoot && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
}

function listAvailableWorkspaces() {
  const results = [];
  if (fs.existsSync(WORKSPACE_ROOT)) {
    results.push({
      name: path.basename(WORKSPACE_ROOT) || WORKSPACE_ROOT,
      path: WORKSPACE_ROOT,
      isRoot: true,
    });
    try {
      const entries = fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (entry.name.startsWith('.') || entry.name === '__pycache__' || entry.name === 'node_modules') {
          continue;
        }
        results.push({
          name: entry.name,
          path: path.join(WORKSPACE_ROOT, entry.name),
          isRoot: false,
        });
      }
    } catch {
      // ignore read errors
    }
  }
  return results.slice(0, 40);
}

const DEFAULT_MODELS = [
  { slug: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)', tier: 'fast' },
  { slug: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', tier: 'fast' },
  { slug: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', tier: 'pro' },
  { slug: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', tier: 'pro' },
  { slug: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)', tier: 'pro' },
  { slug: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)', tier: 'pro' },
];

let cachedAgyVersion = 'unknown';
let cachedModels = DEFAULT_MODELS;

function runExecFile(bin, args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

async function refreshAgyMetadata() {
  if (!fs.existsSync(AGY_BIN)) {
    cachedAgyVersion = 'missing';
    return;
  }
  const ver = await runExecFile(AGY_BIN, ['--version'], 8000);
  if (ver.ok) {
    cachedAgyVersion = ver.stdout.trim() || 'installed';
  }
  const mod = await runExecFile(AGY_BIN, ['models'], 15000);
  if (mod.ok) {
    const parsed = [];
    for (const line of mod.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('Fetching')) continue;
      const parts = trimmed.split(/\t+/);
      if (parts.length >= 2) {
        parsed.push({
          slug: parts[0].trim(),
          label: parts[1].trim(),
          tier: parts[0].includes('flash') ? 'fast' : 'pro',
        });
      }
    }
    if (parsed.length > 0) {
      cachedModels = parsed.slice(0, 24);
    }
  }
}

/** @type {Map<string, any>} */
const sessions = new Map();
/** @type {Map<string, any>} */
const runs = new Map();

function loadSessions() {
  if (!fs.existsSync(SESSIONS_FILE)) return;
  try {
    const arr = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    if (Array.isArray(arr)) {
      for (const item of arr) {
        if (item && typeof item.id === 'string') {
          sessions.set(item.id, item);
        }
      }
    }
  } catch (err) {
    console.error('[bridge] failed to load sessions:', err.message);
  }
}

function saveSessions() {
  try {
    const arr = Array.from(sessions.values()).sort((a, b) =>
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    );
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(arr, null, 2), 'utf8');
  } catch (err) {
    console.error('[bridge] failed to save sessions:', err.message);
  }
}

loadSessions();

function normalizeMode(raw) {
  if (raw === 'plan' || raw === 'full' || raw === 'balanced') return raw;
  return 'balanced';
}

function createSessionRecord({ title, cwd, model, mode } = {}) {
  const now = new Date().toISOString();
  const resolvedCwd = isAllowedWorkspace(cwd) ? path.resolve(cwd) : DEFAULT_CWD;
  const session = {
    id: `sess_${crypto.randomBytes(8).toString('hex')}`,
    agyConversationId: null,
    title: (title && String(title).trim()) || '新任务会话',
    cwd: resolvedCwd,
    model: (model && String(model).trim()) || 'gemini-3.8-flash-medium',
    mode: normalizeMode(mode),
    createdAt: now,
    updatedAt: now,
    messages: [],
    lastUsage: null,
  };
  sessions.set(session.id, session);
  saveSessions();
  return session;
}

function findActiveRunForSession(sessionId) {
  for (const run of runs.values()) {
    if (run.sessionId === sessionId && run.status === 'RUNNING') {
      return run;
    }
  }
  return null;
}

function sanitizeToolParams(params) {
  if (!params || typeof params !== 'object') return '';
  const summaryParts = [];
  for (const [k, v] of Object.entries(params)) {
    const str = typeof v === 'string' ? v : JSON.stringify(v);
    summaryParts.push(`${k}: ${str.length > 120 ? `${str.slice(0, 120)}…` : str}`);
    if (summaryParts.length >= 3) break;
  }
  return summaryParts.join(' | ');
}

function buildAgyArgs({ prompt, conversationId, model, mode }) {
  const args = ['-p', prompt, '--output-format', 'stream-json'];
  if (conversationId) {
    args.push('--conversation', conversationId);
  }
  if (model) {
    args.push('--model', model);
  }
  if (mode === 'plan') {
    args.push('--mode=plan');
  } else if (mode === 'full') {
    args.push('--dangerously-skip-permissions');
  } else {
    args.push('--mode=accept-edits');
  }
  return args;
}

function killProcessTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

function pushRunEvent(run, type, payload) {
  const evt = {
    seq: ++run.seq,
    type,
    timestamp: new Date().toISOString(),
    ...payload,
  };
  run.events.push(evt);
  if (run.events.length > 500) {
    run.events = run.events.slice(-500);
  }
  for (const res of run.sseClients) {
    try {
      res.write(`id: ${evt.seq}\nevent: ${type}\ndata: ${JSON.stringify(evt)}\n\n`);
    } catch {
      // client closed
    }
  }
}

function finalizeRunIfNeeded(run, session, assistantMsg, status, errorMsg) {
  if (run.status !== 'RUNNING') return;
  const now = new Date().toISOString();
  run.status = status;
  run.finishedAt = now;
  assistantMsg.status = status;
  if (errorMsg) assistantMsg.error = errorMsg;
  if (!assistantMsg.content && status === 'CANCELED') {
    assistantMsg.content = '（任务已停止）';
  }
  assistantMsg.updatedAt = now;
  session.updatedAt = now;
  saveSessions();
  pushRunEvent(run, 'done', {
    status,
    response: assistantMsg.content,
    error: assistantMsg.error,
    durationSeconds: assistantMsg.durationSeconds,
    usage: assistantMsg.usage,
    conversationId: session.agyConversationId,
  });
}

function startAgentRun(session, { content, model, mode, cwd }) {
  if (!fs.existsSync(AGY_BIN)) {
    throw new Error(`未找到 agy 可执行文件：${AGY_BIN}`);
  }
  if (findActiveRunForSession(session.id)) {
    throw new Error('该会话当前有任务正在运行，请等待完成或先点击停止。');
  }

  const resolvedMode = normalizeMode(mode || session.mode);
  const resolvedModel = (model && String(model).trim()) || session.model || 'gemini-3.8-flash-medium';
  const resolvedCwd = isAllowedWorkspace(cwd) ? path.resolve(cwd) : session.cwd;

  session.mode = resolvedMode;
  session.model = resolvedModel;
  session.cwd = resolvedCwd;

  const now = new Date().toISOString();
  if (session.messages.length === 0 && (session.title === '新任务会话' || !session.title)) {
    session.title = content.trim().replace(/\s+/g, ' ').slice(0, 28);
  }

  const userMsg = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'user',
    content: content.trim(),
    createdAt: now,
  };

  const assistantMsg = {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'assistant',
    content: '',
    status: 'RUNNING',
    model: resolvedModel,
    mode: resolvedMode,
    tools: [],
    warnings: [],
    error: null,
    durationSeconds: null,
    usage: null,
    createdAt: now,
    updatedAt: now,
  };

  session.messages.push(userMsg, assistantMsg);
  session.updatedAt = now;
  saveSessions();

  const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
  const args = buildAgyArgs({
    prompt: content.trim(),
    conversationId: session.agyConversationId,
    model: resolvedModel,
    mode: resolvedMode,
  });

  const child = spawn(AGY_BIN, args, {
    cwd: resolvedCwd,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  const run = {
    id: runId,
    sessionId: session.id,
    assistantMessageId: assistantMsg.id,
    status: 'RUNNING',
    startedAt: now,
    finishedAt: null,
    seq: 0,
    events: [],
    sseClients: new Set(),
    child,
    textBuffer: '',
    toolsByStep: new Map(),
    stderrLines: [],
    canceledByUser: false,
  };
  runs.set(runId, run);

  pushRunEvent(run, 'started', {
    sessionId: session.id,
    messageId: assistantMsg.id,
    cwd: resolvedCwd,
    model: resolvedModel,
    mode: resolvedMode,
  });

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (obj.event === 'init') {
      if (obj.conversation_id) {
        session.agyConversationId = obj.conversation_id;
        saveSessions();
      }
      pushRunEvent(run, 'init', {
        conversationId: obj.conversation_id || session.agyConversationId,
        permissionMode: obj.init?.permission_mode || '',
        cwd: obj.init?.cwd || resolvedCwd,
        model: obj.init?.model || resolvedModel,
      });
      return;
    }

    if (obj.event === 'step_update' && obj.step_update) {
      const su = obj.step_update;
      if (su.conversation_id && !session.agyConversationId) {
        session.agyConversationId = su.conversation_id;
      }

      if (su.step_type === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta.length > 0) {
        run.textBuffer += su.text_delta;
        assistantMsg.content = run.textBuffer;
        assistantMsg.updatedAt = new Date().toISOString();
        pushRunEvent(run, 'delta', {
          stepIndex: su.step_index,
          textDelta: su.text_delta,
        });
        return;
      }

      if (su.step_type === 'tool') {
        const toolRecord = {
          stepIndex: su.step_index,
          name: su.tool_name || su.tool_info?.name || 'tool',
          state: su.state || 'ACTIVE',
          paramsSummary: sanitizeToolParams(su.tool_info?.parameters),
          outputPreview:
            typeof su.tool_info?.output === 'string'
              ? su.tool_info.output.slice(0, 260)
              : '',
          error: su.tool_info?.error?.message || null,
          durationSeconds: typeof su.duration_seconds === 'number' ? su.duration_seconds : null,
        };
        run.toolsByStep.set(su.step_index, toolRecord);
        assistantMsg.tools = Array.from(run.toolsByStep.values());
        assistantMsg.updatedAt = new Date().toISOString();
        pushRunEvent(run, 'tool', { tool: toolRecord });
        return;
      }
      return;
    }

    if (obj.event === 'result' && obj.result) {
      const res = obj.result;
      if (res.conversation_id) {
        session.agyConversationId = res.conversation_id;
      }
      if (typeof res.response === 'string' && res.response.trim().length > 0) {
        assistantMsg.content = res.response.trim();
        run.textBuffer = assistantMsg.content;
      }
      assistantMsg.status = res.status || 'SUCCESS';
      assistantMsg.error = res.error || null;
      assistantMsg.durationSeconds =
        typeof res.duration_seconds === 'number' ? Number(res.duration_seconds.toFixed(2)) : null;
      assistantMsg.usage = res.usage || null;
      assistantMsg.updatedAt = new Date().toISOString();
      session.lastUsage = res.usage || session.lastUsage;
      session.updatedAt = assistantMsg.updatedAt;
      run.status = res.status || 'SUCCESS';
      run.finishedAt = assistantMsg.updatedAt;
      saveSessions();

      pushRunEvent(run, 'done', {
        status: run.status,
        response: assistantMsg.content,
        error: assistantMsg.error,
        durationSeconds: assistantMsg.durationSeconds,
        usage: assistantMsg.usage,
        conversationId: session.agyConversationId,
      });
    }
  });

  const stderrRl = readline.createInterface({ input: child.stderr });
  stderrRl.on('line', (line) => {
    const cleaned = line.trim();
    if (!cleaned) return;
    run.stderrLines.push(cleaned);
    if (run.stderrLines.length > 40) run.stderrLines.shift();
    if (/warning:|denied|permission|error/i.test(cleaned)) {
      assistantMsg.warnings = [...(assistantMsg.warnings || []).slice(-5), cleaned];
      pushRunEvent(run, 'notice', { message: cleaned });
    }
  });

  child.on('error', (err) => {
    finalizeRunIfNeeded(run, session, assistantMsg, 'ERROR', err.message);
  });

  child.on('close', (code) => {
    if (run.status === 'RUNNING') {
      if (run.canceledByUser) {
        finalizeRunIfNeeded(run, session, assistantMsg, 'CANCELED', '已由手机端手动停止');
      } else if (code !== 0) {
        const tail = run.stderrLines.slice(-3).join('\n') || `agy 进程异常退出 (exit ${code})`;
        finalizeRunIfNeeded(run, session, assistantMsg, 'ERROR', tail);
      } else {
        finalizeRunIfNeeded(run, session, assistantMsg, 'SUCCESS', null);
      }
    }
    for (const res of run.sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    run.sseClients.clear();
  });

  return { run, userMsg, assistantMsg };
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  });
  res.end(payload);
}

function requireAuth(req, urlObj) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const queryToken = urlObj.searchParams.get('token') || '';
  return safeCompareToken(bearer) || safeCompareToken(queryToken);
}

const OTA_MIME_TYPES = {
  '.js': 'application/javascript; charset=utf-8',
  '.bundle': 'application/javascript; charset=utf-8',
  '.hbc': 'application/javascript',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.css': 'text/css; charset=utf-8',
};

function sanitizeOtaSegment(raw, fallback = '') {
  const val = String(raw || '').trim();
  if (!val || val === '.' || val === '..') return fallback;
  if (!/^[a-zA-Z0-9._-]+$/.test(val)) return fallback;
  return val;
}

function getRequestOrigin(req) {
  const fwdProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof fwdProto === 'string' && fwdProto.trim()
      ? fwdProto.split(',')[0].trim()
      : 'http';
  const fwdHost = req.headers['x-forwarded-host'];
  const host =
    typeof fwdHost === 'string' && fwdHost.trim()
      ? fwdHost.split(',')[0].trim()
      : req.headers.host || `${LAN_IP}:${PORT}`;
  return `${proto}://${host}`;
}

function readDefaultRuntimeVersion() {
  try {
    if (fs.existsSync(APP_JSON_FILE)) {
      const appCfg = JSON.parse(fs.readFileSync(APP_JSON_FILE, 'utf8'));
      const rv = appCfg?.expo?.runtimeVersion;
      if (typeof rv === 'string' && rv.trim()) return rv.trim();
    }
  } catch {
    // fallback below
  }
  return '1.0.0';
}

function readOtaTemplate(runtimeVersion, platform) {
  const tplPath = path.join(OTA_DIR, runtimeVersion, platform, 'manifest-template.json');
  if (!fs.existsSync(tplPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(tplPath, 'utf8'));
  } catch {
    return null;
  }
}

function sendMultipartPart(res, headers, partName, bodyStr) {
  const boundary = `expo-ota-${crypto.randomBytes(10).toString('hex')}`;
  const payload =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="${partName}"\r\n` +
    `Content-Type: application/json; charset=utf-8\r\n\r\n` +
    `${bodyStr}\r\n` +
    `--${boundary}--\r\n`;
  res.writeHead(200, {
    ...headers,
    'Content-Type': `multipart/mixed; boundary=${boundary}`,
  });
  res.end(payload);
}

function sendOtaNoUpdate(res, acceptHeader) {
  const baseHeaders = {
    'expo-protocol-version': '1',
    'expo-sfv-version': '0',
    'cache-control': 'private, max-age=0',
    'Access-Control-Allow-Origin': '*',
  };
  if (String(acceptHeader || '').toLowerCase().includes('multipart/')) {
    sendMultipartPart(res, baseHeaders, 'directive', JSON.stringify({ type: 'noUpdateAvailable' }));
    return;
  }
  res.writeHead(204, baseHeaders);
  res.end();
}

function serializeSessionSummary(session) {
  const activeRun = findActiveRunForSession(session.id);
  const lastMsg = session.messages[session.messages.length - 1] || null;
  return {
    id: session.id,
    agyConversationId: session.agyConversationId,
    title: session.title,
    cwd: session.cwd,
    cwdName: path.basename(session.cwd) || session.cwd,
    model: session.model,
    mode: session.mode,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    isRunning: Boolean(activeRun),
    activeRunId: activeRun ? activeRun.id : null,
    lastPreview: lastMsg ? String(lastMsg.content || '').slice(0, 90) : '',
  };
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    });
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'antigravity-bridge',
      agyVersion: cachedAgyVersion,
      lanIp: LAN_IP,
      port: PORT,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (req.method === 'GET' && pathname === '/ota/manifest') {
    if (!requireAuth(req, urlObj)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const platform = sanitizeOtaSegment(req.headers['expo-platform'] || 'ios', 'ios');
    const runtimeVersion = sanitizeOtaSegment(
      req.headers['expo-runtime-version'] || readDefaultRuntimeVersion(),
      '1.0.0'
    );
    const currentUpdateId = String(req.headers['expo-current-update-id'] || '').trim().toLowerCase();
    const acceptHeader = String(req.headers.accept || '').toLowerCase();

    const tpl = readOtaTemplate(runtimeVersion, platform);
    if (!tpl || !tpl.id || !tpl.launchAsset?.relPath) {
      sendOtaNoUpdate(res, acceptHeader);
      return;
    }

    if (currentUpdateId && currentUpdateId === String(tpl.id).toLowerCase()) {
      sendOtaNoUpdate(res, acceptHeader);
      return;
    }

    const origin = getRequestOrigin(req);
    const makeAssetUrl = (relPath) => {
      const encodedRel = String(relPath)
        .split('/')
        .filter(Boolean)
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      return `${origin}/ota/assets/${encodeURIComponent(runtimeVersion)}/${encodeURIComponent(platform)}/${encodedRel}?token=${encodeURIComponent(AUTH_TOKEN)}`;
    };

    const manifest = {
      id: tpl.id,
      createdAt: tpl.createdAt,
      runtimeVersion: tpl.runtimeVersion || runtimeVersion,
      launchAsset: {
        hash: tpl.launchAsset.hash,
        key: tpl.launchAsset.key,
        contentType: tpl.launchAsset.contentType || 'application/javascript',
        url: makeAssetUrl(tpl.launchAsset.relPath),
      },
      assets: Array.isArray(tpl.assets)
        ? tpl.assets.map((asset) => ({
            hash: asset.hash,
            key: asset.key,
            contentType: asset.contentType || 'application/octet-stream',
            fileExtension: asset.fileExtension,
            url: makeAssetUrl(asset.relPath),
          }))
        : [],
      metadata: tpl.metadata || {},
      extra: tpl.extra || {},
    };

    const baseHeaders = {
      'expo-protocol-version': '1',
      'expo-sfv-version': '0',
      'cache-control': 'private, max-age=0',
      'Access-Control-Allow-Origin': '*',
    };
    const manifestJson = JSON.stringify(manifest);

    if (acceptHeader.includes('multipart/')) {
      sendMultipartPart(res, baseHeaders, 'manifest', manifestJson);
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      'Content-Type': 'application/expo+json; charset=utf-8',
    });
    res.end(manifestJson);
    return;
  }

  const otaAssetMatch = pathname.match(/^\/ota\/assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (req.method === 'GET' && otaAssetMatch) {
    if (!requireAuth(req, urlObj)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }
    const runtimeVersion = sanitizeOtaSegment(decodeURIComponent(otaAssetMatch[1]));
    const platform = sanitizeOtaSegment(decodeURIComponent(otaAssetMatch[2]));
    if (!runtimeVersion || !platform) {
      sendJson(res, 400, { ok: false, error: 'Invalid OTA path' });
      return;
    }
    const relSegments = otaAssetMatch[3].split('/').map((s) => decodeURIComponent(s));
    if (relSegments.some((s) => !s || s === '.' || s === '..' || s.includes('\\'))) {
      sendJson(res, 400, { ok: false, error: 'Invalid OTA asset path' });
      return;
    }
    const baseDir = path.resolve(OTA_DIR, runtimeVersion, platform);
    const filePath = path.resolve(baseDir, ...relSegments);
    if (!filePath.startsWith(`${baseDir}${path.sep}`) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      sendJson(res, 404, { ok: false, error: 'OTA asset not found' });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = OTA_MIME_TYPES[ext] || 'application/octet-stream';
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Access-Control-Allow-Origin': '*',
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  if (pathname.startsWith('/api/')) {
    if (!requireAuth(req, urlObj)) {
      sendJson(res, 401, { ok: false, error: '未授权：请核对配对 Token 是否正确' });
      return;
    }
  }

  try {
    if (req.method === 'GET' && pathname === '/api/info') {
      const activeRuns = Array.from(runs.values())
        .filter((r) => r.status === 'RUNNING')
        .map((r) => ({ runId: r.id, sessionId: r.sessionId, startedAt: r.startedAt }));
      sendJson(res, 200, {
        ok: true,
        hostName: os.hostname(),
        lanIp: LAN_IP,
        port: PORT,
        agyVersion: cachedAgyVersion,
        workspaceRoot: WORKSPACE_ROOT,
        defaultCwd: DEFAULT_CWD,
        workspaces: listAvailableWorkspaces(),
        models: cachedModels,
        activeRuns,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/ota/status') {
      const runtimeVersion = readDefaultRuntimeVersion();
      const tpl = readOtaTemplate(runtimeVersion, 'ios');
      sendJson(res, 200, {
        ok: true,
        runtimeVersion,
        latest: tpl
          ? {
              id: tpl.id,
              createdAt: tpl.createdAt,
              note: tpl.metadata?.note || '',
              bundleSizeBytes: tpl.metadata?.bundleSizeBytes || 0,
              assetCount: Array.isArray(tpl.assets) ? tpl.assets.length : 0,
            }
          : null,
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sessions') {
      const list = Array.from(sessions.values())
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .map(serializeSessionSummary);
      sendJson(res, 200, { ok: true, sessions: list });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sessions') {
      const body = await readJsonBody(req);
      const session = createSessionRecord(body);
      sendJson(res, 201, { ok: true, session });
      return;
    }

    const sessionMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch) {
      const sessionId = decodeURIComponent(sessionMatch[1]);
      const session = sessions.get(sessionId);
      if (!session) {
        sendJson(res, 404, { ok: false, error: '会话不存在' });
        return;
      }

      if (req.method === 'GET') {
        const activeRun = findActiveRunForSession(sessionId);
        sendJson(res, 200, {
          ok: true,
          session,
          activeRun: activeRun
            ? {
                id: activeRun.id,
                status: activeRun.status,
                seq: activeRun.seq,
                startedAt: activeRun.startedAt,
              }
            : null,
        });
        return;
      }

      if (req.method === 'PATCH') {
        const body = await readJsonBody(req);
        if (typeof body.title === 'string' && body.title.trim()) {
          session.title = body.title.trim().slice(0, 60);
        }
        if (typeof body.model === 'string' && body.model.trim()) {
          session.model = body.model.trim();
        }
        if (typeof body.mode === 'string') {
          session.mode = normalizeMode(body.mode);
        }
        if (typeof body.cwd === 'string' && isAllowedWorkspace(body.cwd)) {
          session.cwd = path.resolve(body.cwd);
        }
        session.updatedAt = new Date().toISOString();
        saveSessions();
        sendJson(res, 200, { ok: true, session });
        return;
      }

      if (req.method === 'DELETE') {
        const activeRun = findActiveRunForSession(sessionId);
        if (activeRun) {
          activeRun.canceledByUser = true;
          killProcessTree(activeRun.child?.pid);
        }
        sessions.delete(sessionId);
        saveSessions();
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    const msgMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/message$/);
    if (msgMatch && req.method === 'POST') {
      const sessionId = decodeURIComponent(msgMatch[1]);
      let session = sessions.get(sessionId);
      const body = await readJsonBody(req);
      const content = typeof body.content === 'string' ? body.content.trim() : '';
      if (!content) {
        sendJson(res, 400, { ok: false, error: '指令内容不能为空' });
        return;
      }
      if (!session) {
        session = createSessionRecord(body);
      }

      const { run, userMsg, assistantMsg } = startAgentRun(session, {
        content,
        model: body.model,
        mode: body.mode,
        cwd: body.cwd,
      });

      sendJson(res, 202, {
        ok: true,
        runId: run.id,
        sessionId: session.id,
        userMessage: userMsg,
        assistantMessage: assistantMsg,
      });
      return;
    }

    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (runMatch && req.method === 'GET') {
      const runId = decodeURIComponent(runMatch[1]);
      const run = runs.get(runId);
      if (!run) {
        sendJson(res, 404, { ok: false, error: '运行记录不存在' });
        return;
      }
      const after = Number.parseInt(urlObj.searchParams.get('after') || '0', 10) || 0;
      const session = sessions.get(run.sessionId);
      const assistantMsg = session?.messages.find((m) => m.id === run.assistantMessageId) || null;

      sendJson(res, 200, {
        ok: true,
        run: {
          id: run.id,
          sessionId: run.sessionId,
          status: run.status,
          seq: run.seq,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          events: run.events.filter((e) => e.seq > after),
          assistantMessage: assistantMsg,
          agyConversationId: session?.agyConversationId || null,
        },
      });
      return;
    }

    const streamMatch = pathname.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (streamMatch && req.method === 'GET') {
      const runId = decodeURIComponent(streamMatch[1]);
      const run = runs.get(runId);
      if (!run) {
        sendJson(res, 404, { ok: false, error: '运行记录不存在' });
        return;
      }
      const after = Number.parseInt(urlObj.searchParams.get('after') || '0', 10) || 0;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      for (const evt of run.events) {
        if (evt.seq > after) {
          res.write(`id: ${evt.seq}\nevent: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
        }
      }
      if (run.status !== 'RUNNING') {
        res.end();
        return;
      }
      run.sseClients.add(res);
      req.on('close', () => {
        run.sseClients.delete(res);
      });
      return;
    }

    const cancelMatch = pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
    if (cancelMatch && req.method === 'POST') {
      const runId = decodeURIComponent(cancelMatch[1]);
      const run = runs.get(runId);
      if (!run) {
        sendJson(res, 404, { ok: false, error: '运行记录不存在' });
        return;
      }
      if (run.status === 'RUNNING') {
        run.canceledByUser = true;
        killProcessTree(run.child?.pid);
      }
      sendJson(res, 200, { ok: true, status: run.status });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : 'Internal server error',
    });
  }
});

server.listen(PORT, HOST, async () => {
  await refreshAgyMetadata();
  const baseUrl = `http://${LAN_IP}:${PORT}`;
  console.log('====================================================');
  console.log(' Antigravity Mobile Bridge is RUNNING');
  console.log(` LAN URL      : ${baseUrl}`);
  console.log(` Workspace    : ${WORKSPACE_ROOT}`);
  console.log(` Default CWD  : ${DEFAULT_CWD}`);
  console.log(` agy CLI      : ${AGY_BIN} (v${cachedAgyVersion})`);
  console.log(` Secret File  : ${SECRET_FILE}`);
  console.log(` Models Ready : ${cachedModels.length}`);
  console.log('====================================================');
});
