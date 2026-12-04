import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getAgentDir } from "./omp/paths";

export type AppPlatform = "windows" | "macos" | "linux" | "android" | "ios" | "unknown";

export interface AppDeviceRecord {
  id: string;
  name: string;
  platform: AppPlatform;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export type PublicAppDevice = Omit<AppDeviceRecord, "tokenHash">;

export interface PairingOffer {
  code: string;
  serverUrl: string;
  expiresAtMs: number;
  expiresAt: string;
}

export const APP_TOKEN_PREFIX = "fox_app_";
export const PAIR_CODE_PREFIX = "fox_pair_";
export const DEFAULT_PAIRING_TTL_MS = 5 * 60_000;
export const MAX_ACTIVE_PAIRINGS = 32;
export const LAST_SEEN_DEBOUNCE_MS = 5 * 60_000;
const MAX_DEVICE_NAME_LENGTH = 100;

declare global {
  var __ompAppPairingCodes: Map<string, PairingOffer> | undefined;
}

function pairingStore(): Map<string, PairingOffer> {
  return (globalThis.__ompAppPairingCodes ??= new Map());
}

export function appDevicesPath(): string {
  return resolve(getAgentDir(), "omp-web", "app-devices.json");
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function sha256Hex(value: string): string {
  return sha256Digest(value).toString("hex");
}

export function normalizeAppPlatform(platform?: string | null): AppPlatform {
  if (typeof platform !== "string") return "unknown";
  const normalized = platform.trim().toLowerCase();
  if (normalized === "windows" || normalized === "win32") return "windows";
  if (normalized === "macos" || normalized === "darwin") return "macos";
  if (normalized === "linux") return "linux";
  if (normalized === "android") return "android";
  if (normalized === "ios") return "ios";
  return "unknown";
}

export function normalizeDeviceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_DEVICE_NAME_LENGTH) {
    throw new Error(`Device name must be 1..${MAX_DEVICE_NAME_LENGTH} characters`);
  }
  return trimmed;
}

/** Extract an app device bearer token (`fox_app_...`) from the Authorization header. */
export function extractAppBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  return token.startsWith(APP_TOKEN_PREFIX) ? token : null;
}

function parseAppDeviceRecord(raw: unknown): AppDeviceRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || typeof r.tokenHash !== "string" || !/^[0-9a-f]{64}$/i.test(r.tokenHash)) {
    return null;
  }
  return {
    id: r.id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : "Foxnio App",
    platform: normalizeAppPlatform(typeof r.platform === "string" ? r.platform : undefined),
    tokenHash: r.tokenHash.toLowerCase(),
    createdAt: typeof r.createdAt === "string" ? r.createdAt : "",
    lastSeenAt: typeof r.lastSeenAt === "string" ? r.lastSeenAt : null,
  };
}

export function toPublicAppDevice(record: AppDeviceRecord): PublicAppDevice {
  return {
    id: record.id,
    name: record.name,
    platform: record.platform,
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
  };
}

/** app-devices.json exists but cannot be read or parsed. */
export class AppDevicesUnreadableError extends Error {
  readonly name = "AppDevicesUnreadableError";
}

