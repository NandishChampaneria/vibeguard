# VibeGuard — Codex Build Prompt

Build a macOS desktop app called **VibeGuard** using Electron + TypeScript.

VibeGuard is a small always-on-top floating overlay that shows the real-time status of whatever AI coding tool the user is currently running (Cursor, Windsurf, Claude Code, Codex CLI, etc). It works by running a local HTTPS MITM proxy that intercepts LLM API calls and derives state from them.

---

## Core features

- Floating status overlay — small pill-shaped always-on-top window, not in the dock, draggable, shows current state
- Per-app detection — reads the active frontmost app using `active-win` and maps it to a display name and icon
- State detection via local MITM proxy — intercepts HTTPS calls to `api.anthropic.com` and `api.openai.com`
- System tray icon — changes color/icon based on state
- macOS notifications — fires when state changes to `complete` or `error`
- First-launch onboarding — generates a local CA cert, installs it into the macOS keychain with a single `sudo security add-trusted-cert` command, sets system proxy to `127.0.0.1:8877`
- Clean uninstall — removes cert from keychain and clears system proxy on quit

---

## States

```ts
type AppState =
  | 'idle'        // no API call in the last 45 seconds
  | 'building'    // POST /v1/messages received, stream in progress
  | 'waiting'     // stream ended with stop_reason: tool_use
  | 'complete'    // stream ended with stop_reason: end_turn
  | 'error'       // HTTP 4xx/5xx or stream error
```

---

## Project structure

```
vibeguard/
├── src/
│   ├── main/
│   │   ├── index.ts            ← Electron main, creates windows, wires everything
│   │   ├── proxy.ts            ← MITM proxy using http-mitm-proxy
│   │   ├── stateEngine.ts      ← maps proxy events → AppState, emits via ipcMain
│   │   ├── appDetector.ts      ← polls active-win every 1s, maps process name → display name
│   │   ├── onboarding.ts       ← first-launch cert install + system proxy setup
│   │   └── tray.ts             ← tray icon, updates per state
│   ├── overlay/
│   │   ├── index.html
│   │   ├── overlay.ts          ← renderer, listens on ipcRenderer for state updates
│   │   └── overlay.css
│   └── onboarding/
│       ├── index.html          ← explains what the cert is and why, has "Install & Continue" button
│       └── onboarding.ts
├── assets/
│   └── tray/                   ← tray icons: idle.png, building.png, complete.png, error.png
├── package.json
├── tsconfig.json
└── electron-builder.json
```

---

## package.json dependencies

```json
{
  "dependencies": {
    "http-mitm-proxy": "^0.9.0",
    "active-win": "^8.0.0",
    "electron-store": "^8.1.0"
  },
  "devDependencies": {
    "electron": "^29.0.0",
    "electron-builder": "^24.0.0",
    "typescript": "^5.0.0",
    "@types/node": "^20.0.0"
  }
}
```

---

## proxy.ts — detailed spec

Use `http-mitm-proxy`. Listen on port `8877`. Only inspect requests where the host is `api.anthropic.com` or `api.openai.com` and the path starts with `/v1/messages` or `/v1/chat/completions`. For all other traffic, pass through untouched.

On matching request:
- Emit event `proxy:request-start` with `{ host, path, timestamp }`

On response chunk (SSE stream):
- Parse each `data: {...}` line
- If it contains `stop_reason: "tool_use"` emit `proxy:tool-use`
- If it contains `stop_reason: "end_turn"` or `finish_reason: "stop"` emit `proxy:complete`
- Otherwise emit `proxy:token` (stream still active)

On response error or HTTP status >= 400:
- Emit `proxy:error`

Export a `startProxy()` function that returns a promise resolving when the proxy is listening.

---

## stateEngine.ts — detailed spec

Listens to proxy events. Maintains current `AppState`. Uses a 45-second idle timer that resets on every `proxy:request-start`. State transition rules:

```
proxy:request-start  →  building
proxy:token          →  building (stay)
proxy:tool-use       →  waiting
proxy:complete       →  complete
proxy:error          →  error
idle timer fires     →  idle
```

When state changes, emit `state:change` with `{ state: AppState, app: string, timestamp: number }` via `ipcMain` to all windows.

---

## appDetector.ts — detailed spec

