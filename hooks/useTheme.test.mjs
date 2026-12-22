import "../tests/setup-dom.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { afterEach } from "node:test";
const { act, cleanup, renderHook } = await import("@testing-library/react/pure.js");

const {
  nextAppearanceMode,
  resolveTheme,
  migrateLegacyTheme,
  isDarkTheme,
  COLOR_SCHEMES,
  LIGHT_THEMES,
  DARK_THEMES,
  ALL_THEMES,
  MODE_STORAGE_KEY,
  SCHEME_STORAGE_KEY,
  LEGACY_STORAGE_KEY,
  useTheme,
} = await import("./useTheme.ts");

afterEach(cleanup);

test("cycles appearance mode across light, dark, and system", () => {
  assert.equal(nextAppearanceMode("light"), "dark");
  assert.equal(nextAppearanceMode("dark"), "system");
  assert.equal(nextAppearanceMode("system"), "light");
});

test("resolves mode x scheme pairs including system OS preference", () => {
  assert.equal(resolveTheme("system", "foxnio", true), "foxnio-dark");
  assert.equal(resolveTheme("system", "foxnio", false), "foxnio-light");
  assert.equal(resolveTheme("system", "warm", true), "warm-dark");
  assert.equal(resolveTheme("system", "midnight", false), "midnight-light");
  assert.equal(resolveTheme("dark", "slate", false), "slate-dark");
  assert.equal(resolveTheme("light", "slate", true), "slate-light");
});

