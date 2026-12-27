//! Asset identity is independent of filenames, folder ownership, and preview choice.
//! Only explicitly assigned texture files may be shared by multiple groups.
use crate::locale::{tr, tr_fmt};
use crate::{
    catalog::{self, Catalog},
    database::{db, db_err, Result},
    scan,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub file_id: i64,
    pub role: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: Option<i64>,
    pub generation: Option<i64>,
    pub name: String,
    pub project_id: i64,
    pub preview_id: i64,
    pub members: Vec<Member>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    id: i64,
    project_id: i64,
    name: String,
    generation: i64,
    favorite: bool,
    tags: Vec<String>,
    viewed: i64,
    classification: Option<String>,
    preview_id: i64,
    members: Vec<Member>,
}

pub fn list(c: &Connection) -> Result<Vec<Asset>> {
    let mut stmt = c
        .prepare(
            "SELECT a.id, a.project_id, a.name, a.generation, a.favorite, a.tags, a.viewed,
                m.model_id, m.role, m.is_preview,k.kind
         FROM asset_groups a JOIN asset_members m ON m.asset_id = a.id
         JOIN projects p ON a.project_id=p.id
         LEFT JOIN classifications k ON k.group_id=a.id AND k.workflow=p.workflow
         ORDER BY a.id, m.position",
        )
        .map_err(db_err)?;
    let mut rows = stmt.query([]).map_err(db_err)?;
    let mut groups: Vec<Asset> = Vec::new();
    while let Some(row) = rows.next().map_err(db_err)? {
        let id: i64 = row.get(0).map_err(db_err)?;
        if groups.last().map(|a| a.id) != Some(id) {
            let tags: String = row.get(5).map_err(db_err)?;
            groups.push(Asset {
                id,
                project_id: row.get(1).map_err(db_err)?,
                name: row.get(2).map_err(db_err)?,
                generation: row.get(3).map_err(db_err)?,
                favorite: row.get(4).map_err(db_err)?,
                tags: serde_json::from_str(&tags).unwrap_or_default(),
                viewed: row.get(6).map_err(db_err)?,
                classification: row.get(10).map_err(db_err)?,
                preview_id: 0,
                members: vec![],
            });
        }
        let target = groups
            .last_mut()
            .ok_or(tr("无法读取资产", "Could not read the asset."))?;
        let file_id = row.get(7).map_err(db_err)?;
        if row.get::<_, bool>(9).map_err(db_err)? {
            target.preview_id = file_id;
        }
        target.members.push(Member {
            file_id,
            role: row.get(8).map_err(db_err)?,
        });
    }
    Ok(groups)
}

fn stale() -> &'static str {
    tr(
        "资产已被修改或移除，请关闭窗口并刷新后再试。",
        "The asset was changed or removed. Close this window, refresh and try again.",
    )
}

