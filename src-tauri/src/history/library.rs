//! Published versions can be used in another project without sharing editable files.
use super::*;
use crate::assets::{self, Draft, Member};
use crate::locale::tr;
use std::collections::HashMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    entity: i64,
    project_id: i64,
    project: String,
    number: i64,
    created: i64,
    archived: bool,
}
#[derive(Serialize)]
pub struct LibraryItem {
    version: Version,
    usages: Vec<Usage>,
}
pub fn list(home: &Path) -> Result<Vec<LibraryItem>> {
    let c = db(home)?;
    let mut query = c
        .prepare("SELECT version_id FROM library_items ORDER BY added DESC,version_id DESC")
        .map_err(db_err)?;
    let ids = query
        .query_map([], |r| r.get::<_, i64>(0))
        .map_err(db_err)?;
    let mut items = Vec::new();
    for key in ids {
        let v = version(&c, key.map_err(db_err)?)?;
        let usages = c
            .prepare_cached(
                "SELECT a.entity,p.id,p.name,src.number,a.created,p.archived
           FROM asset_origins a JOIN projects p ON p.id=a.project_id
           JOIN versions src ON src.id=a.version_id WHERE src.entity=?1 ORDER BY a.created DESC",
            )
            .map_err(db_err)?
            .query_map([v.entity], |r| {
                Ok(Usage {
                    entity: r.get(0)?,
                    project_id: r.get(1)?,
                    project: r.get(2)?,
                    number: r.get(3)?,
                    created: r.get(4)?,
                    archived: r.get(5)?,
                })
            })
            .map_err(db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_err)?;
        items.push(LibraryItem { version: v, usages });
    }
    Ok(items)
}

pub fn restore(home: &Path, key: i64) -> Result<String> {
    let v = version(&db(home)?, key)?;
    let tree = store::CopyTree::new(home, "Restored", &v)?;
    Ok(tree.commit())
}

fn eligible(c: &Connection, key: i64, pid: i64) -> Result<Version> {
    let v = version(c, key)?;
    if !v.shared {
        return Err(tr(
            "请从资产库选择可用的版本",
            "Select an available version from the asset library.",
        )
        .into());
    }
    if v.project_id == pid {
        return Err(tr(
            "请选择另一个项目，当前项目可直接恢复副本",
            "Choose another project. You can restore a copy directly in the current project.",
        )
        .into());
    }
    let exists: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND archived=0)",
            [pid],
            |r| r.get(0),
        )
        .map_err(db_err)?;
    if !exists {
        return Err(tr(
            "目标项目不存在或已归档",
            "The destination project is missing or archived.",
        )
        .into());
    }
    Ok(v)
}

// Upgrades only switch indexed paths. Keep the previous working directory intact.
// A changed group, shared file or local edit stops the entire transition.
fn plan_upgrade(
    home: &Path,
    c: &Connection,
    v: &Version,
    pid: i64,
    id: i64,
) -> Result<HashMap<i64, i64>> {
    let (old_key, directory): (i64, String) = c
        .query_row(
            "SELECT version_id,directory FROM asset_origins WHERE entity=?1 AND project_id=?2",
            params![id, pid],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_err)?
        .ok_or(tr(
            "找不到该复用记录",
            "Could not find the record for this reused copy.",
        ))?;
    let old = version(c, old_key)?;
    if old.entity != v.entity || old.number >= v.number {
        return Err(tr(
            "只能升级到同一资产的更新版本",
            "You can only upgrade to a newer version of the same asset.",
        )
        .into());
    }
    let root = Path::new(&directory);
    if root.parent() != Some(home.join("Reused").as_path())
        || deps::local_directory(root) != Ok(true)
    {
        return Err(tr(
            "目标副本已离线，不能升级",
            "The destination copy is offline and cannot be upgraded.",
        )
        .into());
    }
    let conflict = tr("副本存在本地改动、关联或文件变化，请先保存版本，再另建副本", "This copy has local edits, links or changed files. Save a version first, then create a new copy.");
    let mut map = HashMap::new();
    for file in &old.files {
        let p = root.join(safe_rel(&file.relative)?);
        if store::digest(&p).as_deref() != Ok(&file.digest) {
            return Err(conflict.into());
        }
        let Some(original) = file.model_id else {
            continue;
        };
        let path = p.to_string_lossy();
        let local=c.query_row("SELECT m.id FROM models m WHERE project_id=?1 AND path=?2
          AND NOT EXISTS (SELECT 1 FROM folder_models fm WHERE fm.model_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM asset_members am WHERE am.model_id=m.id AND -am.asset_id<>?3)
          AND (m.id=?3 OR EXISTS(SELECT 1 FROM asset_members a WHERE a.model_id=m.id AND -a.asset_id=?3 AND role=?4 AND is_preview=?5))",
          params![pid,path,id,file.role,file.preview],|r|r.get::<_,i64>(0)).optional().map_err(db_err)?.ok_or(conflict)?;
        map.insert(original, local);
    }
    let size: i64 = if id < 0 {
        c.query_row(
            "SELECT COUNT(*) FROM asset_members WHERE asset_id=-?1",
            [id],
            |r| r.get(0),
        )
        .map_err(db_err)?
    } else {
        1
    };
    if size != map.len() as i64 {
        return Err(conflict.into());
    }
    let next: Vec<_> = v.files.iter().filter_map(|file| file.model_id).collect();
    if next.len() != map.len() || !next.iter().all(|k| map.contains_key(k)) {
        return Err(tr("新版增减了关联文件，请选择新建副本，原副本会保留", "The new version adds or removes linked files. Create a new copy to keep the existing one.").into());
    }
    Ok(map)
}

