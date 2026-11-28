export type DirectoryValidationError = {
  ok: false;
  status: number;
  code: "empty_name" | "invalid_directory_name";
  error: string;
};

const WINDOWS_RESERVED_NAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

export function validateSubdirectoryName(
  rawName: string,
): { ok: true; name: string } | DirectoryValidationError {
  const name = rawName.trim();
  if (!name) {
    return { ok: false, status: 400, code: "empty_name", error: "Folder name cannot be empty" };
  }
  if (
    name === "."
    || name === ".."
    || name.length > 255
    || /[\\/]/.test(name)
    || /[\x00-\x1f\x7f]/.test(name)
    || /[<>:"|?*]/.test(name)
    || name.endsWith(".")
    || WINDOWS_RESERVED_NAME_RE.test(name)
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_directory_name",
      error: "Invalid folder name",
    };
  }
  return { ok: true, name };
}

export interface PathBreadcrumb {
  label: string;
  path: string;
}

export function parseBreadcrumbs(directory: string): PathBreadcrumb[] {
  const raw = directory.trim();
  if (!raw) return [];

  if (raw.startsWith("\\\\")) {
    const parts = raw.slice(2).split(/[\\/]+/).filter(Boolean);
    if (parts.length === 0) return [];
    if (parts.length === 1) {
      return [{ label: `\\\\${parts[0]}`, path: `\\\\${parts[0]}` }];
    }
    const shareRoot = `\\\\${parts[0]}\\${parts[1]}`;
    const crumbs: PathBreadcrumb[] = [{ label: shareRoot, path: shareRoot }];
    let acc = shareRoot;
    for (let i = 2; i < parts.length; i += 1) {
      acc = `${acc}\\${parts[i]}`;
      crumbs.push({ label: parts[i], path: acc });
    }
    return crumbs;
  }

  const driveMatch = raw.match(/^([a-zA-Z]:)(?:[\\/](.*))?$/);
  if (driveMatch) {
    const drive = driveMatch[1];
    const driveRoot = `${drive}\\`;
    const rest = driveMatch[2] ? driveMatch[2].split(/[\\/]+/).filter(Boolean) : [];
    const crumbs: PathBreadcrumb[] = [{ label: drive, path: driveRoot }];
    let acc = drive;
    for (const seg of rest) {
      acc = `${acc}\\${seg}`;
      crumbs.push({ label: seg, path: acc });
    }
    return crumbs;
  }

  if (raw.startsWith("/")) {
    const parts = raw.split("/").filter(Boolean);
    const crumbs: PathBreadcrumb[] = [{ label: "/", path: "/" }];
    let acc = "";
    for (const part of parts) {
      acc = `${acc}/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs;
  }

  return [{ label: raw, path: raw }];
}
