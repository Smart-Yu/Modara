//! Relocate an unavailable connected root without reconnecting it as a new import.
//! The webview only ever supplies an existing folder key and a one-use preview token.
use crate::locale::{tr, tr_fmt};
use crate::{
    catalog::{self, Catalog},
    commands::{blocking, Workspace},
    database::{db, db_err, Result},
    deps, history, scan,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Manager};

fn stale() -> &'static str {
    tr("预览已失效，目录或文件可能已变化。请重新选择目录核对。", "This preview has expired. The folder or its files may have changed. Select the folder again to review it.")
}
fn locked() -> &'static str {
    tr(
        "索引暂不可用，请稍后重试",
        "The index is temporarily unavailable. Try again later.",
    )
}

#[derive(Default)]
pub struct RelinkState(Mutex<Option<Pending>>);
struct Pending {
    token: String,
    issued: Instant,
    project: i64,
    from: String,
    plan: Plan,
}
#[derive(Default, Serialize)]
pub struct Preview {
    token: Option<String>,
    destination: String,
    matched: Vec<String>,
    changed: Vec<String>,
    missing: Vec<String>,
    added: Vec<String>,
    occupied: Vec<String>,
    conflicts: Vec<String>,
}

impl Preview {
    fn blocked(&self) -> bool {
        !self.occupied.is_empty() || !self.conflicts.is_empty()
    }
}

#[derive(PartialEq)]
struct Plan {
    folder: i64,
    destination: String,
    files: BTreeMap<String, Tracked>,
    directories: Vec<String>,
    absent_directories: Vec<String>,
    inventory: Vec<(String, i64, i64)>,
}
#[derive(PartialEq)]
struct Tracked {
    model: Option<i64>,
    relative: String,
    target: String,
    bytes: i64,
    mtime: i64,
    saved_digest: Option<String>,
    references: Vec<i64>,
    current: Option<Stamp>,
}
#[derive(PartialEq)]
struct Stamp {
    modified: SystemTime,
    bytes: i64,
    mtime: i64,
    digest: String,
}

fn key(path: &str) -> String {
    #[cfg(windows)]
    return path.replace('\\', "/").to_lowercase();
    #[cfg(not(windows))]
    path.to_owned()
}
fn overlaps(a: &str, b: &str) -> bool {
    Path::new(a).starts_with(b) || Path::new(b).starts_with(a)
}
fn checked_relative(path: &str, base: &Path) -> Result<String> {
    let rest = Path::new(path).strip_prefix(base).map_err(|_| {
        tr(
            "索引记录与原目录不符，请检查目录归属",
            "The index does not match the original folder. Check which project owns it.",
        )
    })?;
    if rest.as_os_str().is_empty() || !rest.components().all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(tr(
            "索引包含无效的相对路径",
            "The index contains an invalid relative path.",
        )
        .into());
    }
    Ok(rest.to_string_lossy().replace('\\', "/"))
}
fn join(base: &str, relative: &str) -> String {
    Path::new(base)
        .join(relative.replace('/', std::path::MAIN_SEPARATOR_STR))
        .to_string_lossy()
        .into_owned()
}
fn drive_missing(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{
            ERROR_DEVICE_NOT_CONNECTED, ERROR_INVALID_DRIVE, ERROR_NOT_READY,
            ERROR_NO_MEDIA_IN_DRIVE,
        };
        if matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(
                ERROR_INVALID_DRIVE
                    | ERROR_NOT_READY
                    | ERROR_NO_MEDIA_IN_DRIVE
                    | ERROR_DEVICE_NOT_CONNECTED
            )
        ) {
            return true;
        }
    }
    error.kind() == std::io::ErrorKind::NotFound
}
fn unavailable(path: &Path) -> Result<()> {
    if !path.is_absolute() || deps::local_directory(path).is_err() {
        return Err(tr("原目录包含链接或网络位置，无法安全地重新定位", "The original folder includes a link or network location and cannot be safely relinked.").into());
    }
    match fs::symlink_metadata(path) {
        Err(e) if drive_missing(&e) => Ok(()),
        Ok(_) => Err(tr("原位置仍然存在，请刷新目录。只有移走整个目录后才需要重新定位。", "The original folder still exists. Refresh it. Relink only after moving the entire folder.").into()),
        _ => Err(tr("无法确认原目录已经移走，请检查磁盘和访问权限", "Could not verify that the original folder was moved. Check the drive and access permissions.").into()),
    }
}

