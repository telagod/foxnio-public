"use client";

import { LayoutGrid, MessageCircle, PanelsTopLeft, Settings2 } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect } from "react";
import { useI18n } from "@/lib/i18n";

// The two native tab bars have the same item order. Only presentation state
// crosses this bridge. Navigation and all data access stay in AppShell.
const tabs = [
  { id: "chat", Icon: MessageCircle },
  { id: "workspaces", Icon: PanelsTopLeft },
  { id: "tools", Icon: LayoutGrid },
  { id: "settings", Icon: Settings2 },
] as const;
export type MobileTab = typeof tabs[number]["id"];

interface NativeBar { postMessage: (value: string) => void }

function platformBar() {
  const host = window as Window & {
    foxnioNavigation?: NativeBar;
    webkit?: { messageHandlers?: { foxnioNavigation?: NativeBar } };
  };
  if (host.foxnioNavigation) return { platform: "android", bar: host.foxnioNavigation };
  const ios = host.webkit?.messageHandlers?.foxnioNavigation;
  if (ios) return { platform: "ios", bar: ios };
}

export function MobileNavigation({ selected, onSelect }: {
  selected: MobileTab;
  onSelect: (tab: MobileTab) => void;
}) {
  const { t } = useI18n();
  const select = useEffectEvent((event: Event) => {
    const index = (event as CustomEvent<number>).detail;
    if (Number.isInteger(index) && tabs[index]) onSelect(tabs[index].id);
  });

  useEffect(() => {
    const onTap = (event: Event) => select(event);
    window.addEventListener("foxnio:navigate", onTap);
    return () => window.removeEventListener("foxnio:navigate", onTap);
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const labels = tabs.map(({ id }) => t(`mobile.nav.${id}`));
    const sync = () => {
      const native = platformBar();
      // Programmatic focus and hardware keyboards need no extra space. On
      // Android the activity has already resized the WebView for the IME.
      const viewport = window.visualViewport;
      const keyboard = native?.platform === "android"
        ? root.hasAttribute("data-foxnio-ime")
        : viewport && viewport.scale === 1 && Math.ceil(viewport.height) < window.innerHeight
          && document.activeElement?.matches("textarea, input, [contenteditable=true]");
      const visible = !keyboard && !document.hidden && !document.querySelector("[data-base-ui-inert], .composer-editor-overlay, .cmdp-dialog, .image-lightbox-dialog");
      if (visible) root.dataset.mobileNav = native?.platform ?? "web";
      else delete root.dataset.mobileNav;
      if (!native) return;
      const style = getComputedStyle(root);
      const color = (name: string) => parseInt(style.getPropertyValue(name).trim().slice(1), 16);
      native.bar.postMessage(JSON.stringify({
        visible, labels, selected: tabs.findIndex(({ id }) => id === selected),
        background: color("--bg-panel"), foreground: color("--text-muted"), accent: color("--accent"),
        dark: style.colorScheme === "dark",
      }));
    };
    const theme = new MutationObserver(sync);
    theme.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-color-scheme", "data-foxnio-ime"] });
    // Portals live outside the chat tree. Only observe direct additions and
    // removals, so streaming tokens never cause a layout read.
    const portals = new MutationObserver(sync);
    portals.observe(document.body, { childList: true });
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    document.addEventListener("visibilitychange", sync);
    window.visualViewport?.addEventListener("resize", sync);
    window.addEventListener("foxnio:native-ready", sync);
    sync();
    return () => {
      theme.disconnect();
      portals.disconnect();
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
      document.removeEventListener("visibilitychange", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      window.removeEventListener("foxnio:native-ready", sync);
    };
  }, [selected, t]);

  useLayoutEffect(() => () => {
    delete document.documentElement.dataset.mobileNav;
    platformBar()?.bar.postMessage(JSON.stringify({ visible: false }));
  }, []);

  return (
    <nav className="mobile-navigation" aria-label={t("mobile.nav.label")}>
      {tabs.map(({ id, Icon }) => (
        <button key={id} type="button" className="ui-focus-ring" aria-current={selected === id ? "page" : undefined} onClick={() => onSelect(id)}>
          <Icon size={21} strokeWidth={selected === id ? 2.2 : 1.8} aria-hidden="true" />
          <span>{t(`mobile.nav.${id}`)}</span>
        </button>
      ))}
    </nav>
  );
}
