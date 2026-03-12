# Focus Guardian

Production-oriented study discipline system with two enforcement layers:

1. Chrome MV3 extension for web blocking and educational-only YouTube.
2. Tauri v2 desktop companion for session control, watchdog checks, and persistence.

## Folder Layout

- `extension/`: Browser-side enforcement (DNR rules, YouTube filtering, block screen).
- `desktop-app/`: Desktop watchdog app (Tauri + TypeScript UI + Rust backend bridge).
- `shared/`: Shared rule config and scoring logic reference.

## Key Features Implemented

- Blocked-domain redirection with `declarativeNetRequest`.
- PIN-protected focus sessions with restart recovery.
- YouTube route suppression (`/shorts`, trending, explore), comments/sidebar/end-screen removal.
- Educational scoring engine with trusted channels, keyword rules, playlist whitelist, and negative penalties.
- DOM mutation observer + navigation observer to filter newly rendered results dynamically.
- Local desktop watchdog server at `127.0.0.1:43123` for extension heartbeat/directive exchange.
- Desktop anti-exit guard requiring PIN during active sessions.
- Persistent local state/history/violations in `%LOCALAPPDATA%/FocusGuardian/state.json`.

## Run (Desktop App)

```bash
cd desktop-app
npm install
npm run build
```

For Tauri runtime:

```bash
npm run tauri:dev
```

## Load Extension

1. Open Chrome `chrome://extensions`.
2. Enable Developer Mode.
3. Load unpacked extension from `focus-guardian/extension`.

## Notes

- Extension <-> desktop communication is HTTP localhost bridge (`127.0.0.1:43123`).
- Rust compile was not executed in this environment because `cargo` is not installed.
- Desktop app writes a Windows startup entry (`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\FocusGuardian`).
