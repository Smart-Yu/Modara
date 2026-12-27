//! Immutable model versions and per-library collections. A negative entity is an asset group.
use crate::locale::{tr, tr_fmt};
pub mod commands;
pub mod library;
pub(crate) mod store;
#[cfg(test)]
mod tests;
mod working;

use crate::{
    database::{db, db_err, Result},
    deps, scan,
};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub use store::content;
pub use working::{changes, pending, save};

fn nonce() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}
pub(crate) fn now() -> i64 {
    (nonce() / 1_000_000) as i64
}
pub(crate) fn library_id(c: &Connection) -> Result<String> {
    c.query_row(
        "SELECT uid FROM library_identity WHERE singleton=1",
        [],
        |r| r.get(0),
    )
    .map_err(db_err)
}
fn safe_rel(input: &str) -> Result<&str> {
    if !crate::delivery::portable(input) || input.split('/').any(|s| s.starts_with('.')) {
        Err(tr_fmt!(
            "版本路径不可用 · {input}",
            "Invalid version path · {input}"
        ))
    } else {
        Ok(input)
    }
}
fn message(s: &str) -> Result<String> {
    let text = s.trim();
    if text.chars().count() > 1000 || text.contains('\0') {
        return Err(tr(
            "说明最多可以填写 1,000 个字",
            "Notes can contain up to 1,000 characters.",
        )
        .into());
    }
    Ok(text.into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionFile {
    pub id: i64,
    pub model_id: Option<i64>,
    pub role: String,
    pub relative: String,
    #[serde(skip)]
    pub original: String,
    pub format: String,
    pub bytes: i64,
    pub mtime: i64,
    pub digest: String,
    pub preview: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub id: i64,
    pub entity: i64,
    pub project_id: i64,
    pub project: String,
    pub name: String,
    pub workflow: String,
    pub number: i64,
    pub note: String,
    pub created: i64,
    pub shared: bool,
    pub tags: Vec<String>,
    pub files: Vec<VersionFile>,
}
const COLUMNS: &str = "id,model_id,role,relative,original,format,bytes,mtime,digest,preview";
fn read_file(r: &Row<'_>) -> rusqlite::Result<VersionFile> {
    Ok(VersionFile {
        id: r.get(0)?,
        model_id: r.get(1)?,
        role: r.get(2)?,
        relative: r.get(3)?,
        original: r.get(4)?,
        format: r.get(5)?,
        bytes: r.get(6)?,
        mtime: r.get(7)?,
        digest: r.get(8)?,
        preview: r.get(9)?,
    })
}

pub(crate) fn version(c: &Connection, id: i64) -> Result<Version> {
    let mut v=c.query_row("SELECT id,entity,project_id,project,name,workflow,number,note,created,EXISTS(SELECT 1 FROM library_items WHERE version_id=versions.id),tags
        FROM versions WHERE id=?1",[id],|r|Ok(Version{
        id:r.get(0)?,entity:r.get(1)?,project_id:r.get(2)?,project:r.get(3)?,name:r.get(4)?,workflow:r.get(5)?,number:r.get(6)?,note:r.get(7)?,created:r.get(8)?,shared:r.get(9)?,
        tags:serde_json::from_str(&r.get::<_,String>(10)?).unwrap_or_default(),files:Vec::new()
    })).optional().map_err(db_err)?.ok_or(tr("找不到这个版本", "Version not found."))?;
    v.files = c
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM version_files WHERE version_id=?1 ORDER BY id"
        ))
        .map_err(db_err)?
        .query_map([id], read_file)
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    if !v.files.iter().any(|f| f.preview) {
        return Err(tr("版本缺少主模型", "This version has no primary model.").into());
    }
    Ok(v)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    version_id: Option<i64>,
    target: String,
    entry: String,
    folder: String,
    count: i64,
    digest: String,
    created: i64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Timeline {
    versions: Vec<Version>,
    deliveries: Vec<Delivery>,
    changes: Vec<working::Change>,
    origin: Option<Version>,
}

fn latest(c: &Connection, id: i64) -> Result<Option<i64>> {
    c.query_row(
        "SELECT id FROM versions WHERE entity=?1 ORDER BY number DESC LIMIT 1",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(db_err)
}

pub fn timeline(home: &Path, id: i64) -> Result<Timeline> {
    let mut conn = db(home)?;
    let c = conn.transaction().map_err(db_err)?;
    let ids = c
        .prepare("SELECT id FROM versions WHERE entity=?1 ORDER BY number DESC")
        .map_err(db_err)?
        .query_map([id], |r| r.get(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<i64>>>()
        .map_err(db_err)?;
    let versions = ids
        .into_iter()
        .map(|key| version(&c, key))
        .collect::<Result<Vec<_>>>()?;
    let deliveries=c.prepare("SELECT version_id,target,entry,folder,count,digest,created FROM delivery_log WHERE entity=?1 ORDER BY id DESC").map_err(db_err)?
        .query_map([id],|r| Ok(Delivery{version_id:r.get(0)?,target:r.get(1)?,entry:r.get(2)?,folder:r.get(3)?,count:r.get(4)?,digest:r.get(5)?,created:r.get(6)?})).map_err(db_err)?
        .collect::<rusqlite::Result<_>>().map_err(db_err)?;
    let origin = c
        .query_row(
            "SELECT version_id FROM asset_origins WHERE entity=?1",
            [id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(db_err)?
        .map(|key| version(&c, key))
        .transpose()?;
    c.commit().map_err(db_err)?;
    let changes = changes(home, id, true)?;
    Ok(Timeline {
        versions,
        deliveries,
        changes,
        origin,
    })
}

pub fn set_shared(home: &Path, key: i64, shared: bool) -> Result<()> {
    let mut c = db(home)?;
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let v = version(&tx, key)?;
    if shared {
        working::subject(&tx, v.entity)?;
        tx.execute(
            "INSERT OR IGNORE INTO library_items(version_id,added) VALUES(?1,?2)",
            params![key, now()],
        )
        .map_err(db_err)?;
    } else {
        tx.execute("DELETE FROM library_items WHERE version_id=?1", [key])
            .map_err(db_err)?;
    }
    tx.commit().map_err(db_err)
}
