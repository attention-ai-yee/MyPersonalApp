import { NavIcon } from '@/components/nav-icon';
import { PageHeader, pageStyles } from '@/components/page-header';
import * as Clipboard from 'expo-clipboard';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { type Href, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import {
  DEFAULT_USER_NAME,
  fetchAgentStatus,
  type AgentStatus,
} from '@/db/agent-client';
import { loadBridgeConfig, type BridgeConfig } from '@/db/bridge-client';
import { getDatabaseStats, type DatabaseStats } from '@/db/database';
import {
  buildOtaManifestUrl,
  checkAndApplyOtaUpdate,
  formatOtaVersionLabel,
  getOtaSnapshot,
  syncOtaEndpointFromBridge,
  type OtaSnapshot,
} from '@/db/ota-client';
import { useTheme } from '@/hooks/use-theme';

function formatTimestamp(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export default function MeScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';
  const bundleId = Constants.expoConfig?.ios?.bundleIdentifier ?? 'com.attentionaiyee.mypersonalapp';

  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState<DatabaseStats | null>(null);
  const [bridgeCfg, setBridgeCfg] = useState<BridgeConfig | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const [agentErr, setAgentErr] = useState<string | null>(null);
  const [otaSnapshot, setOtaSnapshot] = useState<OtaSnapshot>(() => getOtaSnapshot());
  const [otaBusy, setOtaBusy] = useState(false);

  const [settingsVisible, setSettingsVisible] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);


  const loadAll = useCallback(async () => {
    try {
      const [nextStats, cfg] = await Promise.all([getDatabaseStats(), loadBridgeConfig()]);
      syncOtaEndpointFromBridge(cfg);
      setStats(nextStats);
      setBridgeCfg(cfg);
      setOtaSnapshot(getOtaSnapshot());

      if (cfg.url && cfg.token) {
        try {
          const st = await fetchAgentStatus(cfg);
          setAgentStatus(st);
          setAgentErr(null);
        } catch (err) {
          setAgentStatus(null);
          setAgentErr(err instanceof Error ? err.message : '连接失败');
        }
      } else {
        setAgentStatus(null);
        setAgentErr('未配置连接');
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadAll();
    }, [loadAll])
  );

  const handleCheckOtaUpdate = async () => {
    if (otaBusy) return;
    setOtaBusy(true);
    try {
      const cfg = bridgeCfg ?? (await loadBridgeConfig());
      const outcome = await checkAndApplyOtaUpdate(cfg, (msg) => {
        setStatusMessage({ kind: 'success', text: msg });
      });
      setStatusMessage({
        kind: outcome.status === 'restart-required' ? 'info'
          : outcome.status === 'error' || outcome.status === 'unavailable' ? 'error' : 'success',
        text: outcome.message,
      });
      setOtaSnapshot(getOtaSnapshot());
    } finally {
      setOtaBusy(false);
    }
  };

  const handleCopyPairingJson = async () => {
    if (!bridgeCfg?.url || !bridgeCfg?.token) {
      setStatusMessage({ kind: 'error', text: '尚未配置个人 Agent 地址与 Token' });
      return;
    }
    const payload = JSON.stringify({ url: bridgeCfg.url, token: bridgeCfg.token });
    await Clipboard.setStringAsync(payload);
    setStatusMessage({ kind: 'success', text: '已复制当前 HTTPS 配对 JSON 到剪贴板' });
  };

  const runtimeMode =
    Platform.OS === 'web'
      ? 'Web 预览'
      : Constants.executionEnvironment === ExecutionEnvironment.StoreClient
        ? 'Expo Go'
        : __DEV__
          ? '原生 Debug'
          : '独立 Release';

  const bannerColors = {
    success: [theme.successSoft, theme.success],
    error: [theme.dangerSoft, theme.danger],
    info: [theme.accentSoft, theme.accent],
  };
  const statusBanner = statusMessage && (
    <View style={[styles.banner, { backgroundColor: bannerColors[statusMessage.kind][0] }]}>
      <Text accessibilityLiveRegion="polite" style={[styles.bannerText, { color: bannerColors[statusMessage.kind][1] }]}>
        {statusMessage.text}
      </Text>
    </View>
  );

  return (
    <View style={[styles.flex, { backgroundColor: theme.background }]}>
      <PageHeader title="我的" onBack={() => router.navigate('/')} />
      <ScrollView
        style={styles.flex}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void loadAll();
            }}
          />
        }
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: Spacing.three, paddingBottom: Math.max(insets.bottom + 16, Spacing.four) },
        ]}>
        <View style={styles.innerColumn}>
          {statusBanner}

          {/* Profile / Agent Overview Card */}
          <View
            style={[
              styles.card,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <View style={styles.rowBetween}>
              <View style={styles.profileRow}>
                <View style={[styles.avatar, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.avatarText, { color: theme.accent }]}>✦</Text>
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.profileName, { color: theme.text }]}>{agentStatus?.user_name || DEFAULT_USER_NAME}</Text>
                  <Text style={[styles.helperText, { color: theme.textSecondary }]} numberOfLines={1}>
                    {agentStatus?.online
                      ? `在线 · agy ${agentStatus.agy_version}`
                      : `离线 · ${agentErr || '未连接'}`}
                  </Text>
                </View>
              </View>
              <View
                style={[
                  styles.statusPill,
                  {
                    backgroundColor: agentStatus?.online ? theme.successSoft : theme.dangerSoft,
                  },
                ]}>
                <Text
                  style={[
                    styles.statusPillText,
                    { color: agentStatus?.online ? theme.success : theme.danger },
                  ]}>
                  {agentStatus?.online ? '已连接' : '未连接'}
                </Text>
              </View>
            </View>

            <View style={styles.statsGrid}>
              <View style={[styles.statBox, { backgroundColor: theme.background }]}>
                <Text style={[styles.statVal, { color: theme.text }]}>
                  {agentStatus?.projects?.length ?? '-'}
                </Text>
                <Text style={[styles.statLbl, { color: theme.textSecondary }]}>托管项目</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: theme.background }]}>
                <Text style={[styles.statVal, { color: theme.accent }]}>
                  {agentStatus ? agentStatus.running_tasks + agentStatus.queued_tasks : '-'}
                </Text>
                <Text style={[styles.statLbl, { color: theme.textSecondary }]}>活跃任务</Text>
              </View>
              <View style={[styles.statBox, { backgroundColor: theme.background }]}>
                <Text style={[styles.statVal, { color: theme.text }]}>
                  {stats?.noteCount ?? 0}
                </Text>
                <Text style={[styles.statLbl, { color: theme.textSecondary }]}>随手笔记</Text>
              </View>
            </View>
          </View>

          {/* Menu List (Memory, OTA, Settings) */}
          <View
            style={[
              styles.menuCard,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Pressable
              onPress={() => router.navigate({ pathname: '/memory', params: { from: '/explore' } } as Href)}
              style={({ pressed }) => [
                styles.menuRow,
                { borderBottomColor: theme.border, opacity: pressed ? 0.7 : 1 },
              ]}>
              <NavIcon name="bookmark" fallback="◇" size={20} color={theme.accent} />
              <View style={styles.menuLeft}>
                <Text style={[styles.menuTitle, { color: theme.text }]}>长期记忆</Text>
                <Text style={[styles.menuSub, { color: theme.textSecondary }]}>
                  查看或纠正 Agent 自动记住的偏好
                </Text>
              </View>
              <Text style={[styles.menuArrow, { color: theme.textSecondary }]}>›</Text>
            </Pressable>

            <Pressable
              onPress={() => void handleCheckOtaUpdate()}
              disabled={otaBusy}
              style={({ pressed }) => [
                styles.menuRow,
                { borderBottomColor: theme.border, opacity: pressed || otaBusy ? 0.7 : 1 },
              ]}>
              <NavIcon name="arrow.clockwise" fallback="↻" size={20} color={theme.accent} />
              <View style={styles.menuLeft}>
                <Text style={[styles.menuTitle, { color: theme.text }]}>检查 OTA 热更新</Text>
                <Text style={[styles.menuSub, { color: theme.textSecondary }]} numberOfLines={1}>
                  {otaSnapshot.note || formatOtaVersionLabel(otaSnapshot)}
                </Text>
              </View>
              <Text style={[styles.menuArrow, { color: theme.accent }]}>
                {otaBusy ? '检查中…' : '›'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => void handleCopyPairingJson()}
              style={({ pressed }) => [
                styles.menuRow,
                { borderBottomColor: theme.border, opacity: pressed ? 0.7 : 1 },
              ]}>
              <NavIcon name="link" fallback="↗" size={20} color={theme.accent} />
              <View style={styles.menuLeft}>
                <Text style={[styles.menuTitle, { color: theme.text }]}>复制当前配对 JSON</Text>
                <Text style={[styles.menuSub, { color: theme.textSecondary }]} numberOfLines={1}>
                  {bridgeCfg?.url || '未配置'}
                </Text>
              </View>
              <Text style={[styles.menuArrow, { color: theme.textSecondary }]}>›</Text>
            </Pressable>

            <Pressable style={styles.menuRow} onPress={() => {
              if (!bridgeCfg?.url) { setStatusMessage({kind:'info', text:'请先连接个人 Agent'}); return; }
              void Linking.openURL(bridgeCfg.url.replace(/\/+$/, '') + '/?view=workbench').catch(() =>
                setStatusMessage({kind:'error', text:'无法打开通知工作台'}));
            }}>
              <Text style={[styles.menuTitle, { color: theme.text }]}>任务通知</Text>
              <Text style={[styles.menuSub, { color: theme.textSecondary }]}>在主屏幕工作台开启 ›</Text>
            </Pressable>
            <Pressable
              onPress={() => setSettingsVisible(true)}
              style={({ pressed }) => [
                styles.menuRowLast,
                { opacity: pressed ? 0.7 : 1 },
              ]}>
              <NavIcon name="gearshape" fallback="⚙" size={20} color={theme.accent} />
              <View style={styles.menuLeft}>
                <Text style={[styles.menuTitle, { color: theme.text }]}>设置</Text>
                <Text style={[styles.menuSub, { color: theme.textSecondary }]}>
                  版本详情、连接测试、应用信息
                </Text>
              </View>
              <Text style={[styles.menuArrow, { color: theme.textSecondary }]}>›</Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>

      {/* Settings Modal inside "我的" */}
      <Modal
        visible={settingsVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setSettingsVisible(false)}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.modalSheet, styles.modalTall, { backgroundColor: theme.background }]}>
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: theme.text }]}>设置</Text>
              <Pressable onPress={() => setSettingsVisible(false)}>
                <Text style={[styles.modalClose, { color: theme.accent }]}>完成</Text>
              </Pressable>
            </View>

            <ScrollView
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.modalScrollContent}>
              {/* Version & OTA */}
              <View
                style={[
                  styles.card,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, { color: theme.text }]}>版本与 OTA 热更新</Text>
                  <Text
                    style={[
                      styles.badgeText,
                      { color: otaSnapshot.isEnabled ? theme.success : theme.textSecondary },
                    ]}>
                    {otaSnapshot.isEnabled ? '已启用' : '未启用'}
                  </Text>
                </View>
                <InfoRow label="当前版本" value={formatOtaVersionLabel(otaSnapshot)} mono />
                <InfoRow label="更新说明" value={otaSnapshot.note || '无'} />
                <InfoRow label="发布时间" value={formatTimestamp(otaSnapshot.createdAt)} />
                <InfoRow
                  label="OTA 通道"
                  value={bridgeCfg?.url ? buildOtaManifestUrl(bridgeCfg.url) : '未配对'}
                  mono
                />
                <Pressable
                  onPress={() => void handleCheckOtaUpdate()}
                  disabled={otaBusy}
                  style={({ pressed }) => [
                    styles.flexButton,
                    { backgroundColor: theme.accent, opacity: pressed || otaBusy ? 0.7 : 1 },
                  ]}>
                  <Text style={[styles.buttonLightText, { color: theme.onAccent }]}>
                    {otaBusy ? '正在检查热更新...' : '检查并应用热更新'}
                  </Text>
                </Pressable>
                {settingsVisible && statusBanner}
              </View>

              {/* Agent Connection */}
              <View
                style={[
                  styles.card,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <View style={styles.rowBetween}>
                  <Text style={[styles.sectionTitle, { color: theme.text }]}>个人 Agent 连接</Text>
                  <Text
                    style={[
                      styles.badgeText,
                      { color: agentStatus?.online ? theme.success : theme.danger },
                    ]}>
                    {agentStatus?.online ? '在线' : '离线'}
                  </Text>
                </View>
                <InfoRow label="服务地址" value={bridgeCfg?.url || '未配置'} mono />
                <InfoRow
                  label="执行引擎"
                  value={
                    agentStatus
                      ? `agy ${agentStatus.agy_version} · 并发 ${agentStatus.concurrency}`
                      : agentErr || '-'
                  }
                />
                <View style={styles.buttonRow}>
                  <Pressable
                    onPress={() => void loadAll()}
                    style={({ pressed }) => [
                      styles.flexButton,
                      { backgroundColor: theme.background, opacity: pressed ? 0.75 : 1 },
                    ]}>
                    <Text style={[styles.buttonAccentText, { color: theme.text }]}>测试连接</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleCopyPairingJson()}
                    style={({ pressed }) => [
                      styles.flexButton,
                      { backgroundColor: theme.accentSoft, opacity: pressed ? 0.75 : 1 },
                    ]}>
                    <Text style={[styles.buttonAccentText, { color: theme.accent }]}>
                      复制配对 JSON
                    </Text>
                  </Pressable>
                </View>
              </View>

              {/* Device Info */}
              <View
                style={[
                  styles.card,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <Text style={[styles.sectionTitle, { color: theme.text }]}>应用信息</Text>
                <InfoRow label="版本" value={`v${appVersion}`} mono />
                <InfoRow label="Bundle ID" value={bundleId} mono />
                <InfoRow label="运行环境" value={runtimeMode} />
                <InfoRow label="存储引擎" value={stats?.storageEngine ?? 'expo-sqlite'} mono />
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

    </View>
  );
}

function InfoRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={[styles.infoRow, { borderBottomColor: theme.border }]}>
      <Text style={[styles.infoLabel, { color: theme.textSecondary }]}>{label}</Text>
      <Text
        selectable
        style={[
          styles.infoValue,
          { color: theme.text, fontFamily: mono ? Fonts.mono : Fonts.sans },
        ]}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scrollContent: {
    paddingHorizontal: Spacing.three,
    alignItems: 'center',
  },
  innerColumn: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: Spacing.three,
  },
  banner: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bannerText: {
    fontSize: 13,
    fontWeight: '600',
  },
  card: {
    ...pageStyles.card,
    padding: Spacing.three,
    gap: 12,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 20,
    fontWeight: '700',
  },
  profileName: {
    fontSize: 16,
    fontWeight: '700',
  },
  statusPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  statsGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  statBox: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 2,
  },
  statVal: {
    fontSize: 18,
    fontWeight: '700',
  },
  statLbl: {
    fontSize: 11,
  },
  menuCard: {
    ...pageStyles.card,
    overflow: 'hidden',
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  menuRowLast: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    paddingVertical: 14,
    gap: 12,
  },
  menuLeft: {
    flex: 1,
    gap: 3,
  },
  menuTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  menuSub: {
    fontSize: 12,
  },
  menuArrow: {
    fontSize: 20,
    fontWeight: '500',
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
    maxHeight: '88%',
  },
  modalScrollContent: {
    gap: 12,
    paddingBottom: 12,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  modalClose: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  sectionTitle: pageStyles.sectionTitle,
  badgeText: {
    fontSize: 13,
    fontWeight: '700',
  },
  helperText: {
    fontSize: 13,
    lineHeight: 19,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  infoLabel: {
    fontSize: 13,
  },
  infoValue: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'right',
  },
  buttonRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  flexButton: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 11,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLightText: {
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
  codeInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12,
    minHeight: 84,
  },
});