fn validate_roots(c: &Connection, home: &Path, pid: i64, src: &str, dest: &Path) -> Result<i64> {
    let fid = c
        .query_row(
            "SELECT f.id FROM folders f JOIN projects p ON f.project_id=p.id
         WHERE p.id=?1 AND f.path=?2 AND p.archived=0 AND p.demo=0",
            params![pid, src],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(db_err)?
        .ok_or(tr("请选择当前项目中已连接的目录，归档和示例项目不可重新定位", "Select a connected folder in this project. Archived and sample projects cannot be relinked."))?;
    unavailable(Path::new(src))?;
    if !dest.is_absolute() || deps::local_directory(dest) != Ok(true) {
        return Err(tr("请选择可读取的本地目录，不能使用链接、目录联接或网络位置", "Select a readable local folder. Links, junctions and network locations are not supported.").into());
    }
    // Check before scanning. This also prevents a broad selection from indexing the library.
    let canonical = |p: &Path| -> Result<String> {
        let resolved = fs::canonicalize(p)
            .map_err(|_| tr("无法确认目录位置", "Could not verify the folder location."))?;
        Ok(key(resolved.to_str().ok_or(tr(
            "路径无法转换为文字",
            "Could not convert the path to text.",
        ))?))
    };
    let internal = overlaps(&canonical(home)?, &canonical(dest)?);
    let old = key(src);
    if internal
        || (overlaps(&key(&home.to_string_lossy()), &old)
            && key(&crate::folders::default_root(home, pid).to_string_lossy()) != old)
    {
        return Err(tr(
            "所选位置与模栈资料库重叠，请选择独立的项目目录",
            "This location overlaps the Modara library. Choose a separate project folder.",
        )
        .into());
    }
    Ok(fid)
}

fn check_occupancy(
    c: &Connection,
    fid: i64,
    src: &str,
    dest: &str,
    report: &mut Preview,
) -> Result<()> {
    let from = key(src);
    let to = key(dest);
    if overlaps(&from, &to) {
        report.conflicts.push(
            tr(
                "原目录和新目录不能相同或互相包含",
                "The original and new folders must be distinct. Neither can contain the other.",
            )
            .into(),
        );
    }
    // Include archived projects, empty connections, managed copies and manual imports.
    let mut q=c.prepare(
        "SELECT p.name,f.path FROM folders f JOIN projects p ON p.id=f.project_id WHERE f.id<>?1
         UNION ALL SELECT p.name,a.directory FROM asset_origins a JOIN projects p ON p.id=a.project_id
         UNION ALL SELECT p.name,m.path FROM models m JOIN projects p ON p.id=m.project_id
          WHERE NOT EXISTS(SELECT 1 FROM folder_models fm WHERE fm.model_id=m.id)",
    ).map_err(db_err)?;
    let mut rows = q.query([fid]).map_err(db_err)?;
    while let Some(r) = rows.next().map_err(db_err)? {
        let path: String = r.get(1).map_err(db_err)?;
        let k = key(&path);
        if overlaps(&k, &from) || overlaps(&k, &to) {
            let name: String = r.get(0).map_err(db_err)?;
            report.occupied.push(tr_fmt!(
                "「{name}」已占用或覆盖 · {path}",
                "“{name}” already uses or includes this location · {path}"
            ));
        }
    }
    Ok(())
}

fn tracked(
    c: &Connection,
    pid: i64,
    fid: i64,
    src: &Path,
    dest: &str,
    report: &mut Preview,
) -> Result<BTreeMap<String, Tracked>> {
    let mut files = BTreeMap::new();
    let mut q = c
        .prepare(
            "SELECT m.id,m.path,m.bytes,m.mtime,m.project_id,
         EXISTS(SELECT 1 FROM folder_models x WHERE x.model_id=m.id AND x.folder_id<>?1)
         FROM folder_models fm JOIN models m ON m.id=fm.model_id WHERE fm.folder_id=?1",
        )
        .map_err(db_err)?;
    let mut rows = q.query([fid]).map_err(db_err)?;
    while let Some(r) = rows.next().map_err(db_err)? {
        let path: String = r.get(1).map_err(db_err)?;
        let relative = checked_relative(&path, src)?;
        let item = Tracked {
            model: Some(r.get(0).map_err(db_err)?),
            target: join(dest, &relative),
            relative: relative.clone(),
            bytes: r.get(2).map_err(db_err)?,
            mtime: r.get(3).map_err(db_err)?,
            references: vec![],
            saved_digest: None,
            current: None,
        };
        if r.get::<_, i64>(4).map_err(db_err)? != pid
            || r.get::<_, bool>(5).map_err(db_err)?
            || files.insert(key(&relative), item).is_some()
        {
            report.conflicts.push(tr_fmt!(
                "索引归属不唯一 · {path}",
                "Multiple index entries claim this path · {path}"
            ));
        }
    }
    // A version can also contain local dependencies such as .bin that have no model row.
    // Scope those to versions containing a file owned by the selected root.
    let mut q = c
        .prepare(
            "SELECT vf.id,vf.model_id,vf.original,vf.bytes,vf.mtime,vf.digest
         FROM version_files vf JOIN versions v ON v.id=vf.version_id
         WHERE v.project_id=?1 AND EXISTS(SELECT 1 FROM version_files f
           JOIN folder_models fm ON fm.model_id=f.model_id
           WHERE fm.folder_id=?2 AND f.version_id=v.id)
         ORDER BY vf.id DESC",
        )
        .map_err(db_err)?;
    let mut rows = q.query(params![pid, fid]).map_err(db_err)?;
    while let Some(r) = rows.next().map_err(db_err)? {
        let path: String = r.get(2).map_err(db_err)?;
        if !Path::new(&path).starts_with(src) {
            continue;
        }
        let rel = checked_relative(&path, src)?;
        let id: Option<i64> = r.get(1).map_err(db_err)?;
        let bytes = r.get(3).map_err(db_err)?;
        let mtime = r.get(4).map_err(db_err)?;
        let k = key(&rel);
        if id.is_some() && files.get(&k).and_then(|f| f.model) != id {
            continue;
        }
        let item = files.entry(k).or_insert_with(|| Tracked {
            model: None,
            target: join(dest, &rel),
            relative: rel,
            bytes,
            mtime,
            references: vec![],
            saved_digest: None,
            current: None,
        });
        item.references.push(r.get(0).map_err(db_err)?);
        if item.saved_digest.is_none() && (item.bytes, item.mtime) == (bytes, mtime) {
            item.saved_digest = Some(r.get(5).map_err(db_err)?);
        }
    }
    Ok(files)
}

fn check_directories(
    c: &Connection,
    fid: i64,
    root: &str,
    present: &HashMap<String, &str>,
    files: &BTreeMap<String, Tracked>,
    report: &mut Preview,
) -> Result<Vec<String>> {
    let raw = c
        .query_row(
            "SELECT paths FROM folder_nodes WHERE folder_id=?1",
            [fid],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?;
    let Some(raw) = raw else { return Ok(vec![]) };
    let old: Vec<String> = serde_json::from_str(&raw).map_err(|_| {
        tr(
            "无法读取原目录树",
            "Could not read the original folder tree.",
        )
    })?;
    let occupied: HashSet<_> = old
        .iter()
        .chain(files.keys())
        .filter_map(|s| s.rsplit_once('/').map(|(p, _)| key(p)))
        .collect();
    let mut missing = vec![];
    for dir in old {
        let k = key(&dir);
        if present.contains_key(&k) {
            continue;
        }
        if dir.is_empty()
            || !Path::new(&dir)
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(tr(
                "原索引包含无效的子目录",
                "The original index contains an invalid subfolder.",
            )
            .into());
        }
        let target = PathBuf::from(join(root, &dir));
        if deps::local_directory(&target) == Ok(false)
            && fs::symlink_metadata(&target)
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            // Files already identify their absent parents. Also show empty leaf folders.
            if !occupied.contains(&k) {
                report.missing.push(format!("{dir}/"));
                missing.push(dir);
            }
        } else {
            report.conflicts.push(tr_fmt!(
                "子目录已被其他文件或链接占用，或无法读取 · {dir}/",
                "A file or link occupies this subfolder, or it cannot be read · {dir}/"
            ));
        }
    }
    Ok(missing)
}

