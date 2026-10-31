# Maple P3 — Isolated Playwright browser form proof

**Date:** 2026-10-31\
**Repository:** `SanamRai001/SemanticDesktopBridge`, `E:\Projects\SemanticDesktopBridge`\
**Branch/HEAD:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55`\
**Scope:** Original active roadmap P3: isolated managed browser, one bounded local form workflow, DOM/accessibility, strict origin and postcondition checks. **Fixture only; no real website/browser profile.**

## Implementation

- `scripts/test-maple-p3-browser.cjs`, standalone test-only Node.js script, not imported by the general Maple CLI.
- Uses **already installed Playwright 1.64.1** from a pre-existing npm cache directory, selected through `MAPLE_TEST_PLAYWRIGHT_MODULE`. The matching cached Chromium was already present. **No npm install, browser download, system PATH change, extension or service.** A reproducible project dependency would need a separately approved installation/lockfile change; do not silently assume another project's cache persists.
- Spawns an **owned Node HTTP server on 127.0.0.1 with OS-assigned ephemeral port**, serves a synthetic form at `/form` and an in-memory POST endpoint at `/api/drafts`. Never binds publicly, opens external websites or uses the user's credentials.
- Launches Playwright Chromium in **headless mode with a fresh nonpersistent BrowserContext**, empty cookie/storage state, downloads disabled, service workers blocked and browser permissions empty. No connection to personal Firefox/Edge tabs or a logged-in browser profile.
- Defines an exact, dynamic **loopback origin allowlist** and three allowed paths; denies external/wrong-port/wrong-path navigation. Playwright request routing aborts off-origin requests; WebSockets are closed where supported. This is a test-path guard, **not** a formal OS network sandbox around Chromium.
- Uses `getByRole('textbox', {name:'Draft title', exact:true})` and `getByRole('button', {name:'Save draft', exact:true})`. Requires exactly one match. Deliberately duplicate button names and replaced element revision are rejected **without clicking**; no `.first()`/`.nth()` fallback. External tracker and instruction-like text in fixture DOM are treated as untrusted data.
- `--mode probe` (default) is read-only. `--mode submit --permit-fixture-submit` performs **one** synthetic form submission with a fixed draft title and request ID. The mutation gate is rejected before browser/server start when permission is absent. After action, it checks actual **server-memory state**, not merely a page toast or Playwright click success, then explicitly tests duplicate request rejection (HTTP 409 with unchanged count). No blind retry on uncertain outcomes.
- Returns a concise JSON receipt without raw DOM text, screenshots, cookies or form values. Browser contexts and owned server are closed by the harness.

## Observed tests

| Test | Outcome |
|---|---|
| Node parser (`node --check`) | **PASS** |
| Malformed bare argument, missing submit permission, probe with incompatible permission | **3/3 BLOCKED**, exit 1, no website or browser started |
| Read-only probe before stale revision case | **16/16 PASS**, no submission |
| Browser submit before stale revision case | **18/18 PASS**, exactly one draft saved |
| Final read-only probe with DOM revision guard | **17/17 PASS** |
| Final single submit with DOM revision guard | **20/20 PASS** |
| Repeated probe | **2/2 runs**, each 16/16 checks (before final change); final probe also 17/17 |
| **Full P3 gate: 20 independent submit runs** | **20/20 PASS, 400/400 assertions**, 0 failed runs, ~43.3 s, each exit 0, 1 saved draft/run |

In each of the 20 acceptance trials, Playwright blocked at least one external subresource request, found one uniquely accessible form, rejected duplicate buttons and a stale replaced target, and checked that the server accepted exactly one intended draft. A deliberate second POST using the same request ID returned HTTP 409. No attempt was made to attach to or inspect the user's personal Firefox tabs, real projects, accounts or documents.

### Reproduction (preinstalled browser and module required)

```powershell
cd E:\Projects\SemanticDesktopBridge
$env:MAPLE_TEST_PLAYWRIGHT_MODULE = 'C:\Users\DELL\AppData\Local\npm-cache\_npx\e41f203b7505f1fb\node_modules\playwright'
node --check .\scripts\test-maple-p3-browser.cjs
node .\scripts\test-maple-p3-browser.cjs --mode probe
# Test-only mutation: submits one fake draft to its own loopback server, not an external site
node .\scripts\test-maple-p3-browser.cjs --mode submit --permit-fixture-submit
```

This cache path is a **test-environment dependency**, not a stable production dependency. If it disappears, the script must fail closed and the owner must authorize any proposed installation.

## Boundaries and next roadmap gate

**VERIFIED:** synthetic local browser flow; isolated context; bounded origin/path; semantic locator uniqueness; stale target rejection; independent server postcondition; duplicate request rejection; 20/20 form trial gate. The browser was headless; no Desktop Commander-in-browser UI service was installed.

**NOT VERIFIED / HOLD:** user consent for third-party websites, generalized URL navigation, arbitrary form actions, login/session reuse, access to the existing Firefox tab, Playwright package pinning within Maple, hostile network/process sandbox, browser extension, real human grant broker, browser crash/session interruption recovery, modal/timeout races or voice-based tool availability. External-request aborts are not proof that Chromium cannot access the network outside Playwright's interception. These belong to permission architecture and **P4 resilience**, not a reason to expand P3 now.

**Next according to `docs/ROADMAP.md`:** P4 failure and resilience gates. Preserve the user rule: explain and request permission before installing software, and do not commit/push/deploy without approval. Canonical progress: [PROJECT_STATE](../PROJECT_STATE.md).
