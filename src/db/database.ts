import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

export const DATABASE_NAME = 'mypersonalapp.db';
export const CURRENT_SCHEMA_VERSION = 3;

export type NoteTag = '备忘' | '待办' | '想法' | '验证';

export const NOTE_TAGS: readonly NoteTag[] = ['备忘', '待办', '想法', '验证'] as const;

export interface NoteItem {
  id: number;
  title: string;
  content: string;
  tag: NoteTag;
  pinned: boolean;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AcceptanceCheckItem {
  id: string;
  label: string;
  checked: boolean;
  updatedAt: string;
}

export interface DatabaseStats {
  schemaVersion: number;
  launchCount: number;
  firstLaunchAt: string;
  lastLaunchAt: string;
  noteCount: number;
  checkedCount: number;
  totalChecks: number;
  storageEngine: 'expo-sqlite' | 'web-memory';
}

export interface BackupPayload {
  format: 'mypersonalapp-backup';
  formatVersion: 1;
  schemaVersion: number;
  appVersion: string;
  exportedAt: string;
  notes: Array<{
    title: string;
    content: string;
    tag: NoteTag;
    pinned: boolean;
    completedAt?: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  acceptanceChecks: Array<{
    id: string;
    checked: boolean;
    updatedAt: string;
  }>;
}

interface NoteRow {
  id: number;
  title: string;
  content: string;
  tag: string;
  pinned: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CheckRow {
  id: string;
  label: string;
  checked: number;
  updated_at: string;
}

const DEFAULT_ACCEPTANCE_CHECKS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'home_icon', label: '主屏幕独立图标' },
  { id: 'no_expo_go', label: '无需 Expo Go 独立运行' },
  { id: 'pc_off', label: '关闭开发电脑后可正常打开' },
  { id: 'offline_core', label: '核心离线功能正常（重启后 SQLite 数据仍在）' },
  { id: 'upgrade_keep_data', label: '覆盖升级后沙盒数据完整' },
  { id: 'backup_and_renew', label: '已验证 JSON 备份恢复与 7 天续签流程' },
];

function normalizeTag(raw: string): NoteTag {
  if ((NOTE_TAGS as readonly string[]).includes(raw)) {
    return raw as NoteTag;
  }
  return '备忘';
}

// Lightweight web-only in-memory store so `npm run web` previews cleanly without COOP/COEP headers.
interface WebStore {
  initialized: boolean;
  nextId: number;
  launchCount: number;
  firstLaunchAt: string;
  lastLaunchAt: string;
  notes: NoteItem[];
  checks: AcceptanceCheckItem[];
}

const webStore: WebStore = {
  initialized: false,
  nextId: 1,
  launchCount: 0,
  firstLaunchAt: '',
  lastLaunchAt: '',
  notes: [],
  checks: [],
};

const webMetaStore = new Map<string, string>();

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
let initializedPromise: Promise<void> | null = null;

async function getNativeDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = SQLite.openDatabaseAsync(DATABASE_NAME);
  }
  return dbPromise;
}

