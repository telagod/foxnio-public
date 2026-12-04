export interface SkillSearchResult {
  package: string;
  installs: string;
  url: string;
}

export type SkillInstallScope = "global" | "project";

export interface SkillInstallInfo {
  package: string;
  scope: SkillInstallScope;
  source: string;
  sourceType?: string;
  skillsShUrl?: string;
  skillPath?: string;
  ref?: string;
  versionHash?: string;
  canCheckForUpdates: boolean;
}

export type SkillUpdateState =
  | "up-to-date"
  | "update-available"
  | "unsupported"
  | "error";

export interface SkillUpdateResult {
  package: string;
  scope: SkillInstallScope;
  state: SkillUpdateState;
  currentVersion?: string;
  latestVersion?: string;
  message?: string;
}

export type SkillActivationMode = "always" | "conditional" | "manual";

export type SkillTier = "project" | "global" | "external";

export interface SkillTriggerConfig {
  /** Case-insensitive words or phrases matched against the user's turn-1 prompt. */
  keywords?: string[];
  /** Case-insensitive JS regex patterns matched against the turn-1 prompt. */
  promptPatterns?: string[];
  /** File globs matched against prompt file mentions and synced to OMP TTSR. */
  globs?: string[];
  /** Workspace sentinel files relative to cwd (e.g. Cargo.toml, playwright.config.ts). */
  projectFiles?: string[];
  /** Workspace dependency names checked in package.json, Cargo.toml, or pyproject.toml. */
  projectDeps?: string[];
  /** OMP TTSR regex conditions evaluated against tool edits/writes and output streams. */
  codePatterns?: string[];
  /** OMP TTSR ast-grep structural patterns (edit/write streams only). */
  astPatterns?: string[];
  /** OMP agent-name globs this rule applies to (e.g. ["main", "reviewer"]). */
  agents?: string[];
  /** Per-rule repeat policy for synced OMP TTSR rules. */
  repeatMode?: "once" | "after-gap" | "always";
}

export interface SkillInfo {
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  disableModelInvocation: boolean;
  sourceInfo: {
    source?: string;
    scope?: string;
  };
  install?: SkillInstallInfo;
  /** False when the SKILL.md sits outside the user-owned skill roots
   * (plugin, registry, custom directory): listed, but not rewritable. */
  togglable?: boolean;
  tier?: SkillTier;
  activationMode?: SkillActivationMode;
  trigger?: SkillTriggerConfig;
  triggerEnabled?: boolean;
  overridesGlobal?: boolean;
  syncedRulePath?: string;
}

export interface SkillRecallMatch {
  name: string;
  description: string;
  tier: SkillTier;
  filePath: string;
  reasons: string[];
  score: number;
}

export interface SkillSimulateResult {
  recalled: SkillRecallMatch[];
  summary: {
    total: number;
    always: number;
    conditional: number;
    manual: number;
  };
}

export interface CuratedSkillPreset {
  id: string;
  slug: string;
  name: string;
  ecosystem: "superpowers" | "anthropic" | "codex" | "agy" | "vercel" | "foxnio";
  category: "workflow" | "debugging" | "frontend" | "review" | "authoring" | "ops";
  summary: string;
  recommendedScope: SkillInstallScope;
  recommendedMode: SkillActivationMode;
  defaultTrigger?: SkillTriggerConfig;
  skillsShPackage?: string;
  installedScopes: SkillInstallScope[];
}

export interface ExternalSkillCandidate {
  slug: string;
  name: string;
  description: string;
  origin: "agy-builtin" | "agy-plugin" | "claude" | "codex" | "codex-system" | "grok" | "agents";
  originDetail?: string;
  filePath: string;
  baseDir: string;
  alreadyInGlobal: boolean;
  alreadyInProject: boolean;
}

export type PluginScope = "global" | "project";
export type PluginResourceKind = "extension" | "skill" | "prompt" | "theme";

export interface PluginResourceCounts {
  extensions: number;
  skills: number;
  prompts: number;
  themes: number;
}

export interface PluginDiagnostic {
  type: "warning" | "error";
  message: string;
  source?: string;
  path?: string;
}

export interface PluginResourceInfo {
  kind: PluginResourceKind;
  name: string;
  path: string;
  relativePath: string;
}

export interface PluginPackageInfo {
  source: string;
  scope: PluginScope;
  filtered: boolean;
  disabled: boolean;
  installedPath?: string;
  packageName?: string;
  version?: string;
  configuredVersion?: string;
  counts: PluginResourceCounts;
  resources: PluginResourceInfo[];
  status: "loaded" | "installed" | "missing" | "disabled";
}

export interface PluginsResponse {
  packages: PluginPackageInfo[];
  totals: PluginResourceCounts;
  diagnostics: PluginDiagnostic[];
}
