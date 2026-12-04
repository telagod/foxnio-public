use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::{Compression, Decompress, FlushDecompress, Status};
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use similar::TextDiff;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileStatus {
    pub file_path: String,
    pub status: String,
    pub code: String,
    pub index_status: String,
    pub worktree_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusResponse {
    pub is_git_repository: bool,
    pub repository_root: Option<String>,
    pub files: Vec<GitFileStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDiffResponse {
    pub supported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexEntry {
    pub ctime_s: u32,
    pub ctime_ns: u32,
    pub mtime_s: u32,
    pub mtime_ns: u32,
    pub dev: u32,
    pub ino: u32,
    pub mode: u32,
    pub uid: u32,
    pub gid: u32,
    pub size: u32,
    pub oid: [u8; 20],
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GitObjectKind {
    Commit,
    Tree,
    Blob,
    Tag,
}

impl GitObjectKind {
    fn as_str(&self) -> &'static str {
        match self {
            GitObjectKind::Commit => "commit",
            GitObjectKind::Tree => "tree",
            GitObjectKind::Blob => "blob",
            GitObjectKind::Tag => "tag",
        }
    }

    fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "commit" => Ok(GitObjectKind::Commit),
            "tree" => Ok(GitObjectKind::Tree),
            "blob" => Ok(GitObjectKind::Blob),
            "tag" => Ok(GitObjectKind::Tag),
            other => Err(format!("Unknown git object kind: {other}")),
        }
    }
}

pub fn oid_to_hex(oid: &[u8; 20]) -> String {
    let mut s = String::with_capacity(40);
    for b in oid {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

pub fn hex_to_oid(hex: &str) -> Result<[u8; 20], String> {
    let h = hex.trim();
    if h.len() != 40 {
        return Err(format!("Invalid OID hex length: {}", h.len()));
    }
    let mut out = [0u8; 20];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&h[i * 2..i * 2 + 2], 16)
            .map_err(|e| format!("Invalid hex in OID: {e}"))?;
    }
    Ok(out)
}

pub fn hash_git_object(kind: GitObjectKind, data: &[u8]) -> [u8; 20] {
    let header = format!("{} {}\0", kind.as_str(), data.len());
    let mut hasher = Sha1::new();
    hasher.update(header.as_bytes());
    hasher.update(data);
    let digest = hasher.finalize();
    let mut oid = [0u8; 20];
    oid.copy_from_slice(&digest);
    oid
}

pub fn write_git_object(repo_root: &Path, kind: GitObjectKind, data: &[u8]) -> Result<[u8; 20], String> {
    let oid = hash_git_object(kind.clone(), data);
    let hex = oid_to_hex(&oid);
    let obj_dir = repo_root.join(".git").join("objects").join(&hex[..2]);
    let obj_path = obj_dir.join(&hex[2..]);
    if obj_path.exists() {
        return Ok(oid);
    }
    fs::create_dir_all(&obj_dir).map_err(|e| format!("create object dir: {e}"))?;
    let header = format!("{} {}\0", kind.as_str(), data.len());
    let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
    enc.write_all(header.as_bytes())
        .map_err(|e| format!("compress header: {e}"))?;
    enc.write_all(data)
        .map_err(|e| format!("compress body: {e}"))?;
    let compressed = enc.finish().map_err(|e| format!("finish zlib: {e}"))?;
    let tmp = obj_path.with_extension("tmp");
    fs::write(&tmp, &compressed).map_err(|e| format!("write object tmp: {e}"))?;
    fs::rename(&tmp, &obj_path).map_err(|e| format!("rename object: {e}"))?;
    Ok(oid)
}

pub fn read_git_object(repo_root: &Path, oid: &[u8; 20]) -> Result<(GitObjectKind, Vec<u8>), String> {
    let hex = oid_to_hex(oid);
    let loose_path = repo_root
        .join(".git")
        .join("objects")
        .join(&hex[..2])
        .join(&hex[2..]);
    if loose_path.is_file() {
        let compressed = fs::read(&loose_path).map_err(|e| format!("read loose object: {e}"))?;
        let mut dec = ZlibDecoder::new(&compressed[..]);
        let mut raw = Vec::new();
        dec.read_to_end(&mut raw)
            .map_err(|e| format!("decompress object {hex}: {e}"))?;
        let nul = raw
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| format!("Corrupt object {hex}: missing header NUL"))?;
        let header = std::str::from_utf8(&raw[..nul])
            .map_err(|_| format!("Corrupt object {hex}: invalid UTF-8 header"))?;
        let (kind_str, _) = header
            .split_once(' ')
            .ok_or_else(|| format!("Corrupt object {hex}: bad header"))?;
        let kind = GitObjectKind::from_str(kind_str)?;
        return Ok((kind, raw[nul + 1..].to_vec()));
    }

    // Fallback: search packfiles (.idx + .pack)
    let pack_dir = repo_root.join(".git").join("objects").join("pack");
    if pack_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&pack_dir) {
            for entry in entries.flatten() {
                let idx_path = entry.path();
                if idx_path.extension().and_then(|e| e.to_str()) == Some("idx") {
                    if let Ok(Some(offset)) = find_oid_in_pack_idx(&idx_path, oid) {
                        let pack_path = idx_path.with_extension("pack");
                        if pack_path.is_file() {
                            return read_pack_object_at(&pack_path, &idx_path, offset, 0);
                        }
                    }
                }
            }
        }
    }

    Err(format!("Git object not found: {hex}"))
}

fn find_oid_in_pack_idx(idx_path: &Path, oid: &[u8; 20]) -> Result<Option<u64>, String> {
    let data = fs::read(idx_path).map_err(|e| format!("read pack idx: {e}"))?;
    if data.len() < 8 + 256 * 4 || &data[..4] != b"\xfftOc" {
        return Ok(None);
    }
    let version = u32::from_be_bytes(data[4..8].try_into().unwrap());
    if version != 2 {
        return Ok(None);
    }
    let fanout_start = 8;
    let total = u32::from_be_bytes(
        data[fanout_start + 255 * 4..fanout_start + 256 * 4]
            .try_into()
            .unwrap(),
    ) as usize;
    let first = oid[0] as usize;
    let start_idx = if first == 0 {
        0
    } else {
        u32::from_be_bytes(
            data[fanout_start + (first - 1) * 4..fanout_start + first * 4]
                .try_into()
                .unwrap(),
        ) as usize
    };
    let end_idx = u32::from_be_bytes(
        data[fanout_start + first * 4..fanout_start + (first + 1) * 4]
            .try_into()
            .unwrap(),
    ) as usize;

    let names_start = fanout_start + 256 * 4;
    let crcs_start = names_start + total * 20;
    let offsets_start = crcs_start + total * 4;
    let large_offsets_start = offsets_start + total * 4;

    for idx in start_idx..end_idx {
        let name_off = names_start + idx * 20;
        if name_off + 20 > data.len() {
            break;
        }
        if &data[name_off..name_off + 20] == oid {
            let off_pos = offsets_start + idx * 4;
            let raw_off = u32::from_be_bytes(data[off_pos..off_pos + 4].try_into().unwrap());
            if raw_off & 0x8000_0000 == 0 {
                return Ok(Some(raw_off as u64));
            }
            let large_idx = (raw_off & 0x7FFF_FFFF) as usize;
            let l_pos = large_offsets_start + large_idx * 8;
            if l_pos + 8 <= data.len() {
                let large_off = u64::from_be_bytes(data[l_pos..l_pos + 8].try_into().unwrap());
                return Ok(Some(large_off));
            }
        }
    }
    Ok(None)
}

fn read_pack_object_at(
    pack_path: &Path,
    idx_path: &Path,
    offset: u64,
    depth: usize,
) -> Result<(GitObjectKind, Vec<u8>), String> {
    if depth > 64 {
        return Err("Pack delta recursion depth exceeded".to_string());
    }
    let pack = fs::read(pack_path).map_err(|e| format!("read pack: {e}"))?;
    let mut pos = offset as usize;
    if pos >= pack.len() {
        return Err("Pack offset out of range".to_string());
    }
    let mut b = pack[pos];
    pos += 1;
    let obj_type = (b >> 4) & 0x07;
    let mut _size = (b & 0x0F) as usize;
    let mut shift = 4;
    while b & 0x80 != 0 {
        b = *pack.get(pos).ok_or("Truncated pack header")?;
        pos += 1;
        _size |= ((b & 0x7F) as usize) << shift;
        shift += 7;
    }
    match obj_type {
        1 | 2 | 3 | 4 => {
            let kind = match obj_type {
                1 => GitObjectKind::Commit,
                2 => GitObjectKind::Tree,
                3 => GitObjectKind::Blob,
                4 => GitObjectKind::Tag,
                _ => unreachable!(),
            };
            let (raw, _) = inflate_exact(&pack[pos..])?;
            Ok((kind, raw))
        }
        6 => {
            let (back_offset, consumed) = read_ofs_delta_offset(&pack[pos..])?;
            pos += consumed;
            let (delta, _) = inflate_exact(&pack[pos..])?;
            let base_offset = offset
                .checked_sub(back_offset as u64)
                .ok_or("Invalid OFS_DELTA offset")?;
            let (base_kind, base_data) = read_pack_object_at(pack_path, idx_path, base_offset, depth + 1)?;
            let patched = apply_git_delta(&base_data, &delta)?;
            Ok((base_kind, patched))
        }
        7 => {
            if pos + 20 > pack.len() {
                return Err("Truncated REF_DELTA OID".to_string());
            }
            let mut base_oid = [0u8; 20];
            base_oid.copy_from_slice(&pack[pos..pos + 20]);
            pos += 20;
            let (delta, _) = inflate_exact(&pack[pos..])?;
            let base_off = find_oid_in_pack_idx(idx_path, &base_oid)?
                .ok_or_else(|| format!("Missing REF_DELTA base {}", oid_to_hex(&base_oid)))?;
            let (base_kind, base_data) = read_pack_object_at(pack_path, idx_path, base_off, depth + 1)?;
            let patched = apply_git_delta(&base_data, &delta)?;
            Ok((base_kind, patched))
        }
        other => Err(format!("Unsupported pack object type {other}")),
    }
}

