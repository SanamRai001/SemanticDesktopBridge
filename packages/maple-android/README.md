# Maple Android Companion

Native **React Native + Expo + TypeScript** companion for your Windows Maple host, structured around the 4 primary destinations:

1. **Today** — Offline-ready personal tasks, habits, quick notes, and daily summary synced with `My Maple` on Windows (`/api/v1/mobile/today` & `/api/v1/mobile/today/sync`).
2. **Ask** — Dispatch safe read-only checks directly to Maple's Windows specialist agents (`Terminal`, `Browser`, `Desktop`) or queue Risk Rank 2+ actions for explicit approval (`/api/v1/mobile/ask`).
3. **Activity** — Review pending approval cards and resolve them (`Approve` / `Deny`) alongside verified Action Receipts (`/api/v1/mobile/activity` & `/api/v1/mobile/approvals/:id/resolve`).
4. **Devices** — Pair over same Wi-Fi (default) or opt-in remote HTTPS using a single-use 5-minute pairing code generated in Maple Control Center → *MCP & Integrations* → *Devices & Mobile*.

## Security Model

- Device tokens (`mdev_...`) are stored in Android Keystore via `expo-secure-store` and stored only as SHA-256 hashes on the Windows host.
- Remote connectivity is **disabled by default** on the Windows host until explicitly enabled by the owner.
- Revoking a device in Maple Control Center immediately invalidates its token (`401 device_revoked`).

## Local Setup (Android Device / Emulator)

```bash
cd packages/maple-android
npm install
npx expo start --android
```
