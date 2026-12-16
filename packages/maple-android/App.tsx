import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, SafeAreaView, StyleSheet, Text, useColorScheme, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { MAPLE_DARK, MAPLE_LIGHT } from './src/theme';
import {
  clearPairingCredentials,
  createEmptyMobileWorkspace,
  loadCachedWorkspace,
  loadPairingCredentials,
  saveCachedWorkspace,
  savePairingCredentials,
  type MobileWorkspaceSnapshot,
  type StoredPairingConfig
} from './src/services/offlineCache';
import {
  mapleMobileApi,
  type MobileAgentEngineStatus,
  type MobileAgentSessionDetail,
  type MobileApprovalCard,
  type MobileConnectivitySettings,
  type MobileDailySummary,
  type MobileDeviceInfo,
  type MobileReceiptEntry
} from './src/services/mapleMobileApi';
import { TodayScreen } from './src/screens/TodayScreen';
import { AskScreen } from './src/screens/AskScreen';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { DevicesScreen } from './src/screens/DevicesScreen';

type CompanionTab = 'today' | 'ask' | 'activity' | 'devices';

export default function App() {
  const colorScheme = useColorScheme();
  const theme = colorScheme === 'dark' ? MAPLE_DARK : MAPLE_LIGHT;

  const [tab, setTab] = useState<CompanionTab>('today');
  const [pairing, setPairing] = useState<StoredPairingConfig | null>(null);
  const [deviceToken, setDeviceToken] = useState<string | null>(null);
  const [deviceStatus, setDeviceStatus] = useState<MobileDeviceInfo | null>(null);
  const [connectivity, setConnectivity] = useState<MobileConnectivitySettings | null>(null);

  const [workspace, setWorkspace] = useState<MobileWorkspaceSnapshot>(() => createEmptyMobileWorkspace());
  const [summary, setSummary] = useState<MobileDailySummary | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState<MobileApprovalCard[]>([]);
  const [recentApprovals, setRecentApprovals] = useState<MobileApprovalCard[]>([]);
  const [receipts, setReceipts] = useState<MobileReceiptEntry[]>([]);
  const [agentEngineStatus, setAgentEngineStatus] = useState<MobileAgentEngineStatus | null>(null);
  const [agentSession, setAgentSession] = useState<MobileAgentSessionDetail | null>(null);

  const [syncing, setSyncing] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const refreshHostState = useCallback(async (cfg: StoredPairingConfig, token: string) => {
    setSyncing(true);
    setActivityLoading(true);
    try {
      const [statusRes, todayRes, actRes, agentStatusRes] = await Promise.all([
        mapleMobileApi.getDeviceStatus(cfg.hostUrl, token),
        mapleMobileApi.getToday(cfg.hostUrl, token),
        mapleMobileApi.getActivity(cfg.hostUrl, token),
        mapleMobileApi.getAgentStatus(cfg.hostUrl, token).catch(() => null)
      ]);
      setDeviceStatus(statusRes.device);
      setConnectivity(statusRes.connectivity);
      setWorkspace(todayRes.workspace);
      setSummary(todayRes.summary);
      setPendingApprovals(actRes.pendingApprovals || []);
      setRecentApprovals(actRes.approvals || []);
      setReceipts(actRes.receipts || []);
      if (agentStatusRes) setAgentEngineStatus(agentStatusRes);
      await saveCachedWorkspace(todayRes.workspace);
      setErrorMessage(null);
    } catch (err) {
      setDeviceStatus(null);
      setErrorMessage(err instanceof Error ? err.message : 'Unable to reach Windows Maple host');
    } finally {
      setSyncing(false);
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const [cached, creds] = await Promise.all([
        loadCachedWorkspace(),
        loadPairingCredentials()
      ]);
      setWorkspace(cached);
      if (creds.config && creds.token) {
        setPairing(creds.config);
        setDeviceToken(creds.token);
        void refreshHostState(creds.config, creds.token);
      }
    })();
  }, [refreshHostState]);

  async function persistAndSyncWorkspace(next: MobileWorkspaceSnapshot) {
    setWorkspace(next);
    await saveCachedWorkspace(next);
    if (pairing && deviceToken) {
      setSyncing(true);
      try {
        const res = await mapleMobileApi.syncToday(pairing.hostUrl, deviceToken, next);
        setWorkspace(res.workspace);
        await saveCachedWorkspace(res.workspace);
      } catch {
        // Offline-first: keep local snapshot queued for next manual/auto sync
      } finally {
        setSyncing(false);
      }
    }
  }

  function handleAddTask(title: string) {
    const now = new Date().toISOString();
    const next: MobileWorkspaceSnapshot = {
      ...workspace,
      updatedAt: now,
      tasks: [
        {
          id: `mtask_${Date.now()}`,
          title,
          status: 'todo',
          priority: 'medium',
          dueDate: null,
          projectId: null,
          updatedAt: now
        },
        ...workspace.tasks
      ]
    };
    void persistAndSyncWorkspace(next);
  }

  function handleToggleTask(taskId: string) {
    const now = new Date().toISOString();
    const next: MobileWorkspaceSnapshot = {
      ...workspace,
      updatedAt: now,
      tasks: workspace.tasks.map(t =>
        t.id === taskId ? { ...t, status: t.status === 'done' ? 'todo' : 'done', updatedAt: now } : t
      )
    };
    void persistAndSyncWorkspace(next);
  }

  async function handlePair(hostUrl: string, code: string, deviceName: string) {
    setPairingBusy(true);
    setErrorMessage(null);
    try {
      const res = await mapleMobileApi.pairDevice(hostUrl, code, deviceName);
      const cfg: StoredPairingConfig = {
        hostUrl: hostUrl.trim().replace(/\/+$/, ''),
        deviceId: res.device.deviceId,
        label: res.device.label,
        transport: res.device.transport,
        pairedAt: res.device.createdAt
      };
      await savePairingCredentials(cfg, res.deviceToken);
      setPairing(cfg);
      setDeviceToken(res.deviceToken);
      setDeviceStatus(res.device);
      await refreshHostState(cfg, res.deviceToken);
      setTab('today');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Pairing failed');
    } finally {
      setPairingBusy(false);
    }
  }

  async function handleUnpair() {
    await clearPairingCredentials();
    setPairing(null);
    setDeviceToken(null);
    setDeviceStatus(null);
    setConnectivity(null);
    setPendingApprovals([]);
    setRecentApprovals([]);
    setReceipts([]);
    setAgentEngineStatus(null);
    setAgentSession(null);
  }

  async function handleResolveApproval(approvalId: string, decision: 'approved' | 'denied') {
    if (!pairing || !deviceToken) return;
    try {
      await mapleMobileApi.resolveApproval(pairing.hostUrl, deviceToken, approvalId, decision);
      await refreshHostState(pairing, deviceToken);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to update approval');
    }
  }

  const connected = Boolean(pairing && deviceToken && deviceStatus);

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.bg }]}>
      <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
      <View style={styles.body}>
        {tab === 'today' ? (
          <TodayScreen
            theme={theme}
            workspace={workspace}
            summary={summary}
            connected={connected}
            syncing={syncing}
            onAddTask={handleAddTask}
            onToggleTask={handleToggleTask}
            onSyncNow={() => {
              if (pairing && deviceToken) void refreshHostState(pairing, deviceToken);
            }}
          />
        ) : null}

        {tab === 'ask' ? (
          <AskScreen
            theme={theme}
            connected={connected}
            engineStatus={agentEngineStatus}
            session={agentSession}
            onNewSession={() => setAgentSession(null)}
            onAskAgent={async payload => {
              if (!pairing || !deviceToken) throw new Error('Not paired');
              const res = await mapleMobileApi.askAgent(pairing.hostUrl, deviceToken, payload);
              setAgentSession(res.session);
              return res.session;
            }}
            onResolveAgentApproval={async (sessionId, approvalId, decision) => {
              if (!pairing || !deviceToken) throw new Error('Not paired');
              const res = await mapleMobileApi.resolveAgentApproval(
                pairing.hostUrl,
                deviceToken,
                sessionId,
                approvalId,
                decision
              );
              setAgentSession(res.session);
              void refreshHostState(pairing, deviceToken);
              return res.session;
            }}
            onDispatch={async payload => {
              if (!pairing || !deviceToken) throw new Error('Not paired');
              const res = await mapleMobileApi.askHost(pairing.hostUrl, deviceToken, payload);
              if (res.status === 'WAITING_APPROVAL') {
                void refreshHostState(pairing, deviceToken);
              }
              return res;
            }}
          />
        ) : null}

        {tab === 'activity' ? (
          <ActivityScreen
            theme={theme}
            connected={connected}
            loading={activityLoading}
            pendingApprovals={pendingApprovals}
            recentApprovals={recentApprovals}
            receipts={receipts}
            onRefresh={() => {
              if (pairing && deviceToken) void refreshHostState(pairing, deviceToken);
            }}
            onResolveApproval={(id, decision) => void handleResolveApproval(id, decision)}
          />
        ) : null}

        {tab === 'devices' ? (
          <DevicesScreen
            theme={theme}
            pairing={pairing}
            deviceStatus={deviceStatus}
            connectivity={connectivity}
            pairingBusy={pairingBusy}
            errorMessage={errorMessage}
            onPair={(url, code, name) => void handlePair(url, code, name)}
            onUnpair={() => void handleUnpair()}
            onCheckStatus={() => {
              if (pairing && deviceToken) void refreshHostState(pairing, deviceToken);
            }}
          />
        ) : null}
      </View>

      <View style={[styles.tabBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
        {(
          [
            { id: 'today', label: 'Today' },
            { id: 'ask', label: 'Ask' },
            {
              id: 'activity',
              label: pendingApprovals.length > 0 ? `Activity (${pendingApprovals.length})` : 'Activity'
            },
            { id: 'devices', label: 'Devices' }
          ] as const
        ).map(item => {
          const active = tab === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setTab(item.id)}
              style={[
                styles.tabItem,
                active ? { borderTopWidth: 2, borderTopColor: theme.accent } : { borderTopWidth: 2, borderTopColor: 'transparent' }
              ]}
            >
              <Text style={[styles.tabLabel, { color: active ? theme.accent : theme.textMuted }]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { flex: 1 },
  tabBar: { flexDirection: 'row', borderTopWidth: 1, paddingBottom: 4 },
  tabItem: { flex: 1, alignItems: 'center', paddingVertical: 12 },
  tabLabel: { fontSize: 12, fontWeight: '700' }
});