fn current(item: &Tracked) -> Result<Option<(i64, SystemTime)>> {
    let path = Path::new(&item.target);
    let problem = || {
        tr_fmt!(
            "有链接、同名目录或无法读取 · {}",
            "Found a link, a folder with the same name or an unreadable file · {}",
            item.relative
        )
    };
    match deps::local_file(path) {
        Ok(false)
            if fs::symlink_metadata(path)
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) =>
        {
            return Ok(None)
        }
        Ok(true) => {}
        _ => return Err(problem()),
    }
    let meta = fs::symlink_metadata(path).map_err(|_| problem())?;
    if !meta.is_file() {
        return Err(problem());
    }
    Ok(Some((
        i64::try_from(meta.len()).map_err(|_| problem())?,
        meta.modified().map_err(|_| problem())?,
    )))
}

fn probe(item: &Tracked, indexed: bool) -> Result<Option<Stamp>> {
    let metadata = current(item)?;
    if (indexed && metadata.is_none()) || (!indexed && item.model.is_some() && metadata.is_some()) {
        return Err(tr_fmt!(
            "目录扫描结果与实际文件不符 · {}",
            "The folder scan does not match the file on disk · {}",
            item.relative
        ));
    }
    let Some((bytes, modified)) = metadata else {
        return Ok(None);
    };
    let mtime = match modified.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => d.as_millis() as i64,
        Err(e) => (-(e.duration().as_nanos() as i128)).div_euclid(1_000_000) as i64,
    };
    let digest = history::store::digest(Path::new(&item.target))?;
    Ok(Some(Stamp {
        bytes,
        mtime,
        modified,
        digest,
    }))
}

