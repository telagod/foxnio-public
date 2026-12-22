"use client";

import dynamic from "@/lib/dynamic";
import { useEffect, useState } from "react";
import type { SessionInfo } from "@/lib/types";

export type CommandPaletteTab = "all" | "sessions" | "archived";

const CommandPalette = dynamic(() => import("./CommandPalette").then((module) => module.CommandPalette));

type Props = {
  onSelectSession: (session: SessionInfo) => void;
  onNewSession: () => void;
  onArchiveRestored?: (sessionId: string) => void;
  onSearchHighlight?: (query: string) => void;
  currentModel?: string | null;
};

/**
 * Keeps the unified Search & Archive command palette chunk out of the initial shell.
 * The first Ctrl/Cmd+K or explicit toolbar / View-Archived action mounts it on the
 * requested tab ("all" | "sessions" | "archived"); subsequent opens reuse it.
 */
export function CommandPaletteMount(props: Props) {
  const [loaded, setLoaded] = useState(false);
  const [openRequest, setOpenRequest] = useState(0);
  const [requestedTab, setRequestedTab] = useState<CommandPaletteTab>("all");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!loaded) {
          setRequestedTab("all");
          setLoaded(true);
          setOpenRequest((request) => request + 1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [loaded]);

  useEffect(() => {
    const onOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: CommandPaletteTab }>).detail;
      const nextTab: CommandPaletteTab =
        detail?.tab === "sessions" || detail?.tab === "archived" ? detail.tab : "all";
      setRequestedTab(nextTab);
      setLoaded(true);
      setOpenRequest((request) => request + 1);
    };
    window.addEventListener("omp:open-command-palette", onOpenRequest);
    return () => window.removeEventListener("omp:open-command-palette", onOpenRequest);
  }, []);

  if (!loaded) return null;
  return (
    <CommandPalette
      {...props}
      initialOpen={openRequest > 0}
      openRequest={openRequest}
      requestedTab={requestedTab}
    />
  );
}
