import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const env = { ...process.env };
// Actions expands unavailable secrets to empty strings. Tauri treats an empty
// signing identity as a request to sign, including on an unsigned build.
for (const key of ["APPLE_SIGNING_IDENTITY", "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID", "TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]) {
  if (env[key] === "") delete env[key];
}
if (process.platform === "linux") {
  env.FOXNIO_PATCHELF = env.PATCHELF ?? execFileSync("which", ["patchelf"], { encoding: "utf8" }).trim();
  env.PATCHELF = fileURLToPath(new URL("./appimage-patchelf.sh", import.meta.url));
  env.NO_STRIP = "1";
  // A parent AppImage can otherwise redirect linuxdeploy to its own SquashFS.
  delete env.TARGET_APPIMAGE;
  delete env.REDIRECT_APPIMAGE;
}

execFileSync("cargo", [
  "tauri", "build", "--config", "src-tauri/tauri.desktop.conf.json", ...process.argv.slice(2),
], { cwd: new URL("../", import.meta.url), env, stdio: "inherit" });
