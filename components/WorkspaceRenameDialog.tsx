"use client";

import { useEffect, useRef, useState } from "react";
import { Folder } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import { isImeConfirmEnter } from "@/lib/ime-enter";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import { abbreviateHomePath } from "@/lib/sidebar-model";
import type { ManagedProject } from "@/lib/types";
import { projectLabel } from "./SessionSidebar-helpers";
import { Dialog, DialogContent, DialogTitle } from "./ui/primitives";

interface Props {
  project: ManagedProject;
  homePath?: string;
  onClose: () => void;
  onRenameAlias: (alias: string) => Promise<void>;
  onRenameDirectory: (newName: string) => Promise<void>;
}

function computeSiblingPath(dirPath: string, nextSegment: string): string {
  const trimmed = dirPath.replace(/[\\/]+$/, "");
  const sepIndex = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (sepIndex < 0) return nextSegment;
  const sep = trimmed[sepIndex] ?? "/";
  const parent = sepIndex === 0 ? sep : trimmed.slice(0, sepIndex);
  return parent === sep ? `${sep}${nextSegment}` : `${parent}${sep}${nextSegment}`;
}

/** Compact modal for renaming a local disk folder (with session cwd migration) or editing display alias. */
export function WorkspaceRenameDialog({ project, homePath, onClose, onRenameAlias, onRenameDirectory }: Props) {
  const { t } = useI18n();
  const canRenameDirectory = !project.poolId && (project.hostId ?? LOCAL_HOST_ID) === LOCAL_HOST_ID && Boolean(project.path);
  const folderName = projectLabel(project.path);
  const [renameFolder, setRenameFolder] = useState(canRenameDirectory);
  const [name, setName] = useState(() => (canRenameDirectory ? folderName : (project.alias ?? project.name ?? folderName)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.select(), 0);
    return () => clearTimeout(timer);
  }, []);

  const previewTargetName = name.trim() || folderName;
  const fromPath = abbreviateHomePath(project.path, homePath);
  const toPath = abbreviateHomePath(computeSiblingPath(project.path, previewTargetName), homePath);

  const handleToggleRenameFolder = (nextChecked: boolean) => {
    setRenameFolder(nextChecked);
    setError(null);
    if (nextChecked && (!name.trim() || name.trim() === (project.alias ?? ""))) {
      setName(folderName);
    }
  };

  const handleSubmit = async () => {
    if (saving) return;
    setError(null);
    if (renameFolder && canRenameDirectory) {
      const trimmed = name.trim();
      if (!trimmed) {
        setError(t("errors.invalid_folder_name"));
        return;
      }
      if (trimmed === folderName) {
        onClose();
        return;
      }
      setSaving(true);
      try {
        await onRenameDirectory(trimmed);
        onClose();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
      return;
    }

    const alias = name.trim();
    if (alias === (project.alias ?? "")) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      await onRenameAlias(alias);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent ariaLabel={t("projects.renameTitle")} style={{ width: "min(380px, calc(100vw - 20px))", padding: 0 }}>
        <div style={{ padding: "14px 16px 10px", borderBottom: "1px solid var(--border)" }}>
          <DialogTitle style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>{t("projects.renameTitle")}</DialogTitle>
        </div>
        <div style={{ display: "grid", gap: 12, padding: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Folder size={14} strokeWidth={1.8} style={{ color: "var(--text-muted)", flexShrink: 0 }} aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              value={name}
              disabled={saving}
              aria-label={t("projects.aliasPrompt")}
              placeholder={canRenameDirectory ? folderName : (project.name ?? folderName)}
              onChange={(event) => {
                setName(event.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  if (isImeConfirmEnter(event)) return;
                  event.preventDefault();
                  void handleSubmit();
                }
              }}
              style={{
                flex: 1,
                minWidth: 0,
                height: 32,
                padding: "0 10px",
                border: `1px solid ${error ? "var(--status-error)" : "var(--border)"}`,
                borderRadius: "var(--radius-control)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                fontSize: 13,
                fontFamily: "var(--font-sans)",
                outline: "none",
              }}
            />
          </div>

          {canRenameDirectory ? (
            <label style={{ display: "flex", alignItems: "flex-start", gap: 8, cursor: saving ? "default" : "pointer", fontSize: 12, color: "var(--text)" }}>
              <input
                type="checkbox"
                checked={renameFolder}
                disabled={saving}
                onChange={(event) => handleToggleRenameFolder(event.target.checked)}
                style={{ marginTop: 2, accentColor: "var(--accent)", cursor: saving ? "default" : "pointer" }}
              />
              <span style={{ display: "grid", gap: 2 }}>
                <span style={{ fontWeight: 500 }}>{t("projects.renameFolderOption")}</span>
                <span style={{ fontSize: 11, color: "var(--text-dim)", lineHeight: 1.4 }}>
                  {renameFolder ? t("projects.renameFolderHint") : t("projects.renameAliasHint")}
                </span>
              </span>
            </label>
          ) : (
            <div style={{ fontSize: 11.5, color: "var(--text-dim)", lineHeight: 1.45 }}>
              {t("projects.renameRemoteAliasOnly")}
            </div>
          )}

          {canRenameDirectory && renameFolder && (
            <div
              style={{
                padding: "7px 9px",
                borderRadius: "var(--radius-control)",
                background: "var(--bg-subtle)",
                border: "1px solid var(--border)",
                fontFamily: "var(--font-mono)",
                fontSize: 11,
                color: "var(--text-muted)",
                overflowWrap: "anywhere",
                lineHeight: 1.45,
              }}
            >
              {t("projects.renamePathPreview", { from: fromPath, to: toPath })}
            </div>
          )}

          {error && (
            <div role="alert" style={{ fontSize: 12, color: "var(--status-error)", lineHeight: 1.45 }}>
              {error}
            </div>
          )}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "10px 16px", borderTop: "1px solid var(--border)" }}>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            style={{
              padding: "6px 12px",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-control)",
              background: "var(--bg-hover)",
              color: "var(--text-muted)",
              fontSize: 12,
              cursor: saving ? "default" : "pointer",
            }}
          >
            {t("sessionSidebar.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={saving}
            style={{
              padding: "6px 14px",
              border: 0,
              borderRadius: "var(--radius-control)",
              background: "var(--accent-strong)",
              color: "var(--on-accent)",
              fontSize: 12,
              fontWeight: 600,
              cursor: saving ? "wait" : "pointer",
              opacity: saving ? 0.65 : 1,
            }}
          >
            {saving ? t("projectLaunchConfig.saving") : t("projects.renameConfirm")}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
