# M0.5 upstream Windows-MCP comparison

**Date:** 2026-10-30
**Status:** real read-only local `stdio` integration benchmark; limited and non-equivalent scope
**Upstream repository:** https://github.com/CursorTouch/Windows-MCP
**License:** MIT, per upstream `LICENSE.md` / `pyproject.toml`.
**Pinned source revision tested:** `66690fdbccc08d9688a430d4a84be75349eacd33` (main at review time).
**Package metadata version:** `windows-mcp==0.8.8`. Do **not** assume this tag/version identifies identical source to the PyPI wheel.

## Capabilities verified from current source

- Desktop `Snapshot` (UIA tree, optional image, optional DOM; `use_vision=False` supports no screenshot).
- Optional `region`, `display` and `use_ui_tree` settings.
- `WaitFor` conditional controls, mouse/keyboard and multi-edit/select operations.
- Browser DOM handling for Chrome/Edge/Firefox according to upstream README; **not runtime verified here**.
- `stdio`, SSE and streamable HTTP transport; only `stdio` tested.
- CLI `--tools` allows limited tool exposure; selected `Snapshot` produced exposed tool list `ControlStatus`, `Snapshot`.
- Current source supports `--no-control`, which skips physical input monitor according to `desktop/control.py:start()`.
- Telemetry is enabled by default in the source unless `ANONYMIZED_TELEMETRY=false`; disabled for test.

## Isolated environment and installation

A Python 3.14.7 managed runtime and venv were installed **only under E:**, in gitignored `artifacts/m05`:

- `artifacts/m05/uv-python` — managed CPython 3.14.7.
- `artifacts/m05/upstream-venv` — isolated package environment.
- `artifacts/m05/uv-cache` — isolated dependency cache.
- A private local `read-only-config.toml` set `control.enabled=false`.
- Server run was one-shot local `stdio`, **not** `windows-mcp install` (which creates a persistent logon task); no HTTP listener started.
- Client set `ANONYMIZED_TELEMETRY=false`, `WINDOWS_MCP_CONTROL=false`, exposed only `Snapshot`, and used `--no-control`.
- Source-pinned version was installed after detecting a safety incompatibility in the PyPI package.

### Safety-relevant package discrepancy

An initial installation from PyPI `windows-mcp==0.8.8` **did not expose `--no-control`**, although the current GitHub source at the pinned commit does. The PyPI distribution's `__main__.py` contained `controller.start()` with no `--no-control` switch. That attempted MCP startup was rejected by Click **before** the server initialized. It was not used for a desktop snapshot. Its CLI `--help` also failed on the device's `cp932` console with a `UnicodeEncodeError` (not a UIA issue). We therefore replaced the isolated package with a commit-pinned build from upstream and verified the flag.

**Action for packaging:** do not select a package solely by version number. Audit the actual installed files/flags, pin an exact upstream commit, and test safe defaults before any distribution.

## Read-only runtime benchmark

Test fixture: Windows Forms disposable window, bounds locally measured `[616,348,1304,673]` (old position; fixture was relaunched before test), no personal data. The client requested:

```json
{"use_vision":false,"use_dom":false,"use_ui_tree":true,"region":[616,348,1304,673]}
```

Only aggregate counts and times were printed; the upstream MCP client's raw returned UI text was **not printed, stored, or sent** as part of benchmark output.

| Sample | Snapshot latency | Text bytes returned | Image parts | MCP error |
|---|---:|---:|---:|---|
| 1 | 20,086 ms | 2,120 | 0 | No |
| 2 | 13,447 ms | 2,307 | 0 | No |
| 3 | 15,478 ms | 2,307 | 0 | No |

**Median:** 15,478 ms. **Startup + all three calls:** 54,790 ms. `list_tools` returned `ControlStatus`, `Snapshot`; no Click/Type/Shell/PowerShell tools were exposed in this session.

The server logged: `[Tree] Capture truncated at 500 elements (limit=500)` during these region-constrained requests. This indicates the current observation path performed substantially wider traversal than our four-control fixture, despite supplying a region. The exact UI tree and user-content were not exported to the research output, and its collection scope must be investigated before using it in privacy-sensitive workflows.

### Comparison caveat — NOT apples to apples

The SDB native probe inspected **only the foreground window**, while the Windows-MCP tool did a broader desktop capture and yielded different output formats. The numbers are valid for these tested configurations, **not** a claim that one library is 300x faster under equivalent observation scope. Upstream also exposes capabilities SDB lacks (affordances, DOM, input control). Output byte totals are not comparable semantic-information coverage measurements.

## Security and suitability assessment

- **Positive:** existing mature input tools, conditional waits, browser DOM modes, limited tool exposure, stdio transport, documented control coordinator and takeover safeguards.
- **Issues for SDB:** read-only startup uses more dependencies; default source control/telemetry settings require explicit opt-out; published package/source option mismatch; a region did not prevent 500-element traversal in this experiment; slow tree capture for the tested fixture.
- **Recommendation:** **do not make Windows-MCP the default SDB observation provider yet**. Keep it available as a potential later adapter after strict app scope, version, privacy, latency and policy are verified. Do not copy code or fork just to emulate its existing automation library.

## Reproduction notes

Read-only disposable benchmark scripts and isolated packages are intentionally kept locally under ignored `artifacts/m05`. They are **not** part of the public repository code. To reproduce, use a disposable test UI, the exact source revision, `--transport stdio --no-control --tools Snapshot` and telemetry disabled; return counts/size/time only, never raw desktop state.

After testing, no upstream MCP Python process remained active and the synthetic test windows had auto-closed. No scheduled task or public listener was created by the test.

## Sources

- https://github.com/CursorTouch/Windows-MCP/tree/66690fdbccc08d9688a430d4a84be75349eacd33
- https://github.com/CursorTouch/Windows-MCP/blob/66690fdbccc08d9688a430d4a84be75349eacd33/src/windows_mcp/tools/snapshot.py
- https://github.com/CursorTouch/Windows-MCP/blob/66690fdbccc08d9688a430d4a84be75349eacd33/src/windows_mcp/__main__.py
- https://github.com/CursorTouch/Windows-MCP/blob/66690fdbccc08d9688a430d4a84be75349eacd33/src/windows_mcp/desktop/control.py
