"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import { AlertTriangle, Copy, Gauge, Pencil, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/field";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/primitives";
import { ToggleSwitch } from "@/components/ui/ToggleSwitch";
import { toast } from "@/components/ui/toast";
import { copyText } from "@/lib/clipboard";
import { CLUSTER_PROJECTS_DIR, clusterJoinBlock, clusterOf, isClusterMember } from "@/lib/hosts/cluster";
import type { HostRow } from "@/lib/hosts/hub";
import type { HostPool } from "@/lib/hosts/pools";
import { useI18n } from "@/lib/i18n";
import { LOCAL_HOST_ID } from "@/lib/project-ordering";
import { useHostRows } from "@/hooks/useHostRows";
import { HOST_STATUS_COLOR, hostName, hostStatusText, isLocalRow, localInstallCommand } from "./host-status";
import { HostResourcesDialog } from "./HostResources";
import { HostUpdates } from "./HostUpdates";
import { SettingsPageHeader, SettingsStatusStrip } from "./settings/SettingsPrimitives";

type Dialogs = { kind: "add" } | { kind: "rename"; host: HostRow } | { kind: "renameCluster"; pool: HostPool } | null;

async function call(method: string, url: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${response.status}`);
  return data;
}

const failure = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));

export function CopyField({ label, value }: { label: string; value: string }) {
  const { t } = useI18n();
  return (
    <div className="hosts-copy-field">
      <span className="hosts-copy-field-label">{label}</span>
      <div className="hosts-copy-field-row">
        <code className="hosts-input hosts-copy-field-code">{value}</code>
        <button
          type="button"
          className="system-action-btn ui-focus-ring"
          onClick={() =>
            void copyText(value).then(
              () => toast.success(t("hostsConfig.copied")),
              () => toast.error(t("hostsConfig.copyFailed")),
            )
          }
        >
          <Copy size={13} aria-hidden="true" />
          <span>{t("hostsConfig.copy")}</span>
        </button>
      </div>
    </div>
  );
}

/** Name form shared by "Add host" and "Rename" (a host or the cluster); adding ends in the one-time token view. */
function HostDialog({ dialog, onClose }: { dialog: NonNullable<Dialogs>; onClose: () => void }) {
  const { t } = useI18n();
  const adding = dialog.kind === "add";
  const local = dialog.kind === "rename" && dialog.host.id === "local";
  const [label, setLabel] = useState(
    dialog.kind === "rename" ? dialog.host.label : dialog.kind === "renameCluster" ? dialog.pool.label : "",
  );
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  const [created, setCreated] = useState<{ token: string; command: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      if (dialog.kind === "add") {
        const data = await call("POST", "/api/hosts", { label });
        setCreated({ token: String(data.token), command: String(data.command) });
      } else if (dialog.kind === "renameCluster") {
        await call("PATCH", "/api/hosts", { poolId: dialog.pool.id, label });
        onClose();
      } else {
        await call("PATCH", "/api/hosts", { id: dialog.host.id, label });
        onClose();
      }
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };

  const title =
    created || adding
      ? t("hostsConfig.addTitle")
      : dialog.kind === "renameCluster"
        ? t("hostsConfig.renameClusterTitle")
        : t("hostsConfig.renameTitle");

  return (
    // The token is shown once: only Done may close it, never Escape or an outside press.
    <Dialog open onOpenChange={(open) => { if (!open && !created) onClose(); }}>
      <DialogContent ariaLabel={title} style={{ width: 520, maxWidth: "min(92vw, 520px)", padding: 22 }}>
        <DialogTitle>{title}</DialogTitle>
        {created ? (
          <div className="hosts-dialog-form">
            <p className="hosts-dialog-note">{t("hostsConfig.tokenIntro")}</p>
            <CopyField label={t("hostsConfig.command")} value={created.command} />
            <CopyField label={t("hostsConfig.token")} value={created.token} />
            <div className="hosts-dialog-actions">
              <button
                type="button"
                className="system-action-btn system-action-btn--primary ui-focus-ring"
                onClick={onClose}
              >
                {t("hostsConfig.done")}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="hosts-dialog-form">
            <label className="hosts-dialog-label">
              {t("hostsConfig.name")}
              <input
                autoFocus
                aria-describedby={local ? hintId : undefined}
                value={label}
                maxLength={100}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={local ? t("hostsConfig.thisMachine") : t("hostsConfig.namePlaceholder")}
                className="hosts-input ui-focus-ring"
              />
            </label>
            {local && (
              <span id={hintId} className="hosts-dialog-hint">
                {t("hostsConfig.localNameHint")}
              </span>
            )}
            <div className="hosts-dialog-actions">
              <button type="button" className="system-action-btn ui-focus-ring" onClick={onClose}>
                {t("hostsConfig.cancel")}
              </button>
              <button
                type="submit"
                className="system-action-btn system-action-btn--primary ui-focus-ring"
                disabled={busy || (!local && !label.trim())}
              >
                {adding ? t(busy ? "hostsConfig.creating" : "hostsConfig.create") : t(busy ? "hostsConfig.saving" : "hostsConfig.save")}
              </button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The folder on the joining host where the cluster keeps the checkouts it creates. Without a home folder it starts empty and stays required. */
function JoinDialog({
  host,
  localJoins,
  reload,
  onClose,
}: {
  host: HostRow;
  localJoins: boolean;
  reload: () => Promise<HostPool[] | null>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const name = hostName(t, host);
  const [folder, setFolder] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();

  useEffect(() => {
    let current = true;
    void call("GET", `/api/home?hostId=${encodeURIComponent(host.id)}`)
      .then(({ home }) => {
        if (current && typeof home === "string" && home) {
          setFolder((typed) => typed || `${home}${home.includes("\\") ? "\\" : "/"}${CLUSTER_PROJECTS_DIR}`);
        }
      })
      .catch(() => {});
    return () => { current = false; };
  }, [host.id]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const projectsRoot = folder.trim();
    // POSIX, drive-letter or UNC; the server applies its own rules too.
    if (!/^(\/|[A-Za-z]:[\\/]|\\\\)/.test(projectsRoot)) return setError(t("errors.path_must_be_absolute"));
    setBusy(true);
    setError(null);
    try {
      await call("PUT", `/api/hosts/${encodeURIComponent(host.id)}/cluster`, { projectsRoot });
      onClose();
    } catch (failed) {
      const message = failed instanceof Error ? failed.message : String(failed);
      // The join may have been saved before its answer was lost: the membership the server has now decides.
      const pools = await reload();
      if (pools && isClusterMember(pools, host.id)) return onClose();
      setError(pools ? message : t("hostsConfig.clusterOutcomeUnknown", { error: message }));
      setBusy(false);
    }
  };

  const title = t("hostsConfig.joinTitle", { name });
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent ariaLabel={title} style={{ width: 520, maxWidth: "min(92vw, 520px)", padding: 22 }}>
        <DialogTitle>{title}</DialogTitle>
        <form onSubmit={(event) => void submit(event)} className="hosts-dialog-form">
          <label className="hosts-dialog-label">
            {t("hostsConfig.joinFolder", { name })}
            <input
              autoFocus
              required
              value={folder}
              aria-invalid={error !== null}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => setFolder(event.target.value)}
              className="hosts-input ui-focus-ring"
            />
          </label>
          <p className="hosts-dialog-note">{t("hostsConfig.joinProjectsNote", { name })}</p>
          {localJoins && <p className="hosts-dialog-note">{t("hostsConfig.joinLocalNote")}</p>}
          <p className="hosts-dialog-note">{t("hostsConfig.joinCredentialsNote", { name })}</p>
          <p className="hosts-dialog-note">{t("hostsConfig.joinConfigNote")}</p>
          {error && (
            <div id={errorId} role="alert" className="hosts-dialog-error">
              {error}
            </div>
          )}
          <div className="hosts-dialog-actions">
            <button type="button" className="system-action-btn ui-focus-ring" disabled={busy} onClick={onClose}>
              {t("hostsConfig.cancel")}
            </button>
            <button
              type="submit"
              className="system-action-btn system-action-btn--primary ui-focus-ring"
              disabled={busy || !folder.trim()}
            >
              {t("hostsConfig.joinConfirm")}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** `localReason`: this machine is not a member yet, so a join adds it too, and why its own daemon is not ready for that. */
type ClusterState = {
  pools: HostPool[];
  poolsLoaded: boolean;
  poolsFailed: boolean;
  localReason: string | null;
  masterFailed: boolean;
};

const joinBlock = (row: HostRow) =>
  clusterJoinBlock({
    status: row.status,
    ompVersion: row.ompVersion,
    supports: (operation) => row.workspaceOps.includes(operation),
  });

function HostCard({
  host,
  cluster,
  onRename,
  onRevoke,
  onShare,
  onJoin,
  onLeave,
}: {
  host: HostRow;
  cluster: ClusterState;
  onRename: () => void;
  onRevoke: () => void;
  onShare: () => void;
  onJoin: () => void;
  onLeave: () => void;
}) {
  const { t } = useI18n();
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const name = hostName(t, host);
  const linked = "allowAgentStart" in host ? host : null;
  const member = isClusterMember(cluster.pools, host.id);
  const unavailable = !cluster.poolsLoaded && cluster.poolsFailed ? t("hostsConfig.poolsUnavailable") : null;
  const block = cluster.poolsLoaded && !member && linked ? joinBlock(host) : null;
  const joinReason =
    unavailable ??
    (block === "upgrade" || block === "needs-upgrade"
      ? t("hostsConfig.joinUpgrade")
      : block === "omp-old"
        ? t("hostsConfig.joinOmpOld", { name })
        : block === "omp-missing"
          ? hostStatusText(t, host)
          : block !== null
            ? t("hostsConfig.joinOffline")
            : !member
              ? cluster.localReason
              : null);
  const reasonId = useId();
  const forcedId = useId();
  const details = [
    host.platform,
    host.hostVersion !== null && host.status !== "needs-upgrade" && t("hostsConfig.protocol", { version: host.hostVersion }),
    linked &&
      (host.lastSeenAt
        ? t("hostsConfig.lastSeen", { time: new Date(host.lastSeenAt).toLocaleString() })
        : t("hostsConfig.neverSeen")),
  ]
    .filter(Boolean)
    .join(" · ");

  const memberBlock = member && linked ? joinBlock(host) : null;
  const outdated = memberBlock === "upgrade" || memberBlock === "needs-upgrade";
  const config = member && !outdated ? linked?.clusterConfig : undefined;
  const updating = cluster.masterFailed ? null : t("hostsConfig.configUpdating");
  const configLine =
    !member || !linked || host.status === "offline"
      ? null
      : outdated
        ? t("hostsConfig.joinUpgrade")
        : !config
          ? updating
          : config.version !== null && !config.owned
            ? t("hostsConfig.configHeldElsewhere")
            : config.error
              ? t("hostsConfig.configFailed", { reason: config.error })
              : config.current
                ? t("hostsConfig.configCurrent")
                : updating;

  return (
    <li className="hosts-card">
      <div className="hosts-card-header">
        <div className="hosts-card-identity">
          <div className="hosts-card-title-row">
            <span aria-hidden="true" className="hosts-status-dot" style={{ background: HOST_STATUS_COLOR[host.status] }} />
            <strong className="hosts-card-name">{name}</strong>
            <span className="hosts-card-status">{hostStatusText(t, host)}</span>
            {isLocalRow(host) && member && (
              <span className="hosts-master-badge">{t("hostsConfig.clusterMaster")}</span>
            )}
          </div>
          {details && <div className="hosts-card-meta">{details}</div>}
          {configLine && <div className="hosts-card-config-line">{configLine}</div>}
          {configLine && config?.missingCommands.length ? (
            <div className="hosts-card-config-line">
              {t("hostsConfig.configMissing", { commands: config.missingCommands.join(", ") })}
            </div>
          ) : null}
        </div>

        <div className="hosts-card-actions">
          <button
            type="button"
            className="settings-header-btn ui-focus-ring"
            aria-label={t("hostResources.openFor", { host: name })}
            onClick={() => setResourcesOpen(true)}
          >
            <Gauge size={12} aria-hidden="true" />
            <span>{t("hostResources.open")}</span>
          </button>
          <button
            type="button"
            className="settings-header-btn ui-focus-ring"
            aria-label={t("hostsConfig.renameAria", { name })}
            onClick={onRename}
          >
            <Pencil size={12} aria-hidden="true" />
            <span>{t("hostsConfig.rename")}</span>
          </button>
          {linked && (
            <button
              type="button"
              className="hosts-danger-btn ui-focus-ring"
              onClick={onRevoke}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{t("hostsConfig.revoke")}</span>
            </button>
          )}
        </div>
      </div>

      {isLocalRow(host) && host.daemonManaged && host.status === "offline" && (
        <div className="hosts-offline-hint">
          <span>{t("hostsConfig.localOfflineHint")}</span>
          <CopyField label={t("hostsConfig.command")} value={localInstallCommand(host.serverPlatform)} />
          <span>{t("hostsConfig.localForegroundHint")}</span>
          <CopyField label={t("hostsConfig.command")} value="foxnio host" />
        </div>
      )}

      {linked && (
        <div className="hosts-card-settings">
          <div className="hosts-setting-row">
            <div className="hosts-setting-copy">
              <span className="hosts-setting-label">{t("hostsConfig.inCluster")}</span>
              {joinReason && (
                <span id={reasonId} className="hosts-setting-note">
                  {joinReason}
                </span>
              )}
            </div>
            <ToggleSwitch
              checked={member}
              disabled={!cluster.poolsLoaded || joinReason !== null}
              aria-label={t("hostsConfig.inClusterAria", { name })}
              aria-describedby={joinReason ? reasonId : undefined}
              onChange={(joining) => (joining ? onJoin() : onLeave())}
            />
          </div>

          <div className="hosts-setting-row">
            <div className="hosts-setting-copy">
              <span className="hosts-setting-label">{t("hostsConfig.allowAgentStart")}</span>
            </div>
            <ToggleSwitch
              checked={linked.allowAgentStart}
              aria-label={t("hostsConfig.allowAgentStartAria", { name })}
              onChange={(allowAgentStart) =>
                void call("PATCH", "/api/hosts", { id: host.id, allowAgentStart }).catch(failure)
              }
            />
          </div>

          <div className="hosts-setting-row">
            <div className="hosts-setting-copy">
              <span className="hosts-setting-label">{t("hostsConfig.shareCredentials")}</span>
              {member && (
                <span id={forcedId} className="hosts-setting-note">
                  {t("hostsConfig.shareForced")}
                </span>
              )}
            </div>
            <ToggleSwitch
              checked={linked.shareCredentials || member}
              disabled={member || !cluster.poolsLoaded}
              aria-label={t("hostsConfig.shareCredentialsAria", { name })}
              aria-describedby={member ? forcedId : unavailable ? reasonId : undefined}
              onChange={(shareCredentials) => {
                if (shareCredentials) onShare();
                else void call("PATCH", "/api/hosts", { id: host.id, shareCredentials }).catch(failure);
              }}
            />
          </div>
        </div>
      )}

      <HostUpdates host={host} />
      {resourcesOpen && <HostResourcesDialog hostId={host.id} onClose={() => setResourcesOpen(false)} />}
    </li>
  );
}

export function HostsConfig({ embedded = false }: { embedded?: boolean }) {
  const { t } = useI18n();
  const { hosts, pools, poolsLoaded, poolsFailed, failed: loadFailed, masterConfigError, reload } = useHostRows();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [revoking, setRevoking] = useState<HostRow | null>(null);
  const [sharing, setSharing] = useState<HostRow | null>(null);
  const [joining, setJoining] = useState<HostRow | null>(null);
  const [leaving, setLeaving] = useState<HostRow | null>(null);
  const [busy, setBusy] = useState(false);

  const local = hosts?.find(isLocalRow);
  const localJoins = !isClusterMember(pools, LOCAL_HOST_ID);
  const localBlock = poolsLoaded && localJoins && local ? joinBlock(local) : null;
  const localReason =
    !local || localBlock === null
      ? null
      : localBlock === "omp-old"
        ? t("hostsConfig.joinOmpOld", { name: hostName(t, local) })
        : t("hostsConfig.joinLocalRestart");
  const cluster = clusterOf(pools);
  const linkedMembers = cluster?.members.some((member) => member.hostId !== LOCAL_HOST_ID) ?? false;

  const share = async () => {
    if (!sharing) return;
    setBusy(true);
    try {
      await call("PATCH", "/api/hosts", { id: sharing.id, shareCredentials: true });
      setSharing(null);
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    if (!leaving) return;
    setBusy(true);
    try {
      const { restoreError } = await call("DELETE", `/api/hosts/${encodeURIComponent(leaving.id)}/cluster`);
      if (typeof restoreError === "string") {
        toast.error(t("hostsConfig.leaveRestoreFailed", { name: leaving.label, reason: restoreError }));
      }
      setLeaving(null);
    } catch (error) {
      const nextPools = await reload();
      if (nextPools && !isClusterMember(nextPools, leaving.id)) setLeaving(null);
      else if (nextPools) failure(error);
      else toast.error(t("hostsConfig.clusterOutcomeUnknown", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!revoking) return;
    setBusy(true);
    try {
      await call("DELETE", `/api/hosts?id=${encodeURIComponent(revoking.id)}`);
      toast.success(t("hostsConfig.revoked", { name: revoking.label }));
      setRevoking(null);
    } catch (error) {
      failure(error);
    } finally {
      setBusy(false);
    }
  };

  const addHostButton = (
    <button
      type="button"
      className="system-action-btn system-action-btn--primary ui-focus-ring"
      onClick={() => setDialog({ kind: "add" })}
    >
      <Plus size={14} aria-hidden="true" />
      <span>{t("hostsConfig.add")}</span>
    </button>
  );

  const hostsSubtitle = (
    <>
      {t("hostsConfig.subtitle")}
      {hosts?.[0] && (
        <span style={{ display: "block" }}>{t("hostsConfig.serverProtocol", { version: hosts[0].serverVersion })}</span>
      )}
    </>
  );

  return (
    <div className="hosts-root">
      {embedded ? (
        <div className="hosts-embedded-bar" data-search-id="linked-hosts">
          <div className="hosts-embedded-copy">
            <h3 className="hosts-embedded-title">{t("hostsConfig.title")}</h3>
            <p className="settings-page-subtitle">{hostsSubtitle}</p>
          </div>
          {addHostButton}
        </div>
      ) : (
        <SettingsPageHeader
          title={t("hostsConfig.title")}
          subtitle={hostsSubtitle}
          action={addHostButton}
        />
      )}

      {cluster && (
        <div className="hosts-cluster-bar">
          <span className="hosts-cluster-name">{t("hostsConfig.clusterName", { name: cluster.label })}</span>
          <button
            type="button"
            className="settings-header-btn ui-focus-ring"
            onClick={() => setDialog({ kind: "renameCluster", pool: cluster })}
          >
            <Pencil size={12} aria-hidden="true" />
            <span>{t("hostsConfig.renameCluster")}</span>
          </button>
        </div>
      )}

      {loadFailed && (
        <SettingsStatusStrip tone="danger" icon={<AlertTriangle size={14} strokeWidth={1.85} />}>
          {t("hostsConfig.loadFailed")}
        </SettingsStatusStrip>
      )}

      {masterConfigError && linkedMembers && (
        <SettingsStatusStrip tone="danger" icon={<AlertTriangle size={14} strokeWidth={1.85} />}>
          {t("hostsConfig.masterConfigFailed", { reason: masterConfigError.message })}
        </SettingsStatusStrip>
      )}

      {hosts === null ? (
        !loadFailed && (
          <div role="status" className="hosts-loading-state">
            {t("hostsConfig.loading")}
          </div>
        )
      ) : (
        <ul aria-label={t("hostsConfig.title")} className="hosts-card-list">
          {hosts.map((host) => (
            <HostCard
              key={host.id}
              host={host}
              cluster={{
                pools,
                poolsLoaded,
                poolsFailed,
                localReason,
                masterFailed: masterConfigError !== null,
              }}
              onRename={() => setDialog({ kind: "rename", host })}
              onRevoke={() => setRevoking(host)}
              onShare={() => setSharing(host)}
              onJoin={() => setJoining(host)}
              onLeave={() => setLeaving(host)}
            />
          ))}
          {hosts.length === 1 && <li className="hosts-empty-hint">{t("hostsConfig.empty")}</li>}
        </ul>
      )}

      {dialog && <HostDialog dialog={dialog} onClose={() => setDialog(null)} />}
      {joining && <JoinDialog host={joining} localJoins={localJoins} reload={reload} onClose={() => setJoining(null)} />}

      <ConfirmDialog
        open={leaving !== null}
        onOpenChange={(open) => { if (!open) setLeaving(null); }}
        title={t("hostsConfig.leaveTitle", { name: leaving?.label ?? "" })}
        description={t("hostsConfig.leaveDescription", { name: leaving?.label ?? "" })}
        confirmLabel={t("hostsConfig.leaveConfirm")}
        cancelLabel={t("hostsConfig.cancel")}
        busy={busy}
        onConfirm={() => void leave()}
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => { if (!open) setRevoking(null); }}
        title={t("hostsConfig.revokeTitle", { name: revoking?.label ?? "" })}
        description={t("hostsConfig.revokeDescription")}
        confirmLabel={t("hostsConfig.revoke")}
        cancelLabel={t("hostsConfig.cancel")}
        danger
        busy={busy}
        onConfirm={() => void revoke()}
      />
      <ConfirmDialog
        open={sharing !== null}
        onOpenChange={(open) => { if (!open) setSharing(null); }}
        title={t("hostsConfig.shareCredentialsTitle", { name: sharing?.label ?? "" })}
        description={t("hostsConfig.shareCredentialsDescription", { name: sharing?.label ?? "" })}
        confirmLabel={t("hostsConfig.shareCredentialsConfirm")}
        cancelLabel={t("hostsConfig.cancel")}
        busy={busy}
        onConfirm={() => void share()}
      />
    </div>
  );
}