fn inventory(scan: &scan::Scan) -> Vec<(String, i64, i64)> {
    scan.files
        .iter()
        .map(|f| (f.relative.clone(), f.bytes, f.mtime))
        .collect()
}

// Large projects may take time to hash. Re-read the complete directory listing to
// catch additions and removals, then verify links and full-resolution timestamps.
fn ensure_stable(plan: &Plan) -> Result<()> {
    let scan = crate::folders::scan_registered(&plan.destination).map_err(|_| stale())?;
    if scan.skipped != 0
        || scan.directories != plan.directories
        || inventory(&scan) != plan.inventory
    {
        return Err(stale().into());
    }
    if plan
        .files
        .values()
        .any(|item| item.model.is_none() && item.current.is_none())
    {
        let seen = scan
            .files
            .iter()
            .map(|entry| key(&entry.relative))
            .collect();
        if !dependency_conflicts(&plan.destination, &plan.directories, &plan.files, &seen)?
            .is_empty()
        {
            return Err(stale().into());
        }
    }
    for dir in &plan.absent_directories {
        let path = PathBuf::from(join(&plan.destination, dir));
        if deps::local_directory(&path) != Ok(false)
            || !fs::symlink_metadata(path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Err(stale().into());
        }
    }
    for item in plan.files.values() {
        if current(item)? != item.current.as_ref().map(|s| (s.bytes, s.modified)) {
            return Err(stale().into());
        }
    }
    Ok(())
}