fn inflate_exact(slice: &[u8]) -> Result<(Vec<u8>, usize), String> {
    let mut decomp = Decompress::new(true);
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let in_pos = decomp.total_in() as usize;
        let before_out = decomp.total_out() as usize;
        let status = decomp
            .decompress(&slice[in_pos..], &mut buf, FlushDecompress::None)
            .map_err(|e| format!("zlib decompress failed: {e}"))?;
        let produced = (decomp.total_out() as usize) - before_out;
        out.extend_from_slice(&buf[..produced]);
        match status {
            Status::StreamEnd => return Ok((out, decomp.total_in() as usize)),
            Status::Ok | Status::BufError => {
                if (decomp.total_in() as usize) == in_pos && produced == 0 {
                    return Err("Truncated zlib stream in packfile".to_string());
                }
            }
        }
    }
}

fn read_ofs_delta_offset(slice: &[u8]) -> Result<(usize, usize), String> {
    let mut pos = 0;
    let mut c = *slice.get(pos).ok_or("Truncated OFS_DELTA offset")?;
    pos += 1;
    let mut offset = (c & 0x7F) as usize;
    while c & 0x80 != 0 {
        c = *slice.get(pos).ok_or("Truncated OFS_DELTA offset")?;
        pos += 1;
        offset = ((offset + 1) << 7) | ((c & 0x7F) as usize);
    }
    Ok((offset, pos))
}

fn read_delta_varint(slice: &[u8], pos: &mut usize) -> Result<usize, String> {
    let mut shift = 0usize;
    let mut value = 0usize;
    loop {
        let b = *slice.get(*pos).ok_or("Truncated delta varint")?;
        *pos += 1;
        value |= ((b & 0x7F) as usize) << shift;
        if b & 0x80 == 0 {
            return Ok(value);
        }
        shift += 7;
    }
}

pub fn apply_git_delta(base: &[u8], delta: &[u8]) -> Result<Vec<u8>, String> {
    let mut pos = 0usize;
    let src_size = read_delta_varint(delta, &mut pos)?;
    if src_size != base.len() {
        return Err(format!(
            "Delta base size mismatch: expected {src_size}, got {}",
            base.len()
        ));
    }
    let dst_size = read_delta_varint(delta, &mut pos)?;
    let mut out = Vec::with_capacity(dst_size);

    while pos < delta.len() {
        let cmd = delta[pos];
        pos += 1;
        if cmd & 0x80 != 0 {
            let mut copy_off = 0usize;
            let mut copy_len = 0usize;
            for i in 0..4 {
                if cmd & (1 << i) != 0 {
                    let b = *delta.get(pos).ok_or("Truncated delta copy offset")?;
                    pos += 1;
                    copy_off |= (b as usize) << (i * 8);
                }
            }
            for i in 0..3 {
                if cmd & (1 << (i + 4)) != 0 {
                    let b = *delta.get(pos).ok_or("Truncated delta copy len")?;
                    pos += 1;
                    copy_len |= (b as usize) << (i * 8);
                }
            }
            if copy_len == 0 {
                copy_len = 0x10000;
            }
            let end = copy_off
                .checked_add(copy_len)
                .ok_or("Delta copy overflow")?;
            if end > base.len() {
                return Err("Delta copy out of bounds".to_string());
            }
            out.extend_from_slice(&base[copy_off..end]);
        } else if cmd != 0 {
            let len = cmd as usize;
            if pos + len > delta.len() {
                return Err("Delta insert out of bounds".to_string());
            }
            out.extend_from_slice(&delta[pos..pos + len]);
            pos += len;
        } else {
            return Err("Invalid reserved delta instruction 0x00".to_string());
        }
    }

    if out.len() != dst_size {
        return Err(format!(
            "Delta output size mismatch: expected {dst_size}, got {}",
            out.len()
        ));
    }
    Ok(out)
}

pub fn unpack_pack_bytes(repo_root: &Path, pack: &[u8]) -> Result<usize, String> {
    if pack.len() < 12 || &pack[..4] != b"PACK" {
        return Err("Invalid PACK signature".to_string());
    }
    let version = u32::from_be_bytes(pack[4..8].try_into().unwrap());
    if version != 2 {
        return Err(format!("Unsupported PACK version: {version}"));
    }
    let num_objects = u32::from_be_bytes(pack[8..12].try_into().unwrap()) as usize;

    enum RawPackEntry {
        Resolved {
            kind: GitObjectKind,
            data: Vec<u8>,
        },
        OfsDelta {
            base_offset: usize,
            delta: Vec<u8>,
        },
        RefDelta {
            base_oid: [u8; 20],
            delta: Vec<u8>,
        },
    }

    let mut pos = 12usize;
    let mut entries: Vec<(usize, RawPackEntry)> = Vec::with_capacity(num_objects);

    for _ in 0..num_objects {
        let obj_start = pos;
        let mut b = *pack.get(pos).ok_or("Truncated pack entry")?;
        pos += 1;
        let obj_type = (b >> 4) & 0x07;
        let mut _size = (b & 0x0F) as usize;
        let mut shift = 4usize;
        while b & 0x80 != 0 {
            b = *pack.get(pos).ok_or("Truncated pack size")?;
            pos += 1;
            _size |= ((b & 0x7F) as usize) << shift;
            shift += 7;
        }

        let entry = match obj_type {
            1 | 2 | 3 | 4 => {
                let kind = match obj_type {
                    1 => GitObjectKind::Commit,
                    2 => GitObjectKind::Tree,
                    3 => GitObjectKind::Blob,
                    4 => GitObjectKind::Tag,
                    _ => unreachable!(),
                };
                let (data, consumed) = inflate_exact(&pack[pos..])?;
                pos += consumed;
                RawPackEntry::Resolved { kind, data }
            }
            6 => {
                let (back_offset, consumed_off) = read_ofs_delta_offset(&pack[pos..])?;
                pos += consumed_off;
                let base_offset = obj_start
                    .checked_sub(back_offset)
                    .ok_or("Invalid OFS_DELTA offset in pack")?;
                let (delta, consumed_z) = inflate_exact(&pack[pos..])?;
                pos += consumed_z;
                RawPackEntry::OfsDelta { base_offset, delta }
            }
            7 => {
                if pos + 20 > pack.len() {
                    return Err("Truncated REF_DELTA OID in pack".to_string());
                }
                let mut base_oid = [0u8; 20];
                base_oid.copy_from_slice(&pack[pos..pos + 20]);
                pos += 20;
                let (delta, consumed_z) = inflate_exact(&pack[pos..])?;
                pos += consumed_z;
                RawPackEntry::RefDelta { base_oid, delta }
            }
            other => return Err(format!("Unsupported PACK object type: {other}")),
        };
        entries.push((obj_start, entry));
    }

    let mut by_offset: HashMap<usize, (GitObjectKind, [u8; 20], Vec<u8>)> = HashMap::new();
    let mut by_oid: HashMap<[u8; 20], (GitObjectKind, Vec<u8>)> = HashMap::new();
    let mut pending: Vec<(usize, RawPackEntry)> = Vec::new();

    for (off, entry) in entries {
        match entry {
            RawPackEntry::Resolved { kind, data } => {
                let oid = write_git_object(repo_root, kind.clone(), &data)?;
                by_offset.insert(off, (kind.clone(), oid, data.clone()));
                by_oid.insert(oid, (kind, data));
            }
            other => pending.push((off, other)),
        }
    }

    for _ in 0..=pending.len() {
        if pending.is_empty() {
            break;
        }
        let mut still_pending = Vec::new();
        let mut progressed = false;
        for (off, entry) in pending {
            match entry {
                RawPackEntry::OfsDelta { base_offset, delta } => {
                    if let Some((kind, _, base_data)) = by_offset.get(&base_offset).cloned() {
                        let patched = apply_git_delta(&base_data, &delta)?;
                        let oid = write_git_object(repo_root, kind.clone(), &patched)?;
                        by_offset.insert(off, (kind.clone(), oid, patched.clone()));
                        by_oid.insert(oid, (kind, patched));
                        progressed = true;
                    } else {
                        still_pending.push((off, RawPackEntry::OfsDelta { base_offset, delta }));
                    }
                }
                RawPackEntry::RefDelta { base_oid, delta } => {
                    let base = by_oid.get(&base_oid).cloned().or_else(|| {
                        read_git_object(repo_root, &base_oid).ok()
                    });
                    if let Some((kind, base_data)) = base {
                        let patched = apply_git_delta(&base_data, &delta)?;
                        let oid = write_git_object(repo_root, kind.clone(), &patched)?;
                        by_offset.insert(off, (kind.clone(), oid, patched.clone()));
                        by_oid.insert(oid, (kind, patched));
                        progressed = true;
                    } else {
                        still_pending.push((off, RawPackEntry::RefDelta { base_oid, delta }));
                    }
                }
                RawPackEntry::Resolved { .. } => unreachable!(),
            }
        }
        pending = still_pending;
        if !progressed && !pending.is_empty() {
            return Err("Unresolved packfile delta base".to_string());
        }
    }

    Ok(num_objects)
}

