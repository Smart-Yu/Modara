//! Local library accounting. Project roots outside the library are never traversed.
//! Cleanup is limited to obsolete, recognized, top-level generated preview files.
use crate::locale::tr;
use crate::{
    commands::{blocking, Workspace},
    database::{db, db_err, Result},
    deps,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fmt::Write,
    fs::{self, File, Metadata},
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tauri::{AppHandle, Manager};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub location: String,
    pub portable: bool,
    pub index: u64,
    pub managed: u64,
    pub versions: u64,
    pub deliveries: u64,
    pub previews: u64,
    pub stale_count: usize,
    pub stale_bytes: u64,
    pub token: String,
    pub partial: bool,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Candidate {
    path: PathBuf,
    size: u64,
    changed: SystemTime,
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn generated_key(name: &str, blend: bool) -> Option<(i64, i64, i64)> {
    let stem = if blend {
        name.strip_prefix("blend-")?.strip_suffix(".glb")?
    } else {
        name.strip_suffix(".cover")?
    };
    let mut parts = stem.split('-');
    let id: i64 = parts.next()?.parse().ok()?;
    let time: i64 = parts.next()?.parse().ok()?;
    let bytes: i64 = parts.next()?.parse().ok()?;
    (id > 0 && time >= 0 && bytes >= 0 && stem == format!("{id}-{time}-{bytes}"))
        .then_some((id, time, bytes))
}

fn candidate(path: &Path, blend: bool) -> Option<Candidate> {
    if deps::local_file(path) != Ok(true) {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let mut b = [0; 12];
    file.read_exact(&mut b).ok()?;
    let recognized = if blend {
        b.starts_with(b"glTF\x02\0\0\0")
            && u64::from(u32::from_le_bytes(b[8..].try_into().ok()?)) == meta.len()
    } else {
        b.starts_with(b"RIFF")
            && &b[8..] == b"WEBP"
            && u64::from(u32::from_le_bytes(b[4..8].try_into().ok()?)) + 8 == meta.len()
    };
    recognized.then_some(Candidate {
        path: path.to_owned(),
        size: meta.len(),
        changed: meta.modified().ok()?,
    })
}

const MAX_ENTRIES: usize = 500_000;
fn walk(root: &Path, budget: &mut usize, partial: &mut bool, mut count: impl FnMut(&Path, u64)) {
    let mut todo = vec![root.to_owned()];
    while let Some(path) = todo.pop() {
        if *budget == 0 {
            *partial = true;
            return;
        }
        match deps::local_directory(&path) {
            Ok(true) => (),
            Ok(false) if matches!(path.try_exists(), Ok(false)) => continue,
            _ => {
                *partial = true;
                continue;
            }
        }
        let entries = match fs::read_dir(&path) {
            Ok(list) => list,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => {
                *partial = true;
                continue;
            }
        };
        for entry in entries {
            if *budget == 0 {
                *partial = true;
                return;
            }
            *budget -= 1;
            let Some((file, meta)) = entry
                .ok()
                .and_then(|e| Some((e.path(), e.metadata().ok()?)))
            else {
                *partial = true;
                continue;
            };
            if linked(&meta) {
                *partial = true;
            } else if meta.is_dir() {
                todo.push(file);
            } else if meta.is_file() {
                count(&file, meta.len());
            }
        }
    }
}

fn preview_inventory(home: &Path) -> Result<(Usage, Vec<Candidate>)> {
    if deps::local_directory(home) != Ok(true) {
        return Err(tr("无法检查当前资料库，请确认目录可用且未被重定向", "Could not inspect the library. Check that the folder is available and has not been redirected.").into());
    }
    let c = db(home)?;
    let mut stmt = c
        .prepare("SELECT id,mtime,bytes FROM models")
        .map_err(db_err)?;
    let active = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(db_err)?;
    // Protect paths already referenced as originals, including manual imports.
    let mut originals=c.prepare("SELECT path FROM models WHERE path LIKE '%Thumbnails%' OR path LIKE '%Previews%'
        UNION ALL SELECT original FROM version_files WHERE original LIKE '%Thumbnails%' OR original LIKE '%Previews%'").map_err(db_err)?;
    let protected = originals
        .query_map([], |r| {
            Ok(r.get::<_, String>(0)?.replace('\\', "/").to_lowercase())
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<HashSet<_>>>()
        .map_err(db_err)?;
    let mut info = Usage {
        location: home.to_string_lossy().into_owned(),
        portable: home.ends_with("Forma-data"),
        ..Usage::default()
    };
    let mut stale = Vec::new();
    let mut budget = MAX_ENTRIES;
    for (name, blend) in [("Thumbnails", false), ("Previews", true)] {
        let root = home.join(name);
        walk(&root, &mut budget, &mut info.partial, |path, bytes| {
            info.previews += bytes;
            if path.parent() != Some(root.as_path()) {
                return;
            }
            let Some(key) = path
                .file_name()
                .and_then(|x| x.to_str())
                .and_then(|s| generated_key(s, blend))
            else {
                return;
            };
            if active.contains(&key)
                || protected.contains(&path.to_string_lossy().replace('\\', "/").to_lowercase())
            {
                return;
            }
            if let Some(item) = candidate(path, blend) {
                info.stale_bytes += item.size;
                stale.push(item);
            }
        });
    }
    stale.sort_unstable();
    info.stale_count = stale.len();
    let mut hash = Sha256::new();
    for item in &stale {
        hash.update(item.path.to_string_lossy().as_bytes());
        hash.update(item.size.to_le_bytes());
        hash.update(format!("{:?}", item.changed).as_bytes());
    }
    for byte in hash.finalize() {
        write!(&mut info.token, "{byte:02x}").expect("writing to String");
    }
    Ok((info, stale))
}

pub(crate) fn usage(home: &Path) -> Result<Usage> {
    let (mut info, _) = preview_inventory(home)?;
    for name in [
        "forma.sqlite",
        "forma.sqlite-wal",
        "forma.sqlite-shm",
        "forma.sqlite-journal",
    ] {
        match fs::symlink_metadata(home.join(name)) {
            Ok(m) if m.is_file() && !linked(&m) => info.index += m.len(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            _ => info.partial = true,
        }
    }
    let mut budget = MAX_ENTRIES;
    for name in [
        "Projects",
        "Reused",
        "Restored",
        "示例项目",
        "Objects",
        "Deliveries",
        "Backups",
    ] {
        walk(
            &home.join(name),
            &mut budget,
            &mut info.partial,
            |_, bytes| match name {
                "Objects" => info.versions += bytes,
                "Deliveries" => info.deliveries += bytes,
                "Backups" => info.index += bytes,
                _ => info.managed += bytes,
            },
        );
    }
    Ok(info)
}

pub(crate) fn clean(home: &Path, expected: &str) -> Result<()> {
    let (info, items) = preview_inventory(home)?;
    if info.token != expected || info.partial {
        return Err(tr(
            "缓存清单已变化或部分目录不可读，请刷新后再检查",
            "The cache list changed or some folders are unreadable. Refresh and check again.",
        )
        .into());
    }
    for item in items {
        let blend = item.path.parent() == Some(home.join("Previews").as_path());
        if candidate(&item.path, blend).as_ref() != Some(&item) {
            return Err(tr(
                "缓存文件已变化，清理已停止，请刷新后再检查",
                "Cache files changed. Cleanup stopped. Refresh and check again.",
            )
            .into());
        }
        fs::remove_file(&item.path).map_err(|_| {
            tr(
                "缓存文件正被使用，清理已停止，请刷新后重试",
                "A cache file is in use. Cleanup stopped. Refresh and try again.",
            )
        })?;
    }
    Ok(())
}

#[tauri::command]
pub async fn library_usage(app: AppHandle) -> Result<Usage> {
    blocking(move || usage(&app.state::<Workspace>().home)).await
}

#[tauri::command]
pub async fn clean_stale_previews(app: AppHandle, token: String) -> Result<Usage> {
    blocking(move || {
        let state = app.state::<Workspace>();
        {
            let _guard = state.index.lock().map_err(|_| crate::locale::restart())?;
            clean(&state.home, &token)?;
        }
        usage(&state.home)
    })
    .await
}
