// Typed client for the supervisor-owned lifecycle endpoint (Phase 4).
//
// Requests go through the Vite /supervisor proxy. The proxy injects the server-side lifecycle
// token; browser code never sees or stores it. All mutations are explicit and Stop/Restart/
// Shutdown send {"confirm":true} only after the owner confirms in the UI.
export type LifecycleLevelState = 'RUNNING' | 'STARTING' | 'STOPPING' | 'STOPPED' | 'RECOVERING' | 'DEGRADED' | 'FAILED' | 'DISABLED' | 'UNKNOWN';

export interface SupervisorLifecycleState {
  generatedAtMs: number;
  supervisor: { state: LifecycleLevelState; pid: number; startedAtMs: number; alive: boolean };
  gateway: {
    state: LifecycleLevelState;
    reason: string | null;
    pid: number | null;
    port: number | null;
    startedAtMs: number | null;
    readyAtMs: number | null;
    recoveryAttempts: number;
  };
  nativeChild: { pid: number | null; state: LifecycleLevelState };
  controlCenter: { enabled: boolean; state: LifecycleLevelState; pid: number | null; port: number | null };
  tunnel: { enabled: boolean; state: LifecycleLevelState; pid: number | null };
  transition: { id: string; action: string; startedAtMs: number } | null;
}

export interface LifecycleStatusResponse {
  ok: boolean;
  action: 'status';
  decision: 'reported';
  state: SupervisorLifecycleState;
}

export interface LifecycleActionResponse {
  ok: boolean;
  action: 'start' | 'stop' | 'restart' | 'full-restart' | 'shutdown';
  decision: string;
  transitionId: string | null;
  state?: SupervisorLifecycleState;
  reauthenticationRequired?: boolean;
  outcome?: {
    graceful?: boolean;
    hubGraceful?: boolean;
    hubAcked?: boolean;
    hubExitCode?: number | null;
    childPid?: number | null;
    childOrphaned?: boolean;
    tunnelStopped?: boolean;
    uiStopped?: boolean;
  };
}

// F4: a lifecycle notice must follow the server's actual decision. `info` is the only kind that
// may read as success; degraded/unconfirmed outcomes are warnings or errors.
export type LifecycleNoticeKind = 'info' | 'warn' | 'error';

export interface LifecycleNotice {
  kind: LifecycleNoticeKind;
  message: string;
}

export interface LifecycleErrorBody {
  ok: false;
  action?: string;
  decision?: string;
  code?: string;
  error?: string;
}

export class LifecycleApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function lifecycleRequest<T>(method: 'GET' | 'POST', path: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: string | undefined;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
    headers['X-Maple-Lifecycle'] = '1';
    body = JSON.stringify({ confirm: true });
  }
  const res = await fetch(path, { method, headers, body, credentials: 'omit', cache: 'no-store' });
  const text = await res.text();
  let data: unknown = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  const record = (data && typeof data === 'object') ? data as Record<string, unknown> : {};
  if (!res.ok) {
    const code = typeof record.code === 'string'
      ? record.code
      : typeof record.error === 'string' ? record.error : `http_${res.status}`;
    throw new LifecycleApiError(res.status, code);
  }
  return record as T;
}

export const supervisorApi = {
  getStatus() {
    return lifecycleRequest<LifecycleStatusResponse>('GET', '/supervisor/lifecycle/status');
  },
  start() {
    // Start does not need the confirmation body. The proxy still supplies the lifecycle header.
    return fetch('/supervisor/lifecycle/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Maple-Lifecycle': '1', Accept: 'application/json' },
      body: '{}',
      credentials: 'omit',
      cache: 'no-store'
    }).then(async res => {
      const text = await res.text();
      let data: Record<string, unknown> = {};
      try { data = text ? JSON.parse(text) : {}; } catch {}
      if (!res.ok) {
        // The proxy reports its own failures as {ok:false,error}; the supervisor uses {ok:false,code}.
        // Extract both so a 504 lifecycle_upstream_timeout is not degraded to http_504.
        const code = typeof data.code === 'string'
          ? data.code
          : typeof data.error === 'string' ? data.error : `http_${res.status}`;
        throw new LifecycleApiError(res.status, code);
      }
      return data as unknown as LifecycleActionResponse;
    });
  },
  stop() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/stop');
  },
  restart() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/restart');
  },
  fullRestart() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/full-restart');
  },
  startTunnel() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/tunnel-start');
  },
  stopTunnel() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/tunnel-stop');
  },
  shutdown() {
    return lifecycleRequest<LifecycleActionResponse>('POST', '/supervisor/lifecycle/shutdown');
  }
};

export function lifecycleActionMessage(err: unknown): string {
  if (err instanceof LifecycleApiError) {
    switch (err.code) {
      case 'gateway_already_running':
        return 'The Gateway is already running.';
      case 'lifecycle_transition_in_progress':
        return 'Another lifecycle operation is still in progress. Wait for it to finish.';
      case 'port_in_use':
        return 'A required Maple port is already in use. Nothing was killed; resolve the port conflict first.';
      case 'lifecycle_upstream_timeout':
        return 'The supervisor may still be completing the operation. Check the current runtime state before retrying.';
      case 'supervisor_unavailable':
        return 'The supervisor lifecycle endpoint is unavailable. Start Maple from the launcher.';
      case 'unauthorized':
      case 'token_missing':
      case 'supervisor_auth_failed':
        return 'The lifecycle endpoint rejected this session. Restart Maple from the launcher.';
      case 'confirmation_required':
        return 'This operation requires explicit confirmation.';
      default:
        return `Lifecycle operation failed (${err.code}).`;
    }
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

const SUCCESS_DECISION: Record<LifecycleActionResponse['action'], string> = {
  start: 'started',
  stop: 'stopped',
  restart: 'restarted',
  'full-restart': 'restarting',
  shutdown: 'stopped'
};

// F4: derive the notice from the server decision (and, for start/restart, the resulting Gateway
// state). Never return a success notice for a degraded, unconfirmed, or unrecognised outcome.
export function lifecycleOutcomeNotice(
  action: LifecycleActionResponse['action'],
  decision: string,
  successMessage: string,
  gatewayState?: string | null
): LifecycleNotice {
  if (decision === 'already_stopped') {
    return { kind: 'info', message: 'The Gateway was already stopped.' };
  }
  if (decision === 'stop_unconfirmed') {
    return action === 'shutdown'
      ? {
        kind: 'error',
        message: 'Maple shutdown could not be confirmed. A Maple process may still be running; check Task Manager or start Maple again from the launcher.'
      }
      : {
        kind: 'warn',
        message: 'The Gateway stop could not be confirmed. A Maple process may still be running; verify the Gateway state before starting it again.'
      };
  }
  const degraded = gatewayState === 'DEGRADED' || gatewayState === 'FAILED';
  if (decision === 'degraded' || (degraded && (action === 'start' || action === 'restart'))) {
    return {
      kind: 'warn',
      message: action === 'restart'
        ? 'The Gateway restarted in a degraded state. Its native execution child is not running; check the logs.'
        : 'The Gateway started in a degraded state. Its native execution child is not running; check the logs.'
    };
  }
  if (decision === SUCCESS_DECISION[action]) {
    return { kind: 'info', message: successMessage };
  }
  return {
    kind: 'warn',
    message: `The ${action} request returned an unrecognised outcome (${decision}). Verify the Gateway state before continuing.`
  };
}

export function lifecycleFailureNotice(err: unknown): LifecycleNotice {
  return { kind: 'error', message: lifecycleActionMessage(err) };
}