#[derive(Debug, Clone)]
pub struct TreeItem {
    pub mode: u32,
    pub name: String,
    pub oid: [u8; 20],
}

pub fn parse_tree(data: &[u8]) -> Result<Vec<TreeItem>, String> {
    let mut items = Vec::new();
    let mut pos = 0;
    while pos < data.len() {
        let space = data[pos..]
            .iter()
            .position(|&b| b == b' ')
            .ok_or("Invalid tree entry: missing space")?;
        let mode_str = std::str::from_utf8(&data[pos..pos + space])
            .map_err(|_| "Invalid tree mode")?;
        let mode = u32::from_str_radix(mode_str, 8).map_err(|e| format!("Invalid mode {mode_str}: {e}"))?;
        pos += space + 1;
        let nul = data[pos..]
            .iter()
            .position(|&b| b == 0)
            .ok_or("Invalid tree entry: missing NUL")?;
        let name = std::str::from_utf8(&data[pos..pos + nul])
            .map_err(|_| "Invalid tree filename")?
            .to_string();
        pos += nul + 1;
        if pos + 20 > data.len() {
            return Err("Truncated tree OID".to_string());
        }
        let mut oid = [0u8; 20];
        oid.copy_from_slice(&data[pos..pos + 20]);
        pos += 20;
        items.push(TreeItem { mode, name, oid });
    }
    Ok(items)
}

pub fn flatten_tree(
    repo_root: &Path,
    tree_oid: &[u8; 20],
    prefix: &str,
    out: &mut BTreeMap<String, ([u8; 20], u32)>,
) -> Result<(), String> {
    let (kind, data) = read_git_object(repo_root, tree_oid)?;
    if kind != GitObjectKind::Tree {
        return Err("Expected tree object".to_string());
    }
    for item in parse_tree(&data)? {
        let rel = if prefix.is_empty() {
            item.name.clone()
        } else {
            format!("{prefix}/{}", item.name)
        };
        if item.mode == 0o040000 {
            flatten_tree(repo_root, &item.oid, &rel, out)?;
        } else {
            out.insert(rel, (item.oid, item.mode));
        }
    }
    Ok(())
}

pub fn read_index(repo_root: &Path) -> Result<Vec<IndexEntry>, String> {
    let index_path = repo_root.join(".git").join("index");
    if !index_path.is_file() {
        return Ok(Vec::new());
    }
    let data = fs::read(&index_path).map_err(|e| format!("read index: {e}"))?;
    if data.len() < 12 || &data[..4] != b"DIRC" {
        return Err("Invalid git index header".to_string());
    }
    let version = u32::from_be_bytes(data[4..8].try_into().unwrap());
    let count = u32::from_be_bytes(data[8..12].try_into().unwrap()) as usize;
    let mut pos = 12usize;
    let mut entries = Vec::with_capacity(count);

    for _ in 0..count {
        let entry_start = pos;
        if pos + 62 > data.len() {
            return Err("Truncated index entry".to_string());
        }
        let ctime_s = u32::from_be_bytes(data[pos..pos + 4].try_into().unwrap());
        let ctime_ns = u32::from_be_bytes(data[pos + 4..pos + 8].try_into().unwrap());
        let mtime_s = u32::from_be_bytes(data[pos + 8..pos + 12].try_into().unwrap());
        let mtime_ns = u32::from_be_bytes(data[pos + 12..pos + 16].try_into().unwrap());
        let dev = u32::from_be_bytes(data[pos + 16..pos + 20].try_into().unwrap());
        let ino = u32::from_be_bytes(data[pos + 20..pos + 24].try_into().unwrap());
        let mode = u32::from_be_bytes(data[pos + 24..pos + 28].try_into().unwrap());
        let uid = u32::from_be_bytes(data[pos + 28..pos + 32].try_into().unwrap());
        let gid = u32::from_be_bytes(data[pos + 32..pos + 36].try_into().unwrap());
        let size = u32::from_be_bytes(data[pos + 36..pos + 40].try_into().unwrap());
        let mut oid = [0u8; 20];
        oid.copy_from_slice(&data[pos + 40..pos + 60]);
        let flags = u16::from_be_bytes(data[pos + 60..pos + 62].try_into().unwrap());
        pos += 62;
        if version >= 3 && (flags & 0x4000) != 0 {
            pos += 2;
        }
        let nul_rel = data[pos..]
            .iter()
            .position(|&b| b == 0)
            .ok_or("Index entry missing path NUL")?;
        let path = std::str::from_utf8(&data[pos..pos + nul_rel])
            .map_err(|_| "Invalid UTF-8 in index path")?
            .to_string();
        pos += nul_rel + 1;
        let consumed = pos - entry_start;
        let pad = (8 - (consumed % 8)) % 8;
        pos += pad;
        entries.push(IndexEntry {
            ctime_s,
            ctime_ns,
            mtime_s,
            mtime_ns,
            dev,
            ino,
            mode,
            uid,
            gid,
            size,
            oid,
            path,
        });
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(entries)
}

pub fn write_index(repo_root: &Path, entries: &[IndexEntry]) -> Result<(), String> {
    let mut sorted = entries.to_vec();
    sorted.sort_by(|a, b| a.path.as_bytes().cmp(b.path.as_bytes()));

    let mut buf = Vec::new();
    buf.extend_from_slice(b"DIRC");
    buf.extend_from_slice(&2u32.to_be_bytes());
    buf.extend_from_slice(&(sorted.len() as u32).to_be_bytes());

    for e in &sorted {
        let start = buf.len();
        buf.extend_from_slice(&e.ctime_s.to_be_bytes());
        buf.extend_from_slice(&e.ctime_ns.to_be_bytes());
        buf.extend_from_slice(&e.mtime_s.to_be_bytes());
        buf.extend_from_slice(&e.mtime_ns.to_be_bytes());
        buf.extend_from_slice(&e.dev.to_be_bytes());
        buf.extend_from_slice(&e.ino.to_be_bytes());
        buf.extend_from_slice(&e.mode.to_be_bytes());
        buf.extend_from_slice(&e.uid.to_be_bytes());
        buf.extend_from_slice(&e.gid.to_be_bytes());
        buf.extend_from_slice(&e.size.to_be_bytes());
        buf.extend_from_slice(&e.oid);
        let flags = (e.path.len().min(0x0FFF)) as u16;
        buf.extend_from_slice(&flags.to_be_bytes());
        buf.extend_from_slice(e.path.as_bytes());
        buf.push(0);
        let len = buf.len() - start;
        let pad = (8 - (len % 8)) % 8;
        buf.resize(buf.len() + pad, 0);
    }

    let mut hasher = Sha1::new();
    hasher.update(&buf);
    let checksum = hasher.finalize();
    buf.extend_from_slice(&checksum);

    let index_path = repo_root.join(".git").join("index");
    let tmp = index_path.with_extension("tmp");
    fs::write(&tmp, &buf).map_err(|e| format!("write index tmp: {e}"))?;
    fs::rename(&tmp, &index_path).map_err(|e| format!("rename index: {e}"))?;
    Ok(())
}

pub fn find_repo_root(start: &Path) -> Option<PathBuf> {
    let mut cur = fs::canonicalize(start).unwrap_or_else(|_| start.to_path_buf());
    if cur.is_file() {
        cur.pop();
    }
    loop {
        if cur.join(".git").exists() {
            return Some(cur);
        }
        if !cur.pop() {
            return None;
        }
    }
}

pub fn read_head_ref(repo_root: &Path) -> Result<(Option<String>, Option<[u8; 20]>), String> {
    let head_path = repo_root.join(".git").join("HEAD");
    if !head_path.is_file() {
        return Ok((Some("refs/heads/main".to_string()), None));
    }
    let raw = fs::read_to_string(&head_path).map_err(|e| format!("read HEAD: {e}"))?;
    let trimmed = raw.trim();
    if let Some(ref_path) = trimmed.strip_prefix("ref: ") {
        let ref_name = ref_path.trim().to_string();
        let target = repo_root.join(".git").join(&ref_name);
        if target.is_file() {
            let hex = fs::read_to_string(&target).map_err(|e| format!("read ref: {e}"))?;
            return Ok((Some(ref_name), Some(hex_to_oid(&hex)?)));
        }
        // Also check packed-refs
        if let Some(oid) = find_packed_ref(repo_root, &ref_name) {
            return Ok((Some(ref_name), Some(oid)));
        }
        return Ok((Some(ref_name), None));
    }
    Ok((None, Some(hex_to_oid(trimmed)?)))
}

fn find_packed_ref(repo_root: &Path, ref_name: &str) -> Option<[u8; 20]> {
    let raw = fs::read_to_string(repo_root.join(".git").join("packed-refs")).ok()?;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('^') {
            continue;
        }
        if let Some((hex, name)) = trimmed.split_once(' ') {
            if name.trim() == ref_name {
                return hex_to_oid(hex).ok();
            }
        }
    }
    None
}

