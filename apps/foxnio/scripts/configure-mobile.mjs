import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const appRoot = path.resolve(import.meta.dirname, "..");
const genRoot = path.join(appRoot, "src-tauri", "gen");
const args = new Set(process.argv.slice(2));
const runAndroid = args.size === 0 || args.has("--android");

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

  copyFileSync(
    path.join(appRoot, "android", "MainActivity.kt"),
    path.join(androidRoot, "app", "src", "main", "java", "dev", "foxnio", "client", "MainActivity.kt"),
  );
  const assets = path.join(androidRoot, "app", "src", "main", "assets");
  mkdirSync(assets, { recursive: true });
  copyFileSync(path.join(appRoot, "../../node_modules/lucide-react/LICENSE"), path.join(assets, "lucide-LICENSE.txt"));
  if (!manifest.includes("android:windowSoftInputMode")) {
    manifest = manifest.replace("<activity", '<activity android:windowSoftInputMode="adjustResize"');
  }

  // Keep the live WebView and its per-tab drafts when display settings change.
  manifest = manifest.replace(/android:configChanges="([^"]+)"/, (_, changes) => {
    const flags = new Set([...changes.split("|"), "fontScale", "fontWeightAdjustment", "density"]);
    return `android:configChanges="${[...flags].join("|")}"`;
  });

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
  console.log("[configure-mobile] Configured Android activity, network security and manifest.");
}

if (runAndroid) configureAndroid();
