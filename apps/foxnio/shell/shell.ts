interface PublicServerProfile {
  id: string;
  name: string;
  url: string;
  isLocal: boolean;
  isEmbedded?: boolean;
  hasToken: boolean;
  lastConnectedAt: string | null;
}

interface LocalServerStatus {
  running: boolean;
  managed: boolean;
  url: string;
  binaryAvailable: boolean;
  bundledRunnerAvailable?: boolean;
}

interface EmbeddedCoreStatus {
  available: boolean;
  version: string;
  defaultWorkspace: string;
}

interface RuntimeInfo {
  platform: string;
  appVersion: string;
  activeServer: PublicServerProfile | null;
  localServer: LocalServerStatus | null;
  embeddedCore?: EmbeddedCoreStatus;
}

const isZh = document.documentElement.lang === "zh-CN";

const TEXT = {
  backToWorkspace: isZh ? "返回工作台" : "Back to Workspace",
  localKicker: isZh ? "本机运行环境" : "LOCAL RUNTIME",
  localTitle: isZh ? "本机 OMP" : "Local OMP",
  localDesc: isZh ? "在本机管理会话、文件和 Git。模型请求会发送到你选择的服务商。" : "Manage sessions, files and Git on this device. Model requests go to your chosen provider.",
  localStart: isZh ? "启动本机" : "Start Local",
  localOpen: isZh ? "进入工作台" : "Open Workspace",
  localSwitch: isZh ? "切回本机" : "Use Local",
  localStop: isZh ? "停止" : "Stop",
  localRunning: isZh ? "运行中" : "Running",
  localStopped: isZh ? "未启动" : "Stopped",
  localStoppedHint: isZh ? "内置引擎未启动，点击右侧按钮启动并进入" : "Built-in engine stopped — start to open workspace",
  localMissingHint: isZh
    ? "未检测到内置 OMP 二进制，请重新安装桌面端或连接远程 FOXNIO"
    : "Bundled OMP runtime missing — reinstall Desktop or connect to a remote FOXNIO server",
  remoteTitle: isZh ? "远程 FOXNIO" : "Remote FOXNIO",
  remoteDesc: isZh ? "可选：将当前窗口切换到其他电脑或云服务器上的 FOXNIO。" : "Optional: switch this window to FOXNIO running on another machine or server.",
  addRemoteBtn: isZh ? "添加远程" : "Add Remote",
  refresh: isZh ? "刷新" : "Refresh",
  addHint: isZh
    ? "粘贴远程电脑「设置 → 系统与主机 → 远程客户端配对」生成的一次性配对链接，或使用服务器地址与密码登录。"
    : "Paste a one-time link from Settings → System & Hosts → Remote Client Pairing on the target machine, or sign in with URL & password.",
  tabPair: isZh ? "配对码 / 链接" : "Pairing Code / Link",
  tabLogin: isZh ? "地址与密码" : "URL & Password",
  pairUriLabel: isZh ? "配对链接或服务器地址" : "Pairing link or Server URL",
  pairCodeLabel: isZh ? "配对码" : "Pairing code",
  serverUrlLabel: isZh ? "服务器地址" : "Server URL",
  serverNameLabel: isZh ? "备注名称（可选）" : "Server label (optional)",
  deviceNameLabel: isZh ? "本设备名称" : "This device name",
  passwordLabel: isZh ? "访问密码（未设密码请留空）" : "Server password (leave blank if none)",
  probeBtn: isZh ? "测试连通性" : "Test Connection",
  pairSubmit: isZh ? "配对并连接" : "Pair & Connect",
  loginSubmit: isZh ? "登录并连接" : "Sign In & Connect",
  emptyServers: isZh ? "尚未添加远程服务器。使用本机时无需配置此项。" : "No remote servers saved. Nothing extra is needed when working locally.",
  switchBtn: isZh ? "切换" : "Switch",
  enterBtn: isZh ? "进入" : "Open",
  activeBadge: isZh ? "当前使用" : "Active",
  pairedBadge: isZh ? "已配对" : "Paired",
  remove: isZh ? "移除" : "Remove",
  test: isZh ? "测速" : "Test",
  hostsFootnote: isZh
    ? "要在当前工作台直接挂载多台机器协同工作（而非切换窗口目标），请进入工作台后前往「设置 → 系统与主机 → 关联主机」。"
    : "To manage multiple machines from this workspace without switching servers, go to Settings → System & Hosts → Linked Hosts.",
};

