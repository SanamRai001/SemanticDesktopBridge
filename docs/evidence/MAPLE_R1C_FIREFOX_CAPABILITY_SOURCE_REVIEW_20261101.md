# Maple R1C — Firefox tab-control source-gap assessment (no installation)

**Date:** 2026-11-01 | **Mode:** public source/docs only; no PC browser inspection, code execution, new service, extension or Python installation.
**Topology:** ChatGPT Web → Desktop Commander Remote → Maple.
**Existing baseline:** managed Playwright Chromium identity [R1A](MAPLE_REUSE_R1_BROWSER_20261101.md), WinApp native owned-window identity [R1B](MAPLE_R1B_WINAPP_SESSION_20261101.md), prior Windows-MCP comparison [M0.5](M05_DECISION.md).

## The problem being tested

Maple must **identify the exact existing Firefox tab** a user has authorized, preserve it across desktop/window focus changes, and never open a duplicate window when identification fails. Firefox browser window PID/HWND/start is **not** a tab/session identifier. DOM visibility, a YouTube URL, a title or an OS media session count do not establish playback, autoplay or tab ownership.

## Actual Windows-MCP source: what is implemented

| Source | Verified behavior | Consequence for Maple |
|---|---|---|
| [`src/windows_mcp/tree/ia2.py`](https://github.com/CursorTouch/Windows-MCP/blob/main/src/windows_mcp/tree/ia2.py) | Gets an MSAA/IAccessible object for a Firefox **window handle** using `AccessibleObjectFromWindow(hwnd, OBJID_CLIENT,...)`; traverses visible document descendants; skips invisible/offscreen trees, including inactive tabs | A genuine **active-page accessibility** capability worth considering when WinApp UIA cannot expose Firefox web content. **No persistent tab ID, browser context or cross-window tab-selection contract established** |
| [`src/windows_mcp/tree/service.py`](https://github.com/CursorTouch/Windows-MCP/blob/main/src/windows_mcp/tree/service.py) | Builds state from active/other window handles, can take `use_dom`; resets cached DOM on every capture and emits nodes/metadata; may traverse multiple windows | A broad snapshot is not exact scoped `find(tabId)`. A separate trusted HWND/PID/start and tab-selection attestation would still be necessary |
| [`src/windows_mcp/tools/snapshot.py`](https://github.com/CursorTouch/Windows-MCP/blob/main/src/windows_mcp/tools/snapshot.py) | `Snapshot` offers `use_dom`, `use_vision`, `region`, tree selection; **default** description is full desktop | Plugin-level `readOnlyHint` is an annotation, **not an application/window privacy filter**. A generic snapshot may disclose other open apps or page contents |
| [`tests/test_tree_ia2.py`](https://github.com/CursorTouch/Windows-MCP/blob/main/tests/test_tree_ia2.py) | Tests pure Python IA2 walker helpers with mocks. Its own header says **live Firefox COM traversal is manual/integration testing**, not covered there | Treat runtime accuracy/latency/tab focus as **UNKNOWN**; do not claim source support is measured support |
| [`pyproject.toml`](https://github.com/CursorTouch/Windows-MCP/blob/main/pyproject.toml) | At review, release metadata `version=0.8.8`, `requires-python >=3.14`; dependency set includes comtypes, pywin32, FastMCP and posthog | Existing Windows machine has Python **3.13.7** and `uv`. An isolated Python 3.14 environment, license/telemetry/config review and owner approval would be needed for a runtime trial |
| [Prior Maple M0.5](M05_DECISION.md) | Source-vs-PyPI no-control option mismatch was observed; three broad snapshots reached 500-element cap and took **13.4–20.1 s** on a fixture | These do **not** measure the optimized Firefox `use_dom` path, but disprove assumptions that all Windows-MCP observation modes are fast. Do not repeat a broad benchmark without an identified gap |

## Criticisms and option comparison

1. **Active document is not exact tab identity.** An accessibility walk may return a page's links and text but does not mint a browser-owned tab identifier, prove the tab remains selected, or distinguish two tabs with the same title/URL after they change. A tab-target loss must return `NOT_FOUND/HANDOFF`, never open a new window or guess.
2. **Risk of overbroad reads.** Snapshot defaults and IA2 traversal may include substantial personal page data; the IA2 walker defines up to 30,000 nodes in the active subtree before its own cap. Maple requires explicit permitted process/window, minimum relevant fields, locally enforced redaction, hard time budget and no screenshots by default.
3. **Source support is not live proof.** Tests are mostly mock IA2 helpers; Firefox multi-window behavior, tab switch, browser restart, COM stalls and latency remain unverified in Maple.
4. **Installation and default exposure are not free.** The package includes powerful shell, filesystem, registry and input tools, plus HTTP/service startup options; do not expose those to ChatGPT just to read one Firefox page. A read-only tool registration and no-control mode must be reviewed **at an exact pinned version**, including the M0.5 PyPI/source mismatch.
5. **Firefox itself offers a more precise primitive** for exact tab identity: Mozilla's supported [WebExtensions tabs API](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs) exposes `Tab.id` and [`tabs.query`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/query) with permission constraints. [`activeTab`](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/permissions#activetab_permission) can avoid broad all-sites access after a user gesture; [native messaging](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Native_messaging) provides an official JSON bridge to a local host, but requires an installed extension and native host manifest. **Not installed or designed yet**. Browser tab IDs do not by themselves authorize actions and may change across restarts.

## Reuse decision after source inspection

**Windows-MCP Firefox IA2: REFERENCE / CONDITIONAL FALLBACK, not adopted.** It provides an accessible **visible-page tree**, which is useful for scoped content discovery, but **does not solve exact, durable Firefox-tab identity** in Maple's current workflow. There is no justification yet to install Python 3.14 or a second desktop server on the daily-driver PC.

**Firefox WebExtension + optional native messaging: HIGHER-FIDELITY IDENTITY CANDIDATE, RESEARCH ONLY.** It would use a browser-owned tab ID after an explicit user selection, restricted origin/permission, and communicate a small sanitized status to a local bridge if a real task justified the extension. Needs owner review of browser permissions, install/uninstall, trusted boundary, tab-close/restart semantics and a tested read-only user journey before adding code.

**No new server/extension/daemon introduced. No personal Firefox tab inspected.** Static source evidence does not prove YouTube autoplay, audio output, playback control or P4 owner grants.

## Next gate and minimal acceptance

R1C **source-only gate DONE**. Do not automatically execute the optional Windows-MCP runtime experiment. If the user later approves a browser integration trial, first validate a **disposable Firefox profile and local static page** with one window, two tabs, focus change, tab close/reopen and duplicate-title cases. Require exact browser-owned selected tab identity, no unrelated profile read, zero wrong-target observations/actions, no duplicate windows, origin/permission bounds, negative states, ≥10 equivalent samples, output bytes, p50/p95 and end-to-end bridge cost. If the provider exposes only active-window content without exact tab identity, reject it as the session adapter.

**Maple's next mandatory release work remains R2/P4 independently restricted action host and trusted consent/recovery.** Narrow read-only owner-task features can proceed without enabling general `act`. Do not interpret either an extension or an IA2 UI tree as an authorization service.