export function readAppDevices(file = appDevicesPath()): AppDeviceRecord[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new AppDevicesUnreadableError(`Cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppDevicesUnreadableError(`${file} is not valid JSON`);
  }
  const devices = parsed && typeof parsed === "object" && "devices" in parsed ? parsed.devices : undefined;
  if (!Array.isArray(devices)) throw new AppDevicesUnreadableError(`${file} has no devices list`);
  return devices.map(parseAppDeviceRecord).filter((d): d is AppDeviceRecord => d !== null);
}

export function loadAppDevices(file = appDevicesPath()): AppDeviceRecord[] {
  try {
    return readAppDevices(file);
  } catch {
    return [];
  }
}

export function listAppDevices(file = appDevicesPath()): PublicAppDevice[] {
  return readAppDevices(file).map(toPublicAppDevice);
}

function saveAppDevices(devices: AppDeviceRecord[], file = appDevicesPath()): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ devices }, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Windows does not support POSIX chmod bits.
    }
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) rmSync(temp, { force: true });
  }
}

/** Create and persist a new paired app device. Returns the plaintext token once. */
export function createAppDevice(
  name: string,
  platform?: string,
  now = Date.now(),
  file = appDevicesPath(),
): { device: PublicAppDevice; token: string } {
  const normalizedName = normalizeDeviceName(name);
  const token = `${APP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const record: AppDeviceRecord = {
    id: randomUUID(),
    name: normalizedName,
    platform: normalizeAppPlatform(platform),
    tokenHash: sha256Hex(token),
    createdAt: new Date(now).toISOString(),
    lastSeenAt: null,
  };
  saveAppDevices([...readAppDevices(file), record], file);
  return { device: toPublicAppDevice(record), token };
}

/** Constant-time verification of an app device bearer token, with debounced lastSeenAt updates. */
export function verifyAppDeviceToken(
  token: string | null | undefined,
  now = Date.now(),
  file = appDevicesPath(),
): AppDeviceRecord | null {
  if (typeof token !== "string" || !token.startsWith(APP_TOKEN_PREFIX)) return null;
  let devices: AppDeviceRecord[];
  try {
    devices = readAppDevices(file);
  } catch {
    return null;
  }

  const presented = sha256Digest(token);
  let matched: AppDeviceRecord | null = null;
  for (const device of devices) {
    const stored = Buffer.from(device.tokenHash, "hex");
    if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
      matched = device;
      break;
    }
  }
  if (!matched) return null;

  const lastSeenMs = matched.lastSeenAt ? Date.parse(matched.lastSeenAt) : NaN;
  if (!Number.isFinite(lastSeenMs) || now - lastSeenMs >= LAST_SEEN_DEBOUNCE_MS) {
    matched.lastSeenAt = new Date(now).toISOString();
    try {
      saveAppDevices(devices, file);
    } catch {
      // Best-effort touch: verification must still succeed if filesystem write fails.
    }
  }
  return matched;
}

export function revokeAppDevice(id: string, file = appDevicesPath()): boolean {
  const devices = readAppDevices(file);
  const remaining = devices.filter((device) => device.id !== id);
  if (remaining.length === devices.length) return false;
  saveAppDevices(remaining, file);
  return true;
}

function pruneExpiredPairings(now: number): Map<string, PairingOffer> {
  const store = pairingStore();
  for (const [key, offer] of store) {
    if (offer.expiresAtMs <= now) store.delete(key);
  }
  return store;
}

/** Create an ephemeral, single-use pairing code and `foxnio://pair` deep link. */
export function createPairingOffer({
  serverUrl,
  ttlMs = DEFAULT_PAIRING_TTL_MS,
  now = Date.now(),
}: {
  serverUrl: string;
  ttlMs?: number;
  now?: number;
}): { code: string; expiresAt: string; serverUrl: string; pairingUri: string } {
  const cleanUrl = serverUrl.replace(/\/+$/, "");
  const store = pruneExpiredPairings(now);
  while (store.size >= MAX_ACTIVE_PAIRINGS) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
  const code = `${PAIR_CODE_PREFIX}${randomBytes(12).toString("base64url")}`;
  const expiresAtMs = now + Math.max(1_000, ttlMs);
  const expiresAt = new Date(expiresAtMs).toISOString();
  const offer: PairingOffer = { code, serverUrl: cleanUrl, expiresAtMs, expiresAt };
  store.set(code, offer);
  const pairingUri = `foxnio://pair?url=${encodeURIComponent(cleanUrl)}&code=${encodeURIComponent(code)}`;
  return { code, expiresAt, serverUrl: cleanUrl, pairingUri };
}

/** Redeem a single-use pairing code for a persistent app device token. */
export function redeemPairingCode(
  code: string,
  {
    deviceName,
    platform,
    now = Date.now(),
    file = appDevicesPath(),
  }: {
    deviceName: string;
    platform?: string;
    now?: number;
    file?: string;
  },
): { device: PublicAppDevice; token: string } | null {
  if (typeof code !== "string" || !code.startsWith(PAIR_CODE_PREFIX)) return null;
  const store = pruneExpiredPairings(now);
  const presented = sha256Digest(code);
  let matchedKey: string | null = null;
  for (const key of store.keys()) {
    const candidate = sha256Digest(key);
    if (candidate.length === presented.length && timingSafeEqual(candidate, presented)) {
      matchedKey = key;
      break;
    }
  }
  if (!matchedKey) return null;
  store.delete(matchedKey);
  return createAppDevice(deviceName, platform, now, file);
}

/** Test seam: clear in-memory pairing offers. */
export function resetPairingCodesForTests(): void {
  pairingStore().clear();
}