async function runMigrations(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

  const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  let version = versionRow?.user_version ?? 0;

  if (version < 1) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE TABLE IF NOT EXISTS notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          tag TEXT NOT NULL DEFAULT '备忘',
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS acceptance_checks (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          checked INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
      `);

      const now = new Date().toISOString();
      for (const item of DEFAULT_ACCEPTANCE_CHECKS) {
        await db.runAsync(
          'INSERT OR IGNORE INTO acceptance_checks (id, label, checked, updated_at) VALUES (?, ?, 0, ?)',
          [item.id, item.label, now]
        );
      }

      await db.execAsync('PRAGMA user_version = 1;');
    });
    version = 1;
  }

  if (version < 2) {
    await db.withTransactionAsync(async () => {
      await db.execAsync(`
        CREATE INDEX IF NOT EXISTS idx_notes_pinned_updated
        ON notes (pinned DESC, updated_at DESC);
      `);

      const seeded = await db.getFirstAsync<{ value: string }>(
        'SELECT value FROM app_meta WHERE key = ?',
        ['seeded_welcome']
      );
      const countRow = await db.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) AS count FROM notes'
      );

      if (!seeded && (countRow?.count ?? 0) === 0) {
        const now = new Date().toISOString();
        await db.runAsync(
          'INSERT INTO notes (title, content, tag, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          [
            '欢迎使用 MyPersonalApp',
            '这条记录保存在本机 SQLite 数据库中。尝试新增一条笔记，完全杀掉 App 并关闭电脑后再打开，验证离线持久化。',
            '验证',
            1,
            now,
            now,
          ]
        );
        await db.runAsync(
          'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
          ['seeded_welcome', '1']
        );
      }

      await db.execAsync('PRAGMA user_version = 2;');
    });
  }

  if (version < 3) {
    await db.withTransactionAsync(async () => {
      await db.execAsync('ALTER TABLE notes ADD COLUMN completed_at TEXT; PRAGMA user_version = 3;');
    });
  }
}

async function recordLaunchNative(db: SQLite.SQLiteDatabase): Promise<void> {
  const now = new Date().toISOString();
  const existingCount = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM app_meta WHERE key = ?',
    ['launch_count']
  );
  const nextCount = (Number.parseInt(existingCount?.value ?? '0', 10) || 0) + 1;

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'INSERT OR IGNORE INTO app_meta (key, value) VALUES (?, ?)',
      ['first_launch_at', now]
    );
    await db.runAsync(
      'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
      ['last_launch_at', now]
    );
    await db.runAsync(
      'INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)',
      ['launch_count', String(nextCount)]
    );
  });
}

export async function initDatabase(): Promise<void> {
  if (!initializedPromise) {
    initializedPromise = (async () => {
      if (Platform.OS === 'web') {
        if (!webStore.initialized) {
          const now = new Date().toISOString();
          webStore.initialized = true;
          webStore.launchCount = 1;
          webStore.firstLaunchAt = now;
          webStore.lastLaunchAt = now;
          webStore.checks = DEFAULT_ACCEPTANCE_CHECKS.map((item) => ({
            id: item.id,
            label: item.label,
            checked: false,
            updatedAt: now,
          }));
          webStore.notes = [
            {
              id: webStore.nextId++,
              title: 'Web 预览模式说明',
              content:
                '当前为浏览器内存预览；打包为 iOS IPA 并安装到 iPhone 后将自动使用原生 expo-sqlite 持久存储。',
              tag: '验证',
              pinned: true,
              completedAt: null,
              createdAt: now,
              updatedAt: now,
            },
          ];
        }
        return;
      }

      const db = await getNativeDb();
      await runMigrations(db);
      await recordLaunchNative(db);
    })();
  }
  return initializedPromise;
}

export async function getDatabaseStats(): Promise<DatabaseStats> {
  await initDatabase();

  if (Platform.OS === 'web') {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      launchCount: webStore.launchCount,
      firstLaunchAt: webStore.firstLaunchAt,
      lastLaunchAt: webStore.lastLaunchAt,
      noteCount: webStore.notes.length,
      checkedCount: webStore.checks.filter((c) => c.checked).length,
      totalChecks: webStore.checks.length,
      storageEngine: 'web-memory',
    };
  }

  const db = await getNativeDb();
  const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
  const metaRows = await db.getAllAsync<{ key: string; value: string }>(
    'SELECT key, value FROM app_meta WHERE key IN (?, ?, ?)',
    ['launch_count', 'first_launch_at', 'last_launch_at']
  );
  const noteCountRow = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM notes'
  );
  const checkStatsRow = await db.getFirstAsync<{ total: number; checked: number }>(
    'SELECT COUNT(*) AS total, COALESCE(SUM(checked), 0) AS checked FROM acceptance_checks'
  );

  const metaMap = new Map(metaRows.map((row) => [row.key, row.value]));

  return {
    schemaVersion: versionRow?.user_version ?? CURRENT_SCHEMA_VERSION,
    launchCount: Number.parseInt(metaMap.get('launch_count') ?? '1', 10) || 1,
    firstLaunchAt: metaMap.get('first_launch_at') ?? '',
    lastLaunchAt: metaMap.get('last_launch_at') ?? '',
    noteCount: noteCountRow?.count ?? 0,
    checkedCount: checkStatsRow?.checked ?? 0,
    totalChecks: checkStatsRow?.total ?? DEFAULT_ACCEPTANCE_CHECKS.length,
    storageEngine: 'expo-sqlite',
  };
}

export async function listNotes(): Promise<NoteItem[]> {
  await initDatabase();

  if (Platform.OS === 'web') {
    return [...webStore.notes].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  const db = await getNativeDb();
  const rows = await db.getAllAsync<NoteRow>(
    'SELECT id, title, content, tag, pinned, completed_at, created_at, updated_at FROM notes ORDER BY pinned DESC, updated_at DESC, id DESC'
  );

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    tag: normalizeTag(row.tag),
    pinned: row.pinned === 1,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export async function createNote(input: {
  title: string;
  content: string;
  tag: NoteTag;
}): Promise<NoteItem> {
  await initDatabase();

  const title = input.title.trim();
  const content = input.content.trim();
  const tag = normalizeTag(input.tag);
  const now = new Date().toISOString();

  if (!title && !content) {
    throw new Error('标题和内容不能同时为空');
  }

  const resolvedTitle = title || content.slice(0, 24);

  if (Platform.OS === 'web') {
    const item: NoteItem = {
      id: webStore.nextId++,
      title: resolvedTitle,
      content,
      tag,
      pinned: false,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    webStore.notes.unshift(item);
    return item;
  }

  const db = await getNativeDb();
  const result = await db.runAsync(
    'INSERT INTO notes (title, content, tag, pinned, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
    [resolvedTitle, content, tag, now, now]
  );

  return {
    id: result.lastInsertRowId,
    title: resolvedTitle,
    content,
    tag,
    pinned: false,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateNote(input: {
  id: number;
  title: string;
  content: string;
  tag: NoteTag;
}): Promise<void> {
  await initDatabase();
  const title = input.title.trim();
  const content = input.content.trim();
  const tag = normalizeTag(input.tag);
  const now = new Date().toISOString();
  if (!title && !content) {
    throw new Error('标题和内容不能同时为空');
  }
  const resolvedTitle = title || content.slice(0, 24);

  if (Platform.OS === 'web') {
    webStore.notes = webStore.notes.map((item) =>
      item.id === input.id
        ? { ...item, title: resolvedTitle, content, tag, completedAt: tag === '待办' ? item.completedAt : null, updatedAt: now }
        : item
    );
    return;
  }

  const db = await getNativeDb();
  await db.runAsync(
    "UPDATE notes SET title = ?, content = ?, tag = ?, completed_at = CASE WHEN ? = '待办' THEN completed_at END, updated_at = ? WHERE id = ?",
    [resolvedTitle, content, tag, tag, now, input.id]
  );
}

export async function setTodoCompleted(id: number, completed: boolean): Promise<void> {
  await initDatabase();
  const now = new Date().toISOString();
  const completedAt = completed ? now : null;
  if (Platform.OS === 'web') {
    webStore.notes = webStore.notes.map(note =>
      note.id === id && note.tag === '待办' ? { ...note, completedAt, updatedAt: now } : note
    );
    return;
  }
  const db = await getNativeDb();
  await db.runAsync("UPDATE notes SET completed_at = ?, updated_at = ? WHERE id = ? AND tag = '待办'", [completedAt, now, id]);
}

export async function togglePinNote(id: number): Promise<void> {
  await initDatabase();
  const now = new Date().toISOString();

  if (Platform.OS === 'web') {
    webStore.notes = webStore.notes.map((item) =>
      item.id === id ? { ...item, pinned: !item.pinned, updatedAt: now } : item
    );
    return;
  }

  const db = await getNativeDb();
  await db.runAsync(
    'UPDATE notes SET pinned = CASE WHEN pinned = 1 THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?',
    [now, id]
  );
}

export async function deleteNote(id: number): Promise<void> {
  await initDatabase();

  if (Platform.OS === 'web') {
    webStore.notes = webStore.notes.filter((item) => item.id !== id);
    return;
  }

  const db = await getNativeDb();
  await db.runAsync('DELETE FROM notes WHERE id = ?', [id]);
}

export async function listAcceptanceChecks(): Promise<AcceptanceCheckItem[]> {
  await initDatabase();

  if (Platform.OS === 'web') {
    return [...webStore.checks];
  }

  const db = await getNativeDb();
  const rows = await db.getAllAsync<CheckRow>(
    'SELECT id, label, checked, updated_at FROM acceptance_checks'
  );
  const byId = new Map(rows.map((row) => [row.id, row]));

  return DEFAULT_ACCEPTANCE_CHECKS.map((def) => {
    const row = byId.get(def.id);
    return {
      id: def.id,
      label: row?.label ?? def.label,
      checked: row?.checked === 1,
      updatedAt: row?.updated_at ?? '',
    };
  });
}

export async function toggleAcceptanceCheck(id: string): Promise<void> {
  await initDatabase();
  const now = new Date().toISOString();

  if (Platform.OS === 'web') {
    webStore.checks = webStore.checks.map((item) =>
      item.id === id ? { ...item, checked: !item.checked, updatedAt: now } : item
    );
    return;
  }

  const db = await getNativeDb();
  await db.runAsync(
    'UPDATE acceptance_checks SET checked = CASE WHEN checked = 1 THEN 0 ELSE 1 END, updated_at = ? WHERE id = ?',
    [now, id]
  );
}

export async function exportBackupPayload(appVersion: string): Promise<BackupPayload> {
  const [notes, checks, stats] = await Promise.all([
    listNotes(),
    listAcceptanceChecks(),
    getDatabaseStats(),
  ]);

  return {
    format: 'mypersonalapp-backup',
    formatVersion: 1,
    schemaVersion: stats.schemaVersion,
    appVersion,
    exportedAt: new Date().toISOString(),
    notes: await Promise.all(notes.map(async (n) => ({
      title: n.title,
      content: Platform.OS === 'web' ? n.content : await (await import('./note-files')).exportNoteFiles(n.content),
      tag: n.tag,
      pinned: n.pinned,
      completedAt: n.completedAt,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    }))),
    acceptanceChecks: checks.map((c) => ({
      id: c.id,
      checked: c.checked,
      updatedAt: c.updatedAt,
    })),
  };
}

export async function importBackupPayload(
  rawJson: string,
  mode: 'merge' | 'replace'
): Promise<{ importedNotes: number; importedChecks: number }> {
  await initDatabase();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson.trim());
  } catch {
    throw new Error('JSON 格式无效，请检查备份内容是否完整');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as Partial<BackupPayload>).format !== 'mypersonalapp-backup' ||
    !Array.isArray((parsed as Partial<BackupPayload>).notes)
  ) {
    throw new Error('不是有效的 MyPersonalApp 备份数据');
  }

  const payload = parsed as BackupPayload;
  const now = new Date().toISOString();
  const validNotes = payload.notes
    .filter((item) => item && typeof item.title === 'string')
    .map((item) => ({
      title: item.title.trim() || '未命名笔记',
      content: typeof item.content === 'string' ? item.content : '',
      tag: normalizeTag(typeof item.tag === 'string' ? item.tag : '备忘'),
      pinned: Boolean(item.pinned),
      completedAt: item.tag === '待办' && typeof item.completedAt === 'string' && Number.isFinite(Date.parse(item.completedAt)) ? item.completedAt : null,
      createdAt: typeof item.createdAt === 'string' && item.createdAt ? item.createdAt : now,
      updatedAt: typeof item.updatedAt === 'string' && item.updatedAt ? item.updatedAt : now,
    }));

  const validChecks = Array.isArray(payload.acceptanceChecks)
    ? payload.acceptanceChecks.filter(
        (c) =>
          c &&
          typeof c.id === 'string' &&
          DEFAULT_ACCEPTANCE_CHECKS.some((def) => def.id === c.id)
      )
    : [];

  if (Platform.OS === 'web') {
    if (mode === 'replace') {
      webStore.notes = [];
    }
    for (const note of validNotes) {
      webStore.notes.push({
        id: webStore.nextId++,
        ...note,
      });
    }
    for (const check of validChecks) {
      webStore.checks = webStore.checks.map((item) =>
        item.id === check.id
          ? { ...item, checked: Boolean(check.checked), updatedAt: check.updatedAt || now }
          : item
      );
    }
    return { importedNotes: validNotes.length, importedChecks: validChecks.length };
  }

  const db = await getNativeDb();
  const createdFiles: import('expo-file-system').File[] = [];
  const { importNoteFiles } = await import('./note-files');
  await db.withTransactionAsync(async () => {
    if (mode === 'replace') {
      await db.runAsync('DELETE FROM notes');
    }

    for (const note of validNotes) {
      await db.runAsync(
        'INSERT INTO notes (title, content, tag, pinned, completed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          note.title,
          await importNoteFiles(note.content, createdFiles),
          note.tag,
          note.pinned ? 1 : 0,
          note.completedAt,
          note.createdAt,
          note.updatedAt,
        ]
      );
    }

    for (const check of validChecks) {
      await db.runAsync(
        'UPDATE acceptance_checks SET checked = ?, updated_at = ? WHERE id = ?',
        [check.checked ? 1 : 0, check.updatedAt || now, check.id]
      );
    }
  }).catch((err: unknown) => {
    for (const file of createdFiles) if (file.exists) file.delete();
    throw err;
  });

  return { importedNotes: validNotes.length, importedChecks: validChecks.length };
}

export async function getAppMetaValue(key: string): Promise<string | null> {
  await initDatabase();
  if (Platform.OS === 'web') {
    return webMetaStore.get(key) ?? null;
  }
  const db = await getNativeDb();
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM app_meta WHERE key = ?',
    [key]
  );
  return row?.value ?? null;
}

export async function setAppMetaValue(key: string, value: string): Promise<void> {
  await initDatabase();
  if (Platform.OS === 'web') {
    webMetaStore.set(key, value);
    return;
  }
  const db = await getNativeDb();
  await db.runAsync('INSERT OR REPLACE INTO app_meta (key, value) VALUES (?, ?)', [key, value]);
}

export async function deleteAppMetaValue(key: string): Promise<void> {
  await initDatabase();
  if (Platform.OS === 'web') {
    webMetaStore.delete(key);
    return;
  }
  const db = await getNativeDb();
  await db.runAsync('DELETE FROM app_meta WHERE key = ?', [key]);
}
