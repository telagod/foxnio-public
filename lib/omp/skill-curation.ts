import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { getAllowedFileRoots, isPathWithinRoots } from "../file-access";
import { getGlobalSkillsLockPath } from "../skill-lock";
import { parseSkillFrontmatter } from "../skills-service";
import {
  isEphemeralTempPath,
  loadRegisteredProjectPaths,
  resolveAllowedProjectDir,
} from "./memory-distill";
import { createOmpGlobalMemory, deleteOmpMemory } from "./memory-store";
import { getAgentDir } from "./paths";

export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_SKILL_DESCRIPTION_CHARS = 240;
const TOO_SHORT_MEMORY_MIN_BODY = 350;
const TOO_SHORT_UNSTRUCTURED_BODY = 750;
const MAX_SINGLE_SKILL_BYTES = 16_000;
const MAX_SKILL_BYTES = 64_000;

export type SkillSpecIssueCode =
  | "invalid_frontmatter"
  | "name_slug_mismatch"
  | "missing_description"
  | "description_too_long"
  | "description_missing_trigger"
  | "description_unsafe_chars"
  | "too_short_like_memory"
  | "missing_workflow_structure"
  | "too_large"
  | "overlaps_existing_skill"
  | "duplicate_across_roots";

export interface SkillSpecIssue {
  code: SkillSpecIssueCode;
  severity: "error" | "warning";
  detail?: string;
}

export type SkillRootKind = "omp_user" | "omp_managed" | "omp_project";
export type SkillHealthStatus = "healthy" | "needs_polish" | "fragmented_or_memory";

export interface SkillAuditEntry {
  slug: string;
  name: string;
  description: string;
  filePath: string;
  baseDir: string;
  rootKind: SkillRootKind;
  scope: "global" | "project";
  projectPath?: string;
  editable: boolean;
  readOnlyReason?: "lockfile" | "symlink";
  contentHash: string;
  bytes: number;
  lineCount: number;
  bodyChars: number;
  headingCount: number;
  hasStepStructure: boolean;
  hasCodeBlock: boolean;
  hasBundledResources: boolean;
  score: number;
  health: SkillHealthStatus;
  issues: SkillSpecIssue[];
  overlapPeers?: string[];
  preview: string;
  fullContent?: string;
}

export interface SkillOverlapCluster {
  clusterId: string;
  slugs: string[];
  avgSimilarity: number;
  sharedTerms: string[];
}

export interface SkillLibraryAuditReport {
  scannedAt: string;
  totalSkills: number;
  editableCount: number;
  healthyCount: number;
  needsPolishCount: number;
  fragmentedOrMemoryCount: number;
  overlapClusterCount: number;
  overlapClusters: SkillOverlapCluster[];
  entries: SkillAuditEntry[];
}

export type SkillCurationAction =
  | "merge_skills"
  | "demote_to_memory"
  | "rewrite_skill"
  | "archive_skill";

export interface SkillCurationOp {
  action: SkillCurationAction;
  sourceSkillPaths: string[];
  sourceSlugs: string[];
  targetSlug?: string;
  targetScope?: "global" | "project";
  targetProjectPath?: string;
  afterContent?: string;
  memoryContent?: string;
  memoryBank?: string;
  memoryType?: "fact" | "procedural" | "preference" | "decision" | "instruction";
  memoryScope?: "global" | "project";
  rationale?: string;
}

export interface SkillCurationProposalPayload {
  op: SkillCurationOp;
  appliedBatchId?: string;
  sourceSnapshots?: Array<{
    slug: string;
    filePath: string;
    score: number;
    health: SkillHealthStatus;
    issues: SkillSpecIssueCode[];
    preview: string;
  }>;
}

export interface SkillCurationApplySummary {
  skillsConsolidated: number;
  skillsDemotedToMemory: number;
  skillsNormalized: number;
  skillsArchived: number;
}

export interface SkillCurationBatchManifest {
  batchId: string;
  createdAt: string;
  rolledBackAt?: string;
  archivedSkills: Array<{
    originalDir: string;
    archiveSubdir: string;
  }>;
  overwrittenTargets: Array<{
    originalDir: string;
    backupSubdir: string;
  }>;
  createdTargetDirs: string[];
  insertedMemories: Array<{
    id: string;
    bank: string;
    sourceTable: "working_memory";
    content?: string;
  }>;
  summary: SkillCurationApplySummary;
}

const VALID_SKILL_CURATION_ACTIONS = new Set<SkillCurationAction>([
  "merge_skills",
  "demote_to_memory",
  "rewrite_skill",
  "archive_skill",
]);

const TRIGGER_CUE_EN_RE =
  /\b(?:when|use when|used when|for|how to|steps?|checklist|workflow|guide|diagnos\w*|migrat\w*|manag\w*|prevent\w*|audit\w*|avoid\w*|convert\w*|pattern|pitfall|fix\w*|troubleshoot\w*)\b/i;
const TRIGGER_CUE_ZH_RE =
  /(?:当|用于|适用|如何|步骤|清单|指南|排查|迁移|管理|规范|必须|不要|避免|防止|绝不能|避坑|流程|诊断|修复)/;
