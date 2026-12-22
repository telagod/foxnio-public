import { COLOR_SCHEMES } from "../../../lib/color-schemes";

// Run before the first paint on both the startup and connection screens.
const root = document.documentElement;
let language = navigator.language;
let mode: string | null = null;
let scheme: string | null = null;
try {
  language = localStorage.getItem("omp-lang") || language;
  mode = localStorage.getItem("omp-theme-mode");
  scheme = localStorage.getItem("omp-theme-scheme");
} catch {
  // Private WebViews can disable storage.
}
root.lang = /^zh/i.test(language) ? "zh-CN" : "en";
const palette = COLOR_SCHEMES.find((item) => item.id === scheme) ?? COLOR_SCHEMES[0];
const dark = matchMedia("(prefers-color-scheme: dark)");
function update() {
  const appearance = mode === "system" ? (dark.matches ? "dark" : "light") : mode === "light" ? "light" : "dark";
  const colors = palette[appearance];
  root.dataset.colorMode = appearance;
  root.style.setProperty("--bg", colors.bg);
  root.style.setProperty("--bg-panel", colors.panel);
  root.style.setProperty("--text", colors.text);
  root.style.setProperty("--border", colors.border);
  root.style.setProperty("--accent", colors.accent);
  syncSystemBars();
}
update();
if (mode === "system") dark.addEventListener("change", update);

// The manager and boot page replace the workspace in the same native view.
function syncSystemBars() {
  const host = window as Window & {
    foxnioNavigation?: { postMessage: (value: string) => void };
    webkit?: { messageHandlers?: { foxnioNavigation?: { postMessage: (value: string) => void } } };
  };
  const bar = host.foxnioNavigation ?? host.webkit?.messageHandlers?.foxnioNavigation;
  if (!bar) return;
  const background = parseInt(getComputedStyle(root).getPropertyValue("--bg").trim().slice(1), 16);
  bar.postMessage(JSON.stringify({ visible: false, background, dark: root.dataset.colorMode !== "light" }));
}
window.addEventListener("foxnio:native-ready", syncSystemBars);
