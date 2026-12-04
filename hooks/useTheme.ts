"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { manifestHref, THEME_COLOR_COOKIE } from "@/lib/manifest-theme";

export type AppearanceMode = "light" | "dark" | "system";
export type ResolvedMode = "light" | "dark";
export type ColorScheme = "foxnio" | "warm" | "midnight" | "slate";
export type Theme = `${ColorScheme}-${ResolvedMode}`;
export type ThemePreference = Theme | "system";

export type ColorSchemeVariant = {
  bg: string;
  /** `--bg-panel`, the top bar's color: browser and Android system bars blend into it. */
  panel: string;
  composer: string;
  userBg: string;
  border: string;
  accent: string;
  text: string;
};

export type ColorSchemeDefinition = {
  id: ColorScheme;
  nameKey: string;
  descKey: string;
  fallbackName: string;
  fallbackDesc: string;
  light: ColorSchemeVariant;
  dark: ColorSchemeVariant;
};

export type ThemeDefinition = {
  id: Theme;
  scheme: ColorScheme;
  name: string;
  mode: ResolvedMode;
  bg: string;
  panel: string;
  accent: string;
};

export const COLOR_SCHEMES: ReadonlyArray<ColorSchemeDefinition> = [
  {
    id: "foxnio",
    nameKey: "themeScheme.foxnio.name",
    descKey: "themeScheme.foxnio.desc",
    fallbackName: "FOXNIO Graphite",
    fallbackDesc: "Neutral graphite & crisp frost with coral accent",
    dark: {
      bg: "#17171B",
      panel: "#141416",
      composer: "#202026",
      userBg: "#23232A",
      border: "#27272E",
      accent: "#F2845C",
      text: "#ECECEF",
    },
    light: {
      bg: "#FFFFFF",
      panel: "#F4F4F6",
      composer: "#FFFFFF",
      userBg: "#F3F3F6",
      border: "#E4E4E9",
      accent: "#C24E2A",
      text: "#18181B",
    },
  },
  {
    id: "warm",
    nameKey: "themeScheme.warm.name",
    descKey: "themeScheme.warm.desc",
    fallbackName: "Warm Paper",
    fallbackDesc: "Editorial paper & warm ember for long reading",
    dark: {
      bg: "#1A1815",
      panel: "#141210",
      composer: "#211E1A",
      userBg: "#28241F",
      border: "#332E27",
      accent: "#E48259",
      text: "#ECE6DC",
    },
    light: {
      bg: "#FAF8F4",
      panel: "#F2EFE9",
      composer: "#FDFBF8",
      userBg: "#F2EAE0",
      border: "#E2DCD2",
      accent: "#B03E22",
      text: "#292520",
    },
  },
  {
    id: "midnight",
    nameKey: "themeScheme.midnight.name",
    descKey: "themeScheme.midnight.desc",
    fallbackName: "Midnight OLED",
    fallbackDesc: "True-black OLED contrast & crisp daylight",
    dark: {
      bg: "#050507",
      panel: "#000000",
      composer: "#0D0D11",
      userBg: "#14141A",
      border: "#22222A",
      accent: "#6ED6E8",
      text: "#F4F4F7",
    },
    light: {
      bg: "#FFFFFF",
      panel: "#F3F5F8",
      composer: "#FFFFFF",
      userBg: "#EFF3F8",
      border: "#DFE5EE",
      accent: "#1D5FD6",
      text: "#0F172A",
    },
  },
  {
    id: "slate",
    nameKey: "themeScheme.slate.name",
    descKey: "themeScheme.slate.desc",
    fallbackName: "Nordic Slate",
    fallbackDesc: "Low-fatigue cool slate tuned for code & diffs",
    dark: {
      bg: "#151922",
      panel: "#10131A",
      composer: "#1B202C",
      userBg: "#212736",
      border: "#2A3244",
      accent: "#74A9FF",
      text: "#E6ECF5",
    },
    light: {
      bg: "#F9FBFD",
      panel: "#EFF3F8",
      composer: "#FFFFFF",
      userBg: "#EBF1F8",
      border: "#DCE4EF",
      accent: "#255FD1",
      text: "#1A2230",
    },
  },
];

export const LIGHT_THEMES: ReadonlyArray<ThemeDefinition> = COLOR_SCHEMES.map((scheme) => ({
  id: `${scheme.id}-light`,
  scheme: scheme.id,
  name: `${scheme.fallbackName} Light`,
  mode: "light",
  bg: scheme.light.bg,
  panel: scheme.light.panel,
  accent: scheme.light.accent,
}));

export const DARK_THEMES: ReadonlyArray<ThemeDefinition> = COLOR_SCHEMES.map((scheme) => ({
  id: `${scheme.id}-dark`,
  scheme: scheme.id,
  name: `${scheme.fallbackName} Dark`,
  mode: "dark",
  bg: scheme.dark.bg,
  panel: scheme.dark.panel,
  accent: scheme.dark.accent,
}));

