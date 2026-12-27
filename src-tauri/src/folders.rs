//! A model has one identity per project and can be covered by multiple overlapping folders.
use crate::catalog::{projects, read, Catalog};
use crate::database::{db, db_err, Result};
use crate::locale::tr;
use crate::scan::{self, Entry, Scan};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Folder {
    pub path: String,
    pub offline: bool,
    pub directories: Vec<String>,
}

pub fn list(c: &Connection, pid: i64) -> Result<Vec<Folder>> {
    let mut q = c
        .prepare_cached("SELECT f.path,f.offline,d.paths FROM folders f LEFT JOIN folder_nodes d ON d.folder_id=f.id WHERE f.project_id=?1 ORDER BY f.id")
        .map_err(db_err)?;
    let rows = q
        .query_map([pid], |row| {
            Ok(Folder {
                path: row.get(0)?,
                offline: row.get(1)?,
                directories: row
                    .get::<_, Option<String>>(2)?
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or_default(),
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

fn require_active(c: &Connection, pid: i64) -> Result<()> {
    if !c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND archived=0)",
            [pid],
            |r| r.get::<_, bool>(0),
        )
        .map_err(db_err)?
    {
        return Err(tr(
            "请先恢复项目，或选择其他项目",
            "Restore the project first or choose another project.",
        )
        .into());
    }
    Ok(())
}

fn upsert(c: &Connection, pid: i64, entry: &Entry) -> Result<()> {
    // Preserve user edits, viewing history, and thumbnail IDs.
    c.prepare_cached(
        "INSERT INTO models(project_id,name,path,relative,format,bytes,mtime)
      VALUES(?1,?2,?3,?4,?5,?6,?7)
      ON CONFLICT(project_id,path) DO UPDATE SET bytes=excluded.bytes,mtime=excluded.mtime,
        missing=0
      WHERE bytes<>excluded.bytes OR mtime<>excluded.mtime OR missing<>0",
    )
    .map_err(db_err)?
    .execute(params![
        pid,
        entry.name,
        entry.path,
        entry.relative,
        entry.format,
        entry.bytes,
        entry.mtime
    ])
    .map_err(db_err)?;
    Ok(())
}

fn indexed_paths(c: &Connection, sql: &str, id: i64) -> Result<Vec<(i64, String)>> {
    let mut query = c.prepare_cached(sql).map_err(db_err)?;
    let rows = query
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

fn mark_absent(c: &Connection, id: i64, path: &str) -> Result<()> {
    // An access error or partial scan is not evidence of deletion.
    if matches!(Path::new(path).try_exists(), Ok(false)) {
        c.execute(
            "UPDATE models SET missing=1 WHERE id=?1 AND missing=0",
            [id],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

struct IndexedFile {
    id: i64,
    bytes: i64,
    mtime: i64,
}
impl IndexedFile {
    fn matches(&self, entry: &Entry) -> bool {
        self.bytes == entry.bytes && self.mtime == entry.mtime
    }
}
type Membership = HashMap<String, IndexedFile>;

// Include only live members of this folder. A manual import or a file that
// came back from another drive must go through the attachment/repair path.
fn membership(c: &Connection, pid: i64, path: &str) -> Result<Membership> {
    let mut statement = c
        .prepare_cached(
            "SELECT m.path,m.id,m.bytes,m.mtime FROM folders f
        JOIN folder_models fm ON fm.folder_id=f.id JOIN models m ON m.id=fm.model_id
        WHERE f.project_id=?1 AND f.path=?2 AND m.project_id=?1 AND m.missing=0",
        )
        .map_err(db_err)?;
    let rows = statement
        .query_map(params![pid, path], |r| {
            Ok((
                r.get(0)?,
                IndexedFile {
                    id: r.get(1)?,
                    bytes: r.get(2)?,
                    mtime: r.get(3)?,
                },
            ))
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

// A reconnect must not let a junction higher in the path replace a registered tree.
// Check before the walk and again against the canonical root returned by the scanner.
pub(crate) fn scan_registered(raw: &str) -> Result<Scan> {
    scan_known(raw, &Membership::new())
}

fn scan_known(raw: &str, current: &Membership) -> Result<Scan> {
    let path = Path::new(raw);
    let unavailable = tr(
        "原目录已离线或路径指向发生变化",
        "The original folder is offline or the path now points elsewhere.",
    );
    if !path.is_absolute() || crate::deps::local_directory(path) != Ok(true) {
        return Err(unavailable.into());
    }
    let resolved = std::fs::canonicalize(path).map_err(|_| unavailable)?;
    let name = resolved.to_str().ok_or(unavailable)?;
    #[cfg(windows)]
    let name = name.strip_prefix(r"\\?\").unwrap_or(name);
    if Path::new(name) != path {
        return Err(unavailable.into());
    }
    let scan = scan::scan_folder_reusing(path, |entry| {
        current.get(&entry.path).is_some_and(|f| f.matches(entry))
    })?;
    if Path::new(&scan.root) != path || crate::deps::local_directory(path) != Ok(true) {
        return Err(unavailable.into());
    }
    Ok(scan)
}

// Windows can restore B.glb as b.glb. The unique SQLite key is byte-sensitive,
// so reconcile only missing files owned by this folder before the normal upsert.
#[cfg(windows)]
fn restore_spelling(c: &Connection, pid: i64, fid: i64, scan: &Scan) -> Result<()> {
    use std::collections::HashSet;
    let old = indexed_paths(
        c,
        "SELECT m.id,m.path FROM models m JOIN folder_models fm ON fm.model_id=m.id
         WHERE fm.folder_id=?1 AND m.missing=1",
        fid,
    )?;
    if old.is_empty() {
        return Ok(());
    }
    let ambiguous = tr("存在仅大小写不同的多个文件或索引，无法确定原记录。请先核对路径。", "Some files or index entries differ only in capitalization. Check the paths to identify the original.");
    let mut missing = HashMap::new();
    for (id, path) in old {
        if missing
            .insert(path_key(Path::new(&path)), (id, path))
            .is_some()
        {
            return Err(ambiguous.into());
        }
    }
    let mut changes = HashMap::new();
    let mut seen = HashSet::new();
    for entry in &scan.files {
        let key = path_key(Path::new(&entry.path));
        let Some((id, prior)) = missing.get(&key) else {
            continue;
        };
        if !seen.insert(key.clone()) {
            return Err(ambiguous.into());
        }
        if entry.path != *prior {
            changes.insert(key, (*id, prior, entry));
        }
    }
    if changes.is_empty() {
        return Ok(());
    }
    // Another reference, including a manual import, must never be overwritten.
    for (id, path) in indexed_paths(c, "SELECT id,path FROM models WHERE project_id=?1", pid)? {
        if changes
            .get(&path_key(Path::new(&path)))
            .is_some_and(|(owner, _, _)| *owner != id)
        {
            return Err(ambiguous.into());
        }
    }
    let mut update = c
        .prepare_cached(
            "UPDATE models SET path=?1,relative=?2 WHERE id=?3 AND project_id=?4 AND missing=1",
        )
        .map_err(db_err)?;
    let mut versions=c.prepare_cached(
        "UPDATE version_files SET original=?1 WHERE original=?2 AND (model_id=?3 OR model_id IS NULL)
         AND version_id IN (SELECT id FROM versions WHERE project_id=?4)"
    ).map_err(db_err)?;
    for (id, prior, entry) in changes.values() {
        if update
            .execute(params![entry.path, entry.relative, id, pid])
            .map_err(db_err)?
            != 1
        {
            return Err(ambiguous.into());
        }
        versions
            .execute(params![entry.path, prior, id, pid])
            .map_err(db_err)?;
    }
    Ok(())
}

fn apply_folder(
    c: &Connection,
    home: &Path,
    pid: i64,
    path: &str,
    scan: &Scan,
    mut current: Membership,
) -> Result<()> {
    c.execute(
        "INSERT INTO folders(project_id,path) VALUES(?1,?2)
        ON CONFLICT(project_id,path) DO UPDATE SET offline=0 WHERE offline<>0",
        params![pid, path],
    )
    .map_err(db_err)?;
    let fid: i64 = c
        .query_row(
            "SELECT id FROM folders WHERE project_id=?1 AND path=?2",
            params![pid, path],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    #[cfg(windows)]
    restore_spelling(c, pid, fid, scan)?;
    crate::relink::check_restored(c, home, pid, &scan.files)?;
    index_directories(c, fid, &scan.directories)?;
    let mut attach = c
        .prepare_cached(
            "INSERT OR IGNORE INTO folder_models(folder_id,model_id)
        SELECT ?1,id FROM models WHERE project_id=?2 AND path=?3",
        )
        .map_err(db_err)?;
    for file in &scan.files {
        if let Some(prior) = current.remove(&file.path) {
            if !prior.matches(file) {
                c.execute(
                    "UPDATE models SET bytes=?1,mtime=?2 WHERE id=?3",
                    params![file.bytes, file.mtime, prior.id],
                )
                .map_err(db_err)?;
            }
            continue;
        }
        upsert(c, pid, file)?;
        attach
            .execute(params![fid, pid, file.path])
            .map_err(db_err)?;
    }
    for (source, prior) in current {
        mark_absent(c, prior.id, &source)?;
    }
    Ok(())
}

pub fn refresh(home: &Path, filter: Option<i64>) -> Result<Catalog> {
    let mut c = db(home)?;
    let mut skipped = 0;
    for project in projects(&c)? {
        let pid = project.id;
        if project.archived || filter.is_some_and(|id| id != pid) {
            continue;
        }
        for folder in project.folders {
            let current = membership(&c, pid, &folder.path)?;
            match scan_known(&folder.path, &current) {
                Ok(scan) => {
                    let tx = c.transaction().map_err(db_err)?;
                    apply_folder(&tx, home, pid, &folder.path, &scan, current)?;
                    tx.commit().map_err(db_err)?;
                    skipped += scan.skipped;
                }
                Err(_) => {
                    c.execute("UPDATE folders SET offline=1 WHERE project_id=?1 AND path=?2 AND offline=0",
                        params![pid, folder.path]).map_err(db_err)?;
                    skipped += 1;
                }
            }
        }
        let singles = indexed_paths(
            &c,
            "SELECT id,path FROM models m WHERE project_id=?1
            AND NOT EXISTS(SELECT 1 FROM folder_models WHERE model_id=m.id)",
            pid,
        )?;
        if !singles.is_empty() {
            let files: Vec<_> = singles
                .into_iter()
                .map(|(id, path)| {
                    let entry = scan::inspect_file(Path::new(&path));
                    (id, path, entry)
                })
                .collect();
            let tx = c.transaction().map_err(db_err)?;
            crate::relink::check_restored(
                &tx,
                home,
                pid,
                files.iter().filter_map(|(_, _, entry)| entry.as_ref().ok()),
            )?;
            for (id, path, entry) in files {
                match entry {
                    Ok(file) if file.path == path => upsert(&tx, pid, &file)?,
                    _ => {
                        mark_absent(&tx, id, &path)?;
                        skipped += 1;
                    }
                }
            }
            tx.commit().map_err(db_err)?;
        }
    }
    read(home, None, skipped)
}

fn default_project(c: &Connection, root: Option<&str>, workflow: &str) -> Result<i64> {
    let existing: Option<i64> = if let Some(path) = root {
        c.query_row(
            "SELECT p.id FROM folders f JOIN projects p ON p.id=f.project_id
            WHERE f.path=?1 AND p.archived=0 ORDER BY p.opened_at DESC,p.id LIMIT 1",
            [path],
            |r| r.get(0),
        )
    } else {
        // Match only the auto-created project, regardless of the current UI language.
        // Once renamed, archived or linked to a folder it is no longer a default destination.
        c.query_row(
            "SELECT p.id FROM workspace_preferences pref
            JOIN projects p ON p.id=json_extract(pref.value,'$.id')
            WHERE pref.key='internal.looseProject' AND p.name=json_extract(pref.value,'$.name')
            AND p.archived=0 AND NOT EXISTS (SELECT 1 FROM folders WHERE project_id=p.id)",
            [],
            |r| r.get(0),
        )
    }
    .optional()
    .map_err(db_err)?;
    if let Some(pid) = existing {
        return Ok(pid);
    }
    let name = root
        .map(|path| {
            Path::new(path)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(path)
        })
        .unwrap_or_else(|| tr("单独导入", "Imported files"));
    c.execute(
        "INSERT INTO projects(name,root,workflow) VALUES(?1,'',?2)",
        [name, workflow],
    )
    .map_err(db_err)?;
    let pid = c.last_insert_rowid();
    if root.is_none() {
        c.execute(
            "INSERT INTO workspace_preferences(key,value)
             VALUES('internal.looseProject', json_object('id',?1,'name',?2))
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![pid, name],
        )
        .map_err(db_err)?;
    }
    Ok(pid)
}

#[cfg(test)]
pub fn connect(home: &Path, paths: Vec<PathBuf>, target: Option<i64>) -> Result<Catalog> {
    connect_with_workflow(home, paths, target, "general")
}

pub fn connect_with_workflow(
    home: &Path,
    paths: Vec<PathBuf>,
    target: Option<i64>,
    workflow: &str,
) -> Result<Catalog> {
    crate::catalog::valid_workflow(Some(workflow))?;
    let mut c = db(home)?;
    let mut dirs = Vec::new();
    let mut singles = Vec::new();
    let mut skipped = 0;
    for source in paths {
        if source.is_dir() {
            let scan = scan::scan_folder(&source)?;
            skipped += scan.skipped;
            dirs.push(scan);
        } else {
            match scan::inspect_file(&source) {
                Ok(file) => singles.push(file),
                Err(_) => skipped += 1,
            }
        }
    }
    if dirs.is_empty() && singles.is_empty() {
        return Err(tr(
            "请选择支持的美术文件或文件夹",
            "Select supported art files or folders.",
        )
        .into());
    }
    let tx = c.transaction().map_err(db_err)?;
    if let Some(id) = target {
        require_active(&tx, id)?;
    }
    let mut active = None;
    for folder in dirs {
        let pid = match target {
            Some(id) => id,
            None => default_project(&tx, Some(&folder.root), workflow)?,
        };
        let current = membership(&tx, pid, &folder.root)?;
        apply_folder(&tx, home, pid, &folder.root, &folder, current)?;
        active = Some(pid);
    }
    if !singles.is_empty() {
        let pid = match target {
            Some(id) => id,
            None => default_project(&tx, None, workflow)?,
        };
        crate::relink::check_restored(&tx, home, pid, &singles)?;
        for file in singles {
            upsert(&tx, pid, &file)?;
        }
        active = Some(pid);
    }
    tx.commit().map_err(db_err)?;
    read(home, active, skipped)
}

pub fn disconnect(home: &Path, pid: i64, path: &str, keep: bool) -> Result<Catalog> {
    let mut c = db(home)?;
    let tx = c.transaction().map_err(db_err)?;
    require_active(&tx, pid)?;
    let fid: i64 = tx
        .query_row(
            "SELECT id FROM folders WHERE project_id=?1 AND path=?2",
            params![pid, path],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_err)?
        .ok_or(tr("未找到已连接的目录", "Connected folder not found."))?;
    // Only records with no remaining source are candidates for removal. Preserve an
    // overlapping parent's ownership even if it was connected while the file was missing.
    let others = list(&tx, pid)?;
    for (id,source) in indexed_paths(&tx, "SELECT id,path FROM models m JOIN folder_models fm ON fm.model_id=m.id
        WHERE fm.folder_id=?1 AND NOT EXISTS(SELECT 1 FROM folder_models x WHERE x.model_id=m.id AND x.folder_id<>?1)", fid)? {
        let mut covered = false;
        for other in &others {
            if other.path != path && Path::new(&source).starts_with(&other.path) {
                tx.execute("INSERT INTO folder_models(folder_id,model_id)
                    SELECT id,?1 FROM folders WHERE project_id=?2 AND path=?3", params![id,pid,other.path]).map_err(db_err)?;
                covered = true;
            }
        }
        if !covered && !keep {
            crate::assets::ensure_detachable(&tx,id)?;
            tx.prepare_cached("DELETE FROM models WHERE id=?1 AND project_id=?2").map_err(db_err)?
              .execute(params![id,pid]).map_err(db_err)?;
        }
    }
    // The cascade removes only folder ownership. Unlinked models are manual references.
    tx.execute("DELETE FROM folders WHERE id=?1", [fid])
        .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    read(home, Some(pid), 0)
}

// The renderer can name a single new child. The parent has to be within an active connected root.
fn connected(c: &Connection, pid: i64, selected: Option<&str>) -> Result<PathBuf> {
    let folders = list(c, pid)?;
    let path = match selected {
        Some(raw) => PathBuf::from(raw),
        None => PathBuf::from(
            &folders
                .first()
                .ok_or(tr("还没有连接目录", "No folders are connected yet."))?
                .path,
        ),
    };
    let root = folders
        .iter()
        .filter(|r| path.starts_with(&r.path))
        .max_by_key(|r| Path::new(&r.path).components().count())
        .filter(|r| !r.offline)
        .ok_or(tr(
            "该目录不属于当前项目或已离线",
            "The folder is offline or does not belong to this project.",
        ))?;
    let rest = path
        .strip_prefix(&root.path)
        .map_err(|_| tr("目录无效", "Invalid folder."))?;
    if !rest.components().all(|c|matches!(c,std::path::Component::Normal(v) if !v.to_string_lossy().starts_with('.') && !v.eq_ignore_ascii_case("node_modules"))) || crate::deps::local_directory(&path)!=Ok(true){
        return Err(tr("请选择项目内可用的本地目录", "Select an available local folder within this project.").into());
    }
    Ok(path)
}

pub fn project_root(home: &Path, id: i64, path: Option<&str>) -> Result<PathBuf> {
    connected(&db(home)?, id, path)
}

pub(crate) fn default_root(home: &Path, pid: i64) -> PathBuf {
    home.join("Projects").join(format!("P{pid}"))
}

fn path_key(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

// A broad project (for example the parent of the data directory) does not grant
// permission to write to the index, saved objects or another project's subroot.
fn check_destination(c: &Connection, home: &Path, pid: i64, base: &Path, name: &str) -> Result<()> {
    let resolved = std::fs::canonicalize(base)
        .map_err(|_| tr("无法定位上级目录", "Could not locate the parent folder."))?;
    let storage = std::fs::canonicalize(home)
        .map_err(|_| tr("无法定位资料库", "Could not locate the library."))?;
    let dest = path_key(&resolved.join(name));
    if let Ok(rel) = dest.strip_prefix(path_key(&storage)) {
        let demo: Option<String> = c
            .query_row(
                "SELECT root FROM projects WHERE id=?1 AND demo=1",
                [pid],
                |r| r.get(0),
            )
            .optional()
            .map_err(db_err)?;
        let demo_ok = demo.is_some_and(|root| {
            Path::new(&root).starts_with(home.join("示例项目"))
                && base.starts_with(&root)
                && rel.starts_with("示例项目")
        });
        if !demo_ok && !rel.starts_with(path_key(&default_root(Path::new(""), pid))) {
            return Err(tr(
                "这里是工作台内部目录，请选择自己的项目目录",
                "This is an internal Modara folder. Choose your own project folder.",
            )
            .into());
        }
    }
    let mut query = c
        .prepare("SELECT project_id,path FROM folders")
        .map_err(db_err)?;
    let roots = query
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
        .map_err(db_err)?;
    let mut own = 0;
    let mut other = 0;
    for row in roots {
        let (id, raw) = row.map_err(db_err)?;
        let root = path_key(Path::new(&raw));
        if path_key(&base.join(name)).starts_with(&root) {
            let depth = root.components().count();
            if id == pid {
                own = own.max(depth);
            } else {
                other = other.max(depth);
            }
        }
    }
    if other > own {
        return Err(tr("所选位置属于另一个项目，请先切换项目或明确连接该目录", "This location belongs to another project. Switch projects or connect the folder first.").into());
    }
    Ok(())
}

fn valid_child(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "NUL" | "AUX" | "PRN")
        || (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.chars().count() == 4
            && stem.ends_with([
                '¹', '²', '³', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
            ])
    {
        return false;
    }
    !name.starts_with('.')
        && !name.eq_ignore_ascii_case("node_modules")
        && !name.contains('/')
        && name.chars().count() <= 100
        && crate::delivery::portable(name)
}

pub fn create_child(
    home: &Path,
    pid: i64,
    parent: Option<&str>,
    name: &str,
) -> Result<(Catalog, String)> {
    use std::fs;
    let name = name.trim();
    if !valid_child(name) {
        return Err(tr(
            "请输入合法的单个文件夹名称，不能包含路径、保留名称或以点开头",
            "Enter a single folder name. Avoid paths, reserved names and leading periods.",
        )
        .into());
    }
    let mut c = db(home)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(db_err)?;
    require_active(&tx, pid)?;
    let base = if parent.is_none() && list(&tx, pid)?.is_empty() {
        let root = default_root(home, pid);
        for d in [home.join("Projects"), root.clone()] {
            if !d.exists() {
                fs::create_dir(&d).map_err(|_| {
                    tr(
                        "无法创建项目目录，请检查写入权限",
                        "Could not create the project folder. Check write permissions.",
                    )
                })?;
            }
            if crate::deps::local_directory(&d) != Ok(true) {
                return Err(tr("项目目录不可用", "The project folder is unavailable.").into());
            }
        }
        let scan = scan::scan_folder(&root)?;
        apply_folder(&tx, home, pid, &scan.root, &scan, Membership::new())?;
        root
    } else {
        connected(
            &tx,
            pid,
            Some(parent.ok_or(tr("请选择上级目录", "Select a parent folder."))?),
        )?
    };
    check_destination(&tx, home, pid, &base, name)?;
    let dest = base.join(name);
    fs::create_dir(&dest).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => tr(
            "已有同名文件或文件夹，请换一个名称",
            "A file or folder with this name already exists. Choose a different name.",
        ),
        std::io::ErrorKind::PermissionDenied => tr(
            "没有写入权限，请选择其他目录",
            "You do not have write permission. Choose another folder.",
        ),
        _ => tr(
            "创建失败，请检查目录是否可用，或缩短名称",
            "Could not create the folder. Check the location or use a shorter name.",
        ),
    })?;
    // Record the new path in every overlapping root. Avoid rescanning an entire project on a keystroke.
    let save = (|| -> Result<()> {
        for mut root in list(&tx, pid)? {
            if let Ok(rel) = dest.strip_prefix(&root.path) {
                let rel = rel.to_string_lossy().replace('\\', "/");
                if !root.directories.contains(&rel) {
                    root.directories.push(rel);
                    root.directories.sort_unstable();
                    let fid: i64 = tx
                        .query_row(
                            "SELECT id FROM folders WHERE project_id=?1 AND path=?2",
                            params![pid, root.path],
                            |r| r.get(0),
                        )
                        .map_err(db_err)?;
                    index_directories(&tx, fid, &root.directories)?;
                }
            }
        }
        tx.commit().map_err(db_err)
    })();
    if let Err(err) = save {
        // Never remove content that another program might already have placed inside.
        let _ = fs::remove_dir(&dest);
        return Err(err);
    }
    Ok((
        read(home, Some(pid), 0)?,
        dest.to_string_lossy().into_owned(),
    ))
}

fn index_directories(c: &Connection, id: i64, dirs: &[String]) -> Result<()> {
    let data = serde_json::to_string(dirs)
        .map_err(|_| tr("无法记录子目录", "Could not record the subfolders."))?;
    c.execute(
        "INSERT INTO folder_nodes(folder_id,paths) VALUES(?1,?2)
      ON CONFLICT(folder_id) DO UPDATE SET paths=excluded.paths WHERE paths<>excluded.paths",
        params![id, data],
    )
    .map_err(db_err)?;
    Ok(())
}

pub fn watch_roots(home: &Path) -> Result<Vec<PathBuf>> {
    let c = db(home)?;
    let mut query = c
        .prepare(
            "SELECT DISTINCT f.path FROM folders f JOIN projects p ON p.id=f.project_id
        WHERE p.archived=0 UNION SELECT a.directory FROM asset_origins a JOIN projects p ON p.id=a.project_id WHERE p.archived=0",
        )
        .map_err(db_err)?;
    let rows = query
        .query_map([], |r| r.get::<_, String>(0).map(PathBuf::from))
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

#[cfg(test)]
mod tests;
