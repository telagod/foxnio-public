import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const {
  APP_TOKEN_PREFIX,
  LAST_SEEN_DEBOUNCE_MS,
  appDevicesPath,
  createAppDevice,
  createPairingOffer,
  listAppDevices,
  redeemPairingCode,
  resetPairingCodesForTests,
  revokeAppDevice,
  verifyAppDeviceToken,
} = await import("./app-auth.ts");
const { hashPassword } = await import("./web-password-hash.ts");
const { requestOwner } = await import("./web-auth.ts");
const { proxy } = await import("../proxy.ts");
const loginRoute = await import("../app/api/app-auth/login/route.ts");
const pairRoute = await import("../app/api/app-auth/pair/route.ts");
const redeemRoute = await import("../app/api/app-auth/pair/redeem/route.ts");
const devicesRoute = await import("../app/api/app-auth/devices/route.ts");

const PASSWORD = "correct horse battery staple";
const PASSWORD_HASH = hashPassword(PASSWORD, { logN: 12 });

function setupIsolatedAgentDir(t, envOverrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "omp-app-auth-"));
  const saved = new Map();
  for (const key of ["PI_CODING_AGENT_DIR", "OMP_WEB_PASSWORD_HASH", "OMP_WEB_PASSWORD"]) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.PI_CODING_AGENT_DIR = dir;
  for (const [k, v] of Object.entries(envOverrides)) process.env[k] = v;
  resetPairingCodesForTests();
  t.after(() => {
    resetPairingCodesForTests();
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("creates app devices with hashed tokens, 0600 permissions, and debounced lastSeenAt", (t) => {
  setupIsolatedAgentDir(t);
  const now = 1_700_000_000_000;
  const { device, token } = createAppDevice("My Pixel", "android", now);
  assert.ok(token.startsWith(APP_TOKEN_PREFIX));
  assert.equal(device.name, "My Pixel");
  assert.equal(device.platform, "android");
  assert.equal(device.lastSeenAt, null);

  const file = appDevicesPath();
  const raw = readFileSync(file, "utf8");
  assert.equal(raw.includes(token), false, "plaintext token must never be stored on disk");
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }

  assert.equal(listAppDevices().length, 1);
  assert.equal("tokenHash" in listAppDevices()[0], false);

  const firstVerify = verifyAppDeviceToken(token, now + 1_000);
  assert.ok(firstVerify);
  assert.equal(firstVerify.id, device.id);
  assert.equal(firstVerify.lastSeenAt, new Date(now + 1_000).toISOString());

  // Inside debounce window: timestamp stays unchanged
  const secondVerify = verifyAppDeviceToken(token, now + 2_000);
  assert.ok(secondVerify);
  assert.equal(secondVerify.lastSeenAt, new Date(now + 1_000).toISOString());

  // Past debounce window: timestamp advances
  const thirdVerify = verifyAppDeviceToken(token, now + 1_000 + LAST_SEEN_DEBOUNCE_MS);
  assert.ok(thirdVerify);
  assert.equal(thirdVerify.lastSeenAt, new Date(now + 1_000 + LAST_SEEN_DEBOUNCE_MS).toISOString());

  assert.equal(revokeAppDevice(device.id), true);
  assert.equal(revokeAppDevice(device.id), false);
  assert.equal(verifyAppDeviceToken(token, now + 2_000 + LAST_SEEN_DEBOUNCE_MS), null);
});

test("pairing offers are single-use and expire", (t) => {
  setupIsolatedAgentDir(t);
  const now = 1_700_000_000_000;
  const offer = createPairingOffer({ serverUrl: "https://fox.example.com/", ttlMs: 60_000, now });
  assert.equal(offer.serverUrl, "https://fox.example.com");
  assert.equal(offer.pairingUri, `foxnio://pair?url=${encodeURIComponent("https://fox.example.com")}&code=${encodeURIComponent(offer.code)}`);

  // Expired offer cannot be redeemed
  const expired = redeemPairingCode(offer.code, { deviceName: "Phone", platform: "ios", now: now + 60_000 });
  assert.equal(expired, null);

  const fresh = createPairingOffer({ serverUrl: "https://fox.example.com", ttlMs: 60_000, now });
  const redeemed = redeemPairingCode(fresh.code, { deviceName: "iPhone", platform: "ios", now: now + 5_000 });
  assert.ok(redeemed);
  assert.equal(redeemed.device.platform, "ios");
  assert.ok(redeemed.token.startsWith(APP_TOKEN_PREFIX));

  // Replay fails immediately
  const replay = redeemPairingCode(fresh.code, { deviceName: "Attacker", platform: "linux", now: now + 6_000 });
  assert.equal(replay, null);
});

test("proxy enforces Bearer device tokens and blocks cross-origin browser requests", (t) => {
  setupIsolatedAgentDir(t, { OMP_WEB_PASSWORD_HASH: PASSWORD_HASH });
  const { device, token } = createAppDevice("MacBook", "macos");

  // Unauthenticated /api/app-info -> 401
  const unauth = proxy(new Request("http://localhost:30177/api/app-info"));
  assert.ok(unauth instanceof Response);
  assert.equal(unauth.status, 401);

  // Public app-auth endpoints remain reachable without session
  assert.equal(proxy(new Request("http://localhost:30177/api/app-auth/login")), "public");
  assert.equal(proxy(new Request("http://localhost:30177/api/app-auth/pair/redeem", { method: "POST" })), "public");

  // Privileged app-auth endpoints stay protected
  const gatedPair = proxy(new Request("http://localhost:30177/api/app-auth/pair", { method: "POST" }));
  assert.ok(gatedPair instanceof Response);
  assert.equal(gatedPair.status, 401);
  const gatedDevices = proxy(new Request("http://localhost:30177/api/app-auth/devices"));
  assert.ok(gatedDevices instanceof Response);
  assert.equal(gatedDevices.status, 401);

  // Valid Bearer token authenticates protected routes and produces stable app owner
  const authedReq = new Request("http://localhost:30177/api/app-info", {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(proxy(authedReq), "authenticated");
  const owner = requestOwner(authedReq);
  assert.ok(owner.startsWith("app:"));
  assert.equal(owner, requestOwner(authedReq));

  // Cross-origin browser request even with Bearer or public route -> 403
  const evilReq = new Request("http://localhost:30177/api/app-auth/login", {
    method: "POST",
    headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
  });
  const evilRes = proxy(evilReq);
  assert.ok(evilRes instanceof Response);
  assert.equal(evilRes.status, 403);

  // Revoking invalidates Bearer immediately
  revokeAppDevice(device.id);
  const revokedRes = proxy(authedReq);
  assert.ok(revokedRes instanceof Response);
  assert.equal(revokedRes.status, 401);
});

test("app-auth routes handle login, pairing, device listing, and revocation end-to-end", async (t) => {
  setupIsolatedAgentDir(t, { OMP_WEB_PASSWORD_HASH: PASSWORD_HASH });

  const infoRes = loginRoute.GET();
  assert.equal(infoRes.status, 200);
  const infoJson = await infoRes.json();
  assert.equal(infoJson.authRequired, true);
  assert.equal(infoJson.name, "foxnio");

  const badLogin = await loginRoute.POST(
    new Request("http://localhost:30177/api/app-auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong", deviceName: "Linux Box", platform: "linux" }),
    }),
  );
  assert.equal(badLogin.status, 401);

  const okLogin = await loginRoute.POST(
    new Request("http://localhost:30177/api/app-auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: PASSWORD, deviceName: "Linux Box", platform: "linux" }),
    }),
  );
  assert.equal(okLogin.status, 200);
  const loginJson = await okLogin.json();
  assert.ok(loginJson.token.startsWith(APP_TOKEN_PREFIX));
  assert.equal(loginJson.device.platform, "linux");

  const pairRes = pairRoute.POST(
    new Request("http://internal/api/app-auth/pair", {
      method: "POST",
      headers: {
        "x-forwarded-proto": "https",
        "x-forwarded-host": "fox.tailnet.ts.net",
      },
    }),
  );
  assert.equal(pairRes.status, 200);
  const pairJson = await pairRes.json();
  assert.equal(pairJson.serverUrl, "https://fox.tailnet.ts.net");
  assert.ok(pairJson.pairingUri.startsWith("foxnio://pair?"));

  const redeemRes = await redeemRoute.POST(
    new Request("http://localhost:30177/api/app-auth/pair/redeem", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: pairJson.code, deviceName: "iPad Pro", platform: "ios" }),
    }),
  );
  assert.equal(redeemRes.status, 200);
  const redeemJson = await redeemRes.json();
  assert.equal(redeemJson.device.name, "iPad Pro");

  const listRes = devicesRoute.GET();
  const listJson = await listRes.json();
  assert.equal(listJson.devices.length, 2);

  const delRes = await devicesRoute.DELETE(
    new Request(`http://localhost:30177/api/app-auth/devices?id=${encodeURIComponent(redeemJson.device.id)}`, {
      method: "DELETE",
    }),
  );
  assert.equal(delRes.status, 200);

  const listAfter = await devicesRoute.GET().json();
  assert.equal(listAfter.devices.length, 1);
  assert.equal(listAfter.devices[0].id, loginJson.device.id);
});
