import { execFileSync, execSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");
const tauriDir = path.join(appRoot, "src-tauri");
const binariesDir = path.join(tauriDir, "binaries");
const runtimeDir = path.join(tauriDir, "resources", "runtime");

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    target: { type: "string" },
    "no-runner": { type: "boolean" },
    "no-reuse-runner": { type: "boolean" },
  },
});

function detectHostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = /^host:\s*(\S+)$/m.exec(out);
  if (!match) throw new Error("Could not detect Rust host target triple via rustc -vV");
  return match[1];
}

function resolveTargetSpec(triple) {
  switch (triple) {
    case "x86_64-unknown-linux-gnu":
      return { bunTarget: "bun-linux-x64-baseline", releaseDir: "ompweb-linux-x64", windows: false };
    case "aarch64-unknown-linux-gnu":
      return { bunTarget: "bun-linux-arm64", releaseDir: "ompweb-linux-arm64", windows: false };
    case "aarch64-apple-darwin":
      return { bunTarget: "bun-darwin-arm64", releaseDir: "ompweb-darwin-arm64", windows: false };
    case "x86_64-apple-darwin":
      return { bunTarget: "bun-darwin-x64-baseline", releaseDir: "ompweb-darwin-x64", windows: false };
    case "x86_64-pc-windows-msvc":
      return { bunTarget: "bun-windows-x64-baseline", releaseDir: "ompweb-windows-x64", windows: true };
    default:
      throw new Error(`Unsupported desktop target triple: ${triple}`);
  }
}

function resolveBunExecutable() {
  const localBun = path.join(repoRoot, "node_modules", ".bin", process.platform === "win32" ? "bun.exe" : "bun");
  if (existsSync(localBun)) return localBun;
  return "bun";
}

const triple = values.target ?? detectHostTriple();
const spec = resolveTargetSpec(triple);
const exeExt = spec.windows ? ".exe" : "";
const releaseOutDir = path.join(repoRoot, "release", spec.releaseDir);
const ompwebName = `ompweb${exeExt}`;
const runnerName = `ompweb-omp${exeExt}`;
const existingRunnerPath = path.join(releaseOutDir, runnerName);

if (!existsSync(path.join(repoRoot, "dist", "index.html"))) {
  console.log("[foxnio] Building presentation SPA into dist/ ...");
  execSync("npm run build", { cwd: repoRoot, stdio: "inherit" });
}

const skipRunner = Boolean(values["no-runner"]);
const reuseExistingRunner = !skipRunner && !values["no-reuse-runner"] && existsSync(existingRunnerPath);

let preservedRunnerTmpDir = null;
let preservedRunnerPath = null;
if (reuseExistingRunner) {
  preservedRunnerTmpDir = mkdtempSync(path.join(tmpdir(), "foxnio-runner-keep-"));
  preservedRunnerPath = path.join(preservedRunnerTmpDir, runnerName);
  console.log(`[foxnio] Reusing existing OMP core runner ${path.relative(repoRoot, existingRunnerPath)}`);
  copyFileSync(existingRunnerPath, preservedRunnerPath);
}

try {
  const bun = resolveBunExecutable();
  const buildArgs = ["scripts/build-binary.ts", "--target", spec.bunTarget];
  if (skipRunner || reuseExistingRunner) {
    buildArgs.push("--no-runner");
  }
  console.log(`[foxnio] Compiling foxnio-server presentation binary (${spec.bunTarget}) ...`);
  execFileSync(bun, buildArgs, { cwd: repoRoot, stdio: "inherit" });

  if (preservedRunnerPath && existsSync(preservedRunnerPath)) {
    copyFileSync(preservedRunnerPath, existingRunnerPath);
    if (!spec.windows) chmodSync(existingRunnerPath, 0o755);
  }
} finally {
  if (preservedRunnerTmpDir) {
    rmSync(preservedRunnerTmpDir, { recursive: true, force: true });
  }
}

const compiledServer = path.join(releaseOutDir, ompwebName);
if (!existsSync(compiledServer)) {
  throw new Error(`Expected compiled foxnio-server binary at ${compiledServer}`);
}

const syncSiblingCopy = (sourcePath, fileName) => {
  for (const profile of ["debug", "release"]) {
    const destPath = path.join(tauriDir, "target", profile, fileName);
    if (!existsSync(destPath)) continue;
    const tempPath = `${destPath}.tmp-${process.pid}`;
    copyFileSync(sourcePath, tempPath);
    if (!spec.windows) chmodSync(tempPath, 0o755);
    renameSync(tempPath, destPath);
    console.log(`[foxnio] Updated sibling target/${profile} binary -> ${path.relative(repoRoot, destPath)}`);
  }
};

mkdirSync(binariesDir, { recursive: true });
const stagedServer = path.join(binariesDir, `foxnio-server-${triple}${exeExt}`);
copyFileSync(compiledServer, stagedServer);
if (!spec.windows) chmodSync(stagedServer, 0o755);
console.log(`[foxnio] Staged presentation server -> ${path.relative(repoRoot, stagedServer)}`);
syncSiblingCopy(stagedServer, `foxnio-server${exeExt}`);

if (!skipRunner) {
  const compiledRunner = path.join(releaseOutDir, runnerName);
  if (!existsSync(compiledRunner)) {
    throw new Error(`Expected OMP core runner binary at ${compiledRunner}`);
  }
  const stagedRunner = path.join(binariesDir, `omp-core-${triple}${exeExt}`);
  copyFileSync(compiledRunner, stagedRunner);
  if (!spec.windows) chmodSync(stagedRunner, 0o755);
  console.log(`[foxnio] Staged OMP core engine -> ${path.relative(repoRoot, stagedRunner)}`);
  syncSiblingCopy(stagedRunner, `omp-core${exeExt}`);
}

rmSync(runtimeDir, { recursive: true, force: true });
mkdirSync(runtimeDir, { recursive: true });
for (const entry of ["dist", "public", "node_modules", "app", "licenses", "LICENSE", "build-info.json"]) {
  const from = path.join(releaseOutDir, entry);
  if (existsSync(from)) {
    cpSync(from, path.join(runtimeDir, entry), { recursive: true });
  }
}
console.log(`[foxnio] Staged runtime resources -> ${path.relative(repoRoot, runtimeDir)}`);