// SQLite compares model paths byte-for-byte. A missing file has no scan entry to
// supply its spelling. Use the longest existing parent, retaining any absent suffix.
fn actual_parent(relative: &str, directories: &HashMap<String, &str>) -> Option<String> {
    let mut cursor = relative;
    while let Some((parent, _)) = cursor.rsplit_once('/') {
        if let Some(&actual) = directories.get(&key(parent)) {
            return (parent != actual).then(|| format!("{actual}{}", &relative[parent.len()..]));
        }
        cursor = parent;
    }
    None
}

// scan_folder intentionally excludes buffers such as .bin. Only if a saved
// dependency is missing, inspect names once in the already scanned directories.
// A known file for another asset is not a relocation candidate.
fn dependency_conflicts(
    root: &str,
    directories: &[String],
    files: &BTreeMap<String, Tracked>,
    seen: &HashSet<String>,
) -> Result<Vec<String>> {
    let mut conflicts = Vec::new();
    let names: HashSet<_> = files
        .values()
        .filter(|item| item.model.is_none() && item.current.is_none())
        .filter_map(|item| Path::new(&item.relative).file_name()?.to_str().map(key))
        .collect();
    if names.is_empty() {
        return Ok(conflicts);
    }
    for dir in std::iter::once("").chain(directories.iter().map(String::as_str)) {
        let path = PathBuf::from(join(root, dir));
        if deps::local_directory(&path) != Ok(true) {
            return Err(stale().into());
        }
        for entry in fs::read_dir(&path).map_err(|_| stale())? {
            let entry = entry.map_err(|_| stale())?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if !names.contains(&key(name)) {
                continue;
            }
            let relative = if dir.is_empty() {
                name.to_owned()
            } else {
                format!("{dir}/{name}")
            };
            let k = key(&relative);
            if files.contains_key(&k) || seen.contains(&k) {
                continue;
            }
            if !entry.file_type().map_err(|_| stale())?.is_dir() {
                conflicts.push(tr_fmt!("缺失依赖在其他位置有同名项，请先核对路径 · {relative}", "A file elsewhere has the same name as the missing dependency. Check the path · {relative}"
                ));
            }
        }
    }
    Ok(conflicts)
}

fn preflight(
    c: &Connection,
    home: &Path,
    pid: i64,
    src: &str,
    dest: &Path,
) -> Result<(Plan, Preview)> {
    let fid = validate_roots(c, home, pid, src, dest)?;
    let scan = scan::scan_folder(dest)?;
    let mut report = Preview {
        destination: scan.root.clone(),
        ..Preview::default()
    };
    check_occupancy(c, fid, src, &scan.root, &mut report)?;
    if scan.skipped > 0 {
        report.conflicts.push(tr_fmt!(
            "有 {} 项无法读取，请检查权限后重试",
            "Check permissions and try again. Unreadable items · {}",
            scan.skipped
        ));
    }
    let mut files = tracked(c, pid, fid, Path::new(src), &scan.root, &mut report)?;
    let mut directories = HashMap::new();
    for dir in &scan.directories {
        if directories.insert(key(dir), dir.as_str()).is_some() {
            report.conflicts.push(tr_fmt!(
                "同一位置有多个子目录，请核对大小写 · {dir}",
                "Multiple subfolders share a location. Check the capitalization · {dir}"
            ));
        }
    }
    let absent_directories =
        check_directories(c, fid, &scan.root, &directories, &files, &mut report)?;
    let mut indexed_match = false;
    let mut seen = HashSet::new();
    let inventory = inventory(&scan);
    for entry in scan.files {
        let k = key(&entry.relative);
        if !seen.insert(k.clone()) {
            report.conflicts.push(tr_fmt!(
                "同一位置有多条记录 · {}",
                "Multiple records for the same location · {}",
                entry.relative
            ));
        } else if let Some(item) = files.get_mut(&k) {
            // Use the exact spelling returned by the scanner, including path separators.
            item.target = entry.path;
            item.relative = entry.relative;
        } else {
            report.added.push(entry.relative);
        }
    }
    for (k, item) in &mut files {
        if !seen.contains(k) {
            if let Some(name) = actual_parent(&item.relative, &directories) {
                item.target = join(&scan.root, &name);
                item.relative = name;
            }
        }
        let name = item.relative.clone();
        match probe(item, seen.contains(k)) {
            Ok(Some(stamp)) => {
                let same = item.bytes == stamp.bytes
                    && item
                        .saved_digest
                        .as_ref()
                        .map_or(item.mtime == stamp.mtime, |d| d == &stamp.digest);
                if same {
                    indexed_match |= item.model.is_some();
                    report.matched.push(name)
                } else {
                    report.changed.push(name)
                }
                item.current = Some(stamp);
            }
            Ok(None) => report.missing.push(name),
            Err(e) => report.conflicts.push(e),
        }
    }
    if !indexed_match {
        report
            .conflicts
            .push(tr("没有找到匹配的已索引文件，请核对是否选中了移动后的原目录", "No indexed files matched. Check that you selected the original folder in its new location.").into());
    }
    report.conflicts.extend(dependency_conflicts(
        &scan.root,
        &scan.directories,
        &files,
        &seen,
    )?);
    let missing_names: HashSet<_> = report
        .missing
        .iter()
        .filter_map(|p| Path::new(p).file_name()?.to_str().map(key))
        .collect();
    for path in &report.added {
        if Path::new(path)
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| missing_names.contains(&key(s)))
        {
            report.conflicts.push(tr_fmt!(
                "缺失文件在其他位置有同名项，请先核对路径 · {path}",
                "A file elsewhere has the same name as the missing file. Check the path · {path}"
            ));
        }
    }
    Ok((
        Plan {
            folder: fid,
            destination: scan.root,
            directories: scan.directories,
            absent_directories,
            files,
            inventory,
        },
        report,
    ))
}

