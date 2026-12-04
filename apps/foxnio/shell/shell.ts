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
  isDesktop: boolean;
  appVersion: string;
  activeServer: PublicServerProfile | null;
  localServer: LocalServerStatus | null;
  embeddedCore?: EmbeddedCoreStatus;
}

const isZh = typeof navigator !== "undefined" && /^zh/i.test(navigator.language || "");

const TEXT = {
  backToWorkspace: isZh ? "返回工作台" : "Back to Workspace",
  localKicker: isZh ? "本机运行环境" : "LOCAL RUNTIME",
  embeddedKicker: isZh ? "本设备运行环境" : "ON-DEVICE RUNTIME",
  localTitle: isZh ? "本机内置 OMP" : "This Computer (Built-in OMP)",
  localDesc: isZh ? "内置完整 OMP 引擎，纯本地运行，无需外部服务器。" : "Built-in full OMP core — runs locally with no external server.",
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
  embeddedTitle: isZh ? "本设备内置核心" : "On-Device OMP Core",
  embeddedDesc: isZh ? "纯 Rust 内置 OMP 引擎，免外部服务器，支持本地工作区与内置 Git。" : "Pure-Rust built-in OMP engine — zero external server, local workspace & Git.",
  embeddedUse: isZh ? "切回本设备" : "Use On-Device",
  embeddedOpen: isZh ? "进入工作台" : "Open Workspace",
  embeddedBadge: isZh ? "内置" : "On-Device",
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
  emptyServers: isZh ? "尚未添加远程服务器。在当前电脑使用时无需配置此项。" : "No remote servers saved. Nothing extra is needed when working locally.",
  emptyMobileServers: isZh ? "尚未添加远程服务器。可使用本设备内置核心，或添加电脑/服务器上的 FOXNIO。" : "No remote servers saved. Use the on-device core or add a remote FOXNIO server.",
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
const runtimeKicker = document.getElementById("runtime-kicker")!;
const localCard = document.getElementById("local-card")!;
const localStatusPill = document.getElementById("local-status-pill")!;
const localStatusText = document.getElementById("local-status-text")!;
const localActiveBadge = document.getElementById("local-active-badge")!;
const localMeta = document.getElementById("local-meta")!;
const localConnectBtn = document.getElementById("local-connect-btn") as HTMLButtonElement;
const localStopBtn = document.getElementById("local-stop-btn") as HTMLButtonElement;

const embeddedCard = document.getElementById("embedded-card")!;
const embeddedActiveBadge = document.getElementById("embedded-active-badge")!;
const embeddedMeta = document.getElementById("embedded-meta")!;
const embeddedConnectBtn = document.getElementById("embedded-connect-btn") as HTMLButtonElement;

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

let localAlreadyActiveAndRunning = false;
let embeddedAlreadyActive = false;
let addDrawerOpen = false;
let lastRuntime: RuntimeInfo | null = null;
let lastServers: PublicServerProfile[] = [];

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
  addDrawerOpen = open;
  addRemotePanel.classList.toggle("hidden", !open);
  toggleAddBtn.setAttribute("aria-expanded", String(open));
  if (lastRuntime) {
    renderServers(lastServers, lastRuntime);
  }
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
    msg.textContent = runtime.isDesktop ? TEXT.emptyServers : TEXT.emptyMobileServers;
    empty.append(msg);

    if (!addDrawerOpen) {
      const quickAdd = document.createElement("button");
      quickAdd.type = "button";
      quickAdd.className = "btn btn-subtle btn-sm";
      quickAdd.textContent = `+ ${TEXT.addRemoteBtn}`;
      quickAdd.addEventListener("click", () => {
        setAddDrawerOpen(true);
        pairUriInput.focus();
      });
      empty.append(quickAdd);
    }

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

function renderRuntime(runtime: RuntimeInfo): void {
  const active = runtime.activeServer;
  const localActive = Boolean(active?.isLocal && !active.isEmbedded);
  const embeddedActive = Boolean(active?.isEmbedded);
  const remoteActive = Boolean(active && !active.isLocal && !active.isEmbedded);

  runtimeKicker.textContent = runtime.isDesktop ? TEXT.localKicker : TEXT.embeddedKicker;

  if (runtime.isDesktop && runtime.localServer) {
    const ls = runtime.localServer;
    localAlreadyActiveAndRunning = localActive && ls.running;
    localCard.classList.remove("hidden");
    localCard.classList.toggle("is-active", localActive);
    localActiveBadge.classList.toggle("hidden", !localActive);
    embeddedCard.classList.add("hidden");

    localStatusText.textContent = ls.running ? TEXT.localRunning : TEXT.localStopped;
    localStatusPill.classList.toggle("is-running", ls.running);
    localStopBtn.classList.toggle("hidden", !ls.managed);

    if (ls.running) {
      const port = extractPort(ls.url);
      localMeta.classList.remove("is-warn");
      localMeta.textContent = port
        ? (isZh ? `完整 OMP 运行时 · 本机回环通道 :${port}` : `Full OMP runtime · loopback :${port}`)
        : (isZh ? "完整 OMP 运行时 · 本地运行中" : "Full OMP runtime · running locally");
    } else if (ls.binaryAvailable) {
      localMeta.classList.remove("is-warn");
      localMeta.textContent = TEXT.localStoppedHint;
    } else {
      localMeta.classList.add("is-warn");
      localMeta.textContent = TEXT.localMissingHint;
    }

    localConnectBtn.className = remoteActive ? "btn btn-subtle btn-sm" : "btn btn-primary btn-sm";
    if (localActive && ls.running) {
      localConnectBtn.textContent = TEXT.localOpen;
    } else if (ls.running) {
      localConnectBtn.textContent = TEXT.localSwitch;
    } else {
      localConnectBtn.textContent = TEXT.localStart;
    }

    if (embeddedActive && statusBanner.classList.contains("hidden")) {
      showBanner(
        isZh
          ? "检测到此前处于移动端兼容模式，点击右侧「切回本机」即可恢复桌面完整内置 OMP 运行时。"
          : "Legacy on-device profile is active. Click Use Local to switch back to the full desktop OMP runtime.",
        "info",
      );
    }
    return;
  }

  localCard.classList.add("hidden");
  localAlreadyActiveAndRunning = false;

  if (!runtime.isDesktop && runtime.embeddedCore?.available) {
    embeddedAlreadyActive = embeddedActive;
    embeddedCard.classList.remove("hidden");
    embeddedCard.classList.toggle("is-active", embeddedActive);
    embeddedActiveBadge.classList.toggle("hidden", !embeddedActive);
    embeddedMeta.textContent = `${runtime.embeddedCore.version} · ${runtime.embeddedCore.defaultWorkspace}`;
    embeddedConnectBtn.className = remoteActive ? "btn btn-subtle btn-sm" : "btn btn-primary btn-sm";
    embeddedConnectBtn.textContent = embeddedActive ? TEXT.embeddedOpen : TEXT.embeddedUse;
  } else {
    embeddedAlreadyActive = false;
    embeddedCard.classList.add("hidden");
  }
}

async function loadState(): Promise<void> {
  try {
    const [runtime, serversData] = await Promise.all([
      apiJson<RuntimeInfo>("/_foxnio/api/runtime"),
      apiJson<{ servers: PublicServerProfile[] }>("/_foxnio/api/servers"),
    ]);

    lastRuntime = runtime;
    lastServers = serversData.servers;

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
  setAddDrawerOpen(!addDrawerOpen);
  if (addDrawerOpen) {
    pairUriInput.focus();
  }
});

closeAddBtn.addEventListener("click", () => {
  setAddDrawerOpen(false);
});

tabPair.addEventListener("click", () => setTab("pair"));
tabLogin.addEventListener("click", () => setTab("login"));
refreshBtn.addEventListener("click", () => void loadState());

localConnectBtn.addEventListener("click", async () => {
  if (localAlreadyActiveAndRunning) {
    window.location.assign("/");
    return;
  }
  clearBanner();
  localConnectBtn.disabled = true;
  try {
    await apiJson("/_foxnio/api/local/start", { method: "POST" });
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

embeddedConnectBtn.addEventListener("click", async () => {
  if (embeddedAlreadyActive) {
    window.location.assign("/");
    return;
  }
  clearBanner();
  embeddedConnectBtn.disabled = true;
  try {
    await apiJson("/_foxnio/api/embedded/activate", { method: "POST" });
    window.location.assign("/");
  } catch (err) {
    showBanner(err instanceof Error ? err.message : String(err), "error");
    embeddedConnectBtn.disabled = false;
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
  const url = loginUrlInput.value.trim();
  if (!url) return;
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