const UNSAFE_DESCRIPTION_RE = /[<>`]|~~~|[\x00-\x08\x0b\x0c\x0e-\x1f]/;
const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const HEADING_RE = /^#{2,3}\s+\S/gm;
const STEP_STRUCTURE_RE = /^\s*(?:\d+[.)]\s+\S|- \[[ xX]\]\s+\S)/m;
const CODE_FENCE_RE = /```/;

const EN_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "when", "where",
  "which", "while", "what", "why", "how", "are", "was", "were", "will", "would",
  "could", "should", "must", "can", "not", "never", "always", "only", "also",
  "use", "used", "using", "via", "per", "all", "any", "each", "more", "most",
  "than", "then", "else", "both", "such", "same", "other", "make", "made",
  "check", "run", "file", "files", "path", "mode", "config", "error", "errors",
  "step", "steps", "guide", "checklist", "workflow", "pattern", "patterns",
  "pitfall", "pitfalls", "fix", "fixes", "diagnos", "diagnosis", "issue", "issues",
  "rule", "rules", "note", "notes", "need", "needs", "dont", "don", "true", "false",
  "name", "description", "slug", "scope", "usr", "local", "var", "etc", "bin",
]);

const GENERIC_SLUG_TOKENS = new Set([
  "how", "to", "fix", "check", "checklist", "guide", "flow", "workflow", "mode",
  "data", "access", "service", "config", "diagnosis", "migration", "pitfalls",
  "detection", "management", "for", "and", "the", "with", "once", "pattern",
]);

const ZH_STOP_BIGRAMS = new Set([
  "如何", "不要", "不要用", "可以", "必须", "应该", "如果", "时候", "进行", "通过",
  "使用", "需要", "问题", "方法", "步骤", "注意", "事项", "排查", "修复", "处理",
  "以及", "或者", "因为", "所以", "导致", "无法", "确认", "检查", "所有", "对应",
]);

function makeHttpError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(tempPath, filePath);
}

function writeTextAtomic(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o755 });
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o644 });
  renameSync(tempPath, filePath);
}

