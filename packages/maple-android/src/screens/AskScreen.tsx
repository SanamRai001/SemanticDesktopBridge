import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MapleTheme } from '../theme';
import type {
  MobileAgentEngineStatus,
  MobileAgentSessionDetail,
  MobileApprovalCard
} from '../services/mapleMobileApi';

interface DirectCheckItem {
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
  engineStatus: MobileAgentEngineStatus | null;
  session: MobileAgentSessionDetail | null;
  onAskAgent: (payload: {
    text: string;
    sessionId?: string | null;
    scope: 'all' | 'coding' | 'personal';
  }) => Promise<MobileAgentSessionDetail>;
  onResolveAgentApproval: (
    sessionId: string,
    approvalId: string,
    decision: 'approved' | 'denied'
  ) => Promise<MobileAgentSessionDetail>;
  onNewSession: () => void;
  onDispatch: (payload: {
    prompt: string;
    agentId: 'terminal' | 'browser' | 'desktop';
    action: string;
  }) => Promise<{ status: string; message?: string; approval?: MobileApprovalCard; receiptId?: string | null }>;
}

const STARTER_PROMPTS: Array<{ label: string; scope: 'all' | 'coding' | 'personal'; text: string }> = [
  { label: 'Summarize my day', scope: 'personal', text: 'Summarize my open objectives, high-priority tasks, and habits for today.' },
  { label: 'Repo status', scope: 'coding', text: 'Check git status and summarize any uncommitted changes in my active repository.' },
  { label: 'Open tabs & windows', scope: 'all', text: 'Inspect my active browser tabs and desktop windows and summarize what I was working on.' }
];

const QUICK_CHECKS: Array<{
  label: string;
  agentId: 'terminal' | 'browser' | 'desktop';
  action: string;
  prompt: string;
}> = [
  { label: 'Terminal Status', agentId: 'terminal', action: 'status', prompt: 'Check Windows terminal agent status' },
  { label: 'Browser Sessions', agentId: 'browser', action: 'list_sessions', prompt: 'List active browser sessions' },
  { label: 'Desktop Windows', agentId: 'desktop', action: 'list_windows', prompt: 'Inspect open Windows desktop windows' }
];

