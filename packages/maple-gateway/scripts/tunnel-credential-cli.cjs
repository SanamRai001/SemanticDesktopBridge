#!/usr/bin/env node
'use strict';
// Owner CLI for the optional tunnel credential store.
//
// Usage:
//   node scripts/tunnel-credential-cli.cjs set [--path <file>]
//   node scripts/tunnel-credential-cli.cjs status [--path <file>]
//   node scripts/tunnel-credential-cli.cjs clear [--path <file>]
//
// `set` reads the credential from stdin only. When stdin is an interactive TTY the input is
// hidden and never echoed. The credential is never accepted as a command-line argument and is
// never printed, logged or returned. This CLI never provisions, rotates or reactivates anything.
const { createTunnelCredentialStore, MAX_SECRET_BYTES } = require('../src/tunnel-credential-store.cjs');

function parseArgv(argv) {
  const tokens = Array.isArray(argv) ? argv.map(String) : [];
  const command = tokens[0] && !tokens[0].startsWith('-') ? tokens[0] : null;
  const valueOf = flag => {
    const idx = tokens.indexOf(flag);
    return idx >= 0 && idx + 1 < tokens.length ? tokens[idx + 1] : null;
  };
  return { command, path: valueOf('--path') };
}

function readSecretFromStdin() {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let settled = false;
    const fail = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    if (!stdin.isTTY) {
      let data = '';
      stdin.setEncoding('utf8');
      stdin.on('data', chunk => {
        data += chunk;
        if (Buffer.byteLength(data, 'utf8') > MAX_SECRET_BYTES + 2) fail(new Error('tunnel_secret_too_long'));
      });
      stdin.once('error', fail);
      stdin.once('end', () => {
        if (settled) return;
        settled = true;
        resolve(data);
      });
      return;
    }

    process.stdout.write('Tunnel API key (hidden, Ctrl+C to cancel): ');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let data = '';
    const cleanup = () => {
      try { stdin.setRawMode(false); } catch {}
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
    };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\u0003') {
          cleanup();
          fail(new Error('cancelled'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          if (settled) return;
          settled = true;
          resolve(data);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (data) {
            data = data.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        data += ch;
        if (Buffer.byteLength(data, 'utf8') > MAX_SECRET_BYTES) {
          cleanup();
          fail(new Error('tunnel_secret_too_long'));
          return;
        }
        process.stdout.write('*');
      }
    };
    stdin.on('data', onData);
  });
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function usage() {
  process.stderr.write(
    'Usage: node scripts/tunnel-credential-cli.cjs <set|status|clear> [--path <file>]\n' +
    'The credential is read from stdin only and never printed.\n'
  );
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgv(argv);
  if (!args.command || ['help', '--help', '-h'].includes(args.command)) {
    usage();
    return args.command ? 0 : 2;
  }

  const store = createTunnelCredentialStore({ storePath: args.path || null });

  if (args.command === 'set') {
    let secret;
    try {
      secret = await readSecretFromStdin();
    } catch (err) {
      process.stderr.write(`tunnel credential not saved: ${err?.message || 'input_failed'}\n`);
      return 1;
    }
    try {
      const res = store.set(secret);
      printJson({ ok: true, path: res.path, updatedAt: res.updatedAt });
      return 0;
    } catch (err) {
      process.stderr.write(`tunnel credential not saved: ${err?.message || 'store_failed'}\n`);
      return 1;
    } finally {
      secret = null;
    }
  }

  if (args.command === 'status') {
    const res = store.status();
    if (res.configured) {
      const readCheck = store.read();
      printJson({
        ok: readCheck.ok,
        configured: true,
        readable: readCheck.ok,
        path: res.path,
        updatedAt: res.updatedAt,
        reason: readCheck.ok ? null : readCheck.reason
      });
      return readCheck.ok ? 0 : 1;
    }
    printJson({ ok: false, configured: false, path: res.path, reason: res.reason });
    return 1;
  }

  if (args.command === 'clear') {
    const res = store.clear();
    printJson(res);
    return res.ok ? 0 : 1;
  }

  usage();
  return 2;
}

if (require.main === module) {
  void main().then(code => process.exit(code), err => {
    process.stderr.write(`tunnel credential command failed: ${err?.message || 'unknown_error'}\n`);
    process.exit(1);
  });
}

module.exports = { main, parseArgv, readSecretFromStdin };