function hasBundledSkillResources(baseDir: string): boolean {
  for (const sub of ["scripts", "references", "assets"]) {
    try {
      const target = path.join(baseDir, sub);
      if (existsSync(target) && readdirSync(target).length > 0) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function hasTriggerCue(description: string): boolean {
  const clean = description.trim();
  if (!clean) return false;
  return TRIGGER_CUE_EN_RE.test(clean) || TRIGGER_CUE_ZH_RE.test(clean);
}

function classifySkillHealth(
  score: number,
  issues: readonly SkillSpecIssue[],
): SkillHealthStatus {
  const codes = new Set(issues.map((i) => i.code));
  if (
    score < 60 ||
    issues.some((i) => i.severity === "error") ||
    codes.has("overlaps_existing_skill") ||
    codes.has("too_short_like_memory") ||
    codes.has("duplicate_across_roots")
  ) {
    return "fragmented_or_memory";
  }
  if (score < 80 || issues.length > 0) {
    return "needs_polish";
  }
  return "healthy";
}

function scoreFromIssues(issues: readonly SkillSpecIssue[]): number {
  const deductions: Record<SkillSpecIssueCode, number> = {
    invalid_frontmatter: 40,
    name_slug_mismatch: 20,
    missing_description: 40,
    description_unsafe_chars: 15,
    description_too_long: 10,
    description_missing_trigger: 10,
    too_short_like_memory: 30,
    missing_workflow_structure: 20,
    too_large: 15,
    overlaps_existing_skill: 25,
    duplicate_across_roots: 25,
  };
  let score = 100;
  for (const issue of issues) {
    score -= deductions[issue.code] ?? 0;
  }
  return Math.max(0, Math.min(100, score));
}

export interface AuditSkillDocumentInput {
  slug: string;
  content: string;
  filePath: string;
  baseDir: string;
  rootKind: SkillRootKind;
  projectPath?: string;
  editable?: boolean;
  readOnlyReason?: "lockfile" | "symlink";
  hasBundledResources?: boolean;
  includeFullContent?: boolean;
}

/**
 * Audit one `SKILL.md` document against Agent Skills / OMP structural specification.
 */
export function auditSkillDocument(input: AuditSkillDocumentInput): SkillAuditEntry {
  const normalized = input.content.replace(/\r\n/g, "\n");
  const hasFrontmatterBlock = FRONTMATTER_BLOCK_RE.test(normalized);
  const { frontmatter, body } = parseSkillFrontmatter(normalized);
  const fmName = typeof frontmatter.name === "string" ? frontmatter.name.trim() : "";
  const description = typeof frontmatter.description === "string" ? frontmatter.description.trim() : "";
  const trimmedBody = body.trim();
  const headingMatches = trimmedBody.match(HEADING_RE);
  const headingCount = headingMatches ? headingMatches.length : 0;
  const hasStepStructure = STEP_STRUCTURE_RE.test(trimmedBody);
  const hasCodeBlock = CODE_FENCE_RE.test(trimmedBody);
  const bytes = Buffer.byteLength(normalized, "utf8");
  const lineCount = normalized ? normalized.split("\n").length : 0;
  const bundled = input.hasBundledResources ?? false;

  const issues: SkillSpecIssue[] = [];

  if (!hasFrontmatterBlock || !fmName || !SKILL_SLUG_RE.test(fmName)) {
    issues.push({
      code: "invalid_frontmatter",
      severity: "error",
      detail: !hasFrontmatterBlock
        ? "Missing YAML frontmatter block"
        : `Frontmatter 'name' must match ${SKILL_SLUG_RE.source}`,
    });
  } else if (fmName !== input.slug) {
    issues.push({
      code: "name_slug_mismatch",
      severity: "error",
      detail: `name "${fmName}" != dir "${input.slug}"`,
    });
  }

  if (!description) {
    issues.push({
      code: "missing_description",
      severity: "error",
    });
  } else {
    if (UNSAFE_DESCRIPTION_RE.test(description)) {
      issues.push({
        code: "description_unsafe_chars",
        severity: "error",
        detail: "Avoid angle brackets (< >), backticks, and ~~~ inside frontmatter description",
      });
    }
    if (description.length > MAX_SKILL_DESCRIPTION_CHARS || /\r|\n/.test(description)) {
      issues.push({
        code: "description_too_long",
        severity: "warning",
        detail: `${description.length} chars (keep <= ${MAX_SKILL_DESCRIPTION_CHARS} single-line)`,
      });
    }
    if (!hasTriggerCue(description)) {
      issues.push({
        code: "description_missing_trigger",
        severity: "warning",
      });
    }
  }

  if (
    trimmedBody.length < TOO_SHORT_MEMORY_MIN_BODY ||
    (trimmedBody.length < TOO_SHORT_UNSTRUCTURED_BODY && headingCount < 2 && !hasStepStructure)
  ) {
    issues.push({
      code: "too_short_like_memory",
      severity: "warning",
      detail: `${trimmedBody.length} body chars without multi-step workflow depth`,
    });
  }

  if (headingCount === 0 && !hasStepStructure) {
    issues.push({
      code: "missing_workflow_structure",
      severity: "warning",
    });
  }

  if (bytes > MAX_SINGLE_SKILL_BYTES && !bundled) {
    issues.push({
      code: "too_large",
      severity: "warning",
      detail: `${bytes} bytes without references/ or scripts/`,
    });
  }

  const score = scoreFromIssues(issues);
  const health = classifySkillHealth(score, issues);
  const preview = trimmedBody.replace(/\s+/g, " ").slice(0, 260);

  return {
    slug: input.slug,
    name: fmName || input.slug,
    description,
    filePath: input.filePath,
    baseDir: input.baseDir,
    rootKind: input.rootKind,
    scope: input.rootKind === "omp_project" ? "project" : "global",
    ...(input.projectPath ? { projectPath: input.projectPath } : {}),
    editable: input.editable ?? true,
    ...(input.readOnlyReason ? { readOnlyReason: input.readOnlyReason } : {}),
    contentHash: sha256Hex(normalized),
    bytes,
    lineCount,
    bodyChars: trimmedBody.length,
    headingCount,
    hasStepStructure,
    hasCodeBlock,
    hasBundledResources: bundled,
    score,
    health,
    issues,
    preview,
    ...(input.includeFullContent ? { fullContent: normalized } : {}),
  };
}

function readLockedSkillNames(
  agentDir: string,
  projectPaths: readonly string[],
): Set<string> {
  const locked = new Set<string>();
  const candidates = [
    path.join(agentDir, "skills-lock.json"),
    path.join(agentDir, ".skills-lock.json"),
    path.join(agentDir, "skills", ".skills-lock.json"),
  ];
  if (path.resolve(agentDir) === path.resolve(getAgentDir())) {
    candidates.push(getGlobalSkillsLockPath());
  }
  for (const proj of projectPaths) {
    candidates.push(
      path.join(proj, "skills-lock.json"),
      path.join(proj, ".skills-lock.json"),
      path.join(proj, ".agents", ".skill-lock.json"),
    );
  }
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue;
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { skills?: Record<string, unknown> };
      if (parsed && parsed.skills && typeof parsed.skills === "object") {
        for (const name of Object.keys(parsed.skills)) {
          locked.add(name.trim().toLowerCase());
        }
      }
    } catch {
      // ignore malformed lockfiles
    }
  }
  return locked;
}

function extractDomainTerms(entry: Pick<SkillAuditEntry, "slug" | "description" | "preview" | "fullContent">): Set<string> {
  const terms = new Set<string>();
  const source = `${entry.slug.replace(/-/g, " ")}\n${entry.description}\n${entry.fullContent ?? entry.preview}`;
  const lower = source.toLowerCase();

  for (const m of lower.matchAll(/[a-z][a-z0-9._-]{2,}/g)) {
    const raw = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (!raw || raw.length < 3 || EN_STOPWORDS.has(raw)) continue;
    terms.add(raw);
    for (const part of raw.split(/[._-]+/)) {
      if (part.length >= 3 && !EN_STOPWORDS.has(part)) terms.add(part);
    }
  }

  for (const seq of source.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const run = seq[0];
    for (let i = 0; i <= run.length - 2; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!ZH_STOP_BIGRAMS.has(bigram)) terms.add(bigram);
    }
  }

  return terms;
}

function extractHeaderDomainTerms(entry: Pick<SkillAuditEntry, "slug" | "description">): Set<string> {
  const out = new Set<string>();
  const source = `${entry.slug.replace(/-/g, " ")}\n${entry.description}`;
  for (const m of source.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)) {
    const part = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (!part || part.length < 3 || EN_STOPWORDS.has(part) || GENERIC_SLUG_TOKENS.has(part)) continue;
    out.add(part);
  }
  return out;
}

