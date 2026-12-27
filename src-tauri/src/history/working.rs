//! Materialize a consistent file set, including declared local dependencies.
use super::*;
use crate::locale::{tr, tr_fmt};
use std::collections::{BTreeSet, HashSet};

#[derive(PartialEq)]
pub(super) struct Subject {
    pid: i64,
    project: String,
    name: String,
    tags: String,
    workflow: String,
    files: Vec<Input>,
}
#[derive(PartialEq, Clone)]
struct Input {
    model_id: Option<i64>,
    path: PathBuf,
    role: String,
    preview: bool,
}

pub(super) fn subject(c: &Connection, id: i64) -> Result<Subject> {
    if id == 0 || id == i64::MIN {
        return Err(tr("无效的资产编号", "Invalid asset ID.").into());
    }
    let sql = if id < 0 {
        "SELECT p.id,p.name,a.name,a.tags,p.workflow FROM asset_groups a
         JOIN projects p ON p.id=a.project_id WHERE a.id=-?1 AND p.archived=0"
    } else {
        "SELECT p.id,p.name,a.name,COALESCE(a.tags,'[]'),p.workflow FROM models a
         JOIN projects p ON p.id=a.project_id WHERE a.id=?1 AND p.archived=0
         AND NOT EXISTS(SELECT 1 FROM asset_members WHERE model_id=a.id)"
    };
    let mut subject = c
        .query_row(sql, [id], |r| {
            Ok(Subject {
                pid: r.get(0)?,
                project: r.get(1)?,
                name: r.get(2)?,
                tags: r.get(3)?,
                workflow: r.get(4)?,
                files: Vec::new(),
            })
        })
        .optional()
        .map_err(db_err)?
        .ok_or(tr(
            "资产已归组、移出或归档，请刷新项目",
            "The asset was grouped, removed or archived. Refresh the project.",
        ))?;
    let files = if id < 0 {
        "SELECT m.id,m.path,a.role,a.is_preview FROM asset_members a JOIN models m ON m.id=a.model_id WHERE a.asset_id=-?1 AND m.project_id=?2 ORDER BY a.position"
    } else {
        "SELECT id,path,'source',1 FROM models WHERE id=?1 AND project_id=?2"
    };
    subject.files = c
        .prepare_cached(files)
        .map_err(db_err)?
        .query_map(params![id, subject.pid], |r| {
            Ok(Input {
                model_id: Some(r.get(0)?),
                path: PathBuf::from(r.get::<_, String>(1)?),
                role: r.get(2)?,
                preview: r.get(3)?,
            })
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    if !subject.files.iter().any(|f| f.preview) {
        return Err(tr("请选择有效的主模型", "Select a valid primary model.").into());
    }
    Ok(subject)
}
fn ext(path: &Path) -> Result<String> {
    let value = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !scan::FORMATS.contains(&value.as_str()) && !scan::auxiliary(&value) && value != "bin" {
        return Err(tr_fmt!(
            "暂不收录依赖文件 · {}",
            "This dependency cannot be added yet · {}",
            path.file_name().unwrap_or_default().to_string_lossy()
        ));
    }
    Ok(value)
}
fn key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if cfg!(windows) {
        raw.to_lowercase()
    } else {
        raw.into_owned()
    }
}
fn collect(inputs: &[Input]) -> Result<Vec<(Input, String)>> {
    let mut extra = BTreeSet::new();
    let mut files = inputs.to_vec();
    let mut seen: HashSet<_> = inputs.iter().map(|item| key(&item.path)).collect();
    for member in inputs {
        let path = &member.path;
        let meta = store::stat(path)?;
        if meta.bytes == 0 {
            return Err(tr_fmt!(
                "空文件 · {}",
                "Empty file · {}",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let mut resolved = Vec::new();
        let issues = deps::check_dependencies(path, &mut resolved);
        if !issues.is_empty() {
            return Err(tr_fmt!(
                "请先修复依赖 · {}",
                "Fix these dependencies first · {}",
                issues.join(tr("、", ", "))
            ));
        }
        extra.extend(resolved);
    }
    for path in extra {
        if !seen.insert(key(&path)) {
            continue;
        }
        let format = ext(&path)?;
        let role = if format == "mtl" {
            "material"
        } else if format == "bin" {
            "buffer"
        } else if scan::TEXTURES.contains(&format.as_str()) {
            "texture"
        } else {
            return Err(tr_fmt!(
                "不支持的模型依赖 · {format}",
                "Unsupported model dependency · {format}"
            ));
        };
        files.push(Input {
            model_id: None,
            role: role.into(),
            preview: false,
            path,
        });
    }
    // Use the shortest ancestor among the actual source folders. This preserves valid
    // subdirectories without copying absolute drive names into restored versions.
    let mut bases: Vec<&Path> = inputs.iter().filter_map(|s| s.path.parent()).collect();
    bases.sort_by_key(|p| p.components().count());
    let mut roots: Vec<PathBuf> = Vec::new();
    for p in bases {
        if !roots.iter().any(|b| p.starts_with(b)) {
            roots.push(p.to_owned());
        }
    }
    if let Some(preview) = inputs.iter().find(|s| s.preview) {
        if let Some(i) = roots.iter().position(|b| preview.path.starts_with(b)) {
            roots.swap(0, i);
        }
    }
    let mut rels = HashSet::new();
    files
        .into_iter()
        .map(|file| {
            let (idx, rel) = roots
                .iter()
                .enumerate()
                .find_map(|(i, p)| file.path.strip_prefix(p).ok().map(|r| (i, r)))
                .ok_or(tr(
                    "无法确定文件的相对位置",
                    "Could not determine the relative file path.",
                ))?;
            let mut name = rel.to_string_lossy().replace('\\', "/");
            if idx > 0 {
                name = format!("Files-{}/{name}", idx + 1);
            }
            safe_rel(&name)?;
            if !rels.insert(name.to_lowercase()) {
                return Err(tr_fmt!(
                    "存在同名文件 · {name}",
                    "Duplicate file name · {name}"
                ));
            }
            Ok((file, name))
        })
        .collect()
}

pub fn save(home: &Path, id: i64, note: &str) -> Result<i64> {
    let note = message(note)?;
    let mut c = db(home)?;
    let s = subject(&c, id)?;
    let inputs = collect(&s.files)?;
    let mut records = Vec::new();
    for (file, relative) in &inputs {
        let format = ext(&file.path)?;
        let (digest, stamp) = store::capture(home, &file.path)?;
        records.push((file, relative, format, digest, stamp));
    }
    // A second read catches sidecar edits while another member was copied.
    for (file, relative, _, _, stamp) in &records {
        if store::stat(&file.path)? != *stamp {
            return Err(tr_fmt!(
                "保存时文件已变化 · {relative}",
                "File changed while saving · {relative}"
            ));
        }
    }
    if collect(&s.files)? != inputs {
        return Err(tr(
            "保存时依赖已变化，请重试",
            "Dependencies changed while saving. Try again.",
        )
        .into());
    }
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    if subject(&tx, id)? != s {
        return Err(tr(
            "保存时资产成员或标签已变化，请重试",
            "Asset files or tags changed while saving. Try again.",
        )
        .into());
    }
    tx.execute("INSERT INTO versions(entity,project_id,project,name,tags,workflow,number,note,created)
        VALUES(?1,?2,?3,?4,?5,?6,(SELECT COALESCE(MAX(number),0)+1 FROM versions WHERE entity=?1),?7,?8)",
        params![id,s.pid,s.project,s.name,s.tags,s.workflow,note,now()]).map_err(db_err)?;
    let version_id = tx.last_insert_rowid();
    {
        let mut stmt=tx.prepare("INSERT INTO version_files(version_id,model_id,role,relative,original,format,bytes,mtime,digest,preview)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)").map_err(db_err)?;
        for (file, relative, format, digest, stamp) in records {
            stmt.execute(params![
                version_id,
                file.model_id,
                file.role,
                relative,
                file.path.to_string_lossy(),
                format,
                stamp.bytes,
                stamp.mtime,
                digest,
                file.preview
            ])
            .map_err(db_err)?;
        }
    }
    // Older versions no longer participate in the quick working-copy comparison.
    tx.execute(
        "DELETE FROM relink_checks WHERE EXISTS(
         SELECT 1 FROM version_files f JOIN versions v ON v.id=f.version_id
         WHERE f.id=relink_checks.file_id AND v.entity=?1)",
        [id],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    Ok(version_id)
}

#[derive(Serialize)]
pub struct Change {
    pub relative: String,
    pub kind: &'static str,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    entity: i64,
    number: i64,
    count: usize,
    missing: bool,
    first: String,
}
// Read once per quick scan, not once per asset. None means verify every file.
fn relink_checks(c: &Connection) -> Result<HashSet<i64>> {
    let mut q = c
        .prepare("SELECT file_id FROM relink_checks")
        .map_err(db_err)?;
    let rows = q.query_map([], |r| r.get(0)).map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}
fn compare(s: &Subject, v: &Version, quick: Option<&HashSet<i64>>) -> Vec<Change> {
    let mut out = Vec::new();
    for frozen in &v.files {
        let path = Path::new(&frozen.original);
        let change = if let Some(fid) = frozen.model_id {
            match s.files.iter().find(|f| f.model_id == Some(fid)) {
                None => Some("removed"),
                Some(file) if file.path != path => Some("replaced"),
                Some(file) if file.role != frozen.role || file.preview != frozen.preview => {
                    Some("role")
                }
                _ => None,
            }
        } else {
            None
        };
        let kind = change.or_else(|| {
            let Ok(stamp) = store::stat(path) else {
                return Some("missing");
            };
            if stamp.bytes != frozen.bytes {
                return Some("modified");
            }
            if stamp.mtime != frozen.mtime || quick.is_none_or(|ids| ids.contains(&frozen.id)) {
                return match store::digest(path) {
                    Ok(actual) if actual == frozen.digest => None,
                    Ok(_) => Some("modified"),
                    Err(_) => Some("missing"),
                };
            }
            None
        });
        if let Some(kind) = kind {
            out.push(Change {
                relative: frozen.relative.clone(),
                kind,
            });
        }
    }
    for f in &s.files {
        if !v.files.iter().any(|x| x.model_id == f.model_id) {
            out.push(Change {
                relative: f
                    .path
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                kind: "added",
            })
        }
    }
    out
}
pub fn changes(home: &Path, id: i64, deep: bool) -> Result<Vec<Change>> {
    let c = db(home)?;
    let Some(key) = latest(&c, id)? else {
        return Ok(Vec::new());
    };
    let s = subject(&c, id)?;
    let quick = if deep { None } else { Some(relink_checks(&c)?) };
    Ok(compare(&s, &version(&c, key)?, quick.as_ref()))
}
pub fn pending(home: &Path) -> Result<Vec<Pending>> {
    let c = db(home)?;
    let checks = relink_checks(&c)?;
    let mut q = c
        .prepare("SELECT entity,MAX(id) FROM versions GROUP BY entity")
        .map_err(db_err)?;
    let mut result = Vec::new();
    let rows = q
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
        .map_err(db_err)?;
    for item in rows {
        let (entity, key) = item.map_err(db_err)?;
        let Ok(s) = subject(&c, entity) else {
            continue;
        };
        let v = version(&c, key)?;
        let diff = compare(&s, &v, Some(&checks));
        if let Some(first) = diff.first() {
            result.push(Pending {
                entity,
                number: v.number,
                count: diff.len(),
                missing: diff.iter().any(|v| v.kind == "missing"),
                first: first.relative.clone(),
            });
        }
    }
    Ok(result)
}