function applyStaticI18n(): void {
  for (const el of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = el.dataset.i18n as keyof typeof TEXT | undefined;
    if (key && key in TEXT) {
      el.textContent = TEXT[key];
    }
  }
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status})`);
  }
  return payload;
}

const statusBanner = document.getElementById("status-banner")!;
const platformPill = document.getElementById("platform-pill")!;
const openWorkspaceBtn = document.getElementById("open-workspace-btn") as HTMLAnchorElement;
const localCard = document.getElementById("local-card")!;
const localStatusPill = document.getElementById("local-status-pill")!;
const localStatusText = document.getElementById("local-status-text")!;
const localActiveBadge = document.getElementById("local-active-badge")!;
const localMeta = document.getElementById("local-meta")!;
const localConnectBtn = document.getElementById("local-connect-btn") as HTMLButtonElement;
const localStopBtn = document.getElementById("local-stop-btn") as HTMLButtonElement;

const serversList = document.getElementById("servers-list")!;
const refreshBtn = document.getElementById("refresh-btn") as HTMLButtonElement;
const toggleAddBtn = document.getElementById("toggle-add-btn") as HTMLButtonElement;
const closeAddBtn = document.getElementById("close-add-btn") as HTMLButtonElement;
const addRemotePanel = document.getElementById("add-remote-panel")!;

const tabPair = document.getElementById("tab-pair") as HTMLButtonElement;
const tabLogin = document.getElementById("tab-login") as HTMLButtonElement;
const pairForm = document.getElementById("pair-form") as HTMLFormElement;
const loginForm = document.getElementById("login-form") as HTMLFormElement;

const pairUriInput = document.getElementById("pair-uri") as HTMLInputElement;
const pairCodeInput = document.getElementById("pair-code") as HTMLInputElement;
const pairServerNameInput = document.getElementById("pair-server-name") as HTMLInputElement;
const pairDeviceNameInput = document.getElementById("pair-device-name") as HTMLInputElement;
const pairSubmitBtn = document.getElementById("pair-submit") as HTMLButtonElement;

const loginUrlInput = document.getElementById("login-url") as HTMLInputElement;
const loginServerNameInput = document.getElementById("login-server-name") as HTMLInputElement;
const loginDeviceNameInput = document.getElementById("login-device-name") as HTMLInputElement;
const loginPasswordInput = document.getElementById("login-password") as HTMLInputElement;
const probeBtn = document.getElementById("probe-btn") as HTMLButtonElement;
const loginSubmitBtn = document.getElementById("login-submit") as HTMLButtonElement;

let localStartPath: string | null = null;

function showBanner(message: string, kind: "ok" | "error" | "info" = "info"): void {
  statusBanner.textContent = message;
  statusBanner.className = `banner ${kind === "info" ? "" : kind}`.trim();
  statusBanner.classList.remove("hidden");
}

function clearBanner(): void {
  statusBanner.classList.add("hidden");
  statusBanner.textContent = "";
}

function defaultDeviceName(platform: string): string {
  switch (platform) {
    case "android":
      return "Android App";
    case "ios":
      return "iOS App";
    case "macos":
      return "macOS App";
    case "windows":
      return "Windows App";
    case "linux":
      return "Linux App";
    default:
      return "FOXNIO App";
  }
}

function formatPlatformLabel(platform: string): string {
  const map: Record<string, string> = {
    android: "Android",
    ios: "iOS",
    macos: "macOS",
    windows: "Windows",
    linux: "Linux",
  };
  return map[platform] || platform;
}

function extractPort(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  } catch {
    return null;
  }
}

function parsePairingInput(rawUriOrUrl: string, fallbackCode: string): { serverUrl: string; code: string } {
  const trimmed = rawUriOrUrl.trim();
  if (trimmed.toLowerCase().startsWith("foxnio://")) {
    const parsed = new URL(trimmed);
    const serverUrl = parsed.searchParams.get("url") || "";
    const code = parsed.searchParams.get("code") || fallbackCode.trim();
    return { serverUrl, code };
  }
  return { serverUrl: trimmed, code: fallbackCode.trim() };
}

function setTab(mode: "pair" | "login"): void {
  const isPair = mode === "pair";
  tabPair.classList.toggle("active", isPair);
  tabLogin.classList.toggle("active", !isPair);
  tabPair.setAttribute("aria-selected", String(isPair));
  tabLogin.setAttribute("aria-selected", String(!isPair));
  pairForm.classList.toggle("hidden", !isPair);
  loginForm.classList.toggle("hidden", isPair);
}

function setAddDrawerOpen(open: boolean): void {
  addRemotePanel.classList.toggle("hidden", !open);
  toggleAddBtn.setAttribute("aria-expanded", String(open));
}

function renderServers(servers: PublicServerProfile[], runtime: RuntimeInfo): void {
  serversList.replaceChildren();
  const activeId = runtime.activeServer?.id ?? null;
  // Never duplicate local/embedded runtime inside the remote servers list.
  const remoteServers = servers.filter((s) => !s.isLocal && !s.isEmbedded);

  if (remoteServers.length === 0) {
    const empty = document.createElement("div");
    empty.className = "remote-empty";

    const msg = document.createElement("span");
    msg.className = "remote-empty-text";
    msg.textContent = TEXT.emptyServers;
    empty.append(msg);

    serversList.append(empty);
    return;
  }

  for (const server of remoteServers) {
    const isActive = server.id === activeId;
    const row = document.createElement("div");
    row.className = `remote-row${isActive ? " is-active" : ""}`;

    const info = document.createElement("div");
    info.className = "remote-info";

    const titleRow = document.createElement("div");
    titleRow.className = "remote-title-row";

    const name = document.createElement("span");
    name.className = "remote-name";
    name.textContent = server.name;
    titleRow.append(name);

    if (isActive) {
      const badge = document.createElement("span");
      badge.className = "pill accent";
      badge.textContent = TEXT.activeBadge;
      titleRow.append(badge);
    }
    if (server.hasToken) {
      const badge = document.createElement("span");
      badge.className = "pill ok";
      badge.textContent = TEXT.pairedBadge;
      titleRow.append(badge);
    }

    const urlEl = document.createElement("div");
    urlEl.className = "remote-url";
    urlEl.textContent = server.url;

    info.append(titleRow, urlEl);

    const actions = document.createElement("div");
    actions.className = "btn-row";

    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.className = "btn btn-ghost btn-sm";
    testBtn.textContent = TEXT.test;
    testBtn.addEventListener("click", async () => {
      testBtn.disabled = true;
      try {
        const res = await apiJson<{ reachable: boolean; version?: string; authRequired?: boolean; error?: string }>(
          "/_foxnio/api/servers/probe",
          { method: "POST", body: JSON.stringify({ url: server.url }) },
        );
        if (res.reachable) {
          showBanner(`${server.name} OK (v${res.version || "?"}${res.authRequired ? ", auth" : ""})`, "ok");
        } else {
          showBanner(res.error || "Server unreachable", "error");
        }
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), "error");
      } finally {
        testBtn.disabled = false;
      }
    });

    const connectBtn = document.createElement("button");
    connectBtn.type = "button";
    connectBtn.className = isActive ? "btn btn-primary btn-sm" : "btn btn-subtle btn-sm";
    connectBtn.textContent = isActive ? TEXT.enterBtn : TEXT.switchBtn;
    connectBtn.addEventListener("click", async () => {
      if (isActive) {
        window.location.assign("/");
        return;
      }
      connectBtn.disabled = true;
      try {
        await apiJson(`/_foxnio/api/servers/${encodeURIComponent(server.id)}/connect`, { method: "POST" });
        window.location.assign("/");
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), "error");
        connectBtn.disabled = false;
      }
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-danger btn-sm";
    removeBtn.textContent = TEXT.remove;
    removeBtn.addEventListener("click", async () => {
      removeBtn.disabled = true;
      try {
        await apiJson(`/_foxnio/api/servers/${encodeURIComponent(server.id)}`, { method: "DELETE" });
        await loadState();
      } catch (err) {
        showBanner(err instanceof Error ? err.message : String(err), "error");
        removeBtn.disabled = false;
      }
    });

    actions.append(testBtn, connectBtn, removeBtn);
    row.append(info, actions);
    serversList.append(row);
  }
}

function renderRuntime({ activeServer, localServer, embeddedCore }: RuntimeInfo): void {
  const embedded = embeddedCore?.available;
  document.querySelector(".shell-footnote")?.classList.toggle("hidden", Boolean(activeServer?.isEmbedded));
  document.getElementById("runtime-section")!.classList.toggle("hidden", !localServer && !embedded);
  if (!localServer && !embedded) return;

  const active = Boolean(embedded ? activeServer?.isEmbedded : activeServer?.isLocal && !activeServer.isEmbedded);
  const running = Boolean(embedded || localServer?.running);
  const remote = activeServer && !activeServer.isLocal && !activeServer.isEmbedded;
  localCard.classList.remove("hidden");
  localCard.classList.toggle("is-active", active);
  localActiveBadge.classList.toggle("hidden", !active);
  localStatusText.textContent = running ? TEXT.localRunning : TEXT.localStopped;
  localStatusPill.classList.toggle("is-running", running);
  localStopBtn.classList.toggle("hidden", !localServer?.managed);
  localConnectBtn.className = remote ? "btn btn-subtle btn-sm" : "btn btn-primary btn-sm";
  localConnectBtn.textContent = !running ? TEXT.localStart : active ? TEXT.localOpen : TEXT.localSwitch;
  localStartPath = active && running ? null : embedded ? "/_foxnio/api/embedded/activate" : "/_foxnio/api/local/start";

  localMeta.classList.toggle("is-warn", !running && !localServer?.binaryAvailable);
  if (embedded) {
    localMeta.textContent = `${embeddedCore.version} · ${embeddedCore.defaultWorkspace}`;
  } else if (localServer?.running) {
    const port = extractPort(localServer.url);
    localMeta.textContent = port
      ? (isZh ? `完整 OMP 运行时 · 本机回环通道 :${port}` : `Full OMP runtime · loopback :${port}`)
      : (isZh ? "完整 OMP 运行时 · 本地运行中" : "Full OMP runtime · running locally");
  } else {
    localMeta.textContent = localServer?.binaryAvailable ? TEXT.localStoppedHint : TEXT.localMissingHint;
  }

  if (localServer && activeServer?.isEmbedded && statusBanner.classList.contains("hidden")) {
    showBanner(
      isZh
        ? "检测到此前处于移动端兼容模式，点击「切回本机」即可恢复桌面完整内置 OMP 运行时。"
        : "Legacy on-device profile is active. Click Use Local to switch back to the full desktop OMP runtime.",
      "info",
    );
  }
}

async function loadState(): Promise<void> {
  try {
    const [runtime, serversData] = await Promise.all([
      apiJson<RuntimeInfo>("/_foxnio/api/runtime"),
      apiJson<{ servers: PublicServerProfile[] }>("/_foxnio/api/servers"),
    ]);

    platformPill.textContent = `${formatPlatformLabel(runtime.platform)} · v${runtime.appVersion}`;
    openWorkspaceBtn.classList.toggle("hidden", !runtime.activeServer);

    if (!pairDeviceNameInput.value) pairDeviceNameInput.value = defaultDeviceName(runtime.platform);
    if (!loginDeviceNameInput.value) loginDeviceNameInput.value = defaultDeviceName(runtime.platform);

    renderRuntime(runtime);
    renderServers(serversData.servers, runtime);
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  }
}

function applyQueryParams(): void {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("error");
  if (authError === "unauthorized") {
    showBanner(
      isZh
        ? "当前服务器认证已失效或设备权限被吊销，请重新配对或切换服务器。"
        : "Authentication for the active server expired or was revoked. Re-pair or select another server.",
      "error",
    );
  }

  const pairParam = params.get("pair");
  if (pairParam) {
    try {
      const parsed = parsePairingInput(pairParam, "");
      if (parsed.serverUrl) pairUriInput.value = parsed.serverUrl;
      if (parsed.code) pairCodeInput.value = parsed.code;
      setTab("pair");
      setAddDrawerOpen(true);
      showBanner(isZh ? "已填入配对信息，点击「配对并连接」即可完成连接。" : "Pairing details loaded. Click Pair & Connect to finish.", "ok");
    } catch {
      // ignore malformed query param
    }
  }
}

pairUriInput.addEventListener("input", () => {
  if (!pairUriInput.value.trim().toLowerCase().startsWith("foxnio://")) return;
  try {
    const parsed = parsePairingInput(pairUriInput.value, pairCodeInput.value);
    if (parsed.serverUrl) pairUriInput.value = parsed.serverUrl;
    if (parsed.code) pairCodeInput.value = parsed.code;
  } catch {
    // wait until user finishes pasting
  }
});

toggleAddBtn.addEventListener("click", () => {
  const opening = addRemotePanel.classList.contains("hidden");
  setAddDrawerOpen(opening);
  if (opening) {
    (pairForm.classList.contains("hidden") ? loginUrlInput : pairUriInput).focus();
  }
});

closeAddBtn.addEventListener("click", () => {
  setAddDrawerOpen(false);
  toggleAddBtn.focus();
});

tabPair.addEventListener("click", () => setTab("pair"));
tabLogin.addEventListener("click", () => setTab("login"));
refreshBtn.addEventListener("click", () => void loadState());

localConnectBtn.addEventListener("click", async () => {
  if (!localStartPath) {
    window.location.assign("/");
    return;
  }
  clearBanner();
  localConnectBtn.disabled = true;
  try {
    await apiJson(localStartPath, { method: "POST" });
    window.location.assign("/");
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
    localConnectBtn.disabled = false;
  }
});

localStopBtn.addEventListener("click", async () => {
  clearBanner();
  localStopBtn.disabled = true;
  try {
    await apiJson("/_foxnio/api/local/stop", { method: "POST" });
    await loadState();
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  } finally {
    localStopBtn.disabled = false;
  }
});

pairForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner();
  pairSubmitBtn.disabled = true;
  try {
    const { serverUrl, code } = parsePairingInput(pairUriInput.value, pairCodeInput.value);
    if (!serverUrl || !code) {
      throw new Error(isZh ? "请填写有效的服务器地址和配对码。" : "Server URL and pairing code are required.");
    }
    await apiJson("/_foxnio/api/servers/pair", {
      method: "POST",
      body: JSON.stringify({
        serverUrl,
        code,
        serverName: pairServerNameInput.value.trim() || undefined,
        deviceName: pairDeviceNameInput.value.trim(),
      }),
    });
    window.location.assign("/");
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
    pairSubmitBtn.disabled = false;
  }
});

probeBtn.addEventListener("click", async () => {
  clearBanner();
  if (!loginUrlInput.reportValidity()) return;
  const url = loginUrlInput.value.trim();
  probeBtn.disabled = true;
  try {
    const res = await apiJson<{ reachable: boolean; version?: string; authRequired?: boolean; error?: string }>(
      "/_foxnio/api/servers/probe",
      { method: "POST", body: JSON.stringify({ url }) },
    );
    if (res.reachable) {
      showBanner(
        isZh
          ? `连接成功：FOXNIO v${res.version || "?"}（${res.authRequired ? "需要密码" : "免密码"}）`
          : `Reachable: FOXNIO v${res.version || "?"} (${res.authRequired ? "password required" : "no password"})`,
        "ok",
      );
    } else {
      showBanner(res.error || "Server unreachable", "error");
    }
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
  } finally {
    probeBtn.disabled = false;
  }
});

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearBanner();
  loginSubmitBtn.disabled = true;
  try {
    await apiJson("/_foxnio/api/servers/login", {
      method: "POST",
      body: JSON.stringify({
        serverUrl: loginUrlInput.value.trim(),
        serverName: loginServerNameInput.value.trim() || undefined,
        deviceName: loginDeviceNameInput.value.trim(),
        password: loginPasswordInput.value,
      }),
    });
    window.location.assign("/");
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
    loginSubmitBtn.disabled = false;
  }
});

applyStaticI18n();
applyQueryParams();
void loadState();
