import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MapleTheme } from '../theme';
import type { MobileDailySummary } from '../services/mapleMobileApi';
import type { MobileWorkspaceSnapshot, MobileWorkspaceTask } from '../services/offlineCache';

interface TodayScreenProps {
  theme: MapleTheme;
  workspace: MobileWorkspaceSnapshot;
  summary: MobileDailySummary | null;
  connected: boolean;
  syncing: boolean;
  onAddTask: (title: string) => void;
  onToggleTask: (taskId: string) => void;
  onSyncNow: () => void;
}

export function TodayScreen({
  theme,
  workspace,
  summary,
  connected,
  syncing,
  onAddTask,
  onToggleTask,
  onSyncNow
}: TodayScreenProps) {
  const [draftTitle, setDraftTitle] = useState('');
  const openTasks = workspace.tasks.filter(t => t.status !== 'done');
  const doneTasks = workspace.tasks.filter(t => t.status === 'done');

  function handleSubmit() {
    const clean = draftTitle.trim();
    if (!clean) return;
    onAddTask(clean);
    setDraftTitle('');
  }

  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: theme.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.headerRow}>
        <View>
          <Text style={[styles.eyebrow, { color: theme.textMuted }]}>MY MAPLE</Text>
          <Text style={[styles.title, { color: theme.text }]}>Today</Text>
        </View>
        <Pressable
          onPress={onSyncNow}
          disabled={!connected || syncing}
          style={[
            styles.button,
            {
              backgroundColor: connected ? theme.surface : theme.surfaceAlt,
              borderColor: theme.border,
              opacity: !connected || syncing ? 0.6 : 1
            }
          ]}
        >
          <Text style={[styles.buttonText, { color: theme.text }]}>
            {syncing ? 'Syncing...' : connected ? 'Sync Host' : 'Offline Cache'}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.kpiGrid, { borderColor: theme.border, backgroundColor: theme.surface }]}>
        <View style={styles.kpiCell}>
          <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>OPEN TASKS</Text>
          <Text style={[styles.kpiValue, { color: theme.text }]}>{summary?.openTasks ?? openTasks.length}</Text>
        </View>
        <View style={[styles.kpiCell, { borderLeftWidth: 1, borderColor: theme.border }]}>
          <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>COMPLETED</Text>
          <Text style={[styles.kpiValue, { color: theme.allow }]}>{summary?.completedTasks ?? doneTasks.length}</Text>
        </View>
        <View style={[styles.kpiCell, { borderLeftWidth: 1, borderColor: theme.border }]}>
          <Text style={[styles.kpiLabel, { color: theme.textMuted }]}>HABITS</Text>
          <Text style={[styles.kpiValue, { color: theme.text }]}>{workspace.habits.length}</Text>
        </View>
      </View>

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Quick Capture</Text>
        <View style={styles.captureRow}>
          <TextInput
            value={draftTitle}
            onChangeText={setDraftTitle}
            placeholder="Add a task (saved offline, syncs when connected)"
            placeholderTextColor={theme.textMuted}
            onSubmitEditing={handleSubmit}
            style={[
              styles.input,
              {
                color: theme.text,
                borderColor: theme.border,
                backgroundColor: theme.bg
              }
            ]}
          />
          <Pressable
            onPress={handleSubmit}
            style={[styles.primaryBtn, { backgroundColor: theme.accent }]}
          >
            <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>Add</Text>
          </Pressable>
        </View>
      </View>

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Tasks ({openTasks.length} open)</Text>
        {workspace.tasks.length === 0 ? (
          <Text style={[styles.emptyText, { color: theme.textMuted }]}>
            No tasks captured yet. Add one above or sync with your Windows Maple host.
          </Text>
        ) : (
          workspace.tasks.slice(0, 25).map((task: MobileWorkspaceTask) => {
            const isDone = task.status === 'done';
            return (
              <Pressable
                key={task.id}
                onPress={() => onToggleTask(task.id)}
                style={[styles.taskRow, { borderBottomColor: theme.border }]}
              >
                <View
                  style={[
                    styles.checkbox,
                    {
                      borderColor: isDone ? theme.allow : theme.border,
                      backgroundColor: isDone ? theme.allow : 'transparent'
                    }
                  ]}
                >
                  {isDone ? <Text style={styles.checkmark}>✓</Text> : null}
                </View>
                <View style={styles.taskBody}>
                  <Text
                    style={[
                      styles.taskTitle,
                      {
                        color: isDone ? theme.textMuted : theme.text,
                        textDecorationLine: isDone ? 'line-through' : 'none'
                      }
                    ]}
                  >
                    {task.title}
                  </Text>
                  <Text style={[styles.taskMeta, { color: theme.textMuted }]}>
                    {task.priority.toUpperCase()} {task.dueDate ? `· Due ${task.dueDate}` : ''}
                  </Text>
                </View>
              </Pressable>
            );
          })
        )}
      </View>

      {summary && summary.highlights.length > 0 ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.text }]}>Daily Highlights</Text>
          {summary.highlights.map((item, idx) => (
            <Text key={idx} style={[styles.highlightItem, { color: theme.textMuted }]}>
              — {item}
            </Text>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 2 },
  button: { paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderRadius: 6 },
  buttonText: { fontSize: 13, fontWeight: '600' },
  kpiGrid: { flexDirection: 'row', borderWidth: 1, borderRadius: 8 },
  kpiCell: { flex: 1, padding: 12 },
  kpiLabel: { fontSize: 10, fontWeight: '700', letterSpacing: 0.8 },
  kpiValue: { fontSize: 22, fontWeight: '700', marginTop: 4 },
  card: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  captureRow: { flexDirection: 'row', gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14 },
  primaryBtn: { paddingHorizontal: 14, justifyContent: 'center', borderRadius: 6 },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  emptyText: { fontSize: 13, lineHeight: 19 },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderBottomWidth: 1 },
  checkbox: { width: 20, height: 20, borderRadius: 4, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  checkmark: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  taskBody: { flex: 1 },
  taskTitle: { fontSize: 14, fontWeight: '600' },
  taskMeta: { fontSize: 11, marginTop: 2 },
  highlightItem: { fontSize: 13, lineHeight: 19 }
});
