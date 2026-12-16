import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MapleTheme } from '../theme';
import type { MobileApprovalCard, MobileReceiptEntry } from '../services/mapleMobileApi';

interface ActivityScreenProps {
  theme: MapleTheme;
  connected: boolean;
  loading: boolean;
  pendingApprovals: MobileApprovalCard[];
  recentApprovals?: MobileApprovalCard[];
  receipts: MobileReceiptEntry[];
  onRefresh: () => void;
  onResolveApproval: (approvalId: string, decision: 'approved' | 'denied') => void;
}

export function ActivityScreen({
  theme,
  connected,
  loading,
  pendingApprovals,
  recentApprovals = [],
  receipts,
  onRefresh,
  onResolveApproval
}: ActivityScreenProps) {
  const resolvedApprovals = recentApprovals.filter(item => item.status !== 'pending').slice(0, 8);
  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: theme.bg }]}
      contentContainerStyle={styles.content}
    >
      <View style={styles.headerRow}>
        <View>
          <Text style={[styles.eyebrow, { color: theme.textMuted }]}>SHARED GOVERNANCE</Text>
          <Text style={[styles.title, { color: theme.text }]}>Activity</Text>
        </View>
        <Pressable
          onPress={onRefresh}
          disabled={!connected || loading}
          style={[styles.refreshBtn, { borderColor: theme.border, backgroundColor: theme.surface }]}
        >
          <Text style={[styles.refreshText, { color: theme.text }]}>{loading ? 'Refreshing...' : 'Refresh'}</Text>
        </Pressable>
      </View>

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>
          Pending Approvals ({pendingApprovals.length})
        </Text>
        {!connected ? (
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            Connect a paired host to review and respond to approval requests.
          </Text>
        ) : pendingApprovals.length === 0 ? (
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            No pending approvals right now. Risk Rank 2+ actions from Windows or mobile appear here.
          </Text>
        ) : (
          pendingApprovals.map(item => (
            <View key={item.approvalId} style={[styles.approvalCard, { borderColor: theme.border, backgroundColor: theme.bg }]}>
              <View style={styles.rowBetween}>
                <Text style={[styles.approvalTitle, { color: theme.text }]}>{item.title}</Text>
                <Text style={[styles.rankText, { color: theme.ask }]}>RANK {item.riskRank}</Text>
              </View>
              <Text style={[styles.muted, { color: theme.textMuted }]}>{item.summary}</Text>
              <Text style={[styles.metaText, { color: theme.textMuted }]}>
                Tool: {item.tool} · Target: {item.target}
              </Text>
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => onResolveApproval(item.approvalId, 'approved')}
                  style={[styles.approveBtn, { backgroundColor: theme.allow }]}
                >
                  <Text style={styles.actionBtnText}>Approve</Text>
                </Pressable>
                <Pressable
                  onPress={() => onResolveApproval(item.approvalId, 'denied')}
                  style={[styles.denyBtn, { borderColor: theme.deny }]}
                >
                  <Text style={[styles.denyBtnText, { color: theme.deny }]}>Deny</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </View>

      {resolvedApprovals.length > 0 ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>
            Recent Decisions &amp; Execution ({resolvedApprovals.length})
          </Text>
          {resolvedApprovals.map(item => (
            <View key={item.approvalId} style={[styles.receiptRow, { borderBottomColor: theme.border }]}>
              <View style={styles.rowBetween}>
                <Text style={[styles.receiptAction, { color: theme.text }]}>{item.title}</Text>
                <Text
                  style={[
                    styles.receiptOutcome,
                    { color: item.status === 'approved' ? theme.allow : theme.deny }
                  ]}
                >
                  {item.status.toUpperCase()}
                  {item.executionStatus ? ` · ${item.executionStatus}` : ''}
                </Text>
              </View>
              {item.executionSummary ? (
                <Text style={[styles.muted, { color: theme.textMuted }]}>{item.executionSummary}</Text>
              ) : null}
              <Text style={[styles.metaText, { color: theme.textMuted }]}>
                {item.tool}
                {item.executionReceiptId ? ` · ${item.executionReceiptId}` : ''}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Action Receipts ({receipts.length})</Text>
        {receipts.length === 0 ? (
          <Text style={[styles.muted, { color: theme.textMuted }]}>No recent action receipts recorded.</Text>
        ) : (
          receipts.slice(0, 20).map(r => (
            <View key={r.receiptId} style={[styles.receiptRow, { borderBottomColor: theme.border }]}>
              <View style={styles.rowBetween}>
                <Text style={[styles.receiptAction, { color: theme.text }]}>{r.action || r.tool || 'action'}</Text>
                <Text
                  style={[
                    styles.receiptOutcome,
                    { color: r.outcome === 'COMPLETED' ? theme.allow : r.outcome === 'FAILED' ? theme.deny : theme.ask }
                  ]}
                >
                  {r.outcome}
                </Text>
              </View>
              {r.summary ? <Text style={[styles.muted, { color: theme.textMuted }]}>{r.summary}</Text> : null}
              <Text style={[styles.metaText, { color: theme.textMuted }]}>
                {r.receiptId} · {r.timestamp}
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
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 2 },
  refreshBtn: { paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: 6 },
  refreshText: { fontSize: 13, fontWeight: '600' },
  card: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  muted: { fontSize: 13, lineHeight: 19 },
  approvalCard: { borderWidth: 1, borderRadius: 6, padding: 12, gap: 6 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  approvalTitle: { fontSize: 14, fontWeight: '700', flex: 1 },
  rankText: { fontSize: 11, fontWeight: '700' },
  metaText: { fontSize: 11 },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
  approveBtn: { flex: 1, paddingVertical: 9, borderRadius: 6, alignItems: 'center' },
  actionBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  denyBtn: { flex: 1, paddingVertical: 9, borderRadius: 6, borderWidth: 1, alignItems: 'center' },
  denyBtnText: { fontSize: 13, fontWeight: '700' },
  receiptRow: { paddingVertical: 9, borderBottomWidth: 1, gap: 3 },
  receiptAction: { fontSize: 13, fontWeight: '700' },
  receiptOutcome: { fontSize: 11, fontWeight: '700' }
});
