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
  │  Same-origin http://127.0.0.1:<installation_port>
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
- The gateway binds only to `127.0.0.1`. It remembers its first OS-assigned port in the app data directory so WebView preferences, drafts and the outbox survive restarts. If the port is busy, the additional instance uses a temporary origin. Each launch exchanges a new single-use token at `/_foxnio/bootstrap` for an `HttpOnly; SameSite=Strict` cookie. The gateway rejects cross-origin requests (`403`).
- **Revocable device access**: Revoke a paired client on the server under **Settings → System & Hosts → Remote Client Pairing**.

---

## Pairing a Device with a Foxnio Server

1. On the server you want to connect to, open **Settings → System & Hosts → Remote Client Pairing** in a browser or desktop app.
2. Select **Generate Pairing Code**, then **Copy link**.
3. In the Foxnio app on your device, open **Settings → System & Hosts → Connect Remote Server** and select **Add Remote**.
4. Under **Pairing Code / Link**, paste the one-time link or enter the server URL and pairing code separately. Select **Pair & Connect**.

You can also use **URL & Password** with the server's address and access password. To return to the on-device engine, open **Settings → System & Hosts → Switch / Return Local** and select **Use Local**.

---

## Local Development & Building

### Prerequisites
- Node.js 24+ and Bun (`1.4.x`, already included in repo `npm ci`)
- Rust toolchain (`rustc`, `cargo`) + Tauri v2 CLI (`cargo install tauri-cli --version "^2" --locked`)
- Platform-specific toolchains:
  - **Linux**: `libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf rpm xdg-utils`
  - **Windows**: Visual Studio C++ Build Tools & WebView2
  - **macOS / iOS**: Xcode + Command Line Tools (`rustup target add aarch64-apple-ios aarch64-apple-ios-sim`)
  - **Android** requires JDK 21, Android SDK 36 and NDK (`ANDROID_HOME`, `NDK_HOME`), and Rust targets `aarch64-linux-android`, `armv7-linux-androideabi`, `i686-linux-android`, `x86_64-linux-android`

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

On Android and iOS, Foxnio runs the Rust engine in `src-tauri/src/mobile_core/` inside the app. A separate OMP Web server is optional. The selected model endpoint receives prompts, tool results and supported attachments.

- **Models & Providers** supports OpenAI Chat Completions, OpenAI Responses, Anthropic Messages and Gemini. Choose a preset or configure a compatible endpoint. A model role can specify a thinking level, for example `provider/model:high`.
- **Safety & Permissions** controls approvals for model tool calls. The default YOLO mode automatically approves calls. Choose **Always ask** to review file changes, shell commands and external requests, or **Allow writes** to permit local edits. The Bash override takes priority. The built-in shell and Git commands run in process and support a subset of desktop operations.
- **Local projects** work without a paired server. Create or select a folder in **Workspaces**. In chat, send `!pwd`, `!sh build.sh` or `!git status` to run commands without a model. Saved scripts can use positional arguments, pipelines, redirections and the same built-in commands as chat. Open the right panel to inspect files and diffs. AI requests still need a reachable model endpoint. Projects that require Node.js, npm, Python or an external compiler need a host with that toolchain.
- **Conversations** support drafts across restarts, pinned sessions, queues, steering, editing and branching. In Search, select **Messages** to find text on the current device or server. Selecting a result highlights the message on the active branch. FOX memory goes only to the selected model for chats in the FOX workspace.
- **Navigation** uses the same responsive interface in browsers, Android and iOS. On phones, the top-left menu opens workspaces and settings. The top-right panel button opens files, Git and notifications. Close either panel to return to chat.
- **Image preview** opens the original attachment. Tap Download to choose a destination in the system file picker. Native export supports PNG, JPEG, WebP, GIF, AVIF, BMP, HEIC and HEIF up to 5 MiB. External links open in the browser.
- **Notifications** are opt-in under **Settings → Notifications**. The on-device engine can alert you in the app when a task finishes, stops with an error or awaits approval. Tap the unread badge on **Tools** to open the list. The latest 100 entries stay on the device. On-device alerts do not use OS push notifications.
- **Usage** counts provider-reported tokens in local sessions. Costs are estimates based on known rates. Copied branch history is counted once.
- **System & Hosts** opens the connection manager. Pair with a desktop or cloud server to use its OMP runtime, workspaces, extensions and multi-agent features.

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

Run `.github/workflows/release-apps.yml` manually to check all five platform builds without publishing. Pushing an `app-v<version>` tag also creates a GitHub release with installers, standalone servers and SHA-256 checksums. Without Android signing credentials, the release remains a draft. Replace the unsigned APK with a signed APK and regenerate `SHA256SUMS.txt` before publishing. Without Apple credentials the iOS package runs on the Apple Silicon simulator only.

The workflow accepts these signing secrets.

- **Android**: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`
- **macOS / iOS**: `APPLE_SIGNING_IDENTITY`, `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_PROVISIONING_PROFILE`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`
- **Tauri Updater (optional)**: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
