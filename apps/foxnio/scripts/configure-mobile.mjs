import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const genRoot = path.join(appRoot, "src-tauri", "gen");
const args = new Set(process.argv.slice(2));
const runAndroid = args.has("--android") || (!args.has("--android") && !args.has("--ios"));
const runIos = args.has("--ios") || (!args.has("--android") && !args.has("--ios"));

function configureAndroid() {
  const androidRoot = path.join(genRoot, "android");
  if (!existsSync(androidRoot)) {
    console.log("[configure-mobile] src-tauri/gen/android not found yet; skipping Android patching.");
    return;
  }

  const xmlDir = path.join(androidRoot, "app", "src", "main", "res", "xml");
  mkdirSync(xmlDir, { recursive: true });
  const networkSecurityPath = path.join(xmlDir, "network_security_config.xml");
  const networkSecurityXml = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">localhost</domain>
  </domain-config>
</network-security-config>
`;
  writeFileSync(networkSecurityPath, networkSecurityXml, "utf8");

  const manifestPath = path.join(androidRoot, "app", "src", "main", "AndroidManifest.xml");
  if (!existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
  }
  let manifest = readFileSync(manifestPath, "utf8");

  for (const perm of [
    "android.permission.INTERNET",
    "android.permission.POST_NOTIFICATIONS",
  ]) {
    if (!manifest.includes(perm)) {
      manifest = manifest.replace(
        "<application",
        `    <uses-permission android:name="${perm}" />\n    <application`,
      );
    }
  }

  if (!manifest.includes("android:networkSecurityConfig")) {
    manifest = manifest.replace(
      "<application",
      '<application android:networkSecurityConfig="@xml/network_security_config"',
    );
  }

  if (!manifest.includes('android:scheme="foxnio"')) {
    const intentFilter = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="foxnio" android:host="pair" />
            </intent-filter>`;
    manifest = manifest.replace("</activity>", `${intentFilter}\n        </activity>`);
  }

  writeFileSync(manifestPath, manifest, "utf8");
  console.log("[configure-mobile] Configured Android network_security_config & manifest.");
}

function findInfoPlists(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "build" || entry.name === "Pods" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findInfoPlists(full, found);
    else if (entry.name === "Info.plist") found.push(full);
  }
  return found;
}

function patchInfoPlist(plistPath) {
  let plist = readFileSync(plistPath, "utf8");
  if (!plist.includes("</dict>")) return;

  if (!plist.includes("NSAppTransportSecurity")) {
    const atsBlock = `\t<key>NSAppTransportSecurity</key>
\t<dict>
\t\t<key>NSAllowsLocalNetworking</key>
\t\t<true/>
\t</dict>\n`;
    plist = plist.replace(/<\/dict>\s*<\/plist>\s*$/, `${atsBlock}</dict>\n</plist>\n`);
  } else if (!plist.includes("NSAllowsLocalNetworking")) {
    plist = plist.replace(
      /<key>NSAppTransportSecurity<\/key>\s*<dict>/,
      `<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>`,
    );
  }

  if (!plist.includes("<string>foxnio</string>")) {
    const urlTypesBlock = `\t<key>CFBundleURLTypes</key>
\t<array>
\t\t<dict>
\t\t\t<key>CFBundleURLName</key>
\t\t\t<string>dev.foxnio.client</string>
\t\t\t<key>CFBundleURLSchemes</key>
\t\t\t<array>
\t\t\t\t<string>foxnio</string>
\t\t\t</array>
\t\t</dict>
\t</array>\n`;
    plist = plist.replace(/<\/dict>\s*<\/plist>\s*$/, `${urlTypesBlock}</dict>\n</plist>\n`);
  }

  writeFileSync(plistPath, plist, "utf8");
  console.log(`[configure-mobile] Patched iOS plist: ${path.relative(appRoot, plistPath)}`);
}

function configureIos() {
  const appleRoot = path.join(genRoot, "apple");
  if (!existsSync(appleRoot)) {
    console.log("[configure-mobile] src-tauri/gen/apple not found yet; skipping iOS patching.");
    return;
  }
  const plists = findInfoPlists(appleRoot);
  if (plists.length === 0) {
    console.log("[configure-mobile] No Info.plist found under src-tauri/gen/apple.");
    return;
  }
  for (const plist of plists) {
    patchInfoPlist(plist);
  }
}

if (runAndroid) configureAndroid();
if (runIos) configureIos();
