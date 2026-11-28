import { clearDraft, getDraft, setDraft, type ChatDraft } from "./draft-store";
import { foldedHostProjectKey, LOCAL_HOST_ID, newChatDraftKey, projectIdentity, remoteHostId } from "./project-ordering";
import { randomUUID } from "./random-uuid";
import type { ManagedProject, SessionInfo } from "./types";

export interface BlankSessionEntry {
  creationId: string;
  initialization?: string;
}

export interface NewSessionTarget {
  cwd: string | null;
  hostId?: string;
  project?: ManagedProject | null;
}

/**
 * Stable registry key for a per-workspace unsent blank session, aligned with
 * ChatWindow/useAgentSession composer draft keys.
 */
export function blankSessionTargetKey(target: {
  cwd: string | null;
  hostId?: string;
  poolId?: string;
  projectId?: string;
}): string | null {
  if (target.poolId && target.projectId) {
    return `new:pool:${target.poolId}:${target.projectId}`;
  }
  if (target.cwd) {
    return newChatDraftKey(target.cwd, remoteHostId(target.hostId));
  }
  return null;
}

/**
 * Resolve target workspace for New Session according to priority:
 * explicit target > selectedSession's workspace > active workspace > blank.
 */
export function resolveNewSessionTarget(opts: {
  explicit?: NewSessionTarget | null;
  selectedSession?: SessionInfo | null;
  activePoolProject?: ManagedProject | null;
  activeCwd?: string | null;
  activeHostId?: string;
  projects?: ManagedProject[];
}): NewSessionTarget {
  const { explicit, selectedSession, activePoolProject, activeCwd, activeHostId, projects = [] } = opts;

  if (explicit && (explicit.project?.poolId || explicit.cwd !== null)) {
    if (explicit.project?.poolId) {
      return { cwd: null, hostId: undefined, project: explicit.project };
    }
    return {
      cwd: explicit.cwd,
      hostId: remoteHostId(explicit.hostId),
      project: explicit.project ?? null,
    };
  }

  if (selectedSession) {
    if (selectedSession.poolId && selectedSession.projectId) {
      const matchedPool = projects.find(
        (candidate) => candidate.poolId === selectedSession.poolId && candidate.projectId === selectedSession.projectId,
      );
      if (matchedPool) {
        return { cwd: null, hostId: undefined, project: matchedPool };
      }
    }
    if (selectedSession.cwd) {
      const projectRoot = selectedSession.projectRoot ?? selectedSession.cwd;
      const matched = projects.find(
        (candidate) => !candidate.poolId
          && remoteHostId(candidate.hostId) === remoteHostId(selectedSession.hostId)
          && (candidate.path === projectRoot || candidate.path === selectedSession.cwd),
      );
      return {
        cwd: selectedSession.cwd,
        hostId: remoteHostId(selectedSession.hostId),
        project: matched ?? null,
      };
    }
  }

  if (activePoolProject?.poolId) {
    return { cwd: null, hostId: undefined, project: activePoolProject };
  }
  if (activeCwd) {
    const matched = projects.find(
      (candidate) => !candidate.poolId
        && remoteHostId(candidate.hostId) === remoteHostId(activeHostId)
        && candidate.path === activeCwd,
    );
    return {
      cwd: activeCwd,
      hostId: remoteHostId(activeHostId),
      project: matched ?? null,
    };
  }

  return { cwd: null, hostId: undefined, project: null };
}

/**
 * Keep at most one pending unsent blank session per (host, workspace) with a
 * compatible initialization payload, reusing both identity and draft across clicks.
 */
export function reuseOrCreateBlankSession(
  registry: Map<string, BlankSessionEntry>,
  targetKey: string | null,
  opts?: { initialization?: string; preferredId?: string; createId?: () => string },
): BlankSessionEntry {
  const initialization = opts?.initialization;
  if (targetKey) {
    const existing = registry.get(targetKey);
    if (existing && existing.initialization === initialization) {
      return existing;
    }
  }
  const created: BlankSessionEntry = {
    creationId: opts?.preferredId || (opts?.createId ?? randomUUID)(),
    ...(initialization !== undefined ? { initialization } : {}),
  };
  if (targetKey) {
    registry.set(targetKey, created);
  }
  return created;
}

export function clearBlankSession(registry: Map<string, BlankSessionEntry>, targetKey: string | null): void {
  if (!targetKey) return;
  registry.delete(targetKey);
}

/**
 * Losslessly move an unsent blank-session draft (text, inline images/files, and
 * host-compatible uploads) when switching workspaces before sending message 1.
 */