fn validate(tx: &Transaction<'_>, d: &Draft) -> Result<()> {
    let name = d.name.trim();
    if name.is_empty() || name.chars().count() > 260 || name.chars().any(char::is_control) {
        return Err(tr(
            "请输入 1 至 260 个字符的资产名称",
            "Enter an asset name between 1 and 260 characters.",
        )
        .into());
    }
    if d.members.len() < 2 {
        return Err(tr(
            "归组至少需要两个不同的文件",
            "Select at least two different files to group them.",
        )
        .into());
    }
    let mut check = tx
        .prepare_cached(
            "SELECT m.format,m.name FROM models m JOIN projects p ON p.id=m.project_id
             WHERE m.id=?1 AND m.project_id=?2 AND p.archived=0",
        )
        .map_err(db_err)?;
    let mut conflict = tx
        .prepare_cached(
            "SELECT a.name FROM asset_members am JOIN asset_groups a ON a.id=am.asset_id
             WHERE am.model_id=?1 AND a.id<>?2 AND NOT(am.role='texture' AND ?3='texture') LIMIT 1",
        )
        .map_err(db_err)?;
    let mut ids = HashSet::new();
    for m in &d.members {
        if !ids.insert(m.file_id) {
            return Err(tr(
                "同一文件只能在一个资产中出现一次",
                "A file can only appear once in an asset.",
            )
            .into());
        }
        let (format, name): (String, String) = check
            .query_row(params![m.file_id, d.project_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()
            .map_err(db_err)?
            .ok_or(tr("部分文件不在当前项目中，或项目已归档。请刷新后重试。", "Some files are outside this project or the project is archived. Refresh and try again."))?;
        if !matches!(
            m.role.as_str(),
            "source"
                | "high"
                | "low"
                | "texture"
                | "export"
                | "rig"
                | "animation"
                | "lod"
                | "material"
                | "reference"
                | "other"
        ) {
            return Err(tr("未知的文件用途", "Unknown file role.").into());
        }
        if m.file_id == d.preview_id && !scan::FORMATS.contains(&format.as_str()) {
            return Err(tr(
                "请指定一个三维模型作为主预览",
                "Choose a 3D model for the primary preview.",
            )
            .into());
        }
        if m.role == "texture" && !scan::TEXTURES.contains(&format.as_str()) {
            return Err(tr_fmt!(
                "「{name}」不是支持的贴图文件",
                "“{name}” is not a supported texture file."
            ));
        }
        if !scan::FORMATS.contains(&format.as_str())
            && matches!(
                m.role.as_str(),
                "high" | "low" | "export" | "rig" | "animation" | "lod"
            )
        {
            return Err(tr_fmt!(
                "请为「{name}」选择合适的文件用途",
                "Select a suitable file role for “{name}”."
            ));
        }
        let taken: Option<String> = conflict
            .query_row(params![m.file_id, d.id.unwrap_or(0), m.role], |r| r.get(0))
            .optional()
            .map_err(db_err)?;
        if let Some(title) = taken {
            return Err(tr_fmt!(
                "「{name}」已经属于「{title}」，请先解除原有关联。",
                "“{name}” already belongs to “{title}”. Unlink it first."
            ));
        }
    }
    if !ids.contains(&d.preview_id) {
        return Err(tr(
            "请先选择主预览文件",
            "Select the primary preview file first.",
        )
        .into());
    }
    Ok(())
}

// Callers always hold the writer lock. Validate the complete draft before replacing links.
pub fn store(tx: &Transaction<'_>, d: &Draft) -> Result<i64> {
    validate(tx, d)?;
    let name = d.name.trim();
    let id = if let Some(id) = d.id {
        let updated = tx
            .execute(
                "UPDATE asset_groups SET name=?1,generation=generation+1
                 WHERE id=?2 AND project_id=?3 AND generation=?4",
                params![name, id, d.project_id, d.generation],
            )
            .map_err(db_err)?;
        if updated != 1 {
            return Err(stale().into());
        }
        tx.execute("DELETE FROM asset_members WHERE asset_id=?1", [id])
            .map_err(db_err)?;
        id
    } else {
        tx.execute(
            "INSERT INTO asset_groups(project_id, name, tags, favorite, viewed)
             SELECT project_id, ?1, COALESCE(tags, '[]'), favorite, viewed
             FROM models WHERE id = ?2 AND project_id = ?3",
            params![name, d.preview_id, d.project_id],
        )
        .map_err(db_err)?;
        tx.last_insert_rowid()
    };
    let mut stmt = tx
        .prepare_cached(
            "INSERT INTO asset_members(asset_id, model_id, role, position, is_preview)
         VALUES(?1, ?2, ?3, ?4, ?5)",
        )
        .map_err(db_err)?;
    for (n, m) in d.members.iter().enumerate() {
        stmt.execute(params![
            id,
            m.file_id,
            m.role,
            n as i64,
            m.file_id == d.preview_id
        ])
        .map_err(db_err)?;
    }
    Ok(id)
}
pub fn save(home: &Path, d: &Draft) -> Result<(i64, Catalog)> {
    let mut c = db(home)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let id = store(&tx, d)?;
    tx.commit().map_err(db_err)?;
    Ok((id, catalog::read(home, None, 0)?))
}
pub fn split(home: &Path, project_id: i64, id: i64, generation: i64) -> Result<Catalog> {
    let c = db(home)?;
    let count = c
        .execute(
            "DELETE FROM asset_groups WHERE id=?1 AND project_id=?2 AND generation=?3
             AND project_id IN (SELECT id FROM projects WHERE archived=0)",
            params![id, project_id, generation],
        )
        .map_err(db_err)?;
    if count != 1 {
        return Err(stale().into());
    }
    catalog::read(home, None, 0)
}
pub fn ensure_detachable(c: &Connection, id: i64) -> Result<()> {
    let member: Option<String> = c
        .query_row(
            "SELECT a.name FROM asset_groups a JOIN asset_members am ON a.id = am.asset_id
          WHERE am.model_id = ?1 LIMIT 1",
            [id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if let Some(name) = member {
        return Err(tr_fmt!("文件仍被资产「{name}」使用。请先在「管理文件」中解除关联，或保留为手动引用。", "“{name}” still uses this file. Unlink it in Manage files or keep it as a manual reference."
        ));
    }
    Ok(())
}