export const ALL_THEMES: ReadonlyArray<ThemeDefinition> = [...LIGHT_THEMES, ...DARK_THEMES];

const VALID_MODES: Record<string, AppearanceMode> = {
  light: "light",
  dark: "dark",
  system: "system",
};

const VALID_SCHEMES: Record<string, ColorScheme> = {
  foxnio: "foxnio",
  warm: "warm",
  midnight: "midnight",
  slate: "slate",
};

const LEGACY_THEME_MAP: Record<string, { mode: AppearanceMode; scheme: ColorScheme }> = {
  graphite: { mode: "dark", scheme: "foxnio" },
  light: { mode: "light", scheme: "warm" },
  "rose-pine-dawn": { mode: "light", scheme: "warm" },
  dark: { mode: "dark", scheme: "warm" },
  "gruvbox-dark": { mode: "dark", scheme: "warm" },
  "rose-pine": { mode: "dark", scheme: "warm" },
  harbor: { mode: "dark", scheme: "warm" },
  omp: { mode: "dark", scheme: "midnight" },
  dracula: { mode: "dark", scheme: "midnight" },
  "one-light": { mode: "light", scheme: "slate" },
  "catppuccin-latte": { mode: "light", scheme: "slate" },
  "tokyo-night": { mode: "dark", scheme: "slate" },
  nord: { mode: "dark", scheme: "slate" },
  "one-dark-pro": { mode: "dark", scheme: "slate" },
  "catppuccin-mocha": { mode: "dark", scheme: "slate" },
  system: { mode: "system", scheme: "foxnio" },
};

export const MODE_STORAGE_KEY = "omp-theme-mode";
export const SCHEME_STORAGE_KEY = "omp-theme-scheme";
export const LEGACY_STORAGE_KEY = "omp-theme";

const DEFAULT_MODE: AppearanceMode = "dark";
const DEFAULT_SCHEME: ColorScheme = "foxnio";
const DEFAULT_SNAPSHOT = `${DEFAULT_MODE}:${DEFAULT_SCHEME}`;

const listeners = new Set<() => void>();

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function isDarkTheme(theme: Theme): boolean {
  return theme.endsWith("-dark");
}

export function migrateLegacyTheme(raw: string | null | undefined): { mode: AppearanceMode; scheme: ColorScheme } | null {
  if (!raw) return null;
  if (LEGACY_THEME_MAP[raw]) return LEGACY_THEME_MAP[raw];
  const match = raw.match(/^(foxnio|warm|midnight|slate)-(light|dark)$/);
  if (match) {
    return {
      scheme: match[1] as ColorScheme,
      mode: match[2] as AppearanceMode,
    };
  }
  return null;
}

export function resolveTheme(mode: AppearanceMode, scheme: ColorScheme, prefersDark = false): Theme {
  const resolvedMode: ResolvedMode = mode === "system" ? (prefersDark ? "dark" : "light") : mode;
  return `${scheme}-${resolvedMode}`;
}

export function nextAppearanceMode(mode: AppearanceMode): AppearanceMode {
  if (mode === "light") return "dark";
  if (mode === "dark") return "system";
  return "light";
}

function readStoredState(): { mode: AppearanceMode; scheme: ColorScheme } {
  if (typeof window === "undefined") {
    return { mode: DEFAULT_MODE, scheme: DEFAULT_SCHEME };
  }
  try {
    const storedMode = localStorage.getItem(MODE_STORAGE_KEY);
    const storedScheme = localStorage.getItem(SCHEME_STORAGE_KEY);
    if (storedMode && VALID_MODES[storedMode] && storedScheme && VALID_SCHEMES[storedScheme]) {
      return { mode: VALID_MODES[storedMode], scheme: VALID_SCHEMES[storedScheme] };
    }
    const migrated = migrateLegacyTheme(localStorage.getItem(LEGACY_STORAGE_KEY));
    const mode = (storedMode && VALID_MODES[storedMode]) || migrated?.mode || DEFAULT_MODE;
    const scheme = (storedScheme && VALID_SCHEMES[storedScheme]) || migrated?.scheme || DEFAULT_SCHEME;
    return { mode, scheme };
  } catch {
    return { mode: DEFAULT_MODE, scheme: DEFAULT_SCHEME };
  }
}

function storedSnapshotKey(): string {
  const { mode, scheme } = readStoredState();
  return `${mode}:${scheme}`;
}

function parseSnapshotKey(snapshot: string): { mode: AppearanceMode; scheme: ColorScheme } {
  const [rawMode, rawScheme] = snapshot.split(":");
  return {
    mode: VALID_MODES[rawMode ?? ""] ?? DEFAULT_MODE,
    scheme: VALID_SCHEMES[rawScheme ?? ""] ?? DEFAULT_SCHEME,
  };
}

function getServerSnapshot(): string {
  return DEFAULT_SNAPSHOT;
}