test("migrates all 15 legacy theme preferences to paired mode x scheme state", () => {
  assert.equal(COLOR_SCHEMES.length, 4);
  assert.deepEqual(migrateLegacyTheme("graphite"), { mode: "dark", scheme: "foxnio" });
  assert.deepEqual(migrateLegacyTheme("light"), { mode: "light", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("dark"), { mode: "dark", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("gruvbox-dark"), { mode: "dark", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("rose-pine"), { mode: "dark", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("rose-pine-dawn"), { mode: "light", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("harbor"), { mode: "dark", scheme: "warm" });
  assert.deepEqual(migrateLegacyTheme("omp"), { mode: "dark", scheme: "midnight" });
  assert.deepEqual(migrateLegacyTheme("dracula"), { mode: "dark", scheme: "midnight" });
  assert.deepEqual(migrateLegacyTheme("one-light"), { mode: "light", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("catppuccin-latte"), { mode: "light", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("tokyo-night"), { mode: "dark", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("nord"), { mode: "dark", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("one-dark-pro"), { mode: "dark", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("catppuccin-mocha"), { mode: "dark", scheme: "slate" });
  assert.deepEqual(migrateLegacyTheme("system"), { mode: "system", scheme: "foxnio" });
  assert.deepEqual(migrateLegacyTheme("slate-dark"), { mode: "dark", scheme: "slate" });
  assert.equal(migrateLegacyTheme("unknown-theme"), null);
});

test("correctly classifies light and dark theme variants", () => {
  assert.equal(LIGHT_THEMES.length, 4);
  assert.equal(DARK_THEMES.length, 4);
  for (const theme of LIGHT_THEMES) {
    assert.equal(isDarkTheme(theme.id), false, `${theme.id} should be light`);
  }
  for (const theme of DARK_THEMES) {
    assert.equal(isDarkTheme(theme.id), true, `${theme.id} should be dark`);
  }
});

test("each theme's browser chrome color is its CSS --bg-panel, the top bar's color", async () => {
  // The pre-paint script reads the CSS and the hook reads the table: a mismatch
  // flickers the status bar after hydration and sends a stale manifest color.
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const { id, panel } of ALL_THEMES) {
    const match = css.match(new RegExp(`html\\[data-theme="${id}"\\][\\s\\S]*?\\{[^}]*--bg-panel:\\s*(#[0-9A-Fa-f]{6})`, "m"));
    assert.equal(match?.[1].toUpperCase(), panel, id);
  }
});

test("browser chrome migrates legacy theme, switches mode/scheme independently, and only follows OS in system mode", async (t) => {
  const root = document.documentElement;
  const originalClass = root.getAttribute("class");
  const originalTheme = root.getAttribute("data-theme");
  const originalSchemeAttr = root.getAttribute("data-color-scheme");
  const originalModeAttr = root.getAttribute("data-color-mode");
  const originalLegacy = localStorage.getItem(LEGACY_STORAGE_KEY);
  const originalMode = localStorage.getItem(MODE_STORAGE_KEY);
  const originalScheme = localStorage.getItem(SCHEME_STORAGE_KEY);
  const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = "#000000";
  document.head.append(meta);
  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = "/api/manifest";
  document.head.append(manifest);
  root.className = "keep-layout dark theme-nord";
  localStorage.removeItem(MODE_STORAGE_KEY);
  localStorage.removeItem(SCHEME_STORAGE_KEY);
  localStorage.setItem(LEGACY_STORAGE_KEY, "dracula");

  const media = Object.assign(new window.EventTarget(), { matches: false });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query) => query === "(prefers-color-scheme: dark)" ? media : { matches: false },
  });
  t.after(() => {
    cleanup();
    meta.remove();
    manifest.remove();
    for (const [attribute, value] of [
      ["class", originalClass],
      ["data-theme", originalTheme],
      ["data-color-scheme", originalSchemeAttr],
      ["data-color-mode", originalModeAttr],
    ]) {
      if (value === null) root.removeAttribute(attribute);
      else root.setAttribute(attribute, value);
    }
    for (const [key, value] of [
      [LEGACY_STORAGE_KEY, originalLegacy],
      [MODE_STORAGE_KEY, originalMode],
      [SCHEME_STORAGE_KEY, originalScheme],
    ]) {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    }
    if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
    else delete window.matchMedia;
  });

  let systemBars;
  window.foxnioSystemBars = { postMessage: (message) => { systemBars = JSON.parse(message); } };
  t.after(() => { delete window.foxnioSystemBars; });
  let hook = renderHook(() => useTheme());
  const assertTheme = (theme, mode, scheme, color, dark, classes) => {
    assert.equal(hook.result.current.theme, theme);
    assert.equal(hook.result.current.mode, mode);
    assert.equal(hook.result.current.scheme, scheme);
    assert.equal(hook.result.current.isDark, dark);
    assert.equal(root.getAttribute("data-theme"), theme);
    assert.equal(root.getAttribute("data-color-scheme"), scheme);
    assert.equal(root.getAttribute("data-color-mode"), dark ? "dark" : "light");
    assert.deepEqual([...root.classList].sort(), ["keep-layout", ...classes].sort());
    assert.equal(meta.getAttribute("content"), color);
    assert.deepEqual(systemBars, { background: parseInt(color.slice(1), 16), dark });
    assert.match(document.cookie, new RegExp(`(^|; )omp-theme-color=${color.slice(1)}(;|$)`));
    assert.equal(manifest.getAttribute("href"), `/api/manifest?theme=${color.slice(1)}`);
  };
  const changeOS = async (dark) => {
    await act(() => {
      media.matches = dark;
      media.dispatchEvent(new window.Event("change"));
    });
  };

  // Legacy "dracula" maps cleanly to midnight-dark with .omp compatibility class.
  assertTheme("midnight-dark", "dark", "midnight", "#000000", true, ["dark", "omp", "theme-midnight-dark"]);
  await changeOS(false);
  assertTheme("midnight-dark", "dark", "midnight", "#000000", true, ["dark", "omp", "theme-midnight-dark"]);

  await act(() => hook.result.current.setMode("light"));
  assertTheme("midnight-light", "light", "midnight", "#F3F5F8", false, ["theme-midnight-light"]);
  assert.equal(localStorage.getItem(MODE_STORAGE_KEY), "light");
  assert.equal(localStorage.getItem(SCHEME_STORAGE_KEY), "midnight");
  assert.equal(localStorage.getItem(LEGACY_STORAGE_KEY), null);

  await act(() => hook.result.current.setScheme("foxnio"));
  assertTheme("foxnio-light", "light", "foxnio", "#F4F4F6", false, ["theme-foxnio-light"]);

  await act(() => hook.result.current.setMode("system"));
  assertTheme("foxnio-light", "system", "foxnio", "#F4F4F6", false, ["theme-foxnio-light"]);
  await changeOS(true);
  assertTheme("foxnio-dark", "system", "foxnio", "#141416", true, ["dark", "theme-foxnio-dark"]);

  await act(() => hook.result.current.setScheme("slate"));
  assertTheme("slate-dark", "system", "slate", "#10131A", true, ["dark", "theme-slate-dark"]);

  hook.unmount();
  await changeOS(false);
  assert.equal(root.getAttribute("data-theme"), "slate-dark", "unmounted consumers no longer update browser chrome");
  hook = renderHook(() => useTheme());
  assertTheme("slate-light", "system", "slate", "#EFF3F8", false, ["theme-slate-light"]);
});