function significantSlugTokens(slug: string): Set<string> {
  const tokens = new Set<string>();
  for (const part of slug.toLowerCase().split("-")) {
    if (part.length >= 3 && !GENERIC_SLUG_TOKENS.has(part) && !EN_STOPWORDS.has(part)) {
      tokens.add(part);
    }
  }
  return tokens;
}

interface ScannedRootDescriptor {
  dir: string;
  rootKind: SkillRootKind;
  projectPath?: string;
}

/**
 * Scan OMP-owned skill directories (`~/.omp/agent/skills`, `managed-skills`,
 * and active project `.omp/skills`), audit every `SKILL.md` against spec rules,
 * detect overlapping/fragmented clusters, and compute health scores.
 */
export async function auditSkillLibrary(options: {
  agentDir?: string;
  projectPaths?: string[];
  allowedProjectRoots?: Set<string> | string[];
  includeFullContent?: boolean;
} = {}): Promise<SkillLibraryAuditReport> {
  const agentDir = options.agentDir ?? getAgentDir();
  const includeFull = options.includeFullContent !== false;
  const projectList: string[] = [];
  const seenProjReal = new Set<string>();
  for (const rawProj of options.projectPaths ?? []) {
    if (!rawProj || typeof rawProj !== "string") continue;
    const candidate = rawProj.trim();
    if (!candidate || !existsSync(candidate)) continue;
    if (!options.allowedProjectRoots && isEphemeralTempPath(candidate)) continue;
    try {
      const real = realpathSync(candidate);
      if (seenProjReal.has(real)) continue;
      seenProjReal.add(real);
      projectList.push(real);
    } catch {
      // ignore unresolvable project root
    }
  }

  const roots: ScannedRootDescriptor[] = [
    { dir: path.join(agentDir, "skills"), rootKind: "omp_user" },
    { dir: path.join(agentDir, "managed-skills"), rootKind: "omp_managed" },
    ...projectList.map((projectPath) => ({
      dir: path.join(projectPath, ".omp", "skills"),
      rootKind: "omp_project" as const,
      projectPath,
    })),
  ];

  const lockedNames = readLockedSkillNames(agentDir, projectList);
  const entries: SkillAuditEntry[] = [];
  const fullContentsByIdx = new Map<number, string>();
  const seenFiles = new Set<string>();

  for (const root of roots) {
    if (!existsSync(root.dir)) continue;
    let dirEntries;
    try {
      dirEntries = readdirSync(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const dirent of dirEntries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (dirent.name.startsWith(".")) continue;
      const baseDir = path.join(root.dir, dirent.name);
      const filePath = path.join(baseDir, "SKILL.md");
      let baseStat;
      let fileStat;
      try {
        baseStat = lstatSync(baseDir);
        if (!baseStat.isDirectory() && !baseStat.isSymbolicLink()) continue;
        if (!existsSync(filePath)) continue;
        fileStat = lstatSync(filePath);
      } catch {
        continue;
      }

      const resolvedFile = realpathSyncOrResolve(filePath);
      if (seenFiles.has(resolvedFile)) continue;
      seenFiles.add(resolvedFile);

      let content = "";
      try {
        content = readFileSync(filePath, "utf8");
      } catch {
        continue;
      }

      const isSymlink = baseStat.isSymbolicLink() || fileStat.isSymbolicLink();
      const isLocked = lockedNames.has(dirent.name.toLowerCase());
      const readOnlyReason = isSymlink ? "symlink" : isLocked ? "lockfile" : undefined;

      const audited = auditSkillDocument({
        slug: dirent.name,
        content,
        // Keep the link itself visible and read-only, but key editable files like the review ledger.
        filePath: isSymlink ? filePath : resolvedFile,
        baseDir: isSymlink ? baseDir : path.dirname(resolvedFile),
        rootKind: root.rootKind,
        projectPath: root.projectPath,
        editable: !readOnlyReason,
        readOnlyReason,
        hasBundledResources: hasBundledSkillResources(baseDir),
        includeFullContent: includeFull,
      });
      fullContentsByIdx.set(entries.length, content.replace(/\r\n/g, "\n"));
      entries.push(audited);
    }
  }

  // Flag duplicate slugs across user & managed roots
  const globalBySlug = new Map<string, SkillAuditEntry[]>();
  for (const entry of entries) {
    if (entry.rootKind === "omp_user" || entry.rootKind === "omp_managed") {
      const list = globalBySlug.get(entry.slug) ?? [];
      list.push(entry);
      globalBySlug.set(entry.slug, list);
    }
  }
  for (const [slug, group] of globalBySlug) {
    if (group.length > 1) {
      for (const entry of group) {
        entry.issues.push({
          code: "duplicate_across_roots",
          severity: "warning",
          detail: `Slug "${slug}" exists across multiple global roots`,
        });
      }
    }
  }

  // Build domain term sets & pairwise similarity for editable skills
  const editableIndices = entries
    .map((e, idx) => (e.editable ? idx : -1))
    .filter((idx) => idx >= 0);

  const termSets = new Map<number, Set<string>>();
  const slugTokenSets = new Map<number, Set<string>>();
  const headerTermSets = new Map<number, Set<string>>();
  for (const idx of editableIndices) {
    termSets.set(idx, extractDomainTerms({ ...entries[idx], fullContent: fullContentsByIdx.get(idx) }));
    slugTokenSets.set(idx, significantSlugTokens(entries[idx].slug));
    headerTermSets.set(idx, extractHeaderDomainTerms(entries[idx]));
  }

  interface OverlapEdge {
    a: number;
    b: number;
    jaccard: number;
    shared: string[];
  }
  const adj = new Map<number, number[]>();
  const edges: OverlapEdge[] = [];

  for (let i = 0; i < editableIndices.length; i += 1) {
    const idxA = editableIndices[i];
    const termsA = termSets.get(idxA)!;
    const slugA = slugTokenSets.get(idxA)!;
    const headA = headerTermSets.get(idxA)!;
    for (let j = i + 1; j < editableIndices.length; j += 1) {
      const idxB = editableIndices[j];
      const termsB = termSets.get(idxB)!;
      const slugB = slugTokenSets.get(idxB)!;
      const headB = headerTermSets.get(idxB)!;

      const sharedTerms: string[] = [];
      for (const t of termsA) {
        if (termsB.has(t)) sharedTerms.push(t);
      }
      const unionSize = termsA.size + termsB.size - sharedTerms.length;
      const jaccard = unionSize > 0 ? sharedTerms.length / unionSize : 0;

      let sharedSlugCount = 0;
      for (const st of slugA) {
        if (slugB.has(st)) sharedSlugCount += 1;
      }

      let sharedHeaderCount = 0;
      for (const ht of headA) {
        if (headB.has(ht)) sharedHeaderCount += 1;
      }

      const isOverlap =
        jaccard >= 0.22 ||
        (sharedTerms.length >= 4 && jaccard >= 0.14) ||
        sharedSlugCount >= 2 ||
        (sharedHeaderCount >= 2 && sharedTerms.length >= 5);

      if (isOverlap) {
        edges.push({ a: idxA, b: idxB, jaccard, shared: sharedTerms.slice(0, 8) });
        (adj.get(idxA) ?? (() => { const l: number[] = []; adj.set(idxA, l); return l; })()).push(idxB);
        (adj.get(idxB) ?? (() => { const l: number[] = []; adj.set(idxB, l); return l; })()).push(idxA);
      }
    }
  }

  // Extract connected components into overlap clusters
  const visited = new Set<number>();
  const overlapClusters: SkillOverlapCluster[] = [];
  for (const startIdx of editableIndices) {
    if (visited.has(startIdx) || !adj.has(startIdx)) continue;
    const comp: number[] = [];
    const stack = [startIdx];
    visited.add(startIdx);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          stack.push(nxt);
        }
      }
    }
    if (comp.length < 2) continue;

    const compSet = new Set(comp);
    const compEdges = edges.filter((e) => compSet.has(e.a) && compSet.has(e.b));
    const avgSimilarity =
      compEdges.length > 0
        ? compEdges.reduce((sum, e) => sum + e.jaccard, 0) / compEdges.length
        : 0;
    const sharedCounts = new Map<string, number>();
    for (const e of compEdges) {
      for (const term of e.shared) {
        sharedCounts.set(term, (sharedCounts.get(term) ?? 0) + 1);
      }
    }
    const topSharedTerms = [...sharedCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([t]) => t);

    const slugs = comp.map((idx) => entries[idx].slug);
    const clusterId = `overlap-${sha256Hex(slugs.slice().sort().join("|")).slice(0, 8)}`;
    overlapClusters.push({
      clusterId,
      slugs,
      avgSimilarity: Number(avgSimilarity.toFixed(2)),
      sharedTerms: topSharedTerms,
    });

    for (const idx of comp) {
      const peers = comp.filter((other) => other !== idx).map((other) => entries[other].slug);
      entries[idx].overlapPeers = peers;
      entries[idx].issues.push({
        code: "overlaps_existing_skill",
        severity: "warning",
        detail: `Overlaps with: ${peers.join(", ")}`,
      });
    }
  }

  // Recompute score & final health after cross-skill checks
  let editableCount = 0;
  let healthyCount = 0;
  let needsPolishCount = 0;
  let fragmentedOrMemoryCount = 0;

  for (const entry of entries) {
    entry.score = scoreFromIssues(entry.issues);
    entry.health = classifySkillHealth(entry.score, entry.issues);
    if (entry.editable) editableCount += 1;
    if (entry.health === "healthy") healthyCount += 1;
    else if (entry.health === "needs_polish") needsPolishCount += 1;
    else fragmentedOrMemoryCount += 1;
  }

  // Sort weakest / editable skills first for visibility
  entries.sort((a, b) => a.score - b.score || a.slug.localeCompare(b.slug));

  return {
    scannedAt: new Date().toISOString(),
    totalSkills: entries.length,
    editableCount,
    healthyCount,
    needsPolishCount,
    fragmentedOrMemoryCount,
    overlapClusterCount: overlapClusters.length,
    overlapClusters,
    entries,
  };
}