export function transferBlankSessionDraft(
  fromKey: string | null,
  toKey: string | null,
  opts?: { sameHost?: boolean; targetHostId?: string },
): { moved: boolean; droppedUploads: number } {
  if (!fromKey || !toKey || fromKey === toKey) {
    return { moved: false, droppedUploads: 0 };
  }
  const source = getDraft(fromKey);
  if (!source) {
    return { moved: false, droppedUploads: 0 };
  }

  const sameHost = opts?.sameHost !== false;
  const targetHost = opts?.targetHostId ?? LOCAL_HOST_ID;
  const sourceUploads = source.uploads ?? [];
  const compatibleUploads = sameHost
    ? sourceUploads
    : sourceUploads.filter((upload) => (upload.hostId || LOCAL_HOST_ID) === targetHost);
  const droppedUploads = sourceUploads.length - compatibleUploads.length;

  const existing = getDraft(toKey);
  let nextDraft: ChatDraft;
  if (existing) {
    const mergedText = source.value && existing.value
      ? (source.value === existing.value ? existing.value : `${existing.value}\n\n${source.value}`)
      : (existing.value || source.value);
    const mergedUploads = [...(existing.uploads ?? []), ...compatibleUploads];
    nextDraft = {
      value: mergedText,
      images: [...existing.images, ...source.images],
      files: [...existing.files, ...source.files],
      ...(existing.promptOnly || source.promptOnly ? { promptOnly: true } : {}),
      ...(mergedUploads.length > 0 ? { uploads: mergedUploads } : {}),
    };
  } else {
    nextDraft = {
      value: source.value,
      images: source.images.map((image) => ({ ...image })),
      files: source.files.map((file) => ({ ...file })),
      ...(source.promptOnly ? { promptOnly: true } : {}),
      ...(compatibleUploads.length > 0 ? { uploads: compatibleUploads.map((upload) => ({ ...upload })) } : {}),
    };
  }

  setDraft(toKey, nextDraft);
  clearDraft(fromKey);
  return { moved: true, droppedUploads };
}

function splitPathSegments(rawPath: string): string[] {
  return rawPath.split(/[\\/]+/).filter(Boolean);
}

/**
 * Disambiguate colliding workspace display labels using the shortest distinguishing
 * parent path suffix (e.g. `team-a/app` vs `team-b/app`), keeping unique labels clean.
 */
export function disambiguateWorkspaceLabels<T>(
  items: readonly T[],
  getBaseName: (item: T) => string,
  getPath: (item: T) => string,
): Map<T, string> {
  const result = new Map<T, string>();
  const byBase = new Map<string, T[]>();

  for (const item of items) {
    const base = getBaseName(item);
    const list = byBase.get(base);
    if (list) list.push(item);
    else byBase.set(base, [item]);
  }

  for (const [base, group] of byBase) {
    if (group.length === 1) {
      result.set(group[0], base);
      continue;
    }

    const segmentsByItem = group.map((item) => ({
      item,
      path: getPath(item),
      segments: splitPathSegments(getPath(item)),
    }));
    const maxDepth = Math.max(...segmentsByItem.map((entry) => entry.segments.length));

    let depth = 2;
    let resolved: string[] | null = null;
    while (depth <= maxDepth) {
      const candidates = segmentsByItem.map((entry) => {
        if (entry.segments.length === 0) return entry.path || base;
        const take = Math.min(depth, entry.segments.length);
        const suffix = entry.segments.slice(entry.segments.length - take);
        if (take > 1) {
          suffix[suffix.length - 1] = base;
        }
        return suffix.join("/");
      });
      if (new Set(candidates).size === candidates.length) {
        resolved = candidates;
        break;
      }
      depth += 1;
    }

    if (resolved) {
      segmentsByItem.forEach((entry, index) => {
        result.set(entry.item, resolved![index]);
      });
    } else {
      for (const entry of segmentsByItem) {
        result.set(entry.item, entry.path || base);
      }
    }
  }

  return result;
}

export function blankProjectKeyForTarget(
  effectivePoolProject: ManagedProject | null,
  effectiveNewSessionCwd: string | null,
  newSessionHost: string | undefined,
  newSessionProject: string,
): string | null {
  if (effectivePoolProject) return projectIdentity(effectivePoolProject);
  if (effectiveNewSessionCwd) {
    return foldedHostProjectKey(newSessionHost, newSessionProject || effectiveNewSessionCwd);
  }
  return null;
}
