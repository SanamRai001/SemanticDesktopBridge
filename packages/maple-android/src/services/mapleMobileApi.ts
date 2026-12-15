import type { MobileWorkspaceSnapshot } from './offlineCache';

export interface MobileDeviceInfo {
  deviceId: string;
  label: string;
  platform: string;
  transport: 'local-wifi' | 'remote-tunnel';
  scopes: string[];
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface MobileConnectivitySettings {
  localWifiEnabled: boolean;
  remoteAccessEnabled: boolean;
  remoteRelayUrl: string | null;
  requireApprovalForRemoteMutations: boolean;
}

export interface MobileApprovalCard {
  approvalId: string;
  title: string;
  summary: string;
  tool: string;
  riskRank: number;
  target: string;
  requestedBy: string;
  status: 'pending' | 'approved' | 'denied';
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

export interface MobileReceiptEntry {
  receiptId: string;
  timestamp: string;
  action: string;
  tool?: string;
  outcome: string;
  summary?: string;
}

export interface MobileDailySummary {
  date: string;
  openTasks: number;
  completedTasks: number;
  highPriorityTasks: number;
  activeHabits: number;
  pendingReminders: number;
  highlights: string[];
}

export class MapleMobileApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function normalizeHostUrl(hostUrl: string): string {
  const trimmed = hostUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^/\s]+/i.test(trimmed)) {
    throw new MapleMobileApiError(400, 'invalid_host_url');
  }
  return trimmed;
}

async function mobileFetch<T>(
  hostUrl: string,
  path: string,
  options: { method?: string; token?: string | null; body?: unknown } = {}
): Promise<T> {
  const base = normalizeHostUrl(hostUrl);
  const headers: Record<string, string> = {
    Accept: 'application/json'
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${base}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }
  if (!response.ok) {
    const code = typeof parsed.error === 'string' ? parsed.error : `http_${response.status}`;
    throw new MapleMobileApiError(response.status, code);
  }
  return parsed as T;
}

export const mapleMobileApi = {
  pairDevice(hostUrl: string, code: string, deviceName: string) {
    return mobileFetch<{
      ok: boolean;
      device: MobileDeviceInfo;
      deviceToken: string;
    }>(hostUrl, '/api/v1/mobile/pair', {
      method: 'POST',
      body: { code: code.trim().toUpperCase(), deviceName: deviceName.trim() }
    });
  },

  getDeviceStatus(hostUrl: string, token: string) {
    return mobileFetch<{
      ok: boolean;
      device: MobileDeviceInfo;
      connectivity: MobileConnectivitySettings;
    }>(hostUrl, '/api/v1/mobile/device', { token });
  },

  getToday(hostUrl: string, token: string) {
    return mobileFetch<{
      ok: boolean;
      workspace: MobileWorkspaceSnapshot;
      summary: MobileDailySummary;
    }>(hostUrl, '/api/v1/mobile/today', { token });
  },

  syncToday(hostUrl: string, token: string, snapshot: MobileWorkspaceSnapshot) {
    return mobileFetch<{
      ok: boolean;
      workspace: MobileWorkspaceSnapshot;
      merged: boolean;
    }>(hostUrl, '/api/v1/mobile/today/sync', {
      method: 'POST',
      token,
      body: { snapshot }
    });
  },

  askHost(
    hostUrl: string,
    token: string,
    payload: {
      prompt: string;
      agentId: 'terminal' | 'browser' | 'desktop';
      action: string;
      args?: Record<string, unknown>;
    }
  ) {
    return mobileFetch<{
      ok: boolean;
      status: string;
      message?: string;
      approval?: MobileApprovalCard;
      result?: Record<string, unknown>;
      receiptId?: string | null;
    }>(hostUrl, '/api/v1/mobile/ask', {
      method: 'POST',
      token,
      body: payload
    });
  },

  getActivity(hostUrl: string, token: string) {
    return mobileFetch<{
      ok: boolean;
      pendingApprovals: MobileApprovalCard[];
      approvals: MobileApprovalCard[];
      receipts: MobileReceiptEntry[];
    }>(hostUrl, '/api/v1/mobile/activity', { token });
  },

  resolveApproval(
    hostUrl: string,
    token: string,
    approvalId: string,
    decision: 'approved' | 'denied',
    note?: string
  ) {
    return mobileFetch<{
      ok: boolean;
      approval: MobileApprovalCard;
    }>(hostUrl, `/api/v1/mobile/approvals/${encodeURIComponent(approvalId)}/resolve`, {
      method: 'POST',
      token,
      body: { decision, note: note || '' }
    });
  }
};
