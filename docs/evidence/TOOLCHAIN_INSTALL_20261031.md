# Maple tooling installation — approved portable CLIs and pinned browser test dependency

**Date:** 2026-10-31\
**Owner approval:** explicit request to install `rg`, `fd`, `jq` as portable user-local tools and pin Playwright 1.64.1 for Maple, then continue the existing P4 roadmap.\
**Repository:** `E:\Projects\SemanticDesktopBridge`, branch `feat/m1b-semantic-identity-20261030`, base HEAD `fb99c89dd855a68f313af7b607231e9bd026fc55`. Earlier uncommitted work preserved.

## Portable official releases (Windows x86_64)

| Program | Version | Official GitHub repository | Official release asset SHA-256 | Local location |
|---|---|---|---|---|
| ripgrep (`rg`) | 15.2.0 | [BurntSushi/ripgrep](https://github.com/BurntSushi/ripgrep/releases/tag/15.2.0) | `71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5` | `%LOCALAPPDATA%\Maple\tools\ripgrep\v15.2.0\rg.exe` |
| fd (`fd`) | 10.5.0 | [sharkdp/fd](https://github.com/sharkdp/fd/releases/tag/v10.5.0) | `a227701b8551c35a9931d9f6da75503cf86d88e182d71fb849a70864c5d57cd7` | `%LOCALAPPDATA%\Maple\tools\fd\v10.5.0\fd.exe` |
| jq (`jq`) | 1.8.2 | [jqlang/jq](https://github.com/jqlang/jq/releases/tag/jq-1.8.2) | `a6fc67fedaf9128a3309a1e2ebb8b986aeccf70122ee46d2cb4849e423f0c627` | `%LOCALAPPDATA%\Maple\tools\jq\v1.8.2\jq.exe` |

Each pinned official GitHub release asset was downloaded from its release URL. Actual file byte size and SHA-256 matched the corresponding published release API metadata **before** extraction/install, and the installed executable passed `--version`. These are official-release checksum comparisons, **not** an assertion that the executables have a Microsoft Authenticode signature. No package manager, admin rights, system/user PATH change, service, scheduled task or Firefox extension. Temporary download/extraction directories were removed.

Convenience helper: `scripts/use-maple-tools.ps1`. Dot-source **in a single PowerShell process** to prepend the three pinned tool directories to that process's PATH without permanent changes:

```powershell
. .\scripts\use-maple-tools.ps1
rg -n 'P4' .\docs\ROADMAP.md
fd 'test-maple-p4' .\scripts
'{"status":"ok"}' | jq -r '.status'
```

**Harness correction:** initial dot-source helper leaked a variable named `$root` into the caller's scope and misdirected a smoke test. It was corrected to wrap private variables in an invoked child scriptblock. Subsequent smoke tests confirmed `rg` search, `fd` discovery, `jq` parsing and caller-variable preservation.

## Reproducible Playwright tooling

- `tools/browser/package.json` pins **exactly `playwright: 1.64.1`** as a private dev dependency, with `tools/browser/package-lock.json` (npm lockfile v3).
- npm registry package `playwright@1.64.1` integrity in lockfile: `sha512-HCrVhHr5QQuwYoswEUGTb7gGp522yflbv/ST8nF4sFWGuLjQCt17Q/EubpGGSNKYn1tsTCPZxqHhHCfVURu7UA==`.
- Installed in `tools/browser/node_modules` using `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`, npm `--ignore-scripts --no-audit --no-fund --save-exact`; package install exit 0, two npm packages added. Existing local Chromium `chromium-1248` was reused; browser binary presence verified. Nothing added to global npm or Windows PATH.
- `scripts/test-maple-p3-browser.cjs` now defaults to Maple's pinned `tools/browser/node_modules/playwright`, with optional explicitly selected `MAPLE_TEST_PLAYWRIGHT_MODULE` test override and exact version guard. The P3 read-only probe **17/17** and test-only submit **20/20** passed after pinning without any environment override.
- Prior PowerShell 5.1 `ConvertFrom-Json` command failed to parse npm lockfile's empty-string package key; Node `require(package-lock.json)` verified version, npm lockfile integrity and cached browser successfully. This was a verification helper limitation, **not an installation failure**.

Reinstall the same exact dependency without downloading browser binaries (only if independently approved in a future environment):

```powershell
cd E:\Projects\SemanticDesktopBridge\tools\browser
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
npm ci --ignore-scripts --no-audit --no-fund
```

This command is **not** a blanket authorization for unattended future installations. Browser binary reuse is machine-specific and must be tested. `node_modules` is ignored by the repository's existing `.gitignore`. No additional CLIs or browser extensions were installed.

## Safe removal

Removing the versioned `%LOCALAPPDATA%\Maple\tools\ripgrep\v15.2.0`, `fd\v10.5.0` and `jq\v1.8.2` folders (after confirming no process is using them) uninstalls those portable binaries. Removing the explicitly owned `tools/browser/node_modules` drops the local npm installation without changing the lockfile. Do **not** remove the shared Chromium cache: other projects may depend on it. Do not delete folders without separate user approval.
