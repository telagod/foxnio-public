import assert from "node:assert/strict";
import test from "node:test";

const { checkNpmUpdate, detectInstallMethod } = await import("./npm-update.ts");
const { isNewerVersion } = await import("./version-compare.ts");
// Restored key by key: Bun on Windows writes process.env through to the OS, where os.homedir() reads USERPROFILE.
const oldProfile = process.env.USERPROFILE;
test.after(() => {
  if (oldProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldProfile;
});

test("recognizes newer npm package versions", () => {
  assert.equal(isNewerVersion("0.2.1", "0.2.0"), true);
  assert.equal(isNewerVersion("1.0.0", "0.9.9"), true);
  assert.equal(isNewerVersion("0.2.0", "0.2.0"), false);
  assert.equal(isNewerVersion("0.1.9", "0.2.0"), false);
});

test("only treats a stable build as newer than the matching prerelease", () => {
  assert.equal(isNewerVersion("0.2.0", "0.2.0-beta.1"), true);
  assert.equal(isNewerVersion("0.2.0-beta.2", "0.2.0"), false);
  assert.equal(isNewerVersion("latest", "0.2.0"), false);
});

test("detectInstallMethod routes bun-global installs to bun", () => {
  process.env.USERPROFILE = "C:\\Users\\khaled";
  assert.equal(detectInstallMethod("C:\\Users\\khaled\\node_modules\\@kahme247\\ompweb"), "bun");
  assert.equal(detectInstallMethod("C:\\Users\\khaled\\node_modules\\.bin\\omp-web.cmd"), "bun");
  // Mixed separators (Windows-style path on a POSIX host, e.g. CI) must classify identically.
  assert.equal(detectInstallMethod("C:/Users/khaled/node_modules/@kahme247/ompweb"), "bun");
});

test("detectInstallMethod falls back to npm for anything else", () => {
  process.env.USERPROFILE = "C:\\Users\\khaled";
  assert.equal(detectInstallMethod("C:\\Users\\khaled\\AppData\\Roaming\\npm\\node_modules\\@kahme247\\ompweb"), "npm");
  assert.equal(detectInstallMethod("C:\\Program Files\\nodejs\\node_modules\\@kahme247\\ompweb"), "npm");
  assert.equal(detectInstallMethod("D:\\OtherProjects\\omp-web"), "npm");
});

test("desktop checks only FOXNIO app tags and keeps the Web package channel separate", async (t) => {
  const originalFetch = globalThis.fetch;
  const old = process.env.OMP_WEB_DESKTOP_MANAGED;
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (old === undefined) delete process.env.OMP_WEB_DESKTOP_MANAGED;
    else process.env.OMP_WEB_DESKTOP_MANAGED = old;
  });
  let tag = "v99.0.0";
  const urls = [];
  globalThis.fetch = async (url) => {
    urls.push(String(url));
    return Response.json({ tag_name: tag, version: "98.0.0" });
  };
  process.env.OMP_WEB_DESKTOP_MANAGED = "1";
  assert.equal((await checkNpmUpdate(true)).updateAvailable, false);
  tag = "app-v99.0.0";
  const app = await checkNpmUpdate(true);
  assert.equal(app.updateAvailable, true);
  assert.equal(app.availableVersion, "99.0.0");
  assert.equal(app.installMethod, "binary");
  assert.equal(app.updateCommand, "https://github.com/telagod/foxnio-public/releases/latest");
  assert.equal(urls[0], "https://api.github.com/repos/telagod/foxnio-public/releases/latest");
  delete process.env.OMP_WEB_DESKTOP_MANAGED;
  assert.equal((await checkNpmUpdate()).availableVersion, "98.0.0");
  assert.match(urls.at(-1), /^https:\/\/registry\.npmjs\.org\//);
});