fn rewrite_views(c: &Connection, pid: i64, src: &str, dest: &str) -> Result<()> {
    let name = format!("views:{pid}");
    let Some(raw) = c
        .query_row(
            "SELECT value FROM workspace_preferences WHERE key=?1",
            [&name],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
    else {
        return Ok(());
    };
    let Ok(mut views) = serde_json::from_str::<Vec<serde_json::Value>>(&raw) else {
        return Ok(());
    };
    let mut changed = false;
    for v in &mut views {
        let Some(folder) = v.get("folder").and_then(|x| x.as_str()) else {
            continue;
        };
        let new = if Path::new(folder) == Path::new(src) {
            dest.to_owned()
        } else if let Ok(rel) = checked_relative(folder, Path::new(src)) {
            join(dest, &rel)
        } else {
            continue;
        };
        v["folder"] = new.into();
        changed = true;
    }
    if changed {
        c.execute(
            "UPDATE workspace_preferences SET value=?2 WHERE key=?1",
            params![
                name,
                serde_json::to_string(&views)
                    .map_err(|_| tr("无法更新保存的筛选", "Could not update the saved filters."))?
            ],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

fn apply(c: &Connection, pid: i64, src: &str, plan: &Plan) -> Result<()> {
    let n = c
        .execute(
            "UPDATE folders SET path=?1,offline=0 WHERE id=?2 AND project_id=?3 AND path=?4",
            params![plan.destination, plan.folder, pid, src],
        )
        .map_err(db_err)?;
    if n != 1 {
        return Err(stale().into());
    }
    let paths = serde_json::to_string(&plan.directories)
        .map_err(|_| tr("无法记录子目录", "Could not record the subfolders."))?;
    c.execute(
        "INSERT INTO folder_nodes(folder_id,paths) VALUES(?1,?2)
         ON CONFLICT(folder_id) DO UPDATE SET paths=excluded.paths",
        params![plan.folder, paths],
    )
    .map_err(db_err)?;
    let mut models = c
        .prepare(
            "UPDATE models SET path=?1,relative=?2,bytes=?3,mtime=?4,missing=?5
         WHERE id=?6 AND project_id=?7",
        )
        .map_err(db_err)?;
    let mut references = c
        .prepare("UPDATE version_files SET original=?1 WHERE id=?2")
        .map_err(db_err)?;
    let mut verify = c
        .prepare(
            "INSERT OR IGNORE INTO relink_checks(file_id)
         SELECT id FROM version_files WHERE id=?1 AND
         (?2 IS NULL OR (bytes=?2 AND mtime=?3 AND digest<>?4))",
        )
        .map_err(db_err)?;
    for item in plan.files.values() {
        if let Some(id) = item.model {
            let (bytes, mtime) = item
                .current
                .as_ref()
                .map_or((item.bytes, item.mtime), |s| (s.bytes, s.mtime));
            if models
                .execute(params![
                    item.target,
                    item.relative,
                    bytes,
                    mtime,
                    item.current.is_none(),
                    id,
                    pid
                ])
                .map_err(db_err)?
                != 1
            {
                return Err(stale().into());
            }
        }
        // original is the working-copy comparison path. Saved digests and bytes never change.
        // Missing files cannot be verified until the working copy returns.
        let stamp = item.current.as_ref();
        for id in &item.references {
            verify
                .execute(params![
                    id,
                    stamp.map(|s| s.bytes),
                    stamp.map(|s| s.mtime),
                    stamp.map(|s| &s.digest)
                ])
                .map_err(db_err)?;
            if references
                .execute(params![item.target, id])
                .map_err(db_err)?
                != 1
            {
                return Err(stale().into());
            }
        }
    }
    rewrite_views(c, pid, src, &plan.destination)?;
    ensure_stable(plan)?;
    unavailable(Path::new(src))
}

fn preview(
    home: &Path,
    state: &RelinkState,
    pid: i64,
    path: &str,
    selected: Option<PathBuf>,
) -> Result<Option<Preview>> {
    *state.0.lock().map_err(|_| locked())? = None;
    let Some(dest) = selected else {
        return Ok(None);
    };
    let mut c = db(home)?;
    let tx = c.transaction().map_err(db_err)?;
    let (plan, mut report) = preflight(&tx, home, pid, path, &dest)?;
    if !report.blocked() {
        let token: String = tx
            .query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))
            .map_err(db_err)?;
        report.token = Some(token.clone());
        *state.0.lock().map_err(|_| locked())? = Some(Pending {
            token,
            issued: Instant::now(),
            project: pid,
            from: path.to_owned(),
            plan,
        });
    }
    Ok(Some(report))
}
fn take(state: &RelinkState, token: &str) -> Result<Pending> {
    let mut current = state.0.lock().map_err(|_| locked())?;
    if current.as_ref().is_some_and(|p| p.token == token) {
        return current.take().ok_or_else(|| stale().to_owned());
    }
    Err(stale().into())
}
// The new working path is still private to this transaction. Build the same
// generated cache keys as catalog::thumbnail and studio::cache_path without
// looking up the old path through another connection.
fn discard_previews(home: &Path, path: &str, id: i64, mtime: i64, bytes: i64) -> Result<()> {
    let scene = deps::extension(Path::new(path), "blend").then(|| {
        home.join("Previews")
            .join(format!("blend-{id}-{mtime}-{bytes}.glb"))
    });
    let cover = catalog::thumbnail(home, id, mtime, bytes);
    let error = tr(
        "无法安全更新旧的预览图，请检查本地预览目录和权限",
        "Could not safely update old previews. Check the local preview folder and its permissions.",
    );
    for path in scene.into_iter().chain([cover]) {
        match deps::local_file(&path) {
            Ok(false)
                if fs::symlink_metadata(&path)
                    .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) => {}
            Ok(true) => fs::remove_file(&path).map_err(|_| error)?,
            _ => return Err(error.into()),
        }
    }
    Ok(())
}

fn invalidate_previews(home: &Path, plan: &Plan) -> Result<()> {
    for item in plan.files.values() {
        let (Some(id), Some(stamp), Some(saved)) = (item.model, &item.current, &item.saved_digest)
        else {
            continue;
        };
        if (item.bytes, item.mtime) == (stamp.bytes, stamp.mtime) && saved != &stamp.digest {
            discard_previews(home, &item.target, id, stamp.mtime, stamp.bytes)?;
        }
    }
    Ok(())
}

// A missing model keeps its offline preview until it comes back. Check only
// returning files whose cache key did not change, before upsert clears missing.
pub(crate) fn check_restored<'a>(
    c: &Connection,
    home: &Path,
    pid: i64,
    files: impl IntoIterator<Item = &'a scan::Entry>,
) -> Result<()> {
    let mut query = c
        .prepare_cached(
            "SELECT m.path,m.id,m.mtime,m.bytes,f.digest FROM relink_checks r
         JOIN version_files f ON f.id=r.file_id
         JOIN versions v ON v.id=f.version_id
         JOIN models m ON m.project_id=v.project_id AND m.path=f.original
         WHERE v.project_id=?1 AND m.missing=1 AND m.mtime=f.mtime AND m.bytes=f.bytes
         AND (f.model_id IS NULL OR f.model_id=m.id) ORDER BY r.file_id",
        )
        .map_err(db_err)?;
    // As in tracked(), prefer the latest matching saved digest for each path.
    let mut pending = HashMap::new();
    let mut rows = query.query([pid]).map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let path: String = row.get(0).map_err(db_err)?;
        let id: i64 = row.get(1).map_err(db_err)?;
        let mtime: i64 = row.get(2).map_err(db_err)?;
        let bytes: i64 = row.get(3).map_err(db_err)?;
        let saved: String = row.get(4).map_err(db_err)?;
        pending.insert(path, (id, mtime, bytes, saved));
    }
    if pending.is_empty() {
        return Ok(());
    }
    for file in files {
        let Some((id, mtime, bytes, saved)) = pending.remove(&file.path) else {
            continue;
        };
        if file.mtime == mtime
            && file.bytes == bytes
            && history::store::digest(Path::new(&file.path))? != saved
        {
            discard_previews(home, &file.path, id, mtime, bytes)?;
        }
    }
    Ok(())
}