function batchDirFor(agentDir: string, batchId: string): string {
  return path.join(agentDir, "omp-web", "skill-curation-batches", batchId);
}

function batchManifestPath(agentDir: string, batchId: string): string {
  return path.join(agentDir, "omp-web", "skill-curation-batches", `${batchId}.json`);
}

function assertSafeBatchId(batchId: string): string {
  const clean = batchId.trim();
  if (!/^skill-batch-[a-z0-9-]+$/.test(clean)) {
    throw makeHttpError(`Invalid skill curation batchId: ${batchId}`, 400);
  }
  return clean;
}

async function resolveEditableSkillFile(
  rawFilePath: string,
  agentDir: string,
  allowedProjectRoots?: Set<string> | string[],
): Promise<{ filePath: string; skillDir: string; slug: string; scope: "global" | "project"; projectPath?: string }> {
  const clean = rawFilePath.trim();
  if (!clean || clean.includes("\0") || path.basename(clean) !== "SKILL.md") {
    throw makeHttpError(`Invalid SKILL.md path: ${rawFilePath}`, 400);
  }
  if (!existsSync(clean)) {
    throw makeHttpError(`Skill file does not exist: ${rawFilePath}`, 404);
  }
  const fileStat = lstatSync(clean);
  if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
    throw makeHttpError(`Refusing to modify symlink or non-regular SKILL.md: ${rawFilePath}`, 403);
  }
  const skillDir = path.dirname(clean);
  const dirStat = lstatSync(skillDir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw makeHttpError(`Refusing to modify symlinked skill directory: ${skillDir}`, 403);
  }
  const slug = path.basename(skillDir);
  if (!SKILL_SLUG_RE.test(slug)) {
    throw makeHttpError(`Invalid skill directory slug "${slug}".`, 400);
  }

  const realDir = realpathSync(skillDir);
  const skillsParent = path.dirname(realDir);
  const userSkillsRoot = realpathSyncOrResolve(path.join(agentDir, "skills"));
  const managedSkillsRoot = realpathSyncOrResolve(path.join(agentDir, "managed-skills"));

  if (skillsParent === userSkillsRoot || skillsParent === managedSkillsRoot) {
    return { filePath: realpathSync(clean), skillDir: realDir, slug, scope: "global" };
  }

  // Otherwise must be directly inside <allowedProjectRoot>/.omp/skills/<slug>/SKILL.md
  if (path.basename(skillsParent) === "skills" && path.basename(path.dirname(skillsParent)) === ".omp") {
    const projectCandidate = path.dirname(path.dirname(skillsParent));
    let allowedSet: Set<string>;
    if (allowedProjectRoots instanceof Set) {
      allowedSet = allowedProjectRoots;
    } else if (allowedProjectRoots) {
      allowedSet = new Set(allowedProjectRoots);
    } else {
      allowedSet = new Set(await getAllowedFileRoots());
      for (const reg of loadRegisteredProjectPaths(agentDir)) {
        allowedSet.add(realpathSyncOrResolve(reg));
      }
    }
    if (
      isPathWithinRoots(projectCandidate, allowedSet) &&
      (Boolean(allowedProjectRoots) || !isEphemeralTempPath(projectCandidate))
    ) {
      return {
        filePath: realpathSync(clean),
        skillDir: realDir,
        slug,
        scope: "project",
        projectPath: projectCandidate,
      };
    }
  }

  throw makeHttpError(`Skill path is outside OMP editable skill roots: ${rawFilePath}`, 403);
}

