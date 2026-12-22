import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { queryOmpMemories } from "./memory-store";
import {
  applySkillCurationOps,
  auditSkillDocument,
  auditSkillLibrary,
  rollbackSkillCurationBatch,
} from "./skill-curation";

function writeSkill(dirRoot, slug, content, extras = {}) {
  const skillDir = path.join(dirRoot, slug);
  mkdirSync(skillDir, { recursive: true });
  const filePath = path.join(skillDir, "SKILL.md");
  writeFileSync(filePath, content, "utf8");
  for (const [rel, body] of Object.entries(extras)) {
    const target = path.join(skillDir, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, body, "utf8");
  }
  return { skillDir, filePath };
}

test("auditSkillDocument enforces YAML frontmatter, trigger cues, safe chars, and workflow structure", () => {
  const badFm = auditSkillDocument({
    slug: "bad-fm",
    content: "Just a plain one-liner memo without frontmatter.",
    filePath: "/tmp/skills/bad-fm/SKILL.md",
    baseDir: "/tmp/skills/bad-fm",
    rootKind: "omp_user",
  });
  const badCodes = new Set(badFm.issues.map((i) => i.code));
  assert.equal(badCodes.has("invalid_frontmatter"), true);
  assert.equal(badCodes.has("missing_description"), true);
  assert.equal(badCodes.has("too_short_like_memory"), true);
  assert.equal(badCodes.has("missing_workflow_structure"), true);
  assert.equal(badFm.health, "fragmented_or_memory");
  assert.equal(badFm.score, 0);

  const unsafeSlugMismatch = auditSkillDocument({
    slug: "solid-flicker",
    content: [
      "---",
      "name: other-name",
      "description: Passing wrapper objects to <List> breaks identity.",
      "---",
      "",
      "1. Pass stable keys directly to list items.",
      "2. Keep derived counts in separate memos.",
    ].join("\n"),
    filePath: "/tmp/skills/solid-flicker/SKILL.md",
    baseDir: "/tmp/skills/solid-flicker",
    rootKind: "omp_user",
  });
  const mismatchCodes = new Set(unsafeSlugMismatch.issues.map((i) => i.code));
  assert.equal(mismatchCodes.has("name_slug_mismatch"), true);
  assert.equal(mismatchCodes.has("description_unsafe_chars"), true);
  assert.equal(mismatchCodes.has("description_missing_trigger"), true);
  assert.equal(unsafeSlugMismatch.health, "fragmented_or_memory");

  const healthy = auditSkillDocument({
    slug: "deploy-service",
    content: [
      "---",
      "name: deploy-service",
      "description: Use when deploying the production service safely with rollback verification.",
      "---",
      "",
      "# Deploy Service",
      "",
      "## When to Use",
      "",
      "Run this workflow before swapping the live systemd unit.",
      "",
      "## Steps",
      "",
      "1. Build into an isolated staging directory without touching the running binary.",
      "2. Snapshot the previous bundle for instant rollback.",
      "3. Restart systemd and probe the live HTTP health endpoint.",
      "",
      "## Verification",
      "",
      "- Confirm systemctl status shows active and /healthz returns 200 OK.",
    ].join("\n"),
    filePath: "/tmp/skills/deploy-service/SKILL.md",
    baseDir: "/tmp/skills/deploy-service",
    rootKind: "omp_user",
  });
  assert.equal(healthy.score, 100);
  assert.equal(healthy.health, "healthy");
  assert.deepEqual(healthy.issues, []);
});