Poll `active-win` every 1000ms. Map `owner.name` to display names:

```ts
const APP_MAP: Record<string, string> = {
  'Cursor':    'Cursor',
  'Windsurf':  'Windsurf',
  'claude':    'Claude Code',
  'node':      'Codex CLI',
  'Code':      'VS Code',
}
```

If the active app is not in the map, return `null` — overlay should show "No vibe-coding app detected" in a dimmed state. Export `startDetector(callback: (appName: string | null) => void)`.

---

## onboarding.ts — detailed spec

On first launch (check via `electron-store`), open the onboarding window before anything else. The onboarding window explains in plain English:

- What the proxy does
- That a certificate will be installed into macOS Keychain so HTTPS traffic can be read locally
- That nothing leaves the machine
- A "Install & Continue" button

On button click, run these shell commands in sequence using `child_process.execSync`:

```bash
# 1. Start proxy first so http-mitm-proxy generates its CA cert at ~/.http-mitm-proxy/certs/ca.pem

# 2. Trust the cert
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.http-mitm-proxy/certs/ca.pem

# 3. Set system HTTPS proxy
networksetup -setwebproxy Wi-Fi 127.0.0.1 8877
networksetup -setsecurewebproxy Wi-Fi 127.0.0.1 8877
```

Show a spinner while running. On success, mark onboarding complete in `electron-store` and open the main overlay.

On app quit, always run:

```bash
networksetup -setwebproxystate Wi-Fi off
networksetup -setsecurewebproxystate Wi-Fi off
```

---

## overlay UI spec

Small floating pill. Dimensions: 220px wide, 64px tall. `alwaysOnTop: true`, `frame: false`, `transparent: true`, `hasShadow: true`, `resizable: false`. Position: bottom-right corner of the primary display, 20px from edges. Draggable via `-webkit-app-region: drag`. Do not show in dock or cmd-tab switcher (`app.dock.hide()`).

Pill appearance per state:

```
idle:      dark gray bg,  gray dot,   "Idle"
building:  dark bg,       green dot (pulsing animation), "Building..."  + app name below
waiting:   dark bg,       amber dot,  "Waiting for action" + app name
complete:  dark bg,       blue dot,   "Complete" + app name
error:     dark bg,       red dot,    "Error" + app name
```

When `appName` is null: show pill in a dimmed 40% opacity state with text "No app detected".

Right-click on pill → context menu with: "About VibeGuard", "Quit".

---

## tray.ts — detailed spec

Use different tray icon images per state stored in `assets/tray/`. On state change update `tray.setImage()` and `tray.setToolTip()` with the state string and active app name. Tray menu: "Show overlay", separator, "Quit VibeGuard".

---

## Notifications spec

Use Electron's `Notification` API. Fire a notification when:

- State changes to `complete` → title: `"{appName} is done"`, body: `"Your build finished successfully"`
- State changes to `error` → title: `"{appName} hit an error"`, body: `"Something went wrong — switch back to check"`

Only fire if the vibe-coding app window is NOT currently in the foreground (check via `appDetector`).

---

## electron-builder.json

```json
{
  "appId": "com.vibeguard.app",
  "productName": "VibeGuard",
  "mac": {
    "target": "dmg",
    "category": "public.app-category.developer-tools"
  },
  "directories": {
    "output": "dist"
  }
}
```

---

## Important implementation notes

1. `active-win` v8+ is ESM only — use dynamic `import()` inside an async function, do not use `require()`
2. The proxy must be started before onboarding runs so that `http-mitm-proxy` generates its CA cert at `~/.http-mitm-proxy/certs/ca.pem`
3. Handle the case where the user is on Ethernet not Wi-Fi — run `networksetup -listallnetworkservices` and apply the proxy to all active interfaces, not just Wi-Fi
4. Wrap all `execSync` calls in try/catch — if cert install fails, show a clear error in the onboarding UI with the raw error message
5. The overlay window should survive app hide/show — never close it, just toggle visibility
6. Add a `--dev` flag that skips onboarding and cert install for development so you can iterate without re-running sudo every time

---

## Deliverable

Build the complete project. Write all files. Use TypeScript throughout. The app should run with `npm run dev` and package with `npm run build` into a `.dmg`.