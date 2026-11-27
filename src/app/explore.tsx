import * as Clipboard from 'expo-clipboard';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Device from 'expo-device';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BottomTabInset, Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { loadBridgeConfig } from '@/db/bridge-client';
import {
  exportBackupPayload,
  getDatabaseStats,
  importBackupPayload,
  listAcceptanceChecks,
  toggleAcceptanceCheck,
  type AcceptanceCheckItem,
  type DatabaseStats,
} from '@/db/database';
import {
  buildOtaManifestUrl,
  checkAndApplyOtaUpdate,
  getOtaSnapshot,
  syncOtaEndpointFromBridge,
  type OtaSnapshot,
} from '@/db/ota-client';
import {
  clearSecretMemo,
  readSecretMemo,
  writeSecretMemo,
  type SecureVaultState,
} from '@/db/secure-vault';
import { useTheme } from '@/hooks/use-theme';

function formatTimestamp(iso: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export default function BackupAndVerifyScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const appName = Constants.expoConfig?.name ?? 'MyPersonalApp';
  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const iosBuildNumber = Constants.expoConfig?.ios?.buildNumber ?? '1';
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier ?? 'com.attentionaiyee.mypersonalapp';

  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [checks, setChecks] = useState<AcceptanceCheckItem[]>([]);
  const [vault, setVault] = useState<SecureVaultState>({ available: false, value: null });
  const [otaSnapshot, setOtaSnapshot] = useState<OtaSnapshot>(() => getOtaSnapshot());
  const [otaBridgeUrl, setOtaBridgeUrl] = useState('');
  const [otaBusy, setOtaBusy] = useState(false);

  const [secretInput, setSecretInput] = useState('');
  const [backupJsonInput, setBackupJsonInput] = useState('');
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const loadAll = useCallback(async () => {
    const [nextStats, nextChecks, nextVault, bridgeCfg] = await Promise.all([
      getDatabaseStats(),
      listAcceptanceChecks(),
      readSecretMemo(),
      loadBridgeConfig(),
    ]);
    syncOtaEndpointFromBridge(bridgeCfg);
    setStats(nextStats);
    setChecks(nextChecks);
    setVault(nextVault);
    setOtaSnapshot(getOtaSnapshot());
    setOtaBridgeUrl(buildOtaManifestUrl(bridgeCfg.url));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadAll();
    }, [loadAll])
  );

  const handleToggleCheck = async (id: string) => {
    await toggleAcceptanceCheck(id);
    await loadAll();
  };

  const handleCopyBackup = async () => {
    try {
      const payload = await exportBackupPayload(appVersion);
      const serialized = JSON.stringify(payload, null, 2);
      await Clipboard.setStringAsync(serialized);
      setBackupJsonInput(serialized);
      setStatusMessage({
        kind: 'success',
        text: `已导出并复制备份 JSON（共 ${payload.notes.length} 条笔记），可粘贴到备忘录或文件保存。`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '导出备份失败',
      });
    }
  };

  const handleShareBackup = async () => {
    try {
      const payload = await exportBackupPayload(appVersion);
      const serialized = JSON.stringify(payload, null, 2);
      setBackupJsonInput(serialized);
      await Share.share({
        title: `MyPersonalApp-Backup-${new Date().toISOString().slice(0, 10)}.json`,
        message: serialized,
      });
      setStatusMessage({
        kind: 'success',
        text: `已调起系统分享（共 ${payload.notes.length} 条笔记）。`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '分享备份失败',
      });
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const clip = await Clipboard.getStringAsync();
      if (!clip.trim()) {
        setStatusMessage({
          kind: 'error',
          text: '剪贴板为空，或系统未授予粘贴权限。',
        });
        return;
      }
      setBackupJsonInput(clip);
      setStatusMessage({ kind: 'success', text: '已从剪贴板填入备份文本，可点击下方按钮恢复。' });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '读取剪贴板失败',
      });
    }
  };

  const executeRestore = async (mode: 'merge' | 'replace') => {
    if (!backupJsonInput.trim()) {
      setStatusMessage({ kind: 'error', text: '请先粘贴备份 JSON 再执行恢复。' });
      return;
    }
    try {
      const result = await importBackupPayload(backupJsonInput, mode);
      await loadAll();
      setStatusMessage({
        kind: 'success',
        text:
          mode === 'replace'
            ? `已覆盖恢复 ${result.importedNotes} 条笔记、${result.importedChecks} 项验收状态。`
            : `已合并导入 ${result.importedNotes} 条笔记、${result.importedChecks} 项验收状态。`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '恢复备份失败',
      });
    }
  };

  const handleRestore = (mode: 'merge' | 'replace') => {
    if (mode === 'replace' && Platform.OS !== 'web') {
      Alert.alert(
        '覆盖恢复确认',
        '覆盖恢复会先清空当前 SQLite 中的全部笔记，再写入备份中的记录。是否继续？',
        [
          { text: '取消', style: 'cancel' },
          { text: '确认覆盖', style: 'destructive', onPress: () => void executeRestore('replace') },
        ]
      );
      return;
    }
    void executeRestore(mode);
  };

  const handleSaveSecret = async () => {
    try {
      await writeSecretMemo(secretInput);
      setSecretInput('');
      await loadAll();
      setStatusMessage({
        kind: 'success',
        text: '已写入 iOS Keychain（expo-secure-store），重启 App 后仍可读取。',
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '写入 Keychain 失败',
      });
    }
  };

  const handleClearSecret = async () => {
    try {
      await clearSecretMemo();
      await loadAll();
      setStatusMessage({ kind: 'success', text: '已清除测试凭据。' });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : '清除 Keychain 失败',
      });
    }
  };

  const handleCheckOtaUpdate = async () => {
    if (otaBusy) return;
    setOtaBusy(true);
    try {
      const bridgeCfg = await loadBridgeConfig();
      const outcome = await checkAndApplyOtaUpdate(bridgeCfg, (msg) => {
        setStatusMessage({ kind: 'success', text: msg });
      });
      setStatusMessage({
        kind: outcome.status === 'error' || outcome.status === 'unavailable' ? 'error' : 'success',
        text: outcome.message,
      });
      setOtaSnapshot(getOtaSnapshot());
    } finally {
      setOtaBusy(false);
    }
  };

  const runtimeMode =
    Platform.OS === 'web'
      ? 'Web 预览'
      : Constants.executionEnvironment === ExecutionEnvironment.StoreClient
        ? 'Expo Go'
        : __DEV__
          ? '原生 Debug'
          : '独立 Release（离线可运行）';

  const checkedCount = checks.filter((c) => c.checked).length;
  const contentPaddingTop = Platform.OS === 'web' ? Spacing.six + Spacing.three : insets.top + Spacing.three;
  const contentPaddingBottom =
    Platform.OS === 'ios' && insets.bottom >= 60
      ? insets.bottom + Spacing.three
      : insets.bottom + BottomTabInset + Spacing.four;

  return (
    <ScrollView
      style={[styles.flex, { backgroundColor: theme.background }]}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        styles.scrollContent,
        { paddingTop: contentPaddingTop, paddingBottom: contentPaddingBottom },
      ]}>
      <View style={styles.innerColumn}>
        <View style={styles.headerBlock}>
          <Text style={[styles.pageTitle, { color: theme.text }]}>备份与验收</Text>
          <Text style={[styles.pageSubtitle, { color: theme.textSecondary }]}>
            用于验证个人 iOS 自签真机安装的持久性、数据备份恢复与覆盖升级
          </Text>
        </View>

        {statusMessage ? (
          <View
            style={[
              styles.banner,
              {
                backgroundColor:
                  statusMessage.kind === 'success' ? theme.successSoft : theme.dangerSoft,
              },
            ]}>
            <Text
              style={[
                styles.bannerText,
                { color: statusMessage.kind === 'success' ? theme.success : theme.danger },
              ]}>
              {statusMessage.text}
            </Text>
          </View>
        ) : null}

        {/* OTA Hot Update Card */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>OTA 热更新（自托管 Bridge）</Text>
            <Text
              style={[
                styles.progressBadge,
                { color: otaSnapshot.isEnabled ? theme.success : theme.textSecondary },
              ]}>
              {otaSnapshot.isEnabled ? '已启用' : '未启用'}
            </Text>
          </View>
          <Text style={[styles.helperText, { color: theme.textSecondary }]}>
            装好含 OTA 的原生壳后，以后界面与 JS 功能改动无需重新打 IPA，电脑发布后点一下即可 3 秒热更新。
          </Text>
          <InfoRow label="Runtime 版本" value={otaSnapshot.runtimeVersion} mono />
          <InfoRow
            label="当前运行包"
            value={
              otaSnapshot.isEmbeddedLaunch
                ? '内置原生包'
                : otaSnapshot.updateId
                  ? otaSnapshot.updateId.slice(0, 18)
                  : '-'
            }
            mono
          />
          <InfoRow label="更新通道" value={otaBridgeUrl || '未配对 Bridge'} mono />
          <Pressable
            onPress={() => void handleCheckOtaUpdate()}
            disabled={otaBusy}
            style={({ pressed }) => [
              styles.flexButton,
              { backgroundColor: theme.accent, opacity: pressed || otaBusy ? 0.7 : 1 },
            ]}>
            <Text style={styles.buttonLightText}>
              {otaBusy ? '正在检查热更新...' : '检查并应用热更新'}
            </Text>
          </Pressable>
        </View>

        {/* Acceptance Checklist */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>真机验收清单</Text>
            <Text style={[styles.progressBadge, { color: theme.accent }]}>
              {checkedCount} / {checks.length}
            </Text>
          </View>
          <Text style={[styles.helperText, { color: theme.textSecondary }]}>
            勾选状态直接写入本机 SQLite，重启或覆盖升级后保持不变。
          </Text>

          <View style={styles.checkList}>
            {checks.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => void handleToggleCheck(item.id)}
                style={({ pressed }) => [
                  styles.checkRow,
                  {
                    backgroundColor: theme.background,
                    borderColor: item.checked ? theme.success : theme.border,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}>
                <View
                  style={[
                    styles.checkbox,
                    {
                      backgroundColor: item.checked ? theme.success : 'transparent',
                      borderColor: item.checked ? theme.success : theme.textSecondary,
                    },
                  ]}>
                  <Text style={styles.checkboxMark}>{item.checked ? '✓' : ''}</Text>
                </View>
                <Text
                  style={[
                    styles.checkLabel,
                    {
                      color: item.checked ? theme.textSecondary : theme.text,
                      textDecorationLine: item.checked ? 'line-through' : 'none',
                    },
                  ]}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* Backup & Restore */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>SQLite 备份与恢复</Text>
          <Text style={[styles.helperText, { color: theme.textSecondary }]}>
            升级或重签前建议先导出 JSON 留档；覆盖安装通常保留沙盒数据，但有备份更稳妥。
          </Text>

          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => void handleCopyBackup()}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.accent, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={styles.buttonLightText}>复制备份 JSON</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleShareBackup()}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.accentSoft, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={[styles.buttonAccentText, { color: theme.accent }]}>
                分享 / 存到文件
              </Text>
            </Pressable>
          </View>

          <View style={styles.rowBetween}>
            <Text style={[styles.subLabel, { color: theme.text }]}>恢复备份内容（JSON）</Text>
            <Pressable onPress={() => void handlePasteClipboard()}>
              <Text style={[styles.linkText, { color: theme.accent }]}>从剪贴板粘贴</Text>
            </Pressable>
          </View>

          <TextInput
            value={backupJsonInput}
            onChangeText={setBackupJsonInput}
            placeholder='{"format": "mypersonalapp-backup", ...}'
            placeholderTextColor={theme.textSecondary}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            textAlignVertical="top"
            style={[
              styles.codeInput,
              {
                color: theme.text,
                backgroundColor: theme.background,
                borderColor: theme.border,
              },
            ]}
          />

          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => handleRestore('merge')}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.successSoft, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={[styles.buttonAccentText, { color: theme.success }]}>合并导入</Text>
            </Pressable>
            <Pressable
              onPress={() => handleRestore('replace')}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.dangerSoft, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={[styles.buttonAccentText, { color: theme.danger }]}>覆盖恢复</Text>
            </Pressable>
          </View>
        </View>

        {/* SecureStore (iOS Keychain) Test */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Keychain 安全存储测试（expo-secure-store）
          </Text>
          <Text style={[styles.helperText, { color: theme.textSecondary }]}>
            用于验证敏感凭据（如 API Key / Token）能否在免费自签 App 中正常读写并持久化。
          </Text>

          <View
            style={[
              styles.kvBox,
              { backgroundColor: theme.background, borderColor: theme.border },
            ]}>
            <Text style={[styles.kvLabel, { color: theme.textSecondary }]}>当前存储状态</Text>
            <Text style={[styles.kvValue, { color: theme.text }]}>
              {vault.available
                ? vault.value
                  ? `已保存：${vault.value}`
                  : '可用（当前未保存内容）'
                : (vault.error ?? '不可用')}
            </Text>
          </View>

          <TextInput
            value={secretInput}
            onChangeText={setSecretInput}
            placeholder="输入任意测试口令（仅存本机 Keychain，不联网）"
            placeholderTextColor={theme.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            style={[
              styles.input,
              {
                color: theme.text,
                backgroundColor: theme.background,
                borderColor: theme.border,
              },
            ]}
          />

          <View style={styles.buttonRow}>
            <Pressable
              onPress={() => void handleSaveSecret()}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.accent, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={styles.buttonLightText}>写入 Keychain</Text>
            </Pressable>
            <Pressable
              onPress={() => void handleClearSecret()}
              style={({ pressed }) => [
                styles.flexButton,
                { backgroundColor: theme.background, borderColor: theme.border, borderWidth: 1, opacity: pressed ? 0.75 : 1 },
              ]}>
              <Text style={[styles.buttonAccentText, { color: theme.textSecondary }]}>清除</Text>
            </Pressable>
          </View>
        </View>

        {/* Build & Device Diagnostics */}
        <View
          style={[
            styles.card,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>运行环境与构建信息</Text>
          <InfoRow label="应用名称" value={appName} />
          <InfoRow label="版本 / 构建号" value={`v${appVersion} (Build ${iosBuildNumber})`} />
          <InfoRow label="配置 Bundle ID" value={bundleId} mono />
          <InfoRow label="运行模式" value={runtimeMode} />
          <InfoRow
            label="设备信息"
            value={
              Platform.OS === 'web'
                ? 'Browser'
                : `${Device.modelName ?? 'iOS Device'} · ${Device.osName ?? Platform.OS} ${Device.osVersion ?? ''}`
            }
          />
          <InfoRow
            label="SQLite 迁移版本"
            value={stats ? `user_version = ${stats.schemaVersion}` : '-'}
            mono
          />
          <InfoRow label="累计冷启动次数" value={stats ? `${stats.launchCount} 次` : '-'} />
          <InfoRow label="首次启动时间" value={formatTimestamp(stats?.firstLaunchAt ?? '')} />
        </View>
      </View>
    </ScrollView>
  );
}

function InfoRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  const theme = useTheme();
  return (
    <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
      <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>{label}</Text>
      <Text
        style={[
          styles.infoValue,
          { color: theme.text, fontFamily: mono ? Fonts.mono : undefined, fontSize: mono ? 12 : 13 },
        ]}
        selectable>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  scrollContent: {
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
  },
  innerColumn: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: Spacing.three,
  },
  headerBlock: {
    gap: 2,
  },
  pageTitle: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  pageSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  banner: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.three,
    gap: 12,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  progressBadge: {
    fontSize: 14,
    fontWeight: '700',
  },
  helperText: {
    fontSize: 13,
    lineHeight: 19,
  },
  checkList: {
    gap: 8,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxMark: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  checkLabel: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
  },
  flexButton: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLightText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  buttonAccentText: {
    fontSize: 14,
    fontWeight: '700',
  },
  subLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  linkText: {
    fontSize: 13,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  codeInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 110,
    fontSize: 12,
    fontFamily: Fonts.mono,
  },
  kvBox: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  kvLabel: {
    fontSize: 12,
  },
  kvValue: {
    fontSize: 14,
    fontWeight: '600',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  infoLabel: {
    fontSize: 13,
  },
  infoValue: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
});
