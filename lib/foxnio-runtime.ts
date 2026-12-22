/** Only the on-device Rust core. A phone paired to an OMP Web host has all host capabilities. */
export function isEmbeddedCore(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute("data-foxnio-embedded");
}

/** Paired hosts share one WebView origin. The gateway supplies a stable profile ID. */
export function pairedServerId(): string | undefined {
  return typeof document === "undefined" ? undefined : document.documentElement.dataset?.foxnioRemote;
}
