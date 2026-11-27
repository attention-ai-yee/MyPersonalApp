import * as Updates from 'expo-updates';
import { Platform } from 'react-native';

import type { BridgeConfig } from '@/db/bridge-client';

export interface OtaSnapshot {
  isEnabled: boolean;
  isEmbeddedLaunch: boolean;
  runtimeVersion: string;
  updateId: string | null;
  createdAt: string | null;
  channel: string | null;
}

export interface OtaCheckOutcome {
  status: 'updated' | 'up-to-date' | 'unavailable' | 'error';
  message: string;
}

export function getOtaSnapshot(): OtaSnapshot {
  return {
    isEnabled: Boolean(Updates.isEnabled),
    isEmbeddedLaunch: Boolean(Updates.isEmbeddedLaunch),
    runtimeVersion: Updates.runtimeVersion ?? '1.0.0',
    updateId: Updates.updateId ?? null,
    createdAt: Updates.createdAt ? Updates.createdAt.toISOString() : null,
    channel: Updates.channel ?? null,
  };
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
    Updates.setUpdateURLAndRequestHeadersOverride({
      updateUrl: manifestUrl,
      requestHeaders: {
        Authorization: `Bearer ${token}`,
        'ngrok-skip-browser-warning': 'true',
        'expo-channel-name': 'production',
      },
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
    onProgress?.('正在向 Bridge 检查热更新…');
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) {
      return { status: 'up-to-date', message: '当前已是最新热更新版本。' };
    }

    onProgress?.('发现新版本，正在下载 JS 包…');
    const fetched = await Updates.fetchUpdateAsync();
    if (!fetched.isNew) {
      return { status: 'up-to-date', message: '当前已是最新热更新版本。' };
    }

    onProgress?.('下载完成，正在热重启生效…');
    await Updates.reloadAsync();
    return { status: 'updated', message: '热更新已应用。' };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : '检查或下载热更新失败',
    };
  }
}