fn confirm(home: &Path, state: &RelinkState, token: &str, accepted: bool) -> Result<i64> {
    let pending = take(state, token)?;
    if pending.issued.elapsed() > Duration::from_secs(15 * 60) {
        return Err(stale().into());
    }
    let mut c = db(home)?;
    // WAL keeps the read snapshot stable during hashing. A competing commit prevents
    // upgrading it to a writer, so there is no need to block all writers while reading files.
    let tx = c.transaction().map_err(db_err)?;
    let (current, report) = preflight(
        &tx,
        home,
        pending.project,
        &pending.from,
        Path::new(&pending.plan.destination),
    )?;
    if report.blocked() || current != pending.plan {
        return Err(stale().into());
    }
    if !accepted && (!report.changed.is_empty() || !report.missing.is_empty()) {
        return Err(tr(
            "请先核对变化或缺失的文件",
            "Review the changed or missing files first.",
        )
        .into());
    }
    apply(&tx, pending.project, &pending.from, &current)?;
    invalidate_previews(home, &current)?;
    tx.commit().map_err(db_err)?;
    Ok(pending.project)
}

#[tauri::command]
pub async fn preview_relink(
    app: AppHandle,
    project_id: i64,
    path: String,
) -> Result<Option<Preview>> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let state = app.state::<RelinkState>();
        *state.0.lock().map_err(|_| locked())? = None;
        let selected = rfd::FileDialog::new()
            .set_title(crate::locale::labels().relink)
            .pick_folder();
        let _guard = ws.index.lock().map_err(|_| locked())?;
        preview(&ws.home, &state, project_id, &path, selected)
    })
    .await
}

#[tauri::command]
pub async fn confirm_relink(
    app: AppHandle,
    token: String,
    discard: Option<bool>,
    accepted: Option<bool>,
) -> Result<Option<Catalog>> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let state = app.state::<RelinkState>();
        if discard == Some(true) {
            take(&state, &token)?;
            return Ok(None);
        }
        let _guard = ws.index.lock().map_err(|_| locked())?;
        let pid = confirm(&ws.home, &state, &token, accepted == Some(true))?;
        ws.watch(&app);
        catalog::read(&ws.home, Some(pid), 0).map(Some)
    })
    .await
}
#[cfg(test)]
mod tests;