fn head_tree_map(repo_root: &Path) -> Result<BTreeMap<String, ([u8; 20], u32)>, String> {
    let (_, head_oid) = read_head_ref(repo_root)?;
    let Some(commit_oid) = head_oid else {
        return Ok(BTreeMap::new());
    };
    let tree_oid = commit_tree_oid(repo_root, &commit_oid)?;
    let mut map = BTreeMap::new();
    flatten_tree(repo_root, &tree_oid, "", &mut map)?;
    Ok(map)
}

fn commit_tree_oid(repo_root: &Path, commit_oid: &[u8; 20]) -> Result<[u8; 20], String> {
    let (kind, data) = read_git_object(repo_root, commit_oid)?;
    if kind != GitObjectKind::Commit {
        return Err("HEAD does not point to a commit".to_string());
    }
    let text = String::from_utf8_lossy(&data);
    for line in text.lines() {
        if let Some(hex) = line.strip_prefix("tree ") {
            return hex_to_oid(hex);
        }
    }
    Err("Commit missing tree header".to_string())
}

pub fn git_init(dir: &Path) -> Result<String, String> {
    fs::create_dir_all(dir).map_err(|e| format!("create dir: {e}"))?;
    let git_dir = dir.join(".git");
    for sub in ["objects", "objects/info", "objects/pack", "refs/heads", "refs/tags"] {
        fs::create_dir_all(git_dir.join(sub)).map_err(|e| format!("create .git/{sub}: {e}"))?;
    }
    if !git_dir.join("HEAD").exists() {
        fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n")
            .map_err(|e| format!("write HEAD: {e}"))?;
    }
    if !git_dir.join("config").exists() {
        fs::write(
            git_dir.join("config"),
            "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n",
        )
        .map_err(|e| format!("write git config: {e}"))?;
    }
    Ok(format!("Initialized empty Git repository in {}", git_dir.display()))
}

fn list_worktree_files(repo_root: &Path) -> BTreeMap<String, PathBuf> {
    let mut out = BTreeMap::new();
    let walker = WalkBuilder::new(repo_root)
        .hidden(false)
        .git_ignore(true)
        .git_global(false)
        .git_exclude(true)
        .filter_entry(|e| e.file_name() != ".git")
        .build();
    for entry in walker.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        if let Ok(rel) = p.strip_prefix(repo_root) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.is_empty() && !rel_str.starts_with(".git/") {
                out.insert(rel_str, p.to_path_buf());
            }
        }
    }
    out
}

pub fn git_status(cwd: &Path) -> Result<GitStatusResponse, String> {
    let Some(repo_root) = find_repo_root(cwd) else {
        return Ok(GitStatusResponse {
            is_git_repository: false,
            repository_root: None,
            files: Vec::new(),
        });
    };
    let scoped = fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
    let head_tree = head_tree_map(&repo_root).unwrap_or_default();
    let index_entries = read_index(&repo_root).unwrap_or_default();
    let mut index_map: BTreeMap<String, [u8; 20]> = BTreeMap::new();
    for e in index_entries {
        index_map.insert(e.path, e.oid);
    }
    let worktree = list_worktree_files(&repo_root);

    let mut all_paths: HashSet<String> = HashSet::new();
    all_paths.extend(head_tree.keys().cloned());
    all_paths.extend(index_map.keys().cloned());
    all_paths.extend(worktree.keys().cloned());

    let mut sorted_paths: Vec<String> = all_paths.into_iter().collect();
    sorted_paths.sort();

    let mut files = Vec::new();
    for rel in sorted_paths {
        let abs = repo_root.join(&rel);
        if !abs.starts_with(&scoped) && !scoped.starts_with(&abs) {
            continue;
        }
        let in_head = head_tree.get(&rel).map(|(oid, _)| *oid);
        let in_index = index_map.get(&rel).copied();
        let on_disk = worktree.get(&rel);

        let idx_char = match (in_head, in_index) {
            (None, None) => '?',
            (None, Some(_)) => 'A',
            (Some(_), None) => 'D',
            (Some(h), Some(i)) if h != i => 'M',
            (Some(_), Some(_)) => ' ',
        };

        let wt_char = match (in_index, on_disk) {
            (None, Some(_)) => '?',
            (None, None) => ' ',
            (Some(_), None) => 'D',
            (Some(i), Some(disk_path)) => {
                let bytes = fs::read(disk_path).unwrap_or_default();
                let disk_oid = hash_git_object(GitObjectKind::Blob, &bytes);
                if disk_oid != i {
                    'M'
                } else {
                    ' '
                }
            }
        };

        if idx_char == ' ' && wt_char == ' ' {
            continue;
        }
        if idx_char == '?' && wt_char == '?' {
            files.push(GitFileStatus {
                file_path: abs.to_string_lossy().to_string(),
                status: "untracked".to_string(),
                code: "U".to_string(),
                index_status: "?".to_string(),
                worktree_status: "?".to_string(),
            });
            continue;
        }

        let (status, code) = if idx_char == 'D' || wt_char == 'D' {
            ("deleted", "D")
        } else if idx_char == 'A' {
            ("added", "A")
        } else {
            ("modified", "M")
        };

        files.push(GitFileStatus {
            file_path: abs.to_string_lossy().to_string(),
            status: status.to_string(),
            code: code.to_string(),
            index_status: idx_char.to_string(),
            worktree_status: wt_char.to_string(),
        });
    }

    Ok(GitStatusResponse {
        is_git_repository: true,
        repository_root: Some(repo_root.to_string_lossy().to_string()),
        files,
    })
}

pub fn git_diff(cwd: &Path, target_path: Option<&Path>) -> Result<GitFileDiffResponse, String> {
    let Some(repo_root) = find_repo_root(cwd) else {
        return Err("Not a git repository".to_string());
    };
    let head_tree = head_tree_map(&repo_root).unwrap_or_default();
    let index_entries = read_index(&repo_root).unwrap_or_default();
    let index_map: HashMap<String, [u8; 20]> =
        index_entries.into_iter().map(|e| (e.path, e.oid)).collect();

    if let Some(target) = target_path {
        let abs = if target.is_absolute() {
            target.to_path_buf()
        } else {
            cwd.join(target)
        };
        let canonical = fs::canonicalize(&abs).unwrap_or(abs);
        let rel = canonical
            .strip_prefix(&repo_root)
            .map_err(|_| "Path is outside repository".to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        return diff_single_file(&repo_root, &rel, &head_tree, &index_map);
    }

    let status = git_status(&repo_root)?;
    let mut combined = String::new();
    for file in status.files {
        if let Ok(rel) = Path::new(&file.file_path).strip_prefix(&repo_root) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if let Ok(d) = diff_single_file(&repo_root, &rel_str, &head_tree, &index_map) {
                if let Some(p) = d.patch {
                    if !combined.is_empty() && !combined.ends_with('\n') {
                        combined.push('\n');
                    }
                    combined.push_str(&p);
                }
            }
        }
    }
    Ok(GitFileDiffResponse {
        supported: true,
        status: None,
        patch: Some(combined),
    })
}

fn diff_single_file(
    repo_root: &Path,
    rel: &str,
    head_tree: &BTreeMap<String, ([u8; 20], u32)>,
    index_map: &HashMap<String, [u8; 20]>,
) -> Result<GitFileDiffResponse, String> {
    let disk_path = repo_root.join(rel);
    let base_oid = index_map
        .get(rel)
        .copied()
        .or_else(|| head_tree.get(rel).map(|(o, _)| *o));
    let old_bytes = match base_oid {
        Some(oid) => read_git_object(repo_root, &oid)?.1,
        None => Vec::new(),
    };
    let new_bytes = if disk_path.is_file() {
        fs::read(&disk_path).unwrap_or_default()
    } else {
        Vec::new()
    };

    if old_bytes.contains(&0) || new_bytes.contains(&0) {
        return Ok(GitFileDiffResponse {
            supported: false,
            status: Some("modified".to_string()),
            patch: None,
        });
    }

    let status_str = if base_oid.is_none() && disk_path.is_file() {
        "untracked"
    } else if !disk_path.is_file() && base_oid.is_some() {
        "deleted"
    } else {
        "modified"
    };

    let old_text = String::from_utf8_lossy(&old_bytes);
    let new_text = String::from_utf8_lossy(&new_bytes);
    let diff = TextDiff::from_lines(old_text.as_ref(), new_text.as_ref());
    let udiff = diff
        .unified_diff()
        .context_radius(3)
        .header(&format!("a/{rel}"), &format!("b/{rel}"))
        .to_string();

    Ok(GitFileDiffResponse {
        supported: true,
        status: Some(status_str.to_string()),
        patch: Some(udiff),
    })
}

