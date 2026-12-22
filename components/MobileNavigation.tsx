"use client";

import { LayoutGrid, MessageCircle, PanelsTopLeft, Settings2 } from "lucide-react";
import { useLayoutEffect } from "react";
import { useI18n } from "@/lib/i18n";

const tabs = [
  { id: "chat", Icon: MessageCircle },
  { id: "workspaces", Icon: PanelsTopLeft },
  { id: "tools", Icon: LayoutGrid },
  { id: "settings", Icon: Settings2 },
] as const;
export type MobileTab = typeof tabs[number]["id"];

export function MobileNavigation({ selected, unread = 0, onSelect }: {
  selected: MobileTab;
  unread?: number;
  onSelect: (tab: MobileTab) => void;
}) {
  const { t } = useI18n();

  useLayoutEffect(() => {
    const root = document.documentElement;
    const sync = () => {
      // Android already resizes its WebView for the IME. In a browser the
      // keyboard shrinks the visual viewport while the editor has focus.
      const viewport = window.visualViewport;
      const keyboard = root.hasAttribute("data-foxnio-ime") ||
        (viewport && viewport.scale === 1 && Math.ceil(viewport.height) < window.innerHeight
          && document.activeElement?.matches("textarea, input, [contenteditable=true]"));
      const covered = document.querySelector("[data-base-ui-inert], .composer-editor-overlay, .cmdp-dialog, .image-lightbox-dialog");
      root.toggleAttribute("data-mobile-nav", !keyboard && !document.hidden && !covered);
    };
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-foxnio-ime"] });
    // Watch only direct portals so streaming tokens never trigger layout reads.
    observer.observe(document.body, { childList: true });
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    document.addEventListener("visibilitychange", sync);
    window.visualViewport?.addEventListener("resize", sync);
    sync();
    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
      document.removeEventListener("visibilitychange", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      root.removeAttribute("data-mobile-nav");
    };
  }, []);

  return (
    <nav className="mobile-navigation" aria-label={t("mobile.nav.label")}>
      {tabs.map(({ id, Icon }) => (
        <button key={id} type="button" className="ui-focus-ring" aria-current={selected === id ? "page" : undefined}
          aria-description={id === "tools" && unread ? t("appShell.notificationsUnreadCount", { count: unread }) : undefined}
          onClick={() => onSelect(id)}>
          <Icon size={21} strokeWidth={selected === id ? 2.2 : 1.8} aria-hidden="true" />
          {id === "tools" && unread > 0 && (
            <span aria-hidden="true" className="panel-opener-badge">{unread > 99 ? "99+" : unread}</span>
          )}
          <span>{t(`mobile.nav.${id}`)}</span>
        </button>
      ))}
    </nav>
  );
}