export function applyDomTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const dark = isDarkTheme(theme);
  const [scheme, resolvedMode] = theme.split("-") as [ColorScheme, ResolvedMode];
  const cl = document.documentElement.classList;
  const toRemove: string[] = [];
  cl.forEach((cls) => {
    if (cls.startsWith("theme-")) toRemove.push(cls);
  });
  toRemove.forEach((cls) => cl.remove(cls));

  cl.toggle("dark", dark);
  cl.toggle("omp", theme === "midnight-dark");
  cl.add(`theme-${theme}`);

  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-color-scheme", scheme);
  document.documentElement.setAttribute("data-color-mode", resolvedMode);

  const color = ALL_THEMES.find((definition) => definition.id === theme)?.panel;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && color) meta.setAttribute("content", color);
  if (!color) return;
  // The installed app's system bars use the manifest's color (lib/manifest-theme.ts):
  // the cookie lets the server render it into the link on the next load, and a
  // new href makes Chrome drop the manifest it cached for this page.
  document.cookie = `${THEME_COLOR_COOKIE}=${color.slice(1)}; path=/; max-age=31536000; SameSite=Lax`;
  const manifest = document.querySelector('link[rel="manifest"]');
  const href = manifestHref(color.slice(1));
  if (manifest && manifest.getAttribute("href") !== href) manifest.setAttribute("href", href);
}

function applyThemeState(mode: AppearanceMode, scheme: ColorScheme): void {
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false;
  const theme = resolveTheme(mode, scheme, prefersDark);
  applyDomTheme(theme);
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
    localStorage.setItem(SCHEME_STORAGE_KEY, scheme);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Theme selection remains usable when storage is unavailable.
  }
  listeners.forEach((cb) => cb());
}

type ToggleOrigin = { x: number; y: number };

function motionDurationMs(variable: string, fallback: number): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  if (raw.endsWith("ms")) {
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : fallback;
  }
  if (raw.endsWith("s")) {
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value * 1000 : fallback;
  }
  return fallback;
}

function runWithViewTransition(apply: () => void, origin?: ToggleOrigin): void {
  const reduceMotion = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  const supportsVT = typeof document !== "undefined" && typeof document.startViewTransition === "function";
  if (!supportsVT || reduceMotion) {
    apply();
    return;
  }

  const x = origin?.x ?? window.innerWidth / 2;
  const y = origin?.y ?? window.innerHeight / 2;
  const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const transition = document.startViewTransition(apply);
  transition.ready
    .then(() => {
      const styles = getComputedStyle(document.documentElement);
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`] },
        {
          duration: motionDurationMs("--dur-theme", 450),
          easing: styles.getPropertyValue("--ease-out-warm").trim() || "ease-out",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => {});
  transition.finished?.catch(() => {});
}

export function useTheme() {
  const snapshot = useSyncExternalStore(subscribe, storedSnapshotKey, getServerSnapshot);
  const { mode, scheme } = parseSnapshotKey(snapshot);
  // The OS preference is browser-only. Deferring it until after hydration keeps
  // the initial client tree identical to the server's snapshot.
  const [hydrated, setHydrated] = useState(false);
  const [osDark, setOsDark] = useState(false);
  useEffect(() => { setHydrated(true); }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setOsDark(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  const prefersDark = hydrated && osDark;
  const theme = resolveTheme(mode, scheme, prefersDark);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const current = resolveTheme(mode, scheme, window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ?? false);
    applyDomTheme(current);
  }, [mode, scheme]);

  useEffect(() => {
    if (mode !== "system" || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      applyDomTheme(resolveTheme("system", scheme, media.matches));
    };
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [mode, scheme]);

  const setMode = useCallback((nextMode: AppearanceMode, origin?: ToggleOrigin) => {
    const latest = readStoredState();
    runWithViewTransition(() => applyThemeState(nextMode, latest.scheme), origin);
  }, []);

  const setScheme = useCallback((nextScheme: ColorScheme, origin?: ToggleOrigin) => {
    const latest = readStoredState();
    runWithViewTransition(() => applyThemeState(latest.mode, nextScheme), origin);
  }, []);

  const setTheme = useCallback((next: Theme | AppearanceMode, origin?: ToggleOrigin) => {
    const latest = readStoredState();
    if (next === "light" || next === "dark" || next === "system") {
      runWithViewTransition(() => applyThemeState(next, latest.scheme), origin);
      return;
    }
    const parsed = migrateLegacyTheme(next);
    if (parsed) {
      runWithViewTransition(() => applyThemeState(parsed.mode, parsed.scheme), origin);
    }
  }, []);

  const toggleMode = useCallback((origin?: ToggleOrigin) => {
    const latest = readStoredState();
    runWithViewTransition(() => applyThemeState(nextAppearanceMode(latest.mode), latest.scheme), origin);
  }, []);

  return {
    theme,
    mode,
    scheme,
    isDark: isDarkTheme(theme),
    setMode,
    setScheme,
    toggleMode,
    setTheme,
    toggleTheme: toggleMode,
  };
}