pub fn git_add(cwd: &Path, targets: &[String]) -> Result<String, String> {
    let repo_root = find_repo_root(cwd).ok_or("Not a git repository")?;
    let mut index_map: BTreeMap<String, IndexEntry> = read_index(&repo_root)?
        .into_iter()
        .map(|e| (e.path.clone(), e))
        .collect();
    let worktree = list_worktree_files(&repo_root);
    let stage_all = targets.is_empty()
        || targets
            .iter()
            .any(|t| t == "." || t == "-A" || t == "--all");

    let now_s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as u32;

    if stage_all {
        index_map.clear();
        for (rel, abs) in &worktree {
            let bytes = fs::read(abs).map_err(|e| format!("read {rel}: {e}"))?;
            let oid = write_git_object(&repo_root, GitObjectKind::Blob, &bytes)?;
            index_map.insert(
                rel.clone(),
                IndexEntry {
                    ctime_s: now_s,
                    ctime_ns: 0,
                    mtime_s: now_s,
                    mtime_ns: 0,
                    dev: 0,
                    ino: 0,
                    mode: 0o100644,
                    uid: 0,
                    gid: 0,
                    size: bytes.len() as u32,
                    oid,
                    path: rel.clone(),
                },
            );
        }
    } else {
        for raw in targets {
            if raw.starts_with('-') {
                continue;
            }
            let abs = cwd.join(raw);
            let canonical_abs = if abs.exists() {
                fs::canonicalize(&abs).unwrap_or(abs)
            } else {
                abs
            };
            let rel = canonical_abs
                .strip_prefix(&repo_root)
                .map_err(|_| format!("Pathspec '{raw}' is outside repository"))?
                .to_string_lossy()
                .replace('\\', "/");
            if canonical_abs.is_file() {
                let bytes = fs::read(&canonical_abs).map_err(|e| format!("read {rel}: {e}"))?;
                let oid = write_git_object(&repo_root, GitObjectKind::Blob, &bytes)?;
                index_map.insert(
                    rel.clone(),
                    IndexEntry {
                        ctime_s: now_s,
                        ctime_ns: 0,
                        mtime_s: now_s,
                        mtime_ns: 0,
                        dev: 0,
                        ino: 0,
                        mode: 0o100644,
                        uid: 0,
                        gid: 0,
                        size: bytes.len() as u32,
                        oid,
                        path: rel,
                    },
                );
            } else if canonical_abs.is_dir() {
                let prefix = format!("{rel}/");
                for (wrel, wabs) in &worktree {
                    if wrel.starts_with(&prefix) {
                        let bytes = fs::read(wabs).map_err(|e| format!("read {wrel}: {e}"))?;
                        let oid = write_git_object(&repo_root, GitObjectKind::Blob, &bytes)?;
                        index_map.insert(
                            wrel.clone(),
                            IndexEntry {
                                ctime_s: now_s,
                                ctime_ns: 0,
                                mtime_s: now_s,
                                mtime_ns: 0,
                                dev: 0,
                                ino: 0,
                                mode: 0o100644,
                                uid: 0,
                                gid: 0,
                                size: bytes.len() as u32,
                                oid,
                                path: wrel.clone(),
                            },
                        );
                    }
                }
            } else {
                index_map.remove(&rel);
            }
        }
    }

    let final_entries: Vec<IndexEntry> = index_map.into_values().collect();
    let count = final_entries.len();
    write_index(&repo_root, &final_entries)?;
    Ok(format!("Staged {count} file(s)"))
}

#[derive(Default)]
struct TreeBuilderNode {
    files: Vec<(String, u32, [u8; 20])>,
    dirs: BTreeMap<String, TreeBuilderNode>,
}

impl TreeBuilderNode {
    fn insert(&mut self, parts: &[&str], mode: u32, oid: [u8; 20]) {
        if parts.len() == 1 {
            self.files.push((parts[0].to_string(), mode, oid));
        } else if !parts.is_empty() {
            self.dirs
                .entry(parts[0].to_string())
                .or_default()
                .insert(&parts[1..], mode, oid);
        }
    }

    fn write_recursive(&self, repo_root: &Path) -> Result<[u8; 20], String> {
        // Git sorts tree entries as if directories had a trailing '/'.
        enum EntryItem {
            File(String, u32, [u8; 20]),
            Dir(String, [u8; 20]),
        }
        impl EntryItem {
            fn sort_key(&self) -> String {
                match self {
                    EntryItem::File(n, _, _) => n.clone(),
                    EntryItem::Dir(n, _) => format!("{n}/"),
                }
            }
        }

        let mut all = Vec::new();
        for (name, mode, oid) in &self.files {
            all.push(EntryItem::File(name.clone(), *mode, *oid));
        }
        for (name, child) in &self.dirs {
            let child_oid = child.write_recursive(repo_root)?;
            all.push(EntryItem::Dir(name.clone(), child_oid));
        }
        all.sort_by(|a, b| a.sort_key().as_bytes().cmp(b.sort_key().as_bytes()));

        let mut body = Vec::new();
        for item in all {
            match item {
                EntryItem::File(name, mode, oid) => {
                    body.extend_from_slice(format!("{mode:o} {name}\0").as_bytes());
                    body.extend_from_slice(&oid);
                }
                EntryItem::Dir(name, oid) => {
                    body.extend_from_slice(format!("40000 {name}\0").as_bytes());
                    body.extend_from_slice(&oid);
                }
            }
        }
        write_git_object(repo_root, GitObjectKind::Tree, &body)
    }
}

pub fn git_commit(
    cwd: &Path,
    message: &str,
    author_name: &str,
    author_email: &str,
) -> Result<String, String> {
    let repo_root = find_repo_root(cwd).ok_or("Not a git repository")?;
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("Commit message is required".to_string());
    }
    let entries = read_index(&repo_root)?;
    if entries.is_empty() {
        return Err("Nothing to commit (index is empty — run git add first)".to_string());
    }

    let mut root = TreeBuilderNode::default();
    for e in &entries {
        let parts: Vec<&str> = e.path.split('/').collect();
        root.insert(&parts, e.mode, e.oid);
    }
    let tree_oid = root.write_recursive(&repo_root)?;
    let tree_hex = oid_to_hex(&tree_oid);

    let (head_ref, parent_oid) = read_head_ref(&repo_root)?;
    if let Some(p) = parent_oid {
        if let Ok(prev_tree) = commit_tree_oid(&repo_root, &p) {
            if prev_tree == tree_oid {
                return Err("Nothing to commit, working tree clean".to_string());
            }
        }
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut commit_body = format!("tree {tree_hex}\n");
    if let Some(p) = parent_oid {
        commit_body.push_str(&format!("parent {}\n", oid_to_hex(&p)));
    }
    commit_body.push_str(&format!(
        "author {author_name} <{author_email}> {now_secs} +0000\n"
    ));
    commit_body.push_str(&format!(
        "committer {author_name} <{author_email}> {now_secs} +0000\n\n{trimmed}\n"
    ));

    let commit_oid = write_git_object(&repo_root, GitObjectKind::Commit, commit_body.as_bytes())?;
    let commit_hex = oid_to_hex(&commit_oid);

    if let Some(ref_name) = head_ref {
        let ref_path = repo_root.join(".git").join(&ref_name);
        if let Some(parent) = ref_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create ref dir: {e}"))?;
        }
        fs::write(&ref_path, format!("{commit_hex}\n"))
            .map_err(|e| format!("update ref {ref_name}: {e}"))?;
    } else {
        fs::write(repo_root.join(".git").join("HEAD"), format!("{commit_hex}\n"))
            .map_err(|e| format!("update HEAD: {e}"))?;
    }

    Ok(format!("[{}] {}", &commit_hex[..7], trimmed.lines().next().unwrap_or(trimmed)))
}

pub fn git_log(cwd: &Path, limit: usize) -> Result<String, String> {
    let repo_root = find_repo_root(cwd).ok_or("Not a git repository")?;
    let (_, mut cur) = read_head_ref(&repo_root)?;
    if cur.is_none() {
        return Ok("No commits yet".to_string());
    }
    let mut lines = Vec::new();
    let mut count = 0usize;
    while let Some(oid) = cur {
        if count >= limit {
            break;
        }
        let (kind, data) = read_git_object(&repo_root, &oid)?;
        if kind != GitObjectKind::Commit {
            break;
        }
        let text = String::from_utf8_lossy(&data);
        let mut next_parent: Option<[u8; 20]> = None;
        let mut author = String::new();
        let (hdr, msg) = text.split_once("\n\n").unwrap_or((&text, ""));
        for hline in hdr.lines() {
            if let Some(p) = hline.strip_prefix("parent ") {
                if next_parent.is_none() {
                    next_parent = hex_to_oid(p).ok();
                }
            } else if let Some(a) = hline.strip_prefix("author ") {
                author = a.to_string();
            }
        }
        lines.push(format!(
            "commit {}\nAuthor: {}\n\n    {}",
            oid_to_hex(&oid),
            author,
            msg.trim()
        ));
        cur = next_parent;
        count += 1;
    }
    Ok(lines.join("\n\n"))
}

