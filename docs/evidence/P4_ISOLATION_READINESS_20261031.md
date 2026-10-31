# P4 isolation readiness — Windows host review

**Date:** 2026-10-31\
**Repo:** `E:\Projects\SemanticDesktopBridge`\
**Branch/HEAD inspected:** `feat/m1b-semantic-identity-20261030` / `fb99c89`\
**Activity:** read-only host capability inspection and architecture recommendation; **no installation, feature enablement, VM creation, reboot, privilege elevation or desktop input**.

## Observed host facts

| Property | Actual observation | Interpretation |
|---|---|---|
| Windows OS | `Microsoft Windows 11 Home`, version `25H2`, build `26200`, x64; EditionID `Core` | Windows Sandbox unsupported by this edition |
| RAM | 15.7 GiB installed, 2.5 GiB available at inspection | Avoid heavy second interactive Windows environment while the host is in use |
| CPU | 12 logical processors | CPU count alone is not the bottleneck |
| Free disk | C: 16.4 GiB; D: 71.1 GiB; E: 14.2 GiB | A full Windows test VM needs storage headroom; installing on D: would still consume host resources and is not approved |
| Hypervisor | `HypervisorPresent=true`, `vmcompute`/`hns` services running | Hypervisor-related runtime is already active; CPU virtualization firmware booleans returned false while a hypervisor was present and are not reliable evidence that BIOS virtualization is off |
| WSL | `wsl --status` reports default Ubuntu distro, default WSL version 2 | A Linux environment exists, but cannot reproduce Windows UIA, secure desktop, UAC and interactive Windows focus behavior |
| Local VM tools | No `VBoxManage`, `vmrun`, `qemu-system-x86_64`, `docker` or Hyper-V PowerShell management commands found on PATH | Do not assume a ready-to-run Windows VM |
| Windows optional-feature query | `Get-WindowsOptionalFeature -Online` returned errors in a **non-admin** shell | **UNKNOWN**: exact component states were not inspected; do not label them disabled/absent based on this error |
| Permissions | Read-only inspection executed without administrator rights | Did not attempt an elevated retry |

Windows Sandbox is officially supported on Pro, Enterprise and Education editions, **not Windows Home**. Source: [Windows Sandbox editions](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox). WSL 2 runs Linux in a managed lightweight VM and is not a second Windows desktop. Source: [WSL 2 documentation](https://learn.microsoft.com/en-us/windows/wsl/about).

## Isolated execution choices for P4

| Option | Verdict for this laptop | Boundary |
|---|---|---|
| **A. Dedicated disposable Windows fixture subprocesses with exact PID/HWND/process start, scoped read-only worker, timeouts and cleanup** | **CHOSEN NOW** — already used in P2/P4; no install, admin or configuration change | Reliable test-scoping and accidental-error reduction, **NOT a Windows security sandbox** against same-user code |
| Windows Sandbox | **REJECTED on current Home edition** | Would require legitimate OS edition change; unofficial Home-enablement scripts are not acceptable |
| Existing WSL 2 Ubuntu | **Keep for Linux/backend/browser test work only** | Not a Windows guest; cannot measure Windows UIA/UAC/lock/takeover |
| VirtualBox/VMware/new full Windows VM | **NOT RECOMMENDED NOW** | Would need a new application, guest OS/licensing, several GB RAM, tens of GB disk and owner permission; low host headroom |
| Separate Windows sign-in account or desktop | **NOT an adequate P4 isolation boundary** | Separate profile/desktop does not create a disposable Windows kernel or prove authenticated consent against other same-account tooling |
| Spare Windows test computer or owner-approved isolated Windows cloud VM | **Preferred eventual P4 disruptive-test platform** | Requires a second Windows environment, verified test access/cost, and explicit authorization before provisioning |

## Scope-preserving decision

Continue **P4's nondisruptive cases** on test-owned local subprocesses: fixture PID/HWND recycling, isolated observer crash/hang, bounded timeouts, synthetic modal/takeover/metadata invalidation, local broker disconnect simulations, and restart/idempotency models where feasible. Production Maple `act` remains deny-all. Don't introduce competing automation stacks, external agents, elevated services or general-purpose UI action permissions.

Keep **P4 PARTIAL/HOLD** for real secure-desktop/lock/UAC, actual Windows DPI changes, human focus takeover on a meaningful UI action, and OS isolation claims. These must be proved on a dedicated Windows test machine, or in a deliberately scheduled/disruptive session with a separately reviewed owner-approved plan, never silently on the daily-driver desktop.

No need to upgrade Windows Home, install another VM manager, turn on hypervisor features or move project data now. Reconsider only when the test goals cannot be met with the existing deterministic fixtures.

**Next safe P4 task:** add read-only/provider-worker disconnect and test-owned process termination evidence, then evaluate whether any unverified gate can be simulated meaningfully without claiming it passed as a live Windows test. Before new software installation or security-feature changes, tell the owner exactly what and why and obtain explicit permission.

Canonical status: [PROJECT_STATE](../PROJECT_STATE.md).