function realpathSyncOrResolve(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

async function resolveTargetSkillDir(
  op: SkillCurationOp,
  fallbackScope: "global" | "project",
  fallbackProjectPath: string | undefined,
  agentDir: string,
  allowedProjectRoots?: Set<string> | string[],
): Promise<{ targetSlug: string; targetDir: string; targetFile: string; scope: "global" | "project"; projectPath?: string }> {
  const targetSlug = (op.targetSlug ?? "").trim();
  if (!SKILL_SLUG_RE.test(targetSlug)) {
    throw makeHttpError(`Invalid target skill slug "${op.targetSlug ?? ""}".`, 400);
  }
  const scope = op.targetScope ?? fallbackScope;
  if (scope === "project") {
    const proj = (op.targetProjectPath ?? fallbackProjectPath ?? "").trim();
    if (!proj) {
      throw makeHttpError("targetProjectPath is required for project-scoped skill curation.", 400);
    }
    const resolvedProj = await resolveAllowedProjectDir(proj, agentDir, allowedProjectRoots);
    const root = path.join(resolvedProj, ".omp", "skills");
    const targetDir = path.join(root, targetSlug);
    return {
      targetSlug,
      targetDir,
      targetFile: path.join(targetDir, "SKILL.md"),
      scope: "project",
      projectPath: resolvedProj,
    };
  }
  const targetDir = path.join(agentDir, "skills", targetSlug);
  return {
    targetSlug,
    targetDir,
    targetFile: path.join(targetDir, "SKILL.md"),
    scope: "global",
  };
}

function validateGeneratedSkillContent(
  targetSlug: string,
  afterContent: string,
): string {
  const normalized = afterContent.replace(/\r\n/g, "\n").trim() + "\n";
  const bytes = Buffer.byteLength(normalized, "utf8");
  if (bytes === 0 || bytes > MAX_SKILL_BYTES) {
    throw makeHttpError(`Target SKILL.md byte size (${bytes}) is out of range (1..${MAX_SKILL_BYTES}).`, 400);
  }
  const check = auditSkillDocument({
    slug: targetSlug,
    content: normalized,
    filePath: path.join("<pending>", targetSlug, "SKILL.md"),
    baseDir: path.join("<pending>", targetSlug),
    rootKind: "omp_user",
    includeFullContent: false,
  });
  const errors = check.issues.filter((i) => i.severity === "error");
  if (errors.length > 0) {
    throw makeHttpError(
      `Target SKILL.md for "${targetSlug}" failed spec check: ${errors.map((e) => e.detail || e.code).join("; ")}`,
      400,
    );
  }
  if (check.bodyChars === 0) {
    throw makeHttpError(`Target SKILL.md body for "${targetSlug}" cannot be empty.`, 400);
  }
  return normalized;
}

/**
 * Execute approved skill curation operations atomically with full directory
 * archiving so every batch can be rolled back cleanly.
 */
export async function applySkillCurationOps(
  ops: SkillCurationOp[],
  options: {
    agentDir?: string;
    allowedProjectRoots?: Set<string> | string[];
  } = {},
): Promise<{ batchId: string; summary: SkillCurationApplySummary; manifest: SkillCurationBatchManifest }> {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw makeHttpError("At least one skill curation operation is required.", 400);
  }

  const agentDir = options.agentDir ?? getAgentDir();
  const batchId = `skill-batch-${randomUUID().slice(0, 8)}`;
  const batchRoot = batchDirFor(agentDir, batchId);
  const archiveRoot = path.join(batchRoot, "archived");
  const overwrittenRoot = path.join(batchRoot, "overwritten");

  const summary: SkillCurationApplySummary = {
    skillsConsolidated: 0,
    skillsDemotedToMemory: 0,
    skillsNormalized: 0,
    skillsArchived: 0,
  };

  const archivedDirsByOriginal = new Map<string, { originalDir: string; archiveSubdir: string }>();
  const overwrittenByOriginal = new Map<string, { originalDir: string; backupSubdir: string }>();
  const createdTargetDirs = new Set<string>();
  const insertedMemories: SkillCurationBatchManifest["insertedMemories"] = [];

  // Phase 1: Validate every operation and archive source directories before mutating anything.
  const prepared: Array<{
    op: SkillCurationOp;
    sources: Awaited<ReturnType<typeof resolveEditableSkillFile>>[];
    target?: Awaited<ReturnType<typeof resolveTargetSkillDir>>;
    validatedContent?: string;
  }> = [];

  for (const op of ops) {
    if (!op || !VALID_SKILL_CURATION_ACTIONS.has(op.action)) {
      throw makeHttpError(`Unsupported skill curation action: ${String(op?.action)}`, 400);
    }
    if (!Array.isArray(op.sourceSkillPaths) || op.sourceSkillPaths.length === 0) {
      throw makeHttpError(`Skill curation action "${op.action}" requires non-empty sourceSkillPaths.`, 400);
    }
    const sources: Awaited<ReturnType<typeof resolveEditableSkillFile>>[] = [];
    for (const srcPath of op.sourceSkillPaths) {
      sources.push(await resolveEditableSkillFile(srcPath, agentDir, options.allowedProjectRoots));
    }

    if (op.action === "merge_skills" || op.action === "rewrite_skill") {
      if (!op.afterContent || !op.afterContent.trim()) {
        throw makeHttpError(`${op.action} requires non-empty afterContent.`, 400);
      }
      const target = await resolveTargetSkillDir(
        op,
        sources[0].scope,
        sources[0].projectPath,
        agentDir,
        options.allowedProjectRoots,
      );
      const validatedContent = validateGeneratedSkillContent(target.targetSlug, op.afterContent);
      prepared.push({ op, sources, target, validatedContent });
    } else if (op.action === "demote_to_memory") {
      if (!op.memoryContent || !op.memoryContent.trim()) {
        throw makeHttpError("demote_to_memory requires non-empty memoryContent.", 400);
      }
      prepared.push({ op, sources });
    } else {
      prepared.push({ op, sources });
    }
  }

  // Phase 2: Archive source folders and any pre-existing unrelated target folder.
  mkdirSync(archiveRoot, { recursive: true, mode: 0o700 });
  mkdirSync(overwrittenRoot, { recursive: true, mode: 0o700 });

  let archiveSeq = 0;
  let overwriteSeq = 0;

  for (const item of prepared) {
    for (const src of item.sources) {
      if (!archivedDirsByOriginal.has(src.skillDir)) {
        const sub = `${archiveSeq++}-${src.slug}`;
        cpSync(src.skillDir, path.join(archiveRoot, sub), {
          recursive: true,
          verbatimSymlinks: true,
        });
        archivedDirsByOriginal.set(src.skillDir, {
          originalDir: src.skillDir,
          archiveSubdir: sub,
        });
      }
    }
    if (item.target) {
      const resolvedTarget = existsSync(item.target.targetDir)
        ? realpathSyncOrResolve(item.target.targetDir)
        : path.resolve(item.target.targetDir);
      if (
        existsSync(item.target.targetDir) &&
        !archivedDirsByOriginal.has(resolvedTarget) &&
        !overwrittenByOriginal.has(resolvedTarget)
      ) {
        const stat = lstatSync(item.target.targetDir);
        if (stat.isSymbolicLink()) {
          throw makeHttpError(`Refusing to overwrite symlinked target skill directory: ${item.target.targetDir}`, 403);
        }
        const sub = `${overwriteSeq++}-${item.target.targetSlug}`;
        cpSync(item.target.targetDir, path.join(overwrittenRoot, sub), {
          recursive: true,
          verbatimSymlinks: true,
        });
        overwrittenByOriginal.set(resolvedTarget, {
          originalDir: resolvedTarget,
          backupSubdir: sub,
        });
      }
    }
  }

  // Phase 3: Apply mutations.
  for (const item of prepared) {
    const { op, sources, target, validatedContent } = item;
    if ((op.action === "merge_skills" || op.action === "rewrite_skill") && target && validatedContent) {
      const targetExistedBefore =
        existsSync(target.targetDir) &&
        (archivedDirsByOriginal.has(realpathSyncOrResolve(target.targetDir)) ||
          overwrittenByOriginal.has(realpathSyncOrResolve(target.targetDir)));
      mkdirSync(target.targetDir, { recursive: true, mode: 0o755 });
      const resolvedTargetDir = realpathSync(target.targetDir);
      if (!targetExistedBefore) {
        createdTargetDirs.add(resolvedTargetDir);
      }
      writeTextAtomic(target.targetFile, validatedContent);

      for (const src of sources) {
        if (path.resolve(src.skillDir) !== path.resolve(resolvedTargetDir) && existsSync(src.skillDir)) {
          rmSync(src.skillDir, { recursive: true, force: true });
        }
      }
      if (op.action === "merge_skills") {
        summary.skillsConsolidated += sources.length;
      } else {
        summary.skillsNormalized += 1;
      }
    } else if (op.action === "demote_to_memory") {
      const targetBank = op.memoryBank?.trim() || "default";
      const created = createOmpGlobalMemory(
        {
          content: op.memoryContent!.trim(),
          bank: targetBank,
          memoryType: op.memoryType ?? "fact",
          scope: op.memoryScope ?? (targetBank === "default" ? "global" : "project"),
          importance: 0.85,
          source: "fox-skill-demotion",
          metadata: {
            demotedFromSlugs: op.sourceSlugs,
            batchId,
          },
        },
        agentDir,
      );
      insertedMemories.push({
        id: created.id,
        bank: created.bank,
        sourceTable: "working_memory",
        content: created.content,
      });
      for (const src of sources) {
        if (existsSync(src.skillDir)) {
          rmSync(src.skillDir, { recursive: true, force: true });
        }
      }
      summary.skillsDemotedToMemory += sources.length;
    } else if (op.action === "archive_skill") {
      for (const src of sources) {
        if (existsSync(src.skillDir)) {
          rmSync(src.skillDir, { recursive: true, force: true });
        }
      }
      summary.skillsArchived += sources.length;
    }
  }

  const manifest: SkillCurationBatchManifest = {
    batchId,
    createdAt: new Date().toISOString(),
    archivedSkills: [...archivedDirsByOriginal.values()],
    overwrittenTargets: [...overwrittenByOriginal.values()],
    createdTargetDirs: [...createdTargetDirs],
    insertedMemories,
    summary,
  };
  writeJsonAtomic(batchManifestPath(agentDir, batchId), manifest);
  return { batchId, summary, manifest };
}