pub fn git_branch(cwd: &Path, create_name: Option<&str>) -> Result<String, String> {
    let repo_root = find_repo_root(cwd).ok_or("Not a git repository")?;
    let (head_ref, head_oid) = read_head_ref(&repo_root)?;
    if let Some(name) = create_name.map(str::trim).filter(|n| !n.is_empty()) {
        let oid = head_oid.ok_or("Cannot create branch: HEAD has no commits yet")?;
        if name.contains("..") || name.starts_with('/') {
            return Err("Invalid branch name".to_string());
        }
        let ref_path = repo_root.join(".git").join("refs").join("heads").join(name);
        if let Some(parent) = ref_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create ref dir: {e}"))?;
        }
        fs::write(&ref_path, format!("{}\n", oid_to_hex(&oid)))
            .map_err(|e| format!("write branch ref: {e}"))?;
        return Ok(format!("Created branch {name}"));
    }

    let current_branch = head_ref
        .as_deref()
        .and_then(|r| r.strip_prefix("refs/heads/"));
    let heads_dir = repo_root.join(".git").join("refs").join("heads");
    let mut names = Vec::new();
    if heads_dir.is_dir() {
        collect_branch_names(&heads_dir, "", &mut names);
    }
    names.sort();
    if names.is_empty() {
        if let Some(cb) = current_branch {
            return Ok(format!("* {cb} (unborn)"));
        }
        return Ok("(no branches)".to_string());
    }
    let out: Vec<String> = names
        .into_iter()
        .map(|b| {
            if Some(b.as_str()) == current_branch {
                format!("* {b}")
            } else {
                format!("  {b}")
            }
        })
        .collect();
    Ok(out.join("\n"))
}

fn collect_branch_names(dir: &Path, prefix: &str, out: &mut Vec<String>) {
    let Ok(rd) = fs::read_dir(dir) else {
        return;
    };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        let full = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        if p.is_dir() {
            collect_branch_names(&p, &full, out);
        } else {
            out.push(full);
        }
    }
}

pub fn git_checkout(cwd: &Path, branch: &str, create: bool) -> Result<String, String> {
    let repo_root = find_repo_root(cwd).ok_or("Not a git repository")?;
    let name = branch.trim();
    if name.is_empty() || name.contains("..") {
        return Err("Invalid branch name".to_string());
    }
    if create {
        let _ = git_branch(&repo_root, Some(name))?;
    }
    let ref_name = format!("refs/heads/{name}");
    let ref_path = repo_root.join(".git").join(&ref_name);
    let target_oid = if ref_path.is_file() {
        let hex = fs::read_to_string(&ref_path).map_err(|e| format!("read branch: {e}"))?;
        hex_to_oid(&hex)?
    } else if let Some(oid) = find_packed_ref(&repo_root, &ref_name) {
        oid
    } else {
        return Err(format!("Branch '{name}' not found"));
    };

    checkout_commit_tree(&repo_root, &target_oid)?;
    fs::write(
        repo_root.join(".git").join("HEAD"),
        format!("ref: {ref_name}\n"),
    )
    .map_err(|e| format!("update HEAD: {e}"))?;
    Ok(format!("Switched to branch '{name}'"))
}

fn checkout_commit_tree(repo_root: &Path, commit_oid: &[u8; 20]) -> Result<(), String> {
    let old_entries = read_index(repo_root).unwrap_or_default();
    let tree_oid = commit_tree_oid(repo_root, commit_oid)?;
    let mut target_files = BTreeMap::new();
    flatten_tree(repo_root, &tree_oid, "", &mut target_files)?;

    // Remove tracked files no longer present in target tree
    for old in &old_entries {
        if !target_files.contains_key(&old.path) {
            let p = repo_root.join(&old.path);
            let _ = fs::remove_file(&p);
        }
    }

    let now_s = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as u32;
    let mut new_index = Vec::with_capacity(target_files.len());
    for (rel, (blob_oid, mode)) in target_files {
        let (kind, bytes) = read_git_object(repo_root, &blob_oid)?;
        if kind != GitObjectKind::Blob {
            continue;
        }
        let dest = repo_root.join(&rel);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create checkout dir: {e}"))?;
        }
        fs::write(&dest, &bytes).map_err(|e| format!("write {rel}: {e}"))?;
        #[cfg(unix)]
        if mode == 0o100755 {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&dest, fs::Permissions::from_mode(0o755));
        }
        new_index.push(IndexEntry {
            ctime_s: now_s,
            ctime_ns: 0,
            mtime_s: now_s,
            mtime_ns: 0,
            dev: 0,
            ino: 0,
            mode,
            uid: 0,
            gid: 0,
            size: bytes.len() as u32,
            oid: blob_oid,
            path: rel,
        });
    }
    write_index(repo_root, &new_index)
}

fn encode_pkt_line(payload: &str) -> Vec<u8> {
    let total = 4 + payload.len();
    let mut out = format!("{total:04x}").into_bytes();
    out.extend_from_slice(payload.as_bytes());
    out
}

fn decode_pkt_lines(data: &[u8]) -> Result<Vec<Option<Vec<u8>>>, String> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    while pos + 4 <= data.len() {
        let len_hex = std::str::from_utf8(&data[pos..pos + 4])
            .map_err(|_| "Invalid pkt-line hex length")?;
        let len = usize::from_str_radix(len_hex, 16)
            .map_err(|e| format!("Invalid pkt-line hex '{len_hex}': {e}"))?;
        pos += 4;
        if len == 0 {
            out.push(None);
            continue;
        }
        if len < 4 || pos + (len - 4) > data.len() {
            return Err("Truncated pkt-line payload".to_string());
        }
        let body = data[pos..pos + (len - 4)].to_vec();
        pos += len - 4;
        out.push(Some(body));
    }
    Ok(out)
}

pub async fn git_clone<F>(
    http_client: &reqwest::Client,
    url: &str,
    dest_dir: &Path,
    mut on_progress: F,
) -> Result<String, String>
where
    F: FnMut(&str),
{
    if dest_dir.exists() {
        let mut entries = fs::read_dir(dest_dir).map_err(|e| format!("read dest dir: {e}"))?;
        if entries.next().is_some() {
            return Err("Destination directory already exists and is not empty".to_string());
        }
    }

    let trimmed = url.trim();
    if let Some(local_src) = trimmed
        .strip_prefix("file://")
        .or_else(|| if Path::new(trimmed).exists() { Some(trimmed) } else { None })
    {
        return clone_local_repo(Path::new(local_src), dest_dir, &mut on_progress);
    }

    if !trimmed.starts_with("https://") && !trimmed.starts_with("http://") {
        return Err("Embedded mobile git clone supports https://, http://, and file:// URLs".to_string());
    }

    let base = trimmed.trim_end_matches('/');
    on_progress(&format!("Connecting to {base}..."));

    let mut info_url = format!("{base}/info/refs?service=git-upload-pack");
    let mut repo_base = base.to_string();
    let mut resp = http_client
        .get(&info_url)
        .header("user-agent", "git/2.45.0 foxnio-mobile")
        .send()
        .await
        .map_err(|e| format!("Clone HTTP error: {e}"))?;
    if resp.status().as_u16() == 404 && !base.ends_with(".git") {
        repo_base = format!("{base}.git");
        info_url = format!("{repo_base}/info/refs?service=git-upload-pack");
        resp = http_client
            .get(&info_url)
            .header("user-agent", "git/2.45.0 foxnio-mobile")
            .send()
            .await
            .map_err(|e| format!("Clone HTTP error: {e}"))?;
    }
    if !resp.status().is_success() {
        return Err(format!("Remote returned HTTP {} on info/refs", resp.status()));
    }
    let info_bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading info/refs: {e}"))?;
    let pkts = decode_pkt_lines(&info_bytes)?;

    let mut refs: HashMap<String, [u8; 20]> = HashMap::new();
    let mut symref_head: Option<String> = None;
    let mut caps: HashSet<String> = HashSet::new();

    for pkt in pkts.into_iter().flatten() {
        let s = String::from_utf8_lossy(&pkt);
        let line = s.trim_end_matches('\n');
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        let (left, cap_part) = line.split_once('\0').unwrap_or((line, ""));
        if !cap_part.is_empty() {
            for cap in cap_part.split_whitespace() {
                caps.insert(cap.to_string());
                if let Some(sym) = cap.strip_prefix("symref=HEAD:") {
                    symref_head = Some(sym.to_string());
                }
            }
        }
        if let Some((hex, ref_name)) = left.split_once(' ') {
            if let Ok(oid) = hex_to_oid(hex) {
                refs.insert(ref_name.trim().to_string(), oid);
            }
        }
    }

    git_init(dest_dir)?;
    let _ = fs::write(
        dest_dir.join(".git").join("config"),
        format!(
            "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n[remote \"origin\"]\n\turl = {trimmed}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n"
        ),
    );

    let Some(head_oid) = refs.get("HEAD").copied() else {
        on_progress("Cloned empty repository.");
        return Ok("Cloned empty repository".to_string());
    };

    let head_hex = oid_to_hex(&head_oid);
    let use_sideband64 = caps.contains("side-band-64k");
    let use_sideband = !use_sideband64 && caps.contains("side-band");
    let mut want_caps = Vec::new();
    if use_sideband64 {
        want_caps.push("side-band-64k");
    } else if use_sideband {
        want_caps.push("side-band");
    }
    if caps.contains("ofs-delta") {
        want_caps.push("ofs-delta");
    }

    let want_line = if want_caps.is_empty() {
        format!("want {head_hex}\n")
    } else {
        format!("want {head_hex} {}\n", want_caps.join(" "))
    };
    let mut upload_req = encode_pkt_line(&want_line);
    upload_req.extend_from_slice(b"0000");
    upload_req.extend_from_slice(&encode_pkt_line("done\n"));

    on_progress("Fetching repository packfile...");
    let upload_url = format!("{repo_base}/git-upload-pack");
    let pack_resp = http_client
        .post(&upload_url)
        .header("content-type", "application/x-git-upload-pack-request")
        .header("accept", "application/x-git-upload-pack-result")
        .header("user-agent", "git/2.45.0 foxnio-mobile")
        .body(upload_req)
        .send()
        .await
        .map_err(|e| format!("git-upload-pack failed: {e}"))?;
    if !pack_resp.status().is_success() {
        return Err(format!(
            "Remote returned HTTP {} on git-upload-pack",
            pack_resp.status()
        ));
    }
    let body = pack_resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading packfile response: {e}"))?;

    let pack_bytes = if use_sideband64 || use_sideband {
        let mut pack_acc = Vec::new();
        for pkt in decode_pkt_lines(&body)?.into_iter().flatten() {
            if pkt == b"NAK\n" {
                continue;
            }
            if pkt.is_empty() {
                continue;
            }
            match pkt[0] {
                1 => pack_acc.extend_from_slice(&pkt[1..]),
                2 => {
                    let msg = String::from_utf8_lossy(&pkt[1..]).trim().to_string();
                    if !msg.is_empty() {
                        on_progress(&msg);
                    }
                }
                3 => {
                    let err = String::from_utf8_lossy(&pkt[1..]).trim().to_string();
                    return Err(format!("Remote error: {err}"));
                }
                _ => {
                    // Server might have sent raw pack without sideband even if negotiated
                    if pkt.starts_with(b"PACK") {
                        pack_acc.extend_from_slice(&pkt);
                    }
                }
            }
        }
        pack_acc
    } else if let Some(pack_start) = body.windows(4).position(|w| w == b"PACK") {
        body[pack_start..].to_vec()
    } else {
        return Err("Missing PACK data in upload-pack response".to_string());
    };

    on_progress("Unpacking objects...");
    let unpacked = unpack_pack_bytes(dest_dir, &pack_bytes)?;

    let target_ref = symref_head
        .or_else(|| {
            refs.iter()
                .find(|(k, v)| k.starts_with("refs/heads/") && **v == head_oid)
                .map(|(k, _)| k.clone())
        })
        .unwrap_or_else(|| "refs/heads/main".to_string());

    let branch_file = dest_dir.join(".git").join(&target_ref);
    if let Some(p) = branch_file.parent() {
        let _ = fs::create_dir_all(p);
    }
    fs::write(&branch_file, format!("{head_hex}\n"))
        .map_err(|e| format!("write branch ref: {e}"))?;
    fs::write(
        dest_dir.join(".git").join("HEAD"),
        format!("ref: {target_ref}\n"),
    )
    .map_err(|e| format!("write HEAD: {e}"))?;

    on_progress("Checking out files...");
    checkout_commit_tree(dest_dir, &head_oid)?;
    on_progress(&format!("Cloned ({unpacked} objects)."));
    Ok(format!("Cloned {trimmed} ({unpacked} objects)"))
}

