//! Persist project references and file metadata without mutating source files.
use crate::database::{db, db_err, Result};
#[cfg(test)]
pub use crate::folders::connect;
pub use crate::folders::{connect_with_workflow, disconnect, project_root, refresh, watch_roots};
use crate::locale::tr;
use crate::{folders, scan};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    local_root: String,
    pub id: i64,
    name: String,
    pub root: String,
    demo: bool,
    offline: bool,
    pub folders: Vec<folders::Folder>,
    pub archived: bool,
    status: String,
    description: String,
    opened_at: i64,
    workflow: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    id: i64,
    project_id: i64,
    project: String,
    name: String,
    path: String,
    relative: String,
    format: String,
    bytes: i64,
    mtime: i64,
    favorite: bool,
    missing: bool,
    tags: Vec<String>,
    demo: bool,
    thumbnail: bool,
    viewed: i64,
    classification: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage_hint: Option<&'static str>,
    auxiliary: bool,
    manual: bool,
    offline: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    projects: Vec<Project>,
    models: Vec<Model>,
    groups: Vec<crate::assets::Asset>,
    skipped: usize,
    active_id: Option<i64>,
}

pub fn thumbnail(home: &Path, id: i64, time: i64, bytes: i64) -> PathBuf {
    home.join("Thumbnails")
        .join(format!("{id}-{time}-{bytes}.cover"))
}

