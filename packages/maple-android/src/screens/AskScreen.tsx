import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MapleTheme } from '../theme';
import type { MobileApprovalCard } from '../services/mapleMobileApi';

interface AskHistoryItem {
  id: string;
  prompt: string;
  agentId: 'terminal' | 'browser' | 'desktop';
  action: string;
  status: string;
  detail: string;
  timestamp: string;
}

interface AskScreenProps {
  theme: MapleTheme;
  connected: boolean;
  onDispatch: (payload: {
    prompt: string;
    agentId: 'terminal' | 'browser' | 'desktop';
    action: string;
  }) => Promise<{ status: string; message?: string; approval?: MobileApprovalCard; receiptId?: string | null }>;
}

const QUICK_ACTIONS: Array<{
  label: string;
  agentId: 'terminal' | 'browser' | 'desktop';
  action: string;
  prompt: string;
}> = [
  { label: 'Terminal Status', agentId: 'terminal', action: 'status', prompt: 'Check Windows terminal agent status' },
  { label: 'Browser Sessions', agentId: 'browser', action: 'list_sessions', prompt: 'List active browser sessions' },
  { label: 'Desktop Windows', agentId: 'desktop', action: 'list_windows', prompt: 'Inspect open Windows desktop windows' }
];

export function AskScreen({ theme, connected, onDispatch }: AskScreenProps) {
  const [agentId, setAgentId] = useState<'terminal' | 'browser' | 'desktop'>('terminal');
  const [action, setAction] = useState('status');
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<AskHistoryItem[]>([]);

  async function submitRequest(req: {
    prompt: string;
    agentId: 'terminal' | 'browser' | 'desktop';
    action: string;
  }) {
    if (!connected || !req.prompt.trim()) return;
    setSending(true);
    try {
      const res = await onDispatch(req);
      const detail = res.approval
        ? `Queued approval ${res.approval.approvalId}: ${res.approval.summary}`
        : res.message || (res.receiptId ? `Receipt: ${res.receiptId}` : 'Executed via Windows Maple host.');
      setHistory(prev => [
        {
          id: `${Date.now()}`,
          prompt: req.prompt.trim(),
          agentId: req.agentId,
          action: req.action,
          status: res.status,
          detail,
          timestamp: new Date().toLocaleTimeString()
        },
        ...prev
      ]);
      setPrompt('');
    } catch (err) {
      setHistory(prev => [
        {
          id: `${Date.now()}`,
          prompt: req.prompt.trim(),
          agentId: req.agentId,
          action: req.action,
          status: 'FAILED',
          detail: err instanceof Error ? err.message : 'Request failed',
          timestamp: new Date().toLocaleTimeString()
        },
        ...prev
      ]);
    } finally {
      setSending(false);
    }
  }

  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: theme.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View>
        <Text style={[styles.eyebrow, { color: theme.textMuted }]}>WINDOWS HOST DISPATCH</Text>
        <Text style={[styles.title, { color: theme.text }]}>Ask Maple</Text>
      </View>

      {!connected ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            Pair your phone with your Windows Maple host in the Devices tab to run checks or queue actions.
          </Text>
        </View>
      ) : null}

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Quick Read-Only Checks</Text>
        <View style={styles.quickGrid}>
          {QUICK_ACTIONS.map(q => (
            <Pressable
              key={q.label}
              disabled={!connected || sending}
              onPress={() => void submitRequest({ prompt: q.prompt, agentId: q.agentId, action: q.action })}
              style={[
                styles.quickBtn,
                { borderColor: theme.border, backgroundColor: theme.surfaceAlt, opacity: !connected || sending ? 0.55 : 1 }
              ]}
            >
              <Text style={[styles.quickBtnText, { color: theme.text }]}>{q.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Send Request to Specialist Agent</Text>
        <View style={styles.segmentRow}>
          {(['terminal', 'browser', 'desktop'] as const).map(id => (
            <Pressable
              key={id}
              onPress={() => setAgentId(id)}
              style={[
                styles.segment,
                {
                  borderColor: agentId === id ? theme.accent : theme.border,
                  backgroundColor: agentId === id ? theme.accent : theme.bg
                }
              ]}
            >
              <Text style={[styles.segmentText, { color: agentId === id ? theme.accentInk : theme.text }]}>
                {id.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>

        <TextInput
          value={action}
          onChangeText={setAction}
          placeholder="Action (e.g. status, run_command, open_url)"
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          multiline
          placeholder="Describe what Maple should check or queue for approval..."
          placeholderTextColor={theme.textMuted}
          style={[styles.textarea, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />
        <Text style={[styles.hint, { color: theme.textMuted }]}>
          Mutating actions (Risk Rank 2+) automatically queue an approval card in Activity instead of running silently.
        </Text>
        <Pressable
          disabled={!connected || sending || !prompt.trim()}
          onPress={() => void submitRequest({ prompt, agentId, action: action.trim() || 'status' })}
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.accent, opacity: !connected || sending || !prompt.trim() ? 0.55 : 1 }
          ]}
        >
          <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
            {sending ? 'Sending...' : 'Send to Windows Host'}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Recent Requests</Text>
        {history.length === 0 ? (
          <Text style={[styles.muted, { color: theme.textMuted }]}>No requests dispatched in this session.</Text>
        ) : (
          history.map(item => (
            <View key={item.id} style={[styles.historyRow, { borderBottomColor: theme.border }]}>
              <View style={styles.historyHeader}>
                <Text style={[styles.historyAgent, { color: theme.accent }]}>
                  {item.agentId.toUpperCase()} · {item.action}
                </Text>
                <Text
                  style={[
                    styles.historyStatus,
                    {
                      color:
                        item.status === 'COMPLETED'
                          ? theme.allow
                          : item.status === 'WAITING_APPROVAL'
                          ? theme.ask
                          : theme.deny
                    }
                  ]}
                >
                  {item.status}
                </Text>
              </View>
              <Text style={[styles.historyPrompt, { color: theme.text }]}>{item.prompt}</Text>
              <Text style={[styles.historyDetail, { color: theme.textMuted }]}>
                {item.detail} · {item.timestamp}
              </Text>
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 2 },
  card: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  muted: { fontSize: 13, lineHeight: 19 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickBtn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  quickBtnText: { fontSize: 13, fontWeight: '600' },
  segmentRow: { flexDirection: 'row', gap: 8 },
  segment: { flex: 1, borderWidth: 1, borderRadius: 6, paddingVertical: 8, alignItems: 'center' },
  segmentText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  input: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14 },
  textarea: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, minHeight: 74, fontSize: 14, textAlignVertical: 'top' },
  hint: { fontSize: 12, lineHeight: 17 },
  primaryBtn: { borderRadius: 6, paddingVertical: 11, alignItems: 'center' },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  historyRow: { paddingVertical: 10, borderBottomWidth: 1, gap: 4 },
  historyHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  historyAgent: { fontSize: 11, fontWeight: '700' },
  historyStatus: { fontSize: 11, fontWeight: '700' },
  historyPrompt: { fontSize: 14, fontWeight: '600' },
  historyDetail: { fontSize: 12, lineHeight: 17 }
});