fn clone_local_repo<F>(src: &Path, dest_dir: &Path, on_progress: &mut F) -> Result<String, String>
where
    F: FnMut(&str),
{
    let src_root = find_repo_root(src).ok_or_else(|| format!("Not a git repository: {}", src.display()))?;
    git_init(dest_dir)?;
    on_progress(&format!("Copying objects from {}...", src_root.display()));

    let src_objects = src_root.join(".git").join("objects");
    let mut copied = 0usize;
    if let Ok(entries) = fs::read_dir(&src_objects) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            if name.len() == 2 && name.bytes().all(|b| b.is_ascii_hexdigit()) && path.is_dir() {
                let dest_sub = dest_dir.join(".git").join("objects").join(&name);
                fs::create_dir_all(&dest_sub).map_err(|e| format!("mkdir obj: {e}"))?;
                if let Ok(objs) = fs::read_dir(&path) {
                    for obj in objs.flatten() {
                        if obj.path().is_file() {
                            fs::copy(obj.path(), dest_sub.join(obj.file_name()))
                                .map_err(|e| format!("copy object: {e}"))?;
                            copied += 1;
                        }
                    }
                }
            }
        }
    }
    let src_pack = src_objects.join("pack");
    if src_pack.is_dir() {
        if let Ok(files) = fs::read_dir(&src_pack) {
            for f in files.flatten() {
                let p = f.path();
                if p.extension().and_then(|e| e.to_str()) == Some("pack") {
                    let bytes = fs::read(&p).map_err(|e| format!("read pack: {e}"))?;
                    copied += unpack_pack_bytes(dest_dir, &bytes)?;
                }
            }
        }
    }

    let (head_ref, head_oid) = read_head_ref(&src_root)?;
    if let (Some(ref_name), Some(oid)) = (head_ref, head_oid) {
        let branch_file = dest_dir.join(".git").join(&ref_name);
        if let Some(p) = branch_file.parent() {
            let _ = fs::create_dir_all(p);
        }
        fs::write(&branch_file, format!("{}\n", oid_to_hex(&oid)))
            .map_err(|e| format!("write ref: {e}"))?;
        fs::write(dest_dir.join(".git").join("HEAD"), format!("ref: {ref_name}\n"))
            .map_err(|e| format!("write HEAD: {e}"))?;
        checkout_commit_tree(dest_dir, &oid)?;
    }

    Ok(format!("Cloned local repository ({copied} objects)"))
}

