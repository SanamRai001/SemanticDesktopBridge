#!/usr/bin/env node
'use strict';
// Standalone loopback runner for testing `freefall-windows` with Maple's Freefall bridge.
//
// Terminal 1:
//   node packages/maple-gateway/scripts/freefall-bridge-cli.cjs --port 8765
// Terminal 2 (safe dry-run first):
//   freefall-windows.exe --brain ws://127.0.0.1:8765/v1/session --mode dry-run --private notepad
//
// Interactive commands: status | state | ax [app] | windows | quit

const readline = require('node:readline');
const { createFreefallBridge } = require('../src/adapters/freefall-bridge.cjs');

const idx = process.argv.indexOf('--port');
const port = idx >= 0 && process.argv[idx + 1] ? Number(process.argv[idx + 1]) : 8765;

(async () => {
  const bridge = createFreefallBridge({
    host: '127.0.0.1',
    port: Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 8765,
    onLog: msg => console.log(msg),
    onEvent: ev => {
      if (ev.type === 'session.created') {
        console.log('[Freefall CLI] Connected session:', JSON.stringify(ev.meta));
      } else if (ev.type === 'screen_frame') {
        process.stdout.write(`\r[Freefall CLI] frame #${ev.seq} (${ev.sizeBytes} bytes)   `);
      }
    }
  });

  const info = await bridge.start();
  console.log(`[Freefall CLI] Maple bridge listening on ${info.url}`);
  console.log(`[Freefall CLI] Run: freefall-windows.exe --brain ${info.url} --mode dry-run --private notepad`);
  console.log('[Freefall CLI] Commands: status | state | ax [app] | windows | quit');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const shutdown = async () => {
    rl.close();
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  rl.on('line', async line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      if (trimmed === 'quit' || trimmed === 'exit') {
        await shutdown();
      } else if (trimmed === 'status') {
        console.log(JSON.stringify(bridge.getStatus(), null, 2));
      } else if (trimmed === 'state') {
        console.log(JSON.stringify(bridge.getStatus().state, null, 2));
      } else if (trimmed === 'windows') {
        console.log(JSON.stringify(await bridge.queryAx({ windowsOnly: true }), null, 2));
      } else if (trimmed === 'ax' || trimmed.startsWith('ax ')) {
        const app = trimmed.slice(2).trim() || null;
        console.log(JSON.stringify(await bridge.queryAx({ app }), null, 2));
      } else {
        console.log('Unknown command. Try: status | state | ax [app] | windows | quit');
      }
    } catch (err) {
      console.log('[Freefall CLI] Error:', err?.message || err);
    }
  });
})().catch(err => {
  console.error('[Freefall CLI] Startup failed:', err?.message || err);
  process.exit(1);
});
