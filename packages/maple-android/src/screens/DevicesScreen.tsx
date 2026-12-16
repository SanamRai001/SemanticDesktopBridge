import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MapleTheme } from '../theme';
import type { MobileConnectivitySettings, MobileDeviceInfo } from '../services/mapleMobileApi';
import type { StoredPairingConfig } from '../services/offlineCache';

interface DevicesScreenProps {
  theme: MapleTheme;
  pairing: StoredPairingConfig | null;
  deviceStatus: MobileDeviceInfo | null;
  connectivity: MobileConnectivitySettings | null;
  pairingBusy: boolean;
  errorMessage: string | null;
  onPair: (hostUrl: string, code: string, deviceName: string) => void;
  onUnpair: () => void;
  onCheckStatus: () => void;
}

export function DevicesScreen({
  theme,
  pairing,
  deviceStatus,
  connectivity,
  pairingBusy,
  errorMessage,
  onPair,
  onUnpair,
  onCheckStatus
}: DevicesScreenProps) {
  const [hostUrl, setHostUrl] = useState(pairing?.hostUrl || 'http://192.168.1.10:47823');
  const [code, setCode] = useState('');
  const [deviceName, setDeviceName] = useState(pairing?.label || 'Maple Android');
  const [qrPayloadDraft, setQrPayloadDraft] = useState('');
  const [qrFeedback, setQrFeedback] = useState<string | null>(null);

  function handleApplyQrPayload() {
    const raw = qrPayloadDraft.trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { schema?: string; endpoint?: string; code?: string; label?: string };
      if (parsed.schema && parsed.schema !== 'maple.device-pair/1') {
        setQrFeedback('Unrecognized QR payload schema.');
        return;
      }
      if (typeof parsed.endpoint === 'string' && parsed.endpoint.trim()) {
        setHostUrl(parsed.endpoint.trim());
      }
      if (typeof parsed.code === 'string' && parsed.code.trim()) {
        setCode(parsed.code.trim().toUpperCase());
      }
      if (typeof parsed.label === 'string' && parsed.label.trim()) {
        setDeviceName(parsed.label.trim());
      }
      setQrPayloadDraft('');
      setQrFeedback('Applied host URL and single-use pairing code from QR payload.');
    } catch {
      setQrFeedback('Invalid QR pairing JSON. Copy the JSON payload from Maple Control Center.');
    }
  }

  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: theme.bg }]}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View>
        <Text style={[styles.eyebrow, { color: theme.textMuted }]}>CONNECTIVITY & PAIRING</Text>
        <Text style={[styles.title, { color: theme.text }]}>Devices</Text>
      </View>

      {errorMessage ? (
        <View style={[styles.errorBanner, { borderColor: theme.deny, backgroundColor: theme.surface }]}>
          <Text style={[styles.errorText, { color: theme.deny }]}>{errorMessage}</Text>
        </View>
      ) : null}

      {pairing ? (
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.rowBetween}>
            <Text style={[styles.sectionTitle, { color: theme.text }]}>Paired Windows Host</Text>
            <Text style={[styles.statusLabel, { color: deviceStatus ? theme.allow : theme.ask }]}>
              {deviceStatus ? 'CONNECTED' : 'SAVED (OFFLINE)'}
            </Text>
          </View>
          <Text style={[styles.meta, { color: theme.text }]}>{pairing.label}</Text>
          <Text style={[styles.muted, { color: theme.textMuted }]}>Host: {pairing.hostUrl}</Text>
          <Text style={[styles.muted, { color: theme.textMuted }]}>
            Transport: {pairing.transport === 'remote-tunnel' ? 'Opt-In Remote HTTPS' : 'Same Wi-Fi (Local)'}
          </Text>
          <Text style={[styles.muted, { color: theme.textMuted }]}>Device ID: {pairing.deviceId}</Text>
          {connectivity ? (
            <Text style={[styles.muted, { color: theme.textMuted }]}>
              Remote Access Policy: {connectivity.remoteAccessEnabled ? 'Opted-In (Enabled)' : 'Disabled by default'}
            </Text>
          ) : null}
          <View style={styles.actionRow}>
            <Pressable
              onPress={onCheckStatus}
              style={[styles.secondaryBtn, { borderColor: theme.border, backgroundColor: theme.surfaceAlt }]}
            >
              <Text style={[styles.secondaryBtnText, { color: theme.text }]}>Verify Connection</Text>
            </Pressable>
            <Pressable
              onPress={onUnpair}
              style={[styles.secondaryBtn, { borderColor: theme.deny }]}
            >
              <Text style={[styles.secondaryBtnText, { color: theme.deny }]}>Disconnect</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.sectionTitle, { color: theme.text }]}>Pair with Windows Maple Host</Text>
        <Text style={[styles.muted, { color: theme.textMuted }]}>
          Open Maple Control Center → MCP &amp; Integrations → Devices &amp; Mobile to generate a single-use 5-minute pairing code or copy its QR pairing JSON.
        </Text>

        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>QUICK AUTO-FILL FROM QR PAIRING JSON</Text>
        <TextInput
          value={qrPayloadDraft}
          onChangeText={setQrPayloadDraft}
          autoCapitalize="none"
          autoCorrect={false}
          multiline
          placeholder='Paste {"schema":"maple.device-pair/1","code":"MPD-...","endpoint":"http://..."}'
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg, minHeight: 54 }]}
        />
        <Pressable
          disabled={!qrPayloadDraft.trim()}
          onPress={handleApplyQrPayload}
          style={[
            styles.secondaryBtn,
            {
              borderColor: theme.border,
              backgroundColor: theme.surfaceAlt,
              opacity: qrPayloadDraft.trim() ? 1 : 0.5
            }
          ]}
        >
          <Text style={[styles.secondaryBtnText, { color: theme.text }]}>Apply QR Payload</Text>
        </Pressable>
        {qrFeedback ? (
          <Text style={[styles.muted, { color: theme.accent }]}>{qrFeedback}</Text>
        ) : null}

        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>HOST URL (SAME WI-FI OR OPT-IN HTTPS)</Text>
        <TextInput
          value={hostUrl}
          onChangeText={setHostUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://192.168.1.10:47823"
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />

        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>SINGLE-USE PAIRING CODE</Text>
        <TextInput
          value={code}
          onChangeText={setCode}
          autoCapitalize="characters"
          autoCorrect={false}
          placeholder="MPD-XXXXXX-XXXXXX"
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />

        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>DEVICE LABEL</Text>
        <TextInput
          value={deviceName}
          onChangeText={setDeviceName}
          placeholder="Pixel 9 Pro"
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.bg }]}
        />

        <Pressable
          disabled={pairingBusy || !hostUrl.trim() || !code.trim()}
          onPress={() => onPair(hostUrl, code, deviceName)}
          style={[
            styles.primaryBtn,
            { backgroundColor: theme.accent, opacity: pairingBusy || !hostUrl.trim() || !code.trim() ? 0.55 : 1 }
          ]}
        >
          <Text style={[styles.primaryBtnText, { color: theme.accentInk }]}>
            {pairingBusy ? 'Pairing...' : 'Pair This Android Device'}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  eyebrow: { fontSize: 11, fontWeight: '700', letterSpacing: 1.1 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 2 },
  errorBanner: { borderWidth: 1, borderRadius: 6, padding: 12 },
  errorText: { fontSize: 13, fontWeight: '600' },
  card: { borderWidth: 1, borderRadius: 8, padding: 14, gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sectionTitle: { fontSize: 15, fontWeight: '700' },
  statusLabel: { fontSize: 11, fontWeight: '700' },
  meta: { fontSize: 15, fontWeight: '700' },
  muted: { fontSize: 13, lineHeight: 18 },
  fieldLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.7, marginTop: 4 },
  input: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9, fontSize: 14 },
  actionRow: { flexDirection: 'row', gap: 8, marginTop: 6 },
  secondaryBtn: { flex: 1, borderWidth: 1, borderRadius: 6, paddingVertical: 9, alignItems: 'center' },
  secondaryBtnText: { fontSize: 13, fontWeight: '700' },
  primaryBtn: { borderRadius: 6, paddingVertical: 11, alignItems: 'center', marginTop: 6 },
  primaryBtnText: { fontSize: 14, fontWeight: '700' }
});