pub async fn run_git_cli(
    cwd: &Path,
    args: &[String],
    http_client: &reqwest::Client,
) -> Result<String, String> {
    let sub = args.first().map(String::as_str).unwrap_or("");
    let rest = if args.is_empty() { &[] } else { &args[1..] };
    match sub {
        "init" => git_init(cwd),
        "status" => {
            let st = git_status(cwd)?;
            if !st.is_git_repository {
                return Err("fatal: not a git repository".to_string());
            }
            if st.files.is_empty() {
                return Ok("nothing to commit, working tree clean".to_string());
            }
            let lines: Vec<String> = st
                .files
                .into_iter()
                .map(|f| {
                    let display = Path::new(&f.file_path)
                        .strip_prefix(cwd)
                        .unwrap_or(Path::new(&f.file_path))
                        .to_string_lossy()
                        .to_string();
                    format!("{}{} {}", f.index_status, f.worktree_status, display)
                })
                .collect();
            Ok(lines.join("\n"))
        }
        "diff" => {
            let target = rest.iter().find(|a| !a.starts_with('-')).map(Path::new);
            let res = git_diff(cwd, target)?;
            Ok(res.patch.unwrap_or_default())
        }
        "add" => git_add(cwd, rest),
        "commit" => {
            let mut msg: Option<String> = None;
            let mut idx = 0;
            while idx < rest.len() {
                if rest[idx] == "-m" || rest[idx] == "--message" {
                    if idx + 1 < rest.len() {
                        msg = Some(rest[idx + 1].clone());
                        idx += 2;
                        continue;
                    }
                } else if let Some(m) = rest[idx].strip_prefix("-m") {
                    msg = Some(m.to_string());
                } else if rest[idx] == "-a" || rest[idx] == "-am" {
                    let _ = git_add(cwd, &[".".to_string()]);
                    if rest[idx] == "-am" && idx + 1 < rest.len() {
                        msg = Some(rest[idx + 1].clone());
                        idx += 2;
                        continue;
                    }
                }
                idx += 1;
            }
            let message = msg.ok_or("Commit message required (-m \"...\")")?;
            git_commit(cwd, &message, "Foxnio User", "user@foxnio.local")
        }
        "log" => {
            let mut limit = 20usize;
            for (i, a) in rest.iter().enumerate() {
                if let Some(n) = a.strip_prefix("-n").filter(|s| !s.is_empty()) {
                    if let Ok(v) = n.parse() {
                        limit = v;
                    }
                } else if a == "-n" && i + 1 < rest.len() {
                    if let Ok(v) = rest[i + 1].parse() {
                        limit = v;
                    }
                }
            }
            git_log(cwd, limit)
        }
        "branch" => {
            let name = rest.iter().find(|a| !a.starts_with('-')).map(String::as_str);
            git_branch(cwd, name)
        }
        "checkout" => {
            let create = rest.iter().any(|a| a == "-b");
            let name = rest
                .iter()
                .find(|a| !a.starts_with('-'))
                .ok_or("Branch name required")?;
            git_checkout(cwd, name, create)
        }
        "rev-parse" => {
            let root = find_repo_root(cwd).ok_or("fatal: not a git repository")?;
            if rest.iter().any(|a| a == "--show-toplevel") {
                Ok(root.to_string_lossy().to_string())
            } else if rest.iter().any(|a| a == "--abbrev-ref") {
                let (hr, _) = read_head_ref(&root)?;
                Ok(hr
                    .as_deref()
                    .and_then(|r| r.strip_prefix("refs/heads/"))
                    .unwrap_or("HEAD")
                    .to_string())
            } else {
                let (_, oid) = read_head_ref(&root)?;
                Ok(oid.map(|o| oid_to_hex(&o)).unwrap_or_default())
            }
        }
        "clone" => {
            let positional: Vec<&String> = rest.iter().filter(|a| !a.starts_with('-')).collect();
            let url = positional.first().ok_or("clone URL required")?;
            let target = positional
                .get(1)
                .map(|s| cwd.join(s.as_str()))
                .unwrap_or_else(|| {
                    let name = url
                        .trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .unwrap_or("repo")
                        .trim_end_matches(".git");
                    cwd.join(if name.is_empty() { "repo" } else { name })
                });
            git_clone(http_client, url, &target, |_| {}).await
        }
        other => Err(format!(
            "Unsupported git subcommand '{other}' in embedded mobile runtime (supported: init, status, diff, add, commit, log, branch, checkout, rev-parse, clone)"
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::extract::Request as AxumRequest;
    use axum::http::header;
    use axum::response::Response;
    use axum::routing::{get, post};
    use axum::Router;
    use tokio::net::TcpListener;
    use uuid::Uuid;

    fn compress_pack_entry(kind_num: u8, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        let size = payload.len();
        let mut first = (kind_num << 4) | ((size & 0x0F) as u8);
        let mut rem = size >> 4;
        if rem > 0 {
            first |= 0x80;
        }
        out.push(first);
        while rem > 0 {
            let mut b = (rem & 0x7F) as u8;
            rem >>= 7;
            if rem > 0 {
                b |= 0x80;
            }
            out.push(b);
        }
        let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
        enc.write_all(payload).unwrap();
        out.extend_from_slice(&enc.finish().unwrap());
        out
    }

    #[test]
    fn pure_rust_git_lifecycle_init_add_commit_diff_branch_checkout() {
        let dir = std::env::temp_dir().join(format!("foxnio-git-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();

        assert!(git_init(&dir).is_ok());
        fs::write(dir.join("README.md"), "line 1\nline 2\n").unwrap();

        let st = git_status(&dir).unwrap();
        assert!(st.is_git_repository);
        assert_eq!(st.files.len(), 1);
        assert_eq!(st.files[0].status, "untracked");

        git_add(&dir, &["README.md".to_string()]).unwrap();
        let st_staged = git_status(&dir).unwrap();
        assert_eq!(st_staged.files[0].status, "added");

        let commit_res = git_commit(&dir, "Initial commit", "Alice", "alice@example.com").unwrap();
        assert!(commit_res.contains("Initial commit"));
        assert!(git_status(&dir).unwrap().files.is_empty());

        fs::write(dir.join("README.md"), "line 1\nline 2 modified\n").unwrap();
        let st_mod = git_status(&dir).unwrap();
        assert_eq!(st_mod.files.len(), 1);
        assert_eq!(st_mod.files[0].status, "modified");

        let diff = git_diff(&dir, Some(Path::new("README.md"))).unwrap();
        let patch = diff.patch.unwrap();
        assert!(patch.contains("-line 2"));
        assert!(patch.contains("+line 2 modified"));

        git_branch(&dir, Some("feature")).unwrap();
        git_checkout(&dir, "feature", false).unwrap();
        let log = git_log(&dir, 5).unwrap();
        assert!(log.contains("Initial commit"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn smart_http_clone_unpacks_packfile_and_ofs_delta() {
        // Build valid blob + OFS_DELTA blob + tree + commit into an in-memory PACK v2!
        let base_blob = b"hello world from pack\n";
        let derived_blob = b"hello world from pack + ofs delta!\n";

        // Delta converting base_blob -> derived_blob via pure insert (simple & exact):
        let mut delta = Vec::new();
        // src size = base_blob.len() (22 < 128)
        delta.push(base_blob.len() as u8);
        // dst size = derived_blob.len() (35 < 128)
        delta.push(derived_blob.len() as u8);
        // insert command (35 bytes)
        delta.push(derived_blob.len() as u8);
        delta.extend_from_slice(derived_blob);

        let base_oid = hash_git_object(GitObjectKind::Blob, base_blob);
        let derived_oid = hash_git_object(GitObjectKind::Blob, derived_blob);

        let mut tree_body = Vec::new();
        tree_body.extend_from_slice(b"100644 a.txt\0");
        tree_body.extend_from_slice(&base_oid);
        tree_body.extend_from_slice(b"100644 b.txt\0");
        tree_body.extend_from_slice(&derived_oid);
        let tree_oid = hash_git_object(GitObjectKind::Tree, &tree_body);
        let tree_hex = oid_to_hex(&tree_oid);

        let commit_body = format!(
            "tree {tree_hex}\nauthor Tester <test@example.com> 1700000000 +0000\ncommitter Tester <test@example.com> 1700000000 +0000\n\nPack test commit\n"
        );
        let commit_oid = hash_git_object(GitObjectKind::Commit, commit_body.as_bytes());
        let commit_hex = oid_to_hex(&commit_oid);

        let mut pack = Vec::new();
        pack.extend_from_slice(b"PACK");
        pack.extend_from_slice(&2u32.to_be_bytes());
        pack.extend_from_slice(&4u32.to_be_bytes());

        // Entry 0: base_blob
        let off0 = pack.len();
        pack.extend_from_slice(&compress_pack_entry(3, base_blob));

        // Entry 1: OFS_DELTA pointing back to off0
        let off1 = pack.len();
        let back = off1 - off0;
        assert!(back < 128);
        let mut dheader = (6u8 << 4) | ((delta.len() & 0x0F) as u8);
        let mut drem = delta.len() >> 4;
        if drem > 0 {
            dheader |= 0x80;
        }
        pack.push(dheader);
        while drem > 0 {
            let mut b = (drem & 0x7F) as u8;
            drem >>= 7;
            if drem > 0 {
                b |= 0x80;
            }
            pack.push(b);
        }
        pack.push(back as u8);
        let mut denc = ZlibEncoder::new(Vec::new(), Compression::default());
        denc.write_all(&delta).unwrap();
        pack.extend_from_slice(&denc.finish().unwrap());

        // Entry 2: tree
        pack.extend_from_slice(&compress_pack_entry(2, &tree_body));
        // Entry 3: commit
        pack.extend_from_slice(&compress_pack_entry(1, commit_body.as_bytes()));

        let csum = Sha1::digest(&pack);
        pack.extend_from_slice(&csum);

        let commit_hex_info = commit_hex.clone();
        let pack_clone = pack.clone();
        let app = Router::new()
            .route(
                "/repo.git/info/refs",
                get(move || {
                    let ch = commit_hex_info.clone();
                    async move {
                        let mut body = Vec::new();
                        body.extend_from_slice(&encode_pkt_line("# service=git-upload-pack\n"));
                        body.extend_from_slice(b"0000");
                        body.extend_from_slice(&encode_pkt_line(&format!(
                            "{ch} HEAD\0multi_ack ofs-delta side-band-64k symref=HEAD:refs/heads/main\n"
                        )));
                        body.extend_from_slice(&encode_pkt_line(&format!("{ch} refs/heads/main\n")));
                        body.extend_from_slice(b"0000");
                        Response::builder()
                            .header(header::CONTENT_TYPE, "application/x-git-upload-pack-advertisement")
                            .body(Body::from(body))
                            .unwrap()
                    }
                }),
            )
            .route(
                "/repo.git/git-upload-pack",
                post(move |_req: AxumRequest| {
                    let p = pack_clone.clone();
                    async move {
                        let mut body = Vec::new();
                        body.extend_from_slice(&encode_pkt_line("NAK\n"));
                        let prog = "Unpacking 4 objects\n";
                        let mut sb2 = Vec::with_capacity(1 + prog.len());
                        sb2.push(2);
                        sb2.extend_from_slice(prog.as_bytes());
                        let total2 = 4 + sb2.len();
                        body.extend_from_slice(format!("{total2:04x}").as_bytes());
                        body.extend_from_slice(&sb2);

                        let mut sb1 = Vec::with_capacity(1 + p.len());
                        sb1.push(1);
                        sb1.extend_from_slice(&p);
                        let total1 = 4 + sb1.len();
                        body.extend_from_slice(format!("{total1:04x}").as_bytes());
                        body.extend_from_slice(&sb1);
                        body.extend_from_slice(b"0000");
                        Response::builder()
                            .header(header::CONTENT_TYPE, "application/x-git-upload-pack-result")
                            .body(Body::from(body))
                            .unwrap()
                    }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let dest = std::env::temp_dir().join(format!("foxnio-clone-{}", Uuid::new_v4()));
        let client = reqwest::Client::new();
        let mut progress = Vec::new();
        let res = git_clone(
            &client,
            &format!("http://127.0.0.1:{port}/repo.git"),
            &dest,
            |msg| progress.push(msg.to_string()),
        )
        .await
        .unwrap();
        assert!(res.contains("4 objects"));
        assert_eq!(fs::read_to_string(dest.join("a.txt")).unwrap(), "hello world from pack\n");
        assert_eq!(
            fs::read_to_string(dest.join("b.txt")).unwrap(),
            "hello world from pack + ofs delta!\n"
        );
        assert!(git_status(&dest).unwrap().files.is_empty());

        let _ = fs::remove_dir_all(&dest);
    }
}
