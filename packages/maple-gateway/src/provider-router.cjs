'use strict';
// Phase 4.1B Provider Router — explicit selection, priority ordering, health/cooldowns,
// capability checks, bounded retries, safe failover, and strict free/local-first cost policy.
//
// Critical cost policy invariants:
// - Paid provider usage is DISABLED by default ($0 budget).
// - Local/free providers operate without a monetary budget.
// - A failed local/free provider NEVER triggers paid fallback unless the owner explicitly
//   enabled paidUsageEnabled=true, configured monetaryBudgetUsd > 0, has remaining budget,
//   AND explicitly enabled allowPaidFallback=true.
// - Having a stored API key NEVER implies permission to spend money.
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_MAX_DURATION_MS = 60_000;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_PAID_RESERVATION_USD = 0.05;

// Errors where the provider definitely rejected the request BEFORE billing.
const DEFINITELY_NOT_BILLED_ERRORS = new Set([
  'auth_failed',
  'rate_limited',
  'quota_exhausted',
  'invalid_request',
  'model_unavailable',
  'model_required',
  'credential_missing',
  'connection_refused',
  'redirect_blocked',
  'request_cancelled'
]);

function isDefinitelyNotBilled(errorCode) {
  if (!errorCode) return false;
  return DEFINITELY_NOT_BILLED_ERRORS.has(errorCode) || /^dns_rebinding_|^ssrf_|^untrusted_|^https_required/.test(String(errorCode));
}

function isPaidProvider(prov) {
  return prov.pricingTier !== 'local_free' && !prov.isLocal;
}

function hasRequiredCapabilities(adapter, requiredCapabilities = []) {
  if (!adapter || !adapter.capabilities) return false;
  for (const cap of requiredCapabilities) {
    if (adapter.capabilities[cap] !== true) return false;
  }
  return true;
}

