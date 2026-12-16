'use strict';
// Phase 6 (F8) — Control API routes for Reusable Capability Packages, Guarded Voice Dispatch,
// Visual Fallback & Desktop App Profiles. All routes run behind owner session + CSRF boundary.
const { scrubSecrets } = require('../provider-credential-store.cjs');

function createPhase6RouteHandler({
  capabilityPackageManager = null,
  evolutionCapabilities = null,
  sendJson,
  readBoundedJson,
  maxBodyBytes = 512 * 1024
}) {
  async function readJson(req, res) {
    try {
      return await readBoundedJson(req, maxBodyBytes);
    } catch (err) {
      sendJson(res, err?.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: err?.message || 'invalid_json' });
      return null;
    }
  }

  async function handleOwnerRoute(req, res, urlObj) {
    const p = urlObj.pathname;
    if (!p.startsWith('/api/v1/f8/')) return false;
    const method = (req.method || 'GET').toUpperCase();

    if (p === '/api/v1/f8/packages' && method === 'GET') {
      if (!capabilityPackageManager) { sendJson(res, 503, { error: 'capability_packages_unavailable' }); return true; }
      sendJson(res, 200, { ok: true, ...capabilityPackageManager.listPackages() });
      return true;
    }

    if (p === '/api/v1/f8/packages/export' && method === 'POST') {
      if (!capabilityPackageManager) { sendJson(res, 503, { error: 'capability_packages_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const exported = capabilityPackageManager.exportPackage(body);
        sendJson(res, 200, { ok: true, ...exported });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'package_export_failed') });
      }
      return true;
    }

    if (p === '/api/v1/f8/packages/preview' && method === 'POST') {
      if (!capabilityPackageManager) { sendJson(res, 503, { error: 'capability_packages_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const preview = capabilityPackageManager.previewPackage(body);
        sendJson(res, 200, { ok: true, preview });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'package_preview_failed') });
      }
      return true;
    }

    if (p === '/api/v1/f8/packages/import' && method === 'POST') {
      if (!capabilityPackageManager) { sendJson(res, 503, { error: 'capability_packages_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const imported = capabilityPackageManager.importPackage(body);
        sendJson(res, 201, { ok: true, ...imported });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'package_import_failed') });
      }
      return true;
    }

    if (p === '/api/v1/f8/evolution' && method === 'GET') {
      if (!evolutionCapabilities) { sendJson(res, 503, { error: 'evolution_capabilities_unavailable' }); return true; }
      sendJson(res, 200, { ok: true, evolution: evolutionCapabilities.getEvolutionStatus() });
      return true;
    }

    if (p === '/api/v1/f8/voice/parse' && method === 'POST') {
      if (!evolutionCapabilities) { sendJson(res, 503, { error: 'evolution_capabilities_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const parsed = typeof evolutionCapabilities.parseVoiceCommandSmart === 'function'
          ? await evolutionCapabilities.parseVoiceCommandSmart({ transcript: body.transcript, useProvider: body.useProvider !== false })
          : evolutionCapabilities.parseVoiceCommand({ transcript: body.transcript });
        sendJson(res, 200, { ok: true, ...parsed });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'voice_parse_failed') });
      }
      return true;
    }

    if (p === '/api/v1/f8/voice/execute' && method === 'POST') {
      if (!evolutionCapabilities) { sendJson(res, 503, { error: 'evolution_capabilities_unavailable' }); return true; }
      const body = await readJson(req, res);
      if (!body) return true;
      try {
        const result = await evolutionCapabilities.executeVoiceIntent({
          intent: body.intent,
          confirmed: body.confirmed === true
        });
        sendJson(res, result.status === 'WAITING_APPROVAL' ? 202 : 200, { ok: true, ...result });
      } catch (err) {
        sendJson(res, 400, { error: scrubSecrets(err?.message || 'voice_execute_failed') });
      }
      return true;
    }

    sendJson(res, 404, { error: 'f8_route_not_found' });
    return true;
  }

  return { handleOwnerRoute };
}

module.exports = {
  createPhase6RouteHandler
};
