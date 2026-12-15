import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// Deliberately import only Vite plugins here. Gateway middlewares are loaded lazily inside
// configureServer so this config stays evaluable without Node built-ins or a module loader.

const rawControlPort = process.env.MAPLE_CONTROL_PORT;
const parsedControlPort = rawControlPort !== undefined ? Number.parseInt(rawControlPort, 10) : 47823;
const controlPort = Number.isInteger(parsedControlPort) && parsedControlPort >= 1 && parsedControlPort <= 65535
  ? parsedControlPort
  : 47823;

const parsedUiPort = Number.parseInt(process.env.MAPLE_UI_PORT || '3000', 10);
const uiPort = Number.isInteger(parsedUiPort) && parsedUiPort >= 1 && parsedUiPort <= 65535 ? parsedUiPort : 3000;

const parsedLifecyclePort = Number.parseInt(process.env.MAPLE_LIFECYCLE_PORT || '47824', 10);
const lifecyclePort = Number.isInteger(parsedLifecyclePort) && parsedLifecyclePort >= 1 && parsedLifecyclePort <= 65535
  ? parsedLifecyclePort
  : 47824;

function joinPath(base: string, ...parts: string[]): string {
  const separator = /^[A-Za-z]:/.test(base) || base.includes('\\') ? '\\' : '/';
  return [base.replace(/[\\/]+$/, ''), ...parts].join(separator);
}

function parsePreviewHostOrigin(): { hosts: string[]; origins: string[] } {
  const hosts: string[] = [];
  const origins: string[] = [];
  for (const raw of [process.env.APP_URL, process.env.SHARED_APP_URL]) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      if (u.host && !hosts.includes(u.host)) hosts.push(u.host);
      if (u.origin && !origins.includes(u.origin)) origins.push(u.origin);
    } catch {}
  }
  return { hosts, origins };
}

const previewAllowlist = parsePreviewHostOrigin();

// Server-side only: the lifecycle token is read from this owner-only file by the proxy.
const lifecycleTokenPath = process.env.MAPLE_LIFECYCLE_TOKEN_FILE
  || joinPath(process.env.LOCALAPPDATA || process.env.TMPDIR || '', 'Maple', 'bridge', 'handover-unified', 'supervisor-control.token');

// React Fast Refresh injects inline scripts in dev, so 'unsafe-inline' is required for scripts.
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data:",
  "font-src 'self' data: https://fonts.gstatic.com",
  `connect-src 'self' ws: wss: ws://127.0.0.1:${uiPort}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

function mapleGatewayDevPlugin(): Plugin {
  return {
    name: 'maple-gateway-dev-bridge',
    async configureServer(server) {
      const { createRequire } = await import('node:module');
      const { fileURLToPath } = await import('node:url');
      const path = await import('node:path');
      const configDir = path.dirname(fileURLToPath(import.meta.url));
      const requireCjs = createRequire(path.join(configDir, '__maple_vite_config__.js'));

      // 1. Mount supervisor lifecycle proxy (allow configured preview host alongside strict 127.0.0.1)
      const gatewayProxyPath = path.resolve(configDir, '..', 'maple-gateway', 'src', 'lifecycle-proxy.cjs');
      const { createLifecycleProxyMiddleware } = requireCjs(gatewayProxyPath);
      server.middlewares.use(createLifecycleProxyMiddleware({
        lifecyclePort,
        lifecycleHost: '127.0.0.1',
        uiPort,
        extraAllowedHosts: previewAllowlist.hosts,
        extraAllowedOrigins: previewAllowlist.origins,
        tokenPath: lifecycleTokenPath
      }) as never);

      // 2. If no external Maple Hub is running on 127.0.0.1:<controlPort>, boot Maple's real
      //    loopback Control API modules automatically so dev/preview sessions work end-to-end.
      try {
        const devGatewayPath = path.resolve(configDir, '..', 'maple-gateway', 'src', 'dev-embedded-gateway.cjs');
        const { ensureEmbeddedDevGateway } = requireCjs(devGatewayPath);
        const repoRoot = path.resolve(configDir, '..', '..');
        const gw = await ensureEmbeddedDevGateway({
          controlPort,
          uiPort,
          workspaceRoot: repoRoot,
          extraAllowedOrigins: previewAllowlist.origins
        });
        server.httpServer?.once('close', () => {
          void gw.close?.();
        });
      } catch (err) {
        server.config.logger.warn(`[maple] embedded dev gateway skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
}

export default defineConfig({
  plugins: [react(), mapleGatewayDevPlugin()],
  server: {
    host: '0.0.0.0',
    port: uiPort,
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR !== 'true',
    headers: {
      'Content-Security-Policy': contentSecurityPolicy,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    },
    proxy: {
      '/api/v1': {
        target: `http://127.0.0.1:${controlPort}`,
        changeOrigin: true,
        configure: proxy => {
          proxy.on('proxyReq', (proxyReq, req) => {
            const incomingOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
            const isHttps = incomingOrigin.startsWith('https://')
              || String(req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
            if (isHttps) {
              proxyReq.setHeader('x-forwarded-proto', 'https');
            }
            if (incomingOrigin) {
              proxyReq.setHeader('origin', `http://127.0.0.1:${controlPort}`);
            }
          });
        }
      }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
