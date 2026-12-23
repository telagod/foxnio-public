import { version } from "../package.json";

interface ActiveAppServer {
  id: string;
  name: string;
  url: string;
  isLocal: boolean;
  isEmbedded?: boolean;
}

interface FoxnioBridgeGlobal {
  platform: string;
  isDesktop: boolean;
  appVersion: string;
  activeServer: ActiveAppServer | null;
  openServerManager: () => void;
}

declare global {
  interface Window {
    __FOXNIO_APP__?: FoxnioBridgeGlobal;
  }
}

function mountBridge(): void {
  const state: FoxnioBridgeGlobal = {
    platform: "app",
    isDesktop: false,
    appVersion: version,
    activeServer: null,
    openServerManager: () => {
      window.location.assign("/_foxnio/");
    },
  };
  window.__FOXNIO_APP__ = state;

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      state.openServerManager();
    }
  });

  // Trigger catch-up signals when mobile/desktop app returns to foreground.
  let hiddenAt = 0;
  const triggerForegroundCatchUp = () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      return;
    }
    if (hiddenAt > 0 && Date.now() - hiddenAt >= 2000) {
      hiddenAt = 0;
      window.dispatchEvent(new Event("online"));
    }
  };
  document.addEventListener("visibilitychange", triggerForegroundCatchUp);
  window.addEventListener("foxnio:resume", () => window.dispatchEvent(new Event("online")));

  // Monitor same-origin /api/ calls for 401 token revocation and redirect to Server Manager.
  const originalFetch = window.fetch.bind(window);
  let authRedirectPrompted = false;
  window.fetch = async (input, init) => {
    const response = await originalFetch(input, init);
    if (response.status === 401 && !authRedirectPrompted) {
      try {
        const reqUrl = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        const parsed = new URL(reqUrl, window.location.href);
        if (
          parsed.origin === window.location.origin
          && parsed.pathname.startsWith("/api/")
          && !parsed.pathname.startsWith("/api/web-auth/")
        ) {
          authRedirectPrompted = true;
          window.location.assign("/_foxnio/?error=unauthorized");
        }
      } catch {
        // ignore URL parse issues
      }
    }
    return response;
  };

  void originalFetch("/_foxnio/api/runtime", { credentials: "same-origin" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: Partial<FoxnioBridgeGlobal> | null) => {
      if (!data) return;
      if (data.platform) state.platform = data.platform;
      if (typeof data.isDesktop === "boolean") state.isDesktop = data.isDesktop;
      if (data.appVersion) state.appVersion = data.appVersion;
      if (data.activeServer) state.activeServer = data.activeServer;
      window.dispatchEvent(new CustomEvent("foxnio:runtime", { detail: { ...state } }));
    })
    .catch(() => {});
}

if (typeof window !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountBridge, { once: true });
  } else {
    mountBridge();
  }
}