test("auditSkillLibrary clusters bilingual overlapping skills and protects symlink & lockfile skills", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-skill-audit-"));
  try {
    const userSkills = path.join(tempRoot, "skills");
    const externalDir = path.join(tempRoot, "external-ro");
    mkdirSync(userSkills, { recursive: true });
    mkdirSync(externalDir, { recursive: true });

    writeSkill(
      userSkills,
      "cn-split-to-global-tun-migration",
      [
        "---",
        "name: cn-split-to-global-tun-migration",
        "description: Steps to convert a CN/LAN split-routing TUN proxy into global proxy mode.",
        "---",
        "",
        "## Steps",
        "1. Backup config and remove geosite-cn direct rules.",
        "2. Route public DNS via proxy DoH and exclude Docker bridge + LAN subnets.",
        "3. Install systemd unit and verify DNS + fake-ip rejection.",
      ].join("\n"),
    );

    writeSkill(
      userSkills,
      "tun-proxy-service-cutover-checklist",
      [
        "---",
        "name: tun-proxy-service-cutover-checklist",
        "description: Checklist for cutting over a TUN proxy systemd service cleanly.",
        "---",
        "",
        "## 安装与切换步骤",
        "1. 停止残留代理避免 fake-ip DNS 污染，保留 Docker 与局域网直连。",
        "2. 切 global proxy 模式时移除国内直连和国内 DNS，确保 systemd 启动前检查生效。",
      ].join("\n"),
    );

    // Locked external skill
    writeSkill(
      userSkills,
      "installed-registry-skill",
      "---\nname: installed-registry-skill\ndescription: Read only locked.\n---\nshort memo",
    );
    writeFileSync(
      path.join(tempRoot, "skills-lock.json"),
      JSON.stringify({ skills: { "installed-registry-skill": { source: "github/demo" } } }),
      "utf8",
    );

    // Symlinked external skill
    const linkedSrc = writeSkill(
      externalDir,
      "linked-ext-skill",
      "---\nname: linked-ext-skill\ndescription: External symlink.\n---\nshort memo",
    );
    symlinkSync(linkedSrc.skillDir, path.join(userSkills, "linked-ext-skill"));

    const report = await auditSkillLibrary({ agentDir: tempRoot });
    assert.equal(report.totalSkills, 4);
    assert.equal(report.editableCount, 2);
    assert.equal(report.overlapClusterCount, 1);
    assert.deepEqual(
      report.overlapClusters[0].slugs.slice().sort(),
      ["cn-split-to-global-tun-migration", "tun-proxy-service-cutover-checklist"],
    );

    const alias = path.join(tempRoot, "agent-alias");
    symlinkSync(tempRoot, alias, "dir");
    const compactReport = await auditSkillLibrary({ agentDir: alias, includeFullContent: false });
    for (const entry of compactReport.entries.filter((entry) => entry.editable)) {
      assert.equal(entry.filePath, realpathSync(entry.filePath));
      assert.equal(entry.baseDir, path.dirname(entry.filePath));
    }
    assert.equal(compactReport.overlapClusterCount, 1);
    assert.deepEqual(
      compactReport.overlapClusters[0].slugs.slice().sort(),
      ["cn-split-to-global-tun-migration", "tun-proxy-service-cutover-checklist"],
    );
    assert.equal(compactReport.entries.every((e) => e.fullContent === undefined), true);

    const lockedEntry = report.entries.find((e) => e.slug === "installed-registry-skill");
    assert.equal(lockedEntry?.editable, false);
    assert.equal(lockedEntry?.readOnlyReason, "lockfile");

    const symEntry = report.entries.find((e) => e.slug === "linked-ext-skill");
    assert.equal(symEntry?.editable, false);
    assert.equal(symEntry?.readOnlyReason, "symlink");
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("applySkillCurationOps supports merge_skills, demote_to_memory, rewrite_skill, archive_skill and full rollback", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "fox-skill-ops-"));
  try {
    const userSkills = path.join(tempRoot, "skills");
    mkdirSync(userSkills, { recursive: true });

    const sA = writeSkill(
      userSkills,
      "camoufox-fingerprint-guide",
      "---\nname: camoufox-fingerprint-guide\ndescription: When headless fails switch to Camoufox.\n---\nOld guide",
      { "scripts/helper.sh": "#!/bin/sh\necho ok\n" },
    );
    const sB = writeSkill(
      userSkills,
      "vercel-camoufox-signup",
      "---\nname: vercel-camoufox-signup\ndescription: Vercel OTP uses Camoufox.\n---\nPre-download 1.31GB binary.",
    );
    const sShort = writeSkill(
      userSkills,
      "isolated-rule-memo",
      "---\nname: isolated-rule-memo\ndescription: Always pass --webpack.\n---\nUse --webpack in dev mode.",
    );
    const sPolish = writeSkill(
      userSkills,
      "needs-polish-skill",
      "---\nname: wrong-name\ndescription: Plain text with <tag>.\n---\nDo step A then step B.",
    );
    const sArchive = writeSkill(
      userSkills,
      "obsolete-dup-skill",
      "---\nname: obsolete-dup-skill\ndescription: Obsolete.\n---\nOld unused text.",
    );

    const consolidatedContent = [
      "---",
      "name: camoufox-fingerprint-guide",
      "description: Use when web automation hits headless Chromium fingerprinting and requires switching to Camoufox.",
      "---",
      "",
      "# Anti-Bot Fingerprint Switching",
      "",
      "## When to Use",
      "",
      "Apply when protected signup flows return generic failures across unrelated inputs.",
      "",
      "## Steps",
      "",
      "1. Pre-download the ~1.31GB Camoufox binary before timed windows begin.",
      "2. Switch from Chromium headless to Camoufox with humanize input.",
      "",
      "## Verification",
      "",
      "- Confirm target endpoint returns 200 and advances past challenge step.",
    ].join("\n");

    const normalizedContent = [
      "---",
      "name: needs-polish-skill",
      "description: Use when applying normalized steps safely without angle brackets.",
      "---",
      "",
      "## When to Use",
      "",
      "Run this procedure cleanly.",
      "",
      "## Steps",
      "",
      "1. Execute step A.",
      "2. Verify step B.",
    ].join("\n");

    const applied = await applySkillCurationOps(
      [
        {
          action: "merge_skills",
          sourceSkillPaths: [sA.filePath, sB.filePath],
          sourceSlugs: ["camoufox-fingerprint-guide", "vercel-camoufox-signup"],
          targetSlug: "camoufox-fingerprint-guide",
          targetScope: "global",
          afterContent: consolidatedContent,
        },
        {
          action: "demote_to_memory",
          sourceSkillPaths: [sShort.filePath],
          sourceSlugs: ["isolated-rule-memo"],
          memoryContent: "[From skill isolated-rule-memo] Always use --webpack in dev mode.",
          memoryBank: "default",
          memoryType: "instruction",
          memoryScope: "global",
        },
        {
          action: "rewrite_skill",
          sourceSkillPaths: [sPolish.filePath],
          sourceSlugs: ["needs-polish-skill"],
          targetSlug: "needs-polish-skill",
          targetScope: "global",
          afterContent: normalizedContent,
        },
        {
          action: "archive_skill",
          sourceSkillPaths: [sArchive.filePath],
          sourceSlugs: ["obsolete-dup-skill"],
        },
      ],
      { agentDir: tempRoot },
    );

    assert.equal(applied.summary.skillsConsolidated, 2);
    assert.equal(applied.summary.skillsDemotedToMemory, 1);
    assert.equal(applied.summary.skillsNormalized, 1);
    assert.equal(applied.summary.skillsArchived, 1);

    // Merged skill updated and bundled script preserved; removed peers deleted
    assert.ok(readFileSync(sA.filePath, "utf8").includes("Anti-Bot Fingerprint Switching"));
    assert.equal(existsSync(path.join(sA.skillDir, "scripts/helper.sh")), true);
    assert.equal(existsSync(sB.skillDir), false);
    assert.equal(existsSync(sShort.skillDir), false);
    assert.equal(existsSync(sArchive.skillDir), false);
    assert.ok(readFileSync(sPolish.filePath, "utf8").includes("name: needs-polish-skill"));

    // Demoted rule now lives in Mnemopi memory
    const memories = queryOmpMemories({ bank: "default", sourceTable: "working_memory", agentDir: tempRoot });
    assert.ok(memories.some((m) => m.content.includes("Always use --webpack in dev mode.")));

    // Roll back entire batch
    const rolledBack = rollbackSkillCurationBatch(applied.batchId, tempRoot);
    assert.ok(rolledBack.restored >= 5);
    assert.ok(rolledBack.reverted >= 1);

    assert.ok(readFileSync(sA.filePath, "utf8").includes("Old guide"));
    assert.equal(existsSync(path.join(sA.skillDir, "scripts/helper.sh")), true);
    assert.equal(existsSync(sB.filePath), true);
    assert.equal(existsSync(sShort.filePath), true);
    assert.equal(existsSync(sArchive.filePath), true);
    assert.ok(readFileSync(sPolish.filePath, "utf8").includes("name: wrong-name"));

    const memoriesAfter = queryOmpMemories({ bank: "default", sourceTable: "working_memory", agentDir: tempRoot });
    assert.equal(memoriesAfter.some((m) => m.content.includes("Always use --webpack")), false);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
