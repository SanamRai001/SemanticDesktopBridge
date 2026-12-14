'use strict';
// OAuth-to-MCP session lifecycle manager for Maple's local OAuth 2.1 gateway.
// Handles Gemini Web's observed session churn (fresh Mcp-Session-Id per tool call without
// sending DELETE /mcp) safely: tracks in-flight requests and live SSE connections, evicts
// ONLY genuinely idle sessions, and propagates upstream DELETE /mcp to the local Maple Hub.

const DEFAULT_MAX_SESSIONS = 32;
// 20 minutes: safely spans Gemini Web's multi-turn cached Mcp-Session-Id reuse while
// remaining below hub-http's 30-minute session TTL so the gateway proactively sends
// upstream DELETE /mcp cleanup before the Hub silently drops expired sessions.
const DEFAULT_IDLE_TTL_MS = 20 * 60 * 1000;
const MAX_EVICTED_HISTORY = 256;

function createOAuthSessionManager({
  maxSessions = DEFAULT_MAX_SESSIONS,
  idleTtlMs = DEFAULT_IDLE_TTL_MS,
  onDeleteUpstream = () => Promise.resolve(),
  onEvicted = () => {},
  now = () => Date.now()
} = {}) {
  const sessions = new Map(); // sessionId -> record
  const evictedHistory = new Map(); // sessionId -> { reason, evictedAt } (bounded ring)

  function recordEvictedHistory(sessionId, reason) {
    if (evictedHistory.size >= MAX_EVICTED_HISTORY) {
      const oldest = evictedHistory.keys().next().value;
      if (oldest !== undefined) evictedHistory.delete(oldest);
    }
    evictedHistory.set(sessionId, { reason, evictedAt: now() });
  }

  function destroyEntry(entry, reason, { deleteUpstream = true } = {}) {
    if (entry.cleaningUp) return;
    entry.cleaningUp = true;
    sessions.delete(entry.sessionId);
    recordEvictedHistory(entry.sessionId, reason);
    for (const stream of entry.sseStreams) {
      try { stream.end(); } catch {}
    }
    entry.sseStreams.clear();
    try {
      onEvicted({
        sessionId: entry.sessionId,
        mapleClientId: entry.mapleClientId,
        oauthClientId: entry.oauthClientId,
        familyId: entry.familyId,
        reason
      });
    } catch {}
    if (deleteUpstream) {
      try {
        void Promise.resolve(onDeleteUpstream(entry.sessionId, entry.mapleClientId, entry.mapleClientGeneration)).catch(() => {});
      } catch {}
    }
  }

  function evictIdleSessions({ forceOne = false } = {}) {
    const ts = now();
    let evicted = 0;

    // 1. Evict all sessions past idleTtlMs that have NO in-flight RPCs, NO live SSE streams,
    // and are NOT already undergoing cleanup.
    for (const entry of [...sessions.values()]) {
      if (entry.inFlightCount === 0 && entry.sseStreams.size === 0 && !entry.cleaningUp && (ts - entry.lastActivityAt) > idleTtlMs) {
        destroyEntry(entry, 'idle_ttl_expired');
        evicted += 1;
      }
    }

    if (!forceOne || sessions.size < maxSessions) {
      return evicted;
    }

    // 2. Under capacity pressure, evict the least-recently-used genuinely idle session
    // (NEVER one with inFlightCount > 0, live SSE streams, or active cleanup).
    const idleCandidates = [...sessions.values()]
      .filter(e => e.inFlightCount === 0 && e.sseStreams.size === 0 && !e.cleaningUp)
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt || a.createdAt - b.createdAt);
    if (idleCandidates.length > 0) {
      destroyEntry(idleCandidates[0], 'capacity_lru_eviction');
      return evicted + 1;
    }

    return evicted;
  }

  function ensureCapacity() {
    if (sessions.size >= maxSessions) {
      evictIdleSessions({ forceOne: true });
    }
    return sessions.size < maxSessions;
  }

  function registerSession({ sessionId, mapleClientId, mapleClientGeneration, oauthClientId, familyId }) {
    if (!sessionId || typeof sessionId !== 'string') return false;
    if (!sessions.has(sessionId) && !ensureCapacity()) {
      return false;
    }
    const ts = now();
    evictedHistory.delete(sessionId);
    sessions.set(sessionId, {
      sessionId,
      mapleClientId,
      mapleClientGeneration,
      oauthClientId,
      familyId,
      inFlightCount: 0,
      sseStreams: new Set(),
      cleaningUp: false,
      createdAt: ts,
      lastActivityAt: ts
    });
    return true;
  }

  function getSession(sessionId) {
    return sessions.get(sessionId) || null;
  }

  function beginRequest(sessionId) {
    const entry = sessions.get(sessionId);
    if (!entry) return false;
    entry.inFlightCount += 1;
    entry.lastActivityAt = now();
    return true;
  }

  function endRequest(sessionId) {
    const entry = sessions.get(sessionId);
    if (!entry) return;
    entry.inFlightCount = Math.max(0, entry.inFlightCount - 1);
    entry.lastActivityAt = now();
  }

  function attachSse(sessionId, stream) {
    const entry = sessions.get(sessionId);
    if (!entry) return false;
    entry.sseStreams.add(stream);
    entry.lastActivityAt = now();
    return true;
  }

  function detachSse(sessionId, stream) {
    const entry = sessions.get(sessionId);
    if (!entry) return;
    entry.sseStreams.delete(stream);
    entry.lastActivityAt = now();
  }

  function removeSession(sessionId, reason = 'client_deleted') {
    const entry = sessions.get(sessionId);
    if (!entry) return false;
    destroyEntry(entry, reason, { deleteUpstream: false });
    return true;
  }

  function wasEvicted(sessionId) {
    return typeof sessionId === 'string' && evictedHistory.has(sessionId);
  }

  function revokeByMapleClient(mapleClientId, reason = 'maple_client_revoked') {
    let count = 0;
    for (const entry of [...sessions.values()]) {
      if (entry.mapleClientId === mapleClientId) {
        destroyEntry(entry, reason);
        count += 1;
      }
    }
    return count;
  }

  function revokeByFamily(familyId, reason = 'token_family_revoked') {
    let count = 0;
    for (const entry of [...sessions.values()]) {
      if (entry.familyId === familyId) {
        destroyEntry(entry, reason);
        count += 1;
      }
    }
    return count;
  }

  function revokeByOAuthClient(oauthClientId, reason = 'oauth_client_revoked') {
    let count = 0;
    for (const entry of [...sessions.values()]) {
      if (entry.oauthClientId === oauthClientId) {
        destroyEntry(entry, reason);
        count += 1;
      }
    }
    return count;
  }

  function closeAll() {
    for (const entry of [...sessions.values()]) {
      destroyEntry(entry, 'gateway_shutdown');
    }
  }

  return Object.freeze({
    ensureCapacity,
    registerSession,
    getSession,
    beginRequest,
    endRequest,
    attachSse,
    detachSse,
    removeSession,
    wasEvicted,
    evictIdleSessions,
    revokeByMapleClient,
    revokeByFamily,
    revokeByOAuthClient,
    closeAll,
    getSessionCount: () => sessions.size
  });
}

module.exports = {
  DEFAULT_MAX_SESSIONS,
  DEFAULT_IDLE_TTL_MS,
  createOAuthSessionManager
};
