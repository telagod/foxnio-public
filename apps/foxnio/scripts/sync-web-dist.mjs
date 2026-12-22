import { execFileSync, execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");
const webDist = path.join(appRoot, "web-dist");
const shellSrc = path.join(appRoot, "shell");

const args = new Set(process.argv.slice(2));
const forceRebuild = args.has("--rebuild");

// npm's Windows shims are .cmd files. Use the same pinned executable on every host.
const bunExecutable = path.join(repoRoot, "node_modules", "bun", "bin", "bun.exe");

function ensureWebBuilt() {
  const indexHtml = path.join(repoRoot, "dist", "index.html");
  if (!forceRebuild && existsSync(indexHtml)) return;
  console.log("[foxnio] Building Foxnio UI SPA into dist/ ...");
  execSync("npm run build", { cwd: repoRoot, stdio: "inherit" });
  if (!existsSync(indexHtml)) {
    throw new Error(`Expected ${indexHtml} after npm run build`);
  }
}

function copyDirectoryContents(srcDir, destDir, { skipExisting = false } = {}) {
  if (!existsSync(srcDir)) return;
  mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    if (skipExisting && existsSync(to)) continue;
    cpSync(from, to, { recursive: true });
  }
}

function bundleShellAssets() {
  const outDir = path.join(webDist, "_foxnio");
  mkdirSync(outDir, { recursive: true });

  cpSync(path.join(shellSrc, "index.html"), path.join(outDir, "index.html"));
  cpSync(path.join(shellSrc, "boot.html"), path.join(outDir, "boot.html"));
  cpSync(path.join(shellSrc, "shell.css"), path.join(outDir, "shell.css"));
  cpSync(path.join(repoRoot, "public", "icon.svg"), path.join(outDir, "icon.svg"));

  for (const entry of ["preferences.ts", "shell.ts", "bridge.ts"]) {
    const entrypoint = path.join(shellSrc, entry);
    const outFile = path.join(outDir, entry.replace(/\.ts$/, ".js"));
    execFileSync(
      bunExecutable,
      ["build", entrypoint, "--outfile", outFile, "--target=browser", "--minify"],
      { cwd: appRoot, stdio: "inherit" },
    );
  }
}

ensureWebBuilt();

rmSync(webDist, { recursive: true, force: true });
mkdirSync(webDist, { recursive: true });

copyDirectoryContents(path.join(repoRoot, "dist"), webDist);
copyDirectoryContents(path.join(repoRoot, "public"), webDist, { skipExisting: true });

const katexDist = path.join(repoRoot, "node_modules", "katex", "dist");
if (existsSync(katexDist)) {
  cpSync(katexDist, path.join(webDist, "katex"), { recursive: true });
}

bundleShellAssets();
console.log(`[foxnio] Synced web-dist -> ${path.relative(repoRoot, webDist)}`);