pub fn projects(c: &Connection) -> Result<Vec<Project>> {
    let mut stmt = c
        .prepare(
            "SELECT id,name,demo,archived,status,description,opened_at,workflow FROM projects
        ORDER BY demo, CASE WHEN demo=1 THEN id ELSE -id END",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(Project {
                local_root: String::new(),
                id: r.get(0)?,
                name: r.get(1)?,
                demo: r.get(2)?,
                archived: r.get(3)?,
                status: r.get(4)?,
                description: r.get(5)?,
                opened_at: r.get(6)?,
                workflow: r.get(7)?,
                root: String::new(),
                offline: false,
                folders: vec![],
            })
        })
        .map_err(db_err)?;
    rows.map(|row| {
        let mut p = row.map_err(db_err)?;
        p.folders = folders::list(c, p.id)?;
        p.root = p
            .folders
            .first()
            .map(|f| f.path.clone())
            .unwrap_or_default();
        p.offline = p.folders.iter().any(|f| f.offline);
        Ok(p)
    })
    .collect()
}
pub fn read(home: &Path, active_id: Option<i64>, skipped: usize) -> Result<Catalog> {
    let mut conn = db(home)?;
    let c = conn.transaction().map_err(db_err)?;
    let mut all = projects(&c)?;
    for p in &mut all {
        p.local_root = folders::default_root(home, p.id)
            .to_string_lossy()
            .into_owned();
    }
    let mut q = c
        .prepare(
            "SELECT m.id,m.project_id,p.name,m.name,m.path,m.relative,m.format,m.bytes,m.mtime,
      m.favorite,m.missing,m.tags,p.demo,m.viewed,
      NOT EXISTS(SELECT 1 FROM folder_models WHERE model_id=m.id),m.id IN (SELECT model_id FROM offline_models),
      k.kind
      FROM models m JOIN projects p ON p.id=m.project_id
      LEFT JOIN classifications k ON k.model_id=m.id AND k.workflow=p.workflow
      ORDER BY p.demo, m.rank, m.id DESC",
        )
        .map_err(db_err)?;
    let models = q
        .query_map([], |r| {
            let (id, mtime, bytes) = (r.get(0)?, r.get(8)?, r.get(7)?);
            let format: String = r.get(6)?;
            let auxiliary = scan::auxiliary(&format);
            let path: String = r.get(4)?;
            Ok(Model {
                id,
                project_id: r.get(1)?,
                project: r.get(2)?,
                name: r.get(3)?,
                usage_hint: if scan::TEXTURES.contains(&format.as_str()) {
                    crate::game::convention(std::path::Path::new(&path))
                } else {
                    None
                },
                path,
                relative: r.get(5)?,
                auxiliary,
                format,
                bytes,
                mtime,
                favorite: r.get(9)?,
                missing: r.get::<_, bool>(10)? && !r.get::<_, bool>(15)?,
                manual: r.get(14)?,
                offline: r.get(15)?,
                classification: r.get(16)?,
                tags: serde_json::from_str(&r.get::<_, String>(11)?).unwrap_or_default(),
                demo: r.get(12)?,
                thumbnail: !auxiliary && thumbnail(home, id, mtime, bytes).exists(),
                viewed: r.get(13)?,
            })
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    Ok(Catalog {
        groups: crate::assets::list(&c)?,
        projects: all,
        models,
        skipped,
        active_id,
    })
}
pub fn classify(home: &Path, id: i64, workflow: &str, kind: Option<&str>) -> Result<Catalog> {
    valid_workflow(Some(workflow))?;
    let mut c = db(home)?;
    let tx = c.transaction().map_err(db_err)?;
    let (table, column) = if id < 0 {
        ("asset_groups", "group_id")
    } else {
        ("models", "model_id")
    };
    let key = id
        .checked_abs()
        .ok_or(tr("无效的资产编号", "Invalid asset ID."))?;
    let query=format!("SELECT 1 FROM {table} f JOIN projects p ON p.id=f.project_id WHERE f.id=?1 AND p.workflow=?2 AND p.archived=0");
    if !tx
        .prepare(&query)
        .map_err(db_err)?
        .exists(params![key, workflow])
        .map_err(db_err)?
    {
        return Err(tr(
            "项目或工作模式已变更，请刷新后重试",
            "The project or workflow has changed. Refresh and try again.",
        )
        .into());
    }
    if let Some(value) = kind {
        if value.trim().is_empty() || value.contains(char::is_control) || value.chars().count() > 40
        {
            return Err(tr("请输入有效分类", "Enter a valid category.").into());
        }
        let upsert = format!(
            "INSERT INTO classifications({column},workflow,kind) VALUES(?1,?2,?3)
    ON CONFLICT({column},workflow) DO UPDATE SET kind=excluded.kind"
        );
        tx.execute(&upsert, params![key, workflow, value])
            .map_err(db_err)?;
    } else {
        tx.execute(
            &format!("DELETE FROM classifications WHERE {column}=?1 AND workflow=?2"),
            params![key, workflow],
        )
        .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)?;
    read(home, None, 0)
}
pub(crate) fn valid_workflow(value: Option<&str>) -> Result<()> {
    match value {
        Some("general" | "game" | "architecture" | "character") | None => Ok(()),
        _ => Err(tr("未知的工作模式", "Unknown workflow.").into()),
    }
}
pub fn update_project_info(
    home: &Path,
    id: i64,
    status: &str,
    description: &str,
    archived: bool,
    workflow: Option<&str>,
) -> Result<Catalog> {
    valid_workflow(workflow)?;
    if !matches!(status, "active" | "review" | "done") || description.chars().count() > 2000 {
        return Err(tr(
            "请检查项目状态，项目描述最多 2000 字",
            "Check the project status and keep the description within 2,000 characters.",
        )
        .into());
    }
    let c = db(home)?;
    let was_archived: bool = c
        .query_row("SELECT archived FROM projects WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(db_err)?
        .ok_or(tr("项目不存在", "Project not found."))?;
    c.execute(
        "UPDATE projects SET status=?2,description=?3,archived=?4,workflow=COALESCE(?5,workflow) WHERE id=?1",
        params![id, status, description.trim(), archived, workflow],
    )
    .map_err(db_err)?;
    if was_archived && !archived {
        return refresh(home, Some(id));
    }
    read(home, None, 0)
}

pub fn touch_project(home: &Path, id: i64, opened_at: i64) -> Result<()> {
    db(home)?
        .execute(
            "UPDATE projects SET opened_at=MAX(opened_at,?2) WHERE id=?1 AND archived=0",
            params![id, opened_at],
        )
        .map_err(db_err)?;
    Ok(())
}

pub fn change_project(
    home: &Path,
    id: Option<i64>,
    name: String,
    remove: bool,
    workflow: Option<&str>,
) -> Result<Catalog> {
    valid_workflow(workflow)?;
    let c = db(home)?;
    let name = name.trim();
    if !remove && (name.is_empty() || name.chars().count() > 80) {
        return Err(tr(
            "请填写 1 到 80 字的项目名称",
            "Enter a project name between 1 and 80 characters.",
        )
        .into());
    }
    match (id, remove) {
        (Some(pid), true) => {
            c.execute("DELETE FROM projects WHERE id=?1", [pid])
                .map_err(db_err)?;
        }
        (Some(pid), false) => {
            c.execute(
                "UPDATE projects SET name=?1 WHERE id=?2",
                params![name, pid],
            )
            .map_err(db_err)?;
        }
        (None, false) => {
            c.execute(
                "INSERT INTO projects(name,root,workflow) VALUES(?1,'',?2)",
                params![name, workflow.unwrap_or("general")],
            )
            .map_err(db_err)?;
            return read(home, Some(c.last_insert_rowid()), 0);
        }
        _ => return Err(tr("项目不存在", "Project not found.").into()),
    };
    read(home, None, 0)
}

pub fn edit(
    home: &Path,
    id: i64,
    name: String,
    tags: Vec<String>,
    favorite: bool,
    viewed: i64,
) -> Result<()> {
    if name.trim().is_empty()
        || name.chars().count() > 260
        || tags.len() > 64
        || tags.iter().any(|s| s.len() > 480)
    {
        return Err(tr(
            "请检查名称和标签的长度",
            "Check the length of the name and tags.",
        )
        .into());
    }
    let c = db(home)?;
    let json = serde_json::to_string(&tags).map_err(|e| e.to_string())?;
    let sql = if id < 0 {
        "UPDATE asset_groups SET generation=generation+(name<>?1),name=?1,tags=?2,favorite=?3,viewed=MAX(viewed,?4)
         WHERE id=-?5 AND project_id IN(SELECT id FROM projects WHERE archived=0)"
    } else {
        "UPDATE models SET name=?1,tags=?2,favorite=?3,viewed=MAX(viewed,?4) WHERE id=?5"
    };
    if c.execute(sql, params![name.trim(), json, favorite, viewed, id])
        .map_err(db_err)?
        != 1
    {
        return Err(tr(
            "项目或资产已变更，请刷新后重试",
            "The project or asset has changed. Refresh and try again.",
        )
        .into());
    }
    Ok(())
}
pub fn lookup(home: &Path, id: i64) -> Result<(PathBuf, i64, i64)> {
    db(home)?
        .query_row(
            "SELECT path,mtime,bytes FROM models WHERE id=?1",
            [id],
            |r| Ok((PathBuf::from(r.get::<_, String>(0)?), r.get(1)?, r.get(2)?)),
        )
        .map_err(db_err)
}
pub fn current_file(home: &Path, id: i64) -> Result<PathBuf> {
    let (path, _, _) = lookup(home, id)?;
    let m = scan::inspect_file(&path)?;
    if Path::new(&m.path) != path {
        return Err(tr(
            "原路径已更改，请刷新项目",
            "The original path has changed. Refresh the project.",
        )
        .into());
    }
    Ok(path)
}

pub fn remove_reference(home: &Path, id: i64) -> Result<Catalog> {
    let c = db(home)?;
    crate::assets::ensure_detachable(&c, id)?;
    let changed = c
        .execute(
            "DELETE FROM models WHERE id=?1
        AND NOT EXISTS (SELECT 1 FROM folder_models WHERE model_id=?1)
        AND project_id IN (SELECT id FROM projects WHERE archived=0)",
            [id],
        )
        .map_err(db_err)?;
    if changed == 0 {
        return Err(tr(
            "只能移除未受目录监听的手动引用",
            "Only manual references outside watched folders can be removed.",
        )
        .into());
    }
    read(home, None, 0)
}

// A stale selection must never produce a partially updated set or overwrite tags.
pub fn set_favorites(home: &Path, ids: &[i64], favorite: bool) -> Result<Catalog> {
    let mut c = db(home)?;
    let tx = c
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(db_err)?;
    {
        let mut current = tx
            .prepare(
                "SELECT m.favorite FROM models m JOIN projects p ON p.id = m.project_id
             WHERE m.id = ?1 AND p.archived = 0",
            )
            .map_err(db_err)?;
        let mut change_asset = tx
            .prepare(
                "UPDATE asset_groups SET favorite = ?2
             WHERE id = -?1 AND project_id IN (SELECT id FROM projects WHERE archived = 0)",
            )
            .map_err(db_err)?;
        let mut change = tx
            .prepare("UPDATE models SET favorite=?2 WHERE id=?1")
            .map_err(db_err)?;
        let mut seen = std::collections::HashSet::new();
        for &id in ids {
            if !seen.insert(id) {
                continue;
            }
            if id < 0 {
                if change_asset
                    .execute(params![id, favorite])
                    .map_err(db_err)?
                    != 1
                {
                    return Err(tr("选择中包含已移除或已归档的资产，未更改收藏。", "The selection includes removed or archived assets. Favorites were unchanged.").into());
                }
                continue;
            }
            let saved: bool = current
                .query_row([id], |r| r.get(0))
                .optional()
                .map_err(db_err)?
                .ok_or(tr("选择中包含已移除或已归档的模型，未更改收藏。请刷新后重试。", "The selection includes removed or archived models. Favorites were unchanged. Refresh and try again."))?;
            if saved != favorite {
                change.execute(params![id, favorite]).map_err(db_err)?;
            }
        }
    }
    tx.commit().map_err(db_err)?;
    read(home, None, 0)
}
