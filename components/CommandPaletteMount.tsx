"use client";

import dynamic from "@/lib/dynamic";
import { useEffect, useState } from "react";
import type { SessionInfo } from "@/lib/types";
import type { SearchMatchTarget } from "./SessionSearchMatches";

export type CommandPaletteTab = "all" | "sessions" | "messages" | "archived";

const CommandPalette = dynamic(() => import("./CommandPalette").then((module) => module.CommandPalette));

export type CommandPaletteProps = {
  onSelectSession: (session: SessionInfo) => void;
  onNewSession: () => void;
  onArchiveRestored?: (sessionId: string) => void;
  onSearchHighlight?: (query: string, target?: SearchMatchTarget) => void;
  registerBack?: (close: (() => void) | null) => void;
  currentModel?: string | null;
};

/**
 * Keeps the unified Search & Archive command palette chunk out of the initial shell.
 * The first Ctrl/Cmd+K or explicit toolbar / View-Archived action mounts it on the
 * requested tab. Subsequent opens reuse it.
 */
export function CommandPaletteMount(props: CommandPaletteProps) {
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
      const tab = detail?.tab;
      setRequestedTab(tab === "sessions" || tab === "messages" || tab === "archived" ? tab : "all");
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
