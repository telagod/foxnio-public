# Foxnio Universal Client (`apps/foxnio`)

Official open-source cross-platform **Foxnio** client covering **Windows, macOS, Linux, Android, and iOS** — clearly separating **Foxnio (Presentation Layer)** from **OMP (Core Agent Engine)**.

---

## Architecture Overview: Foxnio + OMP

- **Presentation Layer (`Foxnio`)**:
  - `foxnio` (`foxnio.exe` on Windows): Native Tauri v2 shell + authenticated loopback gateway (`axum` + `reqwest/rustls` + `tokio-tungstenite/rustls`).
  - `foxnio-server` (`foxnio-server.exe` on Windows): Bundled local Foxnio presentation & API server (Desktop).
- **Core Layer (`OMP`)**:
  - **Desktop (`omp-core`)**: Bundled `oh-my-pi` (`omp`) agent core + host daemon runtime.
  - **Mobile (`omp-core-mobile`)**: Pure-Rust, in-process OMP engine embedded inside `foxnio` (`src-tauri/src/mobile_core/`) — runs directly inside Android & iOS sandboxes with zero external server, zero `fork/exec`, zero JIT, local v3 JSONL sessions, pure-Rust Git (`flate2` + Smart HTTP clone), sandboxed POSIX-subset shell, and multi-provider LLM streaming (Anthropic, OpenAI / compatible, Gemini).

```text
Foxnio UI WebView (bundled dist/ + /_foxnio/ shell UI)
  │  Same-origin http://127.0.0.1:<ephemeral_port>
  │  Single-use launch token -> HttpOnly SameSite=Strict cookie + Origin check
  ▼
Foxnio Local Loopback Gateway (Rust)
  ├── /_foxnio/*           -> Server Manager, Boot Splash & Pairing UI
  ├── Desktop Auto-Boot    -> Starts bundled `foxnio-server` -> spawns `omp-core`
  ├── Mobile Auto-Boot     -> Activates in-process Rust `omp-core-mobile` directly
  └── /api/* & /api/events/link (WS)
        │  Routes in-process to `omp-core-mobile` OR proxies with Bearer token
        ▼
Local `omp-core-mobile` / `foxnio-server + omp-core` OR Remote Foxnio Server
```

### Security Model
- **Zero tokens in WebView / localStorage**: Paired device tokens (`fox_app_...`) are persisted solely in Rust (`profiles.json` at `0600` on Unix).
- **Authenticated loopback gateway**: The gateway binds `127.0.0.1:0` with a single-use launch token exchanged once at `/_foxnio/bootstrap` for an `HttpOnly; SameSite=Strict` cookie and rejects cross-origin requests (`403`).
- **Revocable device access**: Any paired desktop or mobile client can be revoked instantly from **Settings → System → Paired Apps & Mobile Access**.

---

## Pairing a Device with a Foxnio Server

1. Open any Foxnio instance in a browser or desktop app.
2. Go to **Settings → System → Paired Apps & Mobile Access** and click **Pair Mobile / Desktop App**.
3. Copy the one-time **Pairing code** (`fox_pair_...`) or **Deep link** (`foxnio://pair?url=...&code=...`).
4. Open Foxnio on Android, iOS, Windows, macOS, or Linux, paste the link/code into **Pairing Code / Link**, and tap **Pair & Connect**.

---

## Local Development & Building

### Prerequisites
- Node.js 24+ and Bun (`1.4.x`, already included in repo `npm ci`)
- Rust toolchain (`rustc`, `cargo`) + Tauri v2 CLI (`cargo install tauri-cli --version "^2" --locked`)
- Platform-specific toolchains:
  - **Linux**: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf`
  - **Windows**: Visual Studio C++ Build Tools & WebView2
  - **macOS / iOS**: Xcode + Command Line Tools (`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`)
  - **Android**: JDK 21, Android SDK & NDK (`ANDROID_HOME`, `NDK_HOME`), and Rust targets `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android`

### Desktop (Windows / macOS / Linux — Zero-Setup All-in-One)

The desktop release installers bundle `foxnio` (native app), `foxnio-server` (presentation server), `omp-core` (OMP agent core + host daemon), and static runtime resources inside one installer (`src-tauri/tauri.desktop.conf.json`). End users install, open, and land directly in their workspace with zero pre-installed dependencies.

```bash
cd apps/foxnio
npm run sync-web
npm run prepare:desktop   # pass --no-runner for a slim build without omp-core

npm run dev
npm run build:desktop     # produces .deb / .rpm / .AppImage / .msi / .dmg
```

### Android & iOS (Zero-Setup In-Process `omp-core-mobile` + Remote Switching)

On Android and iOS, Foxnio embeds **`omp-core-mobile`** directly inside the native Rust core (`src-tauri/src/mobile_core/`):
- **Works out of the box**: Launches straight into the Foxnio workspace with zero external server required. Users can open **Settings → Providers** to enter Anthropic, OpenAI, Gemini, DeepSeek, OpenRouter, or custom OpenAI-compatible API keys and start coding immediately inside sandboxed on-device workspaces.
- **Store-compliant pure-Rust runtime**: Zero `fork/exec`, zero JIT, and zero C/OpenSSL dependencies — includes workspace tools (`read`, `write`, `edit`, `glob`, `grep`), an in-process POSIX-subset shell, and pure-Rust Git (`init`, `status`, `diff`, `add`, `commit`, `log`, `branch`, `checkout`, Smart HTTP/`file://` `clone`).
- **Seamless remote switching**: Tap **Switch Server** anytime to pair with a Desktop Foxnio + OMP host or cloud instance via `foxnio://pair` or URL + password.

```bash
cd apps/foxnio
# Android
npm run init:android
npm run build:android

# iOS (macOS host required)
npm run init:ios
npm run build:ios
```

---

## Open-Source CI/CD Release Secrets (Optional Signing)

Push a tag matching `app-v*` (or trigger `.github/workflows/release-apps.yml` manually) to build all 5 platforms automatically. Without signing secrets, CI still produces Linux/Windows/macOS/Android APK and iOS Simulator artifacts; add these GitHub repository secrets when publishing signed store/notarized releases:

- **Android**: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`
- **macOS / iOS**: `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_PROVISIONING_PROFILE`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`
- **Tauri Updater (optional)**: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
