import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const appRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(appRoot, "../..");
const binariesDir = path.join(appRoot, "src-tauri", "binaries");

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    target: { type: "string" },
    binary: { type: "string" },
  },
});

function detectHostTriple() {
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = /^host:\s*(\S+)$/m.exec(out);
  if (!match) throw new Error("Could not detect Rust host target triple via rustc -vV");
  return match[1];
}

function releaseDirNameForTriple(triple) {
  if (triple.includes("windows")) {
    return triple.startsWith("aarch64") ? "ompweb-windows-arm64" : "ompweb-windows-x64";
  }
  if (triple.includes("apple-darwin")) {
    return triple.startsWith("aarch64") ? "ompweb-darwin-arm64" : "ompweb-darwin-x64";
  }
  if (triple.includes("linux")) {
    return triple.startsWith("aarch64") ? "ompweb-linux-arm64" : "ompweb-linux-x64";
  }
  throw new Error(`Unsupported desktop target triple for sidecar: ${triple}`);
}

const triple = values.target ?? detectHostTriple();
const isWindows = triple.includes("windows");
const exeExt = isWindows ? ".exe" : "";

let sourceBinary = values.binary ? path.resolve(values.binary) : null;
if (!sourceBinary) {
  const releaseDir = path.join(repoRoot, "release", releaseDirNameForTriple(triple));
  sourceBinary = path.join(releaseDir, `ompweb${exeExt}`);
}

if (!existsSync(sourceBinary)) {
  console.error(`[foxnio] Server binary not found: ${sourceBinary}`);
  console.error("Run `npm run build:binary` in the repository root first, or pass --binary <path>.");
  process.exit(1);
}

mkdirSync(binariesDir, { recursive: true });
const destBinary = path.join(binariesDir, `foxnio-server-${triple}${exeExt}`);
copyFileSync(sourceBinary, destBinary);
if (!isWindows) {
  chmodSync(destBinary, 0o755);
}
console.log(`[foxnio] Staged foxnio-server sidecar: ${path.relative(repoRoot, destBinary)}`);
