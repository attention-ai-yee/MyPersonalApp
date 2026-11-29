import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { Platform } from 'react-native';

import type { BridgeConfig } from '@/db/bridge-client';

export interface OtaSnapshot {
  isEnabled: boolean;
  isEmbeddedLaunch: boolean;
  appVersion: string;
  buildNumber: string;
  runtimeVersion: string;
  updateId: string | null;
  createdAt: string | null;
  channel: string | null;
  note: string | null;
}

export interface OtaCheckOutcome {
  status: 'updated' | 'restart-required' | 'up-to-date' | 'unavailable' | 'error';
  message: string;
}

// A cold launch starts a new JS process and reads the actual running update from Expo.
let pendingRestart: { url: string; token: string; outcome: OtaCheckOutcome } | null = null;

export function getOtaSnapshot(): OtaSnapshot {
  const manifest = Updates.manifest as { metadata?: { note?: unknown } } | null | undefined;
  const rawNote = manifest?.metadata?.note;
  return {
    isEnabled: Boolean(Updates.isEnabled),
    isEmbeddedLaunch: Boolean(Updates.isEmbeddedLaunch),
    appVersion: Constants.expoConfig?.version ?? '1.0.0',
    buildNumber: String(
      Constants.nativeBuildVersion ?? Constants.expoConfig?.ios?.buildNumber ?? '1'
    ),
    runtimeVersion: Updates.runtimeVersion ?? '1.0.0',
    updateId: Updates.updateId ?? null,
    createdAt: Updates.createdAt ? Updates.createdAt.toISOString() : null,
    channel: Updates.channel ?? null,
    note: typeof rawNote === 'string' && rawNote.trim() ? rawNote.trim() : null,
  };
}

export function formatOtaVersionLabel(snap: OtaSnapshot = getOtaSnapshot()): string {
  const base = `v${snap.appVersion} (Build ${snap.buildNumber})`;
  if (snap.isEmbeddedLaunch) {
    return `${base} · 内置包`;
  }
  const shortId = snap.updateId ? ` (${snap.updateId.slice(0, 6)})` : '';
  if (snap.createdAt) {
    const d = new Date(snap.createdAt);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${base} · OTA ${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}${shortId}`;
    }
  }
  return snap.updateId ? `${base} · OTA ${snap.updateId.slice(0, 8)}` : `${base} · 更新标识未知`;
}

export function buildOtaManifestUrl(bridgeUrl: string): string {
  const clean = bridgeUrl.trim().replace(/\/+$/, '');
  return clean ? `${clean}/ota/manifest` : '';
}

export function syncOtaEndpointFromBridge(cfg: Pick<BridgeConfig, 'url' | 'token'>): void {
  if (Platform.OS === 'web' || __DEV__ || !Updates.isEnabled) return;
  const manifestUrl = buildOtaManifestUrl(cfg.url);
  const token = cfg.token.trim();
  if (!manifestUrl || !token) return;

  try {
    const buildNumber = String(
      Constants.nativeBuildVersion ?? Constants.expoConfig?.ios?.buildNumber ?? '1'
    );
    const requestHeaders: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      'ngrok-skip-browser-warning': 'true',
      'expo-channel-name': 'production',
      'x-app-build-number': buildNumber,
    };
    // iOS uses these headers to select cached updates. Compare dates below without
    // changing the identity of the update source on every successful launch.
    Updates.setUpdateURLAndRequestHeadersOverride({
      updateUrl: manifestUrl,
      requestHeaders,
    });
  } catch {
    // Ignore override errors if native configuration disallows it
  }
}

export async function checkAndApplyOtaUpdate(
  cfg: Pick<BridgeConfig, 'url' | 'token'>,
  onProgress?: (msg: string) => void
): Promise<OtaCheckOutcome> {
  if (Platform.OS === 'web') {
    return { status: 'unavailable', message: 'Web 预览环境不支持原生 OTA 热更新。' };
  }
  if (__DEV__) {
    return { status: 'unavailable', message: '开发调试模式（Expo Go / Metro）无需 OTA，仅独立 Release 包支持热更新。' };
  }
  if (!Updates.isEnabled) {
    return { status: 'unavailable', message: '当前原生包尚未启用 expo-updates（请先安装含 OTA 能力的新版 IPA）。' };
  }
  if (!cfg.url.trim() || !cfg.token.trim()) {
    return { status: 'unavailable', message: '请先在「遥控助手」配对电脑 Bridge 地址与 Token。' };
  }

  try {
    syncOtaEndpointFromBridge(cfg);
    const pending = pendingRestart?.url === cfg.url && pendingRestart.token === cfg.token
      ? pendingRestart.outcome : null;
    onProgress?.('正在向 Bridge 检查热更新…');
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) {
      return pending ?? { status: 'up-to-date', message: '当前已是最新热更新版本。' };
    }
    if (
      Updates.createdAt &&
      check.manifest &&
      'createdAt' in check.manifest &&
      check.manifest.createdAt
    ) {
      const remoteMs = new Date(String(check.manifest.createdAt)).getTime();
      if (!Number.isNaN(remoteMs) && remoteMs <= Updates.createdAt.getTime()) {
        return pending ?? {
          status: 'up-to-date',
          message: '服务端热更新包不新于当前版本，已阻止降级。',
        };
      }
    }

    onProgress?.('发现新版本，正在下载 JS 包…');
    const fetched = await Updates.fetchUpdateAsync();
    if (!fetched.isNew) {
      return pending ?? { status: 'up-to-date', message: '当前已是最新热更新版本。' };
    }

    onProgress?.('下载完成，正在热重启生效…');
    try {
      await Updates.reloadAsync();
    } catch {
      const id = fetched.manifest.id?.slice(0, 8);
      const outcome: OtaCheckOutcome = {
        status: 'restart-required',
        message: `更新${id ? `（${id}）` : ''}已下载，自动重启失败。请在多任务界面上划关闭 App，再从桌面打开。`,
      };
      pendingRestart = { url: cfg.url, token: cfg.token, outcome };
      return outcome;
    }
    pendingRestart = null;
    return { status: 'updated', message: '热更新已应用。' };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : '检查或下载热更新失败',
    };
  }
}