/**
 * Roll back an applied skill curation batch, restoring all removed/edited
 * skill directories and deleting any memory rows inserted during demotion.
 */
export function rollbackSkillCurationBatch(
  batchId: string,
  agentDir: string = getAgentDir(),
): { batchId: string; restored: number; reverted: number } {
  const safeId = assertSafeBatchId(batchId);
  const manifestFile = batchManifestPath(agentDir, safeId);
  if (!existsSync(manifestFile)) {
    throw makeHttpError(`Skill curation batch not found: ${safeId}`, 404);
  }
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as SkillCurationBatchManifest;
  if (manifest.rolledBackAt) {
    throw makeHttpError(`Skill curation batch ${safeId} has already been rolled back.`, 409);
  }

  const batchRoot = batchDirFor(agentDir, safeId);
  const archiveRoot = path.join(batchRoot, "archived");
  const overwrittenRoot = path.join(batchRoot, "overwritten");

  let reverted = 0;
  let restored = 0;

  // 1. Delete newly created target skill dirs
  for (const createdDir of manifest.createdTargetDirs ?? []) {
    if (existsSync(createdDir)) {
      rmSync(createdDir, { recursive: true, force: true });
      reverted += 1;
    }
  }

  // 2. Delete inserted memory entries from demote_to_memory
  for (const mem of manifest.insertedMemories ?? []) {
    if (deleteOmpMemory({ id: mem.id, bank: mem.bank, sourceTable: mem.sourceTable }, agentDir)) {
      reverted += 1;
    }
  }

  // 3. Restore any pre-existing unrelated target dirs that were overwritten
  for (const item of manifest.overwrittenTargets ?? []) {
    const srcBackup = path.join(overwrittenRoot, item.backupSubdir);
    if (!existsSync(srcBackup)) continue;
    if (existsSync(item.originalDir)) {
      rmSync(item.originalDir, { recursive: true, force: true });
    }
    mkdirSync(path.dirname(item.originalDir), { recursive: true, mode: 0o755 });
    cpSync(srcBackup, item.originalDir, { recursive: true, verbatimSymlinks: true });
    restored += 1;
  }

  // 4. Restore every archived source skill directory
  for (const item of manifest.archivedSkills ?? []) {
    const srcBackup = path.join(archiveRoot, item.archiveSubdir);
    if (!existsSync(srcBackup)) continue;
    if (existsSync(item.originalDir)) {
      rmSync(item.originalDir, { recursive: true, force: true });
    }
    mkdirSync(path.dirname(item.originalDir), { recursive: true, mode: 0o755 });
    cpSync(srcBackup, item.originalDir, { recursive: true, verbatimSymlinks: true });
    restored += 1;
  }

  manifest.rolledBackAt = new Date().toISOString();
  writeJsonAtomic(manifestFile, manifest);
  return { batchId: safeId, restored, reverted };
}
