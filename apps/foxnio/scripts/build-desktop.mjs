import { execFileSync } from "node:child_process";

const env = { ...process.env };
if (process.platform === "linux") {
  // linuxdeploy's bundled patchelf corrupts Bun executables when rewriting RPATH.
  // Use the system tool and keep the compiled payloads intact.
  env.PATCHELF ??= execFileSync("which", ["patchelf"], { encoding: "utf8" }).trim();
  env.NO_STRIP = "1";
  // A parent AppImage can otherwise redirect linuxdeploy to its own SquashFS.
  delete env.TARGET_APPIMAGE;
  delete env.REDIRECT_APPIMAGE;
}

execFileSync("cargo", [
  "tauri", "build", "--config", "src-tauri/tauri.desktop.conf.json", ...process.argv.slice(2),
], { cwd: new URL("../", import.meta.url), env, stdio: "inherit" });