export function AskScreen({
  theme,
  connected,
  engineStatus,
  session,
  onAskAgent,
  onResolveAgentApproval,
  onNewSession,
  onDispatch
}: AskScreenProps) {
  const [scope, setScope] = useState<'all' | 'coding' | 'personal'>('all');
  const [prompt, setPrompt] = useState('');
  const [sending, setSending] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [showDirectChecks, setShowDirectChecks] = useState(false);
  const [directHistory, setDirectHistory] = useState<DirectCheckItem[]>([]);

  async function handleAsk(customText?: string, customScope?: 'all' | 'coding' | 'personal') {
    const text = (customText ?? prompt).trim();
    if (!connected || !text || sending) return;
    const activeScope = customScope ?? scope;
    if (customScope) setScope(customScope);
    setSending(true);
    setErrorText(null);
    try {
      await onAskAgent({
        text,
        sessionId: session?.sessionId || null,
        scope: activeScope
      });
      if (!customText) setPrompt('');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Unable to reach Maple Agent');
    } finally {
      setSending(false);
    }
  }

  async function handleApprovalDecision(decision: 'approved' | 'denied') {
    if (!session?.pendingApproval || resolving) return;
    setResolving(true);
    setErrorText(null);
    try {
      await onResolveAgentApproval(session.sessionId, session.pendingApproval.approvalId, decision);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'Failed to resolve approval');
    } finally {
      setResolving(false);
    }
  }

  async function submitDirectCheck(req: {
    prompt: string;
    agentId: 'terminal' | 'browser' | 'desktop';
    action: string;
  }) {
    if (!connected || sending) return;
    setSending(true);
    try {
      const res = await onDispatch(req);
      const detail = res.approval
        ? `Queued approval ${res.approval.approvalId}: ${res.approval.summary}`
        : res.message || (res.receiptId ? `Receipt: ${res.receiptId}` : 'Executed via Windows Maple host.');
      setDirectHistory(prev => [
        {
          id: `${Date.now()}`,
          prompt: req.prompt,
          agentId: req.agentId,
          action: req.action,
          status: res.status,
          detail,
          timestamp: new Date().toLocaleTimeString()
        },
        ...prev.slice(0, 9)
      ]);
    } catch (err) {
      setDirectHistory(prev => [
        {
          id: `${Date.now()}`,
          prompt: req.prompt,
          agentId: req.agentId,
          action: req.action,
          status: 'FAILED',
          detail: err instanceof Error ? err.message : 'Request failed',
          timestamp: new Date().toLocaleTimeString()
        },
        ...prev.slice(0, 9)
      ]);
    } finally {
      setSending(false);
    }
  }

  const pending = session?.pendingApproval || null;
  const messages = session?.messages || [];

  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: theme.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.headerRow}>
        <View>
          <Text style={[styles.eyebrow, { color: theme.textMuted }]}>UNIFIED CODING & PERSONAL AGENT</Text>
          <Text style={[styles.title, { color: theme.text }]}>Ask Maple</Text>
        </View>
        {session ? (
          <Pressable
            onPress={onNewSession}
            style={[styles.ghostBtn, { borderColor: theme.border, backgroundColor: theme.surface }]}
          >
            <Text style={[styles.ghostBtnText, { color: theme.text }]}>New Chat</Text>
          </Pressable>
        ) : null}
      </View>

      {engineStatus ? (
        <Text style={[styles.engineMeta, { color: theme.textMuted }]}>
          Engine: {engineStatus.geminiConfigured ? `Gemini (${engineStatus.geminiModel})` : 'Local Fallback'} · {engineStatus.toolCount} Maple tools ready
        </Text>
      ) : null}

      {!connected ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            Pair your phone with your Maple host in the Devices tab to run grounded agent tasks and inline approvals.
          </Text>
        </View>
      ) : null}

      {errorText ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.deny }]}>
          <Text style={[styles.muted, { color: theme.deny }]}>{errorText}</Text>
        </View>
      ) : null}

      {/* Scope Switcher + Composer */}
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={styles.segmentRow}>
          {(['all', 'coding', 'personal'] as const).map(item => (
            <Pressable
              key={item}
              onPress={() => setScope(item)}
              style={[
                styles.segment,
                {
                  borderColor: scope === item ? theme.accent : theme.border,
                  backgroundColor: scope === item ? theme.accent : theme.bg
                }
              ]}
            >
              <Text style={[styles.segmentText, { color: scope === item ? theme.accentInk : theme.text }]}>
                {item.toUpperCase()}
              </Text>
            </Pressable>
          ))}
        </View>

        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          multiline
          editable={connected && !pending}
          placeholder={
            pending
              ? 'Resolve the pending approval below before sending another prompt...'
              : 'Ask Maple to inspect code, summarize today, run safe checks, or draft edits...'
          }
          placeholderTextColor={theme.textMuted}
          style={[styles.textarea, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />

        <View style={styles.quickGrid}>
          {STARTER_PROMPTS.map(starter => (
            <Pressable
              key={starter.label}
              disabled={!connected || sending || Boolean(pending)}
              onPress={() => void handleAsk(starter.text, starter.scope)}
              style={[
                styles.quickBtn,
                {
                  borderColor: theme.border,
                  backgroundColor: theme.surfaceAlt,
                  opacity: !connected || sending || Boolean(pending) ? 0.5 : 1
                }
              ]}
            >
              <Text style={[styles.quickBtnText, { color: theme.text }]}>{starter.label}</Text>
            </Pressable>
          ))}
        </View>

        <Pressable
          disabled={!connected || sending || Boolean(pending) || !prompt.trim()}
          onPress={() => void handleAsk()}
          style={[
            styles.primaryBtn,
            {
              backgroundColor: theme.accent,
              opacity: !connected || sending || Boolean(pending) || !prompt.trim() ? 0.55 : 1
            }
          ]}
        >
          <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
            {sending ? 'Thinking with Maple...' : 'Send to Maple Agent'}
          </Text>
        </Pressable>
      </View>

      {/* Inline Write Approval Gate */}
      {pending ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.ask }]}>
          <Text style={[styles.approvalEyebrow, { color: theme.ask }]}>
            OWNER APPROVAL REQUIRED · RISK RANK {pending.riskRank}
          </Text>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            {pending.tool} ({pending.domain})
          </Text>
          <Text style={[styles.muted, { color: theme.text }]}>{pending.summary}</Text>
          <View style={styles.approvalActions}>
            <Pressable
              disabled={resolving}
              onPress={() => void handleApprovalDecision('approved')}
              style={[styles.approveBtn, { backgroundColor: theme.allow, opacity: resolving ? 0.6 : 1 }]}
            >
              <Text style={styles.approveBtnText}>{resolving ? 'Running...' : 'Approve & Run'}</Text>
            </Pressable>
            <Pressable
              disabled={resolving}
              onPress={() => void handleApprovalDecision('denied')}
              style={[styles.denyBtn, { borderColor: theme.deny, opacity: resolving ? 0.6 : 1 }]}
            >
              <Text style={[styles.denyBtnText, { color: theme.deny }]}>Deny</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Conversation Timeline */}
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>
          {session ? session.title : 'Conversation'}
        </Text>
        {messages.length === 0 ? (
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            Safe reads (Rank 0–1) run automatically using your Maple tools. File edits, terminal mutations, and commits pause for your tap above.
          </Text>
        ) : (
          messages.map(msg => {
            if (msg.role === 'tool') {
              return (
                <View key={msg.id} style={[styles.toolRow, { borderColor: theme.border, backgroundColor: theme.bg }]}>
                  <Text style={[styles.toolName, { color: theme.accent }]}>
                    TOOL · {msg.tool} ({msg.domain})
                  </Text>
                  <Text style={[styles.toolMeta, { color: msg.error ? theme.deny : theme.textMuted }]}>
                    {msg.error
                      ? `Failed: ${msg.error}`
                      : `${msg.status || 'VERIFIED'}${msg.durationMs != null ? ` · ${msg.durationMs}ms` : ''}${msg.receiptId ? ` · ${msg.receiptId}` : ''}`}
                  </Text>
                </View>
              );
            }
            if (msg.role === 'approval_request') {
              return (
                <View key={msg.id} style={[styles.toolRow, { borderColor: theme.ask, backgroundColor: theme.bg }]}>
                  <Text style={[styles.toolName, { color: theme.ask }]}>
                    APPROVAL PAUSED · {msg.tool}
                  </Text>
                  <Text style={[styles.toolMeta, { color: theme.textMuted }]}>{msg.summary}</Text>
                </View>
              );
            }
            const isUser = msg.role === 'user';
            return (
              <View
                key={msg.id}
                style={[
                  styles.msgBubble,
                  {
                    borderColor: isUser ? theme.accent : theme.border,
                    backgroundColor: isUser ? theme.surfaceAlt : theme.bg
                  }
                ]}
              >
                <Text style={[styles.msgRole, { color: isUser ? theme.accent : theme.textMuted }]}>
                  {isUser ? 'YOU' : `MAPLE${msg.engine ? ` · ${msg.engine.toUpperCase()}` : ''}`}
                </Text>
                <Text style={[styles.msgBody, { color: theme.text }]}>{msg.text || ''}</Text>
              </View>
            );
          })
        )}
      </View>

      {/* Collapsible Direct Host Checks (Legacy Quick Reads) */}
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Pressable onPress={() => setShowDirectChecks(v => !v)} style={styles.drawerToggle}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>Direct Host Checks</Text>
          <Text style={[styles.drawerHint, { color: theme.textMuted }]}>{showDirectChecks ? 'Hide' : 'Show'}</Text>
        </Pressable>
        {showDirectChecks ? (
          <>
            <View style={styles.quickGrid}>
              {QUICK_CHECKS.map(q => (
                <Pressable
                  key={q.label}
                  disabled={!connected || sending}
                  onPress={() => void submitDirectCheck({ prompt: q.prompt, agentId: q.agentId, action: q.action })}
                  style={[
                    styles.quickBtn,
                    { borderColor: theme.border, backgroundColor: theme.surfaceAlt, opacity: !connected || sending ? 0.55 : 1 }
                  ]}
                >
                  <Text style={[styles.quickBtnText, { color: theme.text }]}>{q.label}</Text>
                </Pressable>
              ))}
            </View>
            {directHistory.map(item => (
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
                <Text style={[styles.historyDetail, { color: theme.textMuted }]}>
                  {item.detail} · {item.timestamp}
                </Text>
              </View>
            ))}
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 2 },
  engineMeta: { fontSize: 12, marginTop: -6 },
  ghostBtn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  ghostBtnText: { fontSize: 12, fontWeight: '600' },
  card: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  muted: { fontSize: 13, lineHeight: 19 },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickBtn: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  quickBtnText: { fontSize: 12, fontWeight: '600' },
  segmentRow: { flexDirection: 'row', gap: 8 },
  segment: { flex: 1, borderWidth: 1, borderRadius: 6, paddingVertical: 8, alignItems: 'center' },
  segmentText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  textarea: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, minHeight: 74, fontSize: 14, textAlignVertical: 'top' },
  primaryBtn: { borderRadius: 6, paddingVertical: 11, alignItems: 'center' },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  approvalEyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  approvalActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  approveBtn: { flex: 1, borderRadius: 6, paddingVertical: 10, alignItems: 'center' },
  approveBtnText: { color: '#ffffff', fontSize: 13, fontWeight: '700' },
  denyBtn: { flex: 1, borderWidth: 1, borderRadius: 6, paddingVertical: 10, alignItems: 'center' },
  denyBtnText: { fontSize: 13, fontWeight: '700' },
  msgBubble: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 4 },
  msgRole: { fontSize: 10, fontWeight: '700', letterSpacing: 0.7 },
  msgBody: { fontSize: 14, lineHeight: 20 },
  toolRow: { borderWidth: 1, borderRadius: 6, padding: 8, gap: 2 },
  toolName: { fontSize: 11, fontWeight: '700' },
  toolMeta: { fontSize: 12 },
  drawerToggle: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  drawerHint: { fontSize: 12, fontWeight: '600' },
  historyRow: { paddingVertical: 8, borderBottomWidth: 1, gap: 3 },
  historyHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  historyAgent: { fontSize: 11, fontWeight: '700' },
  historyStatus: { fontSize: 11, fontWeight: '700' },
  historyDetail: { fontSize: 12, lineHeight: 17 }
});