pub fn reuse(home: &Path, key: i64, pid: i64, upgrade: Option<i64>) -> Result<i64> {
    let mut c = db(home)?;
    let source = eligible(&c, key, pid)?;
    let tree = store::CopyTree::new(home, "Reused", &source)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let v = eligible(&tx, key, pid)?;
    let map = if let Some(id) = upgrade {
        plan_upgrade(home, &tx, &v, pid, id)?
    } else {
        HashMap::new()
    };
    let tags = serde_json::to_string(&v.tags).map_err(|_| tr("标签无效", "Invalid tags."))?;
    let mut members = Vec::new();
    let mut preview = None;
    for file in &v.files {
        let Some(fid) = file.model_id else {
            continue;
        };
        let p = tree.dir.join(safe_rel(&file.relative)?);
        let e = scan::inspect_file(&p)?;
        let mid = if let Some(local) = map.get(&fid) {
            let n = tx
                .execute(
                    "UPDATE models SET path=?1,relative=?2,format=?3,bytes=?4,mtime=?5,missing=0
               WHERE id=?6 AND project_id=?7",
                    params![
                        e.path,
                        file.relative,
                        e.format,
                        e.bytes,
                        e.mtime,
                        local,
                        pid
                    ],
                )
                .map_err(db_err)?;
            if n != 1 {
                return Err(
                    tr("目标文件已被移除", "The destination file has been removed.").into(),
                );
            }
            *local
        } else {
            let name = if v.entity > 0 { &v.name } else { &e.name };
            tx.execute(
                "INSERT INTO models(project_id,name,path,relative,format,bytes,mtime,tags)
               VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    pid,
                    name,
                    e.path,
                    file.relative,
                    e.format,
                    e.bytes,
                    e.mtime,
                    tags
                ],
            )
            .map_err(db_err)?;
            tx.last_insert_rowid()
        };
        if file.preview {
            preview = Some(mid);
        }
        members.push(Member {
            file_id: mid,
            role: file.role.clone(),
        });
    }
    let preview_id = preview.ok_or(tr(
        "无法确定主预览",
        "Could not identify the primary preview.",
    ))?;
    let entity = if v.entity < 0 {
        let (group_id, generation, name) = if let Some(id) = upgrade {
            let (generation, name) = tx
                .query_row(
                    "SELECT generation,name FROM asset_groups WHERE id=-?1 AND project_id=?2",
                    params![id, pid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(db_err)?;
            (Some(-id), Some(generation), name)
        } else {
            (None, None, v.name.clone())
        };
        let id = assets::store(
            &tx,
            &Draft {
                id: group_id,
                project_id: pid,
                generation,
                name,
                members,
                preview_id,
            },
        )?;
        -id
    } else {
        preview_id
    };
    if upgrade.is_some_and(|n| entity != n) {
        return Err(tr(
            "复用目标已变更",
            "The destination for this copy has changed.",
        )
        .into());
    }
    tx.execute("INSERT INTO asset_origins(entity,project_id,version_id,directory,created) VALUES(?1,?2,?3,?4,?5)
       ON CONFLICT(entity) DO UPDATE SET version_id=excluded.version_id,directory=excluded.directory,created=excluded.created",
       params![entity,pid,key,tree.dir.to_string_lossy(),now()]).map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    tree.commit();
    Ok(entity)
}
