# P0B — Microsoft WinApp CLI vs SDB read-only UIA benchmark

**Date:** 2026-10-31
**Type:** disposable Windows GUI fixtures only; **no mouse/keyboard or application mutation**
**Repo/HEAD:** `feat/m1b-semantic-identity-20261030` / `fb99c89dd855a68f313af7b607231e9bd026fc55` (uncommitted docs/tests preserved)
**Platform:** Windows 11 Home, build 26200, AMD64, interactive Session 1
**Outcome:** read-only upstream comparison **completed**, but not equal semantic coverage and **not authorization for UI actions**.

## Installation provenance and scope

- Owner explicitly approved Microsoft WinApp CLI installation and set the rule: explain any useful installation and **ask permission before installing**. This approval covered WinApp CLI only, not additional packages or real input.
- Microsoft's official `microsoft/winappCli` GitHub release `v0.7.1` (2026-10-01), non-prerelease, source release tag commit `e3cd0b94f3e7b776ac51ba0564f4908094e979b5`.
- Official `winappcli-x64.zip` (99,013,508 bytes) downloaded and verified against release API digest `sha256:d925d1e32cdc320b6d271f653fd2cd3c05b5d7558deb20d1b548bead77900fcf`. Extracted `winapp.exe` passed Authenticode (`Valid`, Microsoft Corporation); executable version `0.7.1`.
- Portable destination: `%LOCALAPPDATA%\Maple\tools\winappcli\v0.7.1\winapp.exe`; no PATH update, package manager install, admin/UAC, network listener, WinApp service or repository dependency change. WinGet was unavailable, so official portable ZIP was used.
- The CLI announced anonymous-usage telemetry on first `--version` invocation. Benchmark calls set `WINAPP_CLI_TELEMETRY_OPTOUT=1` (no claim about earlier CLI startup). No other software was installed.
- References: https://github.com/microsoft/winappCli/releases/tag/v0.7.1 ; https://github.com/microsoft/winappCli/blob/main/docs/ui-automation.md .

## Reproducibility and sampling

- Fixtures: owned `tests/fixtures/semantic-wpf-window.ps1` and `tests/fixtures/semantic-window.ps1` (WinForms), each with two synthetic `Demo Action` buttons and a dummy password value.
- Launch disposable fixture, wait until its **specific form class** and PID/HWND are actually foreground. Do not auto-focus the owner's real apps. For each observation, retain exact PID/HWND/process start for SDB and use the same HWND for WinApp `-w`.
- SDB read: `scripts/observe-ui.ps1 -MaxDepth 3 -MaxNodes 70 -TimeoutMs 10000` plus expected process ID, handle and start ticks.
- WinApp read: `winapp ui inspect -w <fixture-HWND> --depth 3 --json` (no screenshot, `get-value`, input or full desktop listing).
- Five successful inspection samples per tool and per fixture. An earlier attempt `--quiet --json` failed with CLI argument validation and **is excluded** from all successful measurements; this combination is invalid in v0.7.1.
- Raw UI JSON was handled locally and not sent into ChatGPT. Only elapsed duration, output byte count, role/node counts and the dummy-password detection flag were emitted. No dummy password value appeared in sampled raw output.

## Results: five successful trials each

| Fixture | Adapter | Successful | Nodes | Buttons | Exact synthetic buttons | Approx JSON bytes | Median elapsed | Sample 95th percentile* |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| WPF | SDB native UIA wrapper | 5/5 | 10 | 2 | 2 | 2,895–2,897 | 4,469 ms | 5,968 ms |
| WPF | WinApp CLI v0.7.1 | 5/5 | 16 | 5 | 2 | 7,735 | 1,118 ms | 1,171 ms |
| WinForms | SDB native UIA wrapper | 5/5 | 5 | 0 | 0 | 1,780–1,781 | 4,205 ms | 6,332 ms |
| WinForms | WinApp CLI v0.7.1 | 5/5 | 11 | 5 | 2 | 5,541 | 819 ms | 1,215 ms |

* With just five samples, the nearest-rank 95th percentile is simply the largest observation. These are exploratory numbers, **not** stable performance benchmarks; process startup, default outputs, tree coverage and payload sizes differ. SDB's 70-node cap and privacy policy are not equivalent to WinApp's richer output.

### Selector ambiguity proof

With `winapp ui search "Demo Action" -w <fixture-HWND> --json`:
- WPF returned **4** broad matches: **2 Text** and **2 Button**. Typed exact Button matches: **2**.
- WinForms returned **2** matches, both Buttons. Typed exact Button matches: **2**.
- WinApp did not silently choose between the duplicate controls. Future Maple `find` must require typed exact selectors and report AMBIGUOUS whenever more than one candidate remains; never select the first search match or trust a stale slug.

## Interpretation and decision

**VERIFIED:** The upstream WinApp CLI exposes actual WinForms Button elements that SDB's managed UIA client projected as `Pane` on the same machine. WPF works in both. WinApp returned richer UI tree metadata, lower sampled latency and larger JSON; no dummy password value was observed. This does **not** prove privacy equivalence or universal app compatibility.

**RECOMMENDATION:** Use WinApp CLI as the first candidate for semantic Windows inspection/actions **behind a Maple-owned narrow CLI policy/serializer**. Preserve the SDB bounded observer as a privacy-focused read-only fallback and regression reference. Do **not** implement a custom UIA role-inference engine or send WinApp raw trees to ChatGPT by default. For input, require separate P1 dry-run grants and P2 reversible fixture trials.

**Still NOT RUN:** real UI input, Photoshop/CapCut, browser/Firefox tab control, standalone Maple action facade, privilege/lock-screen cases, WinApp provider hang recovery and user-approval enforcement. Full cross-framework SDB M1-B suite remains **PARTIAL** (WPF 10/10 in three prior runs, WinForms 8/10), rather than being re-labeled PASS by upstream results.

**Next gate:** P1 read-only `inspect/find` adapter facade, field allowlist, bounded output/time, fresh exact process/window identity, ambiguity and prompt-injection rejection tests. No application mutation until explicit approval.