function createProviderRouter({
  providerStore,
  adapterRegistry,
  now = () => Date.now(),
  defaultCooldownMs = DEFAULT_COOLDOWN_MS
} = {}) {
  if (!providerStore || typeof providerStore.listProviders !== 'function') {
    throw new TypeError('provider_store_required');
  }
  if (!adapterRegistry || typeof adapterRegistry.getAdapter !== 'function') {
    throw new TypeError('adapter_registry_required');
  }

  const rrCursors = new Map(); // providerId -> next index

  function checkCostPolicyForProvider(prov, costPolicy, { isFallbackFromLocal }) {
    if (!isPaidProvider(prov)) {
      return { allowed: true, reason: null };
    }
    if (!costPolicy.paidUsageEnabled) {
      return { allowed: false, reason: 'paid_usage_disabled' };
    }
    if (costPolicy.monetaryBudgetUsd <= 0 || costPolicy.remainingBudgetUsd <= 0) {
      return { allowed: false, reason: 'paid_budget_exhausted' };
    }
    if (isFallbackFromLocal && !costPolicy.allowPaidFallback) {
      return { allowed: false, reason: 'paid_fallback_not_authorized' };
    }
    return { allowed: true, reason: null };
  }

  function pickEligibleCredentials(prov) {
    const ts = now();
    const eligible = (prov.credentials || []).filter(c =>
      c.enabled &&
      c.status !== 'invalid' &&
      c.status !== 'disabled' &&
      c.status !== 'revoked' &&
      (!c.cooldownUntil || ts >= c.cooldownUntil)
    );
    if (eligible.length === 0) return [];
    const sorted = [...eligible].sort((a, b) => a.priority - b.priority);
    if (prov.selectionStrategy === 'round_robin') {
      const start = (rrCursors.get(prov.providerId) || 0) % sorted.length;
      rrCursors.set(prov.providerId, (start + 1) % sorted.length);
      return [...sorted.slice(start), ...sorted.slice(0, start)];
    }
    return sorted;
  }

  function selectCandidates({ providerId = null, requiredCapabilities = [], allowFallback = true } = {}) {
    const listed = providerStore.listProviders();
    const costPolicy = listed.costPolicy;
    const enabled = listed.providers.filter(p => p.enabled);

    let ordered = [...enabled].sort((a, b) => (a.priority - b.priority) || (a.createdAt - b.createdAt));
    let requestedIsLocal = false;

    if (providerId) {
      const explicit = enabled.find(p => p.providerId === providerId);
      if (!explicit) {
        return { candidates: [], blockedReasons: ['requested_provider_not_found_or_disabled'], costPolicy };
      }
      requestedIsLocal = !isPaidProvider(explicit);
      ordered = allowFallback
        ? [explicit, ...ordered.filter(p => p.providerId !== providerId)]
        : [explicit];
    } else if (ordered.length > 0) {
      requestedIsLocal = !isPaidProvider(ordered[0]);
    }

    const candidates = [];
    const blockedReasons = [];

    for (let i = 0; i < ordered.length; i++) {
      const prov = ordered[i];
      const adapter = adapterRegistry.getAdapter(prov.kind);
      if (!adapter) {
        blockedReasons.push(`${prov.name}:adapter_missing`);
        continue;
      }
      if (!hasRequiredCapabilities(adapter, requiredCapabilities)) {
        blockedReasons.push(`${prov.name}:capability_mismatch`);
        continue;
      }
      const isFallbackFromLocal = i > 0 && requestedIsLocal && isPaidProvider(prov);
      const costCheck = checkCostPolicyForProvider(prov, costPolicy, { isFallbackFromLocal });
      if (!costCheck.allowed) {
        blockedReasons.push(`${prov.name}:${costCheck.reason}`);
        // If the caller explicitly requested this provider and it is blocked by cost policy,
        // fail closed rather than silently switching to another provider.
        if (providerId && prov.providerId === providerId) {
          return { candidates: [], blockedReasons, costPolicy };
        }
        continue;
      }
      candidates.push({ provider: prov, adapter, isFallbackFromLocal });
    }

    return { candidates, blockedReasons, costPolicy };
  }

  async function executeCompletion({
    providerId = null,
    model = null,
    messages = [],
    maxTokens = 1024,
    maxCallCostUsd = DEFAULT_PAID_RESERVATION_USD,
    timeoutMs = 15_000,
    maxRetries = DEFAULT_MAX_RETRIES,
    maxDurationMs = DEFAULT_MAX_DURATION_MS,
    signal = null,
    requiredCapabilities = [],
    allowFallback = true
  } = {}) {
    const startedAt = now();
    const boundedRetries = Math.max(0, Math.min(Number(maxRetries) || 0, 5));
    const { candidates, blockedReasons } = selectCandidates({ providerId, requiredCapabilities, allowFallback });

    if (candidates.length === 0) {
      const costBlocked = blockedReasons.find(r => r.includes('paid_usage_disabled') || r.includes('paid_budget_exhausted') || r.includes('paid_fallback_not_authorized')) || null;
      return {
        ok: false,
        providerId: null,
        providerKind: null,
        model: null,
        credentialId: null,
        assistantText: '',
        usage: null,
        costUsd: null,
        failoverHistory: [],
        blockedReasons,
        errorCode: costBlocked ? costBlocked.split(':').pop() : 'no_eligible_provider',
        safeMessage: costBlocked
          ? `Blocked by Maple cost policy (${costBlocked}). Enable paid provider usage and set a budget in Providers settings.`
          : `No eligible provider available (${blockedReasons.join(', ') || 'none configured'}).`
      };
    }

    const failoverHistory = [];
    let attempts = 0;
    const maxTotalAttempts = boundedRetries + 1;

    for (const { provider, adapter, isFallbackFromLocal } of candidates) {
      if (signal?.aborted || (now() - startedAt) >= maxDurationMs) {
        return {
          ok: false,
          providerId: provider.providerId,
          providerKind: provider.kind,
          model: model || provider.defaultModel,
          credentialId: null,
          assistantText: '',
          usage: null,
          costUsd: null,
          failoverHistory,
          blockedReasons,
          errorCode: signal?.aborted ? 'request_cancelled' : 'max_duration_exceeded',
          safeMessage: signal?.aborted ? 'Request was cancelled.' : 'Execution time budget exceeded.'
        };
      }

      const resolvedModel = (providerId && provider.providerId === providerId && model) ? model : (provider.defaultModel || model);
      const paid = isPaidProvider(provider);

      if (!provider.requiresApiKey) {
        if (attempts >= maxTotalAttempts) break;
        attempts += 1;
        const remainingMs = Math.max(100, Math.min(timeoutMs, maxDurationMs - (now() - startedAt)));
        const res = await adapter.completeTurn({
          baseUrl: provider.baseUrl,
          model: resolvedModel,
          messages,
          maxTokens,
          timeoutMs: remainingMs,
          signal
        });
        if (res.ok) {
          return {
            ...res,
            providerId: provider.providerId,
            providerKind: provider.kind,
            model: resolvedModel,
            credentialId: null,
            failoverHistory,
            blockedReasons
          };
        }
        failoverHistory.push({ providerId: provider.providerId, providerKind: provider.kind, credentialId: null, errorCode: res.errorCode });
        if (res.errorCode === 'request_cancelled' || res.errorCode === 'invalid_request') {
          return {
            ...res,
            providerId: provider.providerId,
            providerKind: provider.kind,
            model: resolvedModel,
            credentialId: null,
            failoverHistory,
            blockedReasons
          };
        }
        continue;
      }

      // Credential-pool provider
      const creds = pickEligibleCredentials(provider);
      if (creds.length === 0) {
        failoverHistory.push({ providerId: provider.providerId, providerKind: provider.kind, credentialId: null, errorCode: 'no_eligible_credentials' });
        continue;
      }

      for (const cred of creds) {
        if (attempts >= maxTotalAttempts) break;
        if (signal?.aborted || (now() - startedAt) >= maxDurationMs) break;
        attempts += 1;

        let secret;
        try {
          secret = providerStore.resolveCredentialSecret(provider.providerId, cred.credentialId);
        } catch (err) {
          failoverHistory.push({ providerId: provider.providerId, providerKind: provider.kind, credentialId: cred.credentialId, errorCode: err?.message || 'credential_unavailable' });
          continue;
        }

        // Atomically reserve paid budget BEFORE sending any paid outbound request.
        let reservation = null;
        if (paid) {
          reservation = providerStore.reservePaidBudget({
            providerId: provider.providerId,
            reserveAmountUsd: maxCallCostUsd,
            isFallbackFromLocal
          });
          if (!reservation.ok) {
            blockedReasons.push(`${provider.name}:${reservation.reason}`);
            return {
              ok: false,
              providerId: provider.providerId,
              providerKind: provider.kind,
              model: resolvedModel,
              credentialId: cred.credentialId,
              assistantText: '',
              usage: null,
              costUsd: null,
              failoverHistory,
              blockedReasons,
              errorCode: reservation.reason,
              safeMessage: `Blocked by Maple cost policy (${reservation.reason}).`
            };
          }
        }

        const remainingMs = Math.max(100, Math.min(timeoutMs, maxDurationMs - (now() - startedAt)));
        let res;
        try {
          res = await adapter.completeTurn({
            baseUrl: provider.baseUrl,
            apiKey: secret,
            model: resolvedModel,
            messages,
            maxTokens,
            timeoutMs: remainingMs,
            signal
          });
        } catch (err) {
          res = { ok: false, assistantText: '', toolCalls: [], finishReason: 'error', usage: null, costUsd: null, errorCode: err?.code || 'network_error', safeMessage: 'Provider request failed.' };
        }

        if (res.ok) {
          let reconciliation = null;
          if (reservation) {
            try {
              reconciliation = providerStore.reconcilePaidReservation(reservation.reservationId, {
                outcome: 'succeeded',
                reportedCostUsd: res.costUsd
              });
            } catch {
              // Fail honestly: reservation remains on disk protecting remaining budget.
              return {
                ok: false,
                providerId: provider.providerId,
                providerKind: provider.kind,
                model: resolvedModel,
                credentialId: cred.credentialId,
                assistantText: res.assistantText,
                usage: res.usage,
                costUsd: res.costUsd,
                failoverHistory,
                blockedReasons,
                errorCode: 'accounting_persistence_failed',
                safeMessage: 'Provider call succeeded, but persisting spend reconciliation failed; budget reservation remains held conservatively.'
              };
            }
          }
          try { providerStore.recordCredentialOutcome(provider.providerId, cred.credentialId, { ok: true }); } catch {}
          return {
            ...res,
            chargedUsd: reconciliation ? reconciliation.chargedUsd : 0,
            accountingMode: reconciliation ? reconciliation.accountingMode : 'free_local',
            providerId: provider.providerId,
            providerKind: provider.kind,
            model: resolvedModel,
            credentialId: cred.credentialId,
            failoverHistory,
            blockedReasons
          };
        }

        const notBilled = isDefinitelyNotBilled(res.errorCode);
        if (reservation) {
          try {
            providerStore.reconcilePaidReservation(reservation.reservationId, {
              outcome: notBilled ? 'not_billed' : 'uncertain'
            });
          } catch {}
        }

        const isAuthFail = res.errorCode === 'auth_failed';
        const isRateLimit = res.errorCode === 'rate_limited';
        const cooldownMs = isRateLimit ? (res.retryAfterMs || defaultCooldownMs) : (res.errorCode === 'provider_error' ? 10_000 : null);
        try {
          providerStore.recordCredentialOutcome(provider.providerId, cred.credentialId, {
            ok: false,
            errorCode: res.errorCode,
            markInvalid: isAuthFail,
            rateLimited: isRateLimit,
            cooldownUntil: cooldownMs ? now() + cooldownMs : null
          });
        } catch {}

        failoverHistory.push({ providerId: provider.providerId, providerKind: provider.kind, credentialId: cred.credentialId, errorCode: res.errorCode });

        // Do NOT blindly retry a potentially billed paid request (e.g., timeout after send),
        // and do NOT wastefully rotate through every key on invalid_request or cancellation.
        if (res.errorCode === 'invalid_request' || res.errorCode === 'request_cancelled' || (paid && !notBilled)) {
          return {
            ...res,
            providerId: provider.providerId,
            providerKind: provider.kind,
            model: resolvedModel,
            credentialId: cred.credentialId,
            failoverHistory,
            blockedReasons
          };
        }
      }
    }

    const last = failoverHistory[failoverHistory.length - 1] || null;
    const costBlocked = blockedReasons.find(r => r.includes('paid_usage_disabled') || r.includes('paid_budget_exhausted') || r.includes('paid_fallback_not_authorized')) || null;
    return {
      ok: false,
      providerId: last?.providerId || null,
      providerKind: last?.providerKind || null,
      model: model || null,
      credentialId: last?.credentialId || null,
      assistantText: '',
      usage: null,
      costUsd: null,
      failoverHistory,
      blockedReasons,
      errorCode: last?.errorCode || 'all_providers_failed',
      safeMessage: costBlocked
        ? `All eligible local/free providers failed (${last?.errorCode || 'unavailable'}); paid fallback is blocked by cost policy (${costBlocked}).`
        : `All eligible providers failed (${last?.errorCode || 'unavailable'}).`
    };
  }

  return Object.freeze({
    selectCandidates,
    executeCompletion
  });
}

module.exports = {
  DEFAULT_MAX_RETRIES,
  DEFAULT_MAX_DURATION_MS,
  DEFAULT_COOLDOWN_MS,
  isPaidProvider,
  createProviderRouter
};
