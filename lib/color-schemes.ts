// Shared by the React workspace and the native shell before its first paint.
export type ColorScheme = "foxnio" | "warm" | "midnight" | "slate";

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
