//! Connection policy and forward-only migrations for the local SQLite index.
use crate::locale::{tr, tr_fmt};
use rusqlite::{Connection, Transaction, TransactionBehavior};
use std::{fs, path::Path};

pub type Result<T> = std::result::Result<T, String>;
pub(crate) fn db_err(e: rusqlite::Error) -> String {
    tr_fmt!(
        "本地索引读写失败：{e}",
        "Could not read or write the local index: {e}"
    )
}
pub fn db(home: &Path) -> Result<Connection> {
    let c = Connection::open(home.join("forma.sqlite")).map_err(db_err)?;
    c.busy_timeout(std::time::Duration::from_secs(8))
        .map_err(db_err)?;
    c.execute_batch("PRAGMA foreign_keys=ON;").map_err(db_err)?;
    Ok(c)
}

pub(crate) const SCHEMA_VERSION: i64 = 10;

// The migration holds the write lock; a second reader sees the exact committed
// pre-upgrade snapshot, including changes still in the WAL. VACUUM INTO never overwrites a backup.
fn backup_index(home: &Path, version: i64) -> Result<()> {
    let folder = home.join("Backups");
    fs::create_dir_all(&folder).map_err(|e| {
        tr_fmt!(
            "无法创建索引备份目录：{e}",
            "Could not create the index backup folder: {e}"
        )
    })?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let backup = folder.join(format!("forma-v{version}-{stamp}.sqlite"));
    db(home)?
        .execute(
            "VACUUM INTO ?1",
            [backup
                .to_str()
                .ok_or(tr("无法读取备份路径", "Could not read the backup path."))?],
        )
        .map_err(|e| {
            tr_fmt!(
                "无法备份旧版索引，已取消升级：{e}",
                "Could not back up the previous index. Upgrade canceled: {e}"
            )
        })?;
    let copy = Connection::open_with_flags(&backup, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(db_err)?;
    let check: String = copy
        .query_row("PRAGMA quick_check", [], |row| row.get(0))
        .map_err(db_err)?;
    if check != "ok" || schema_version(&copy)? != version {
        return Err(tr(
            "旧版索引备份校验失败，已取消升级",
            "Could not verify the previous index backup. Upgrade canceled.",
        )
        .into());
    }
    Ok(())
}

fn schema_version(c: &Connection) -> Result<i64> {
    let version: i64 = c
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(db_err)?;
    if !(0..=SCHEMA_VERSION).contains(&version) {
        return Err(tr_fmt!(
            "本地索引版本 {version} 与此客户端不兼容，请升级模栈。",
            "This Modara release does not support local index version {version}. Update Modara."
        ));
    }
    Ok(version)
}

// Preview libraries used the same version for both the original project browser
// and later builds with only part of the v2 schema. Normalize it for the following migrations.
fn upgrade_preview(tx: &Transaction<'_>) -> Result<()> {
    for (name, definition) in [
        (
            "owner",
            "TEXT NOT NULL DEFAULT '' CHECK(length(owner) <= 80)",
        ),
        (
            "stage",
            "TEXT NOT NULL DEFAULT 'todo'
            CHECK(stage IN ('todo','working','review','revise','approved','integrated'))",
        ),
        (
            "revision",
            "INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 999999)",
        ),
    ] {
        let exists: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('models') WHERE name=?1 COLLATE NOCASE)",
            [name], |row| row.get(0),
        ).map_err(db_err)?;
        if !exists {
            tx.execute_batch(&format!(
                "ALTER TABLE models ADD COLUMN {name} {definition};"
            ))
            .map_err(db_err)?;
        }
    }
    // Early previews treated overlapping directories as offline when just one
    // source disappeared. The final schema requires every source to be offline.
    tx.execute_batch(
        "DROP VIEW IF EXISTS offline_models;
        CREATE VIEW offline_models AS
        SELECT fm.model_id FROM folders f JOIN folder_models fm ON fm.folder_id=f.id
        GROUP BY fm.model_id HAVING MIN(f.offline)=1;",
    )
    .map_err(db_err)
}

#[cfg(test)]
pub fn init(home: &Path) -> Result<()> {
    init_library(
        home,
        Some(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../assets/demo.json")),
    )
}

#[cfg(test)]
pub fn init_library(home: &Path, template: Option<&Path>) -> Result<()> {
    init_templates(home, template.as_slice())
}
pub fn init_templates(home: &Path, templates: &[&Path]) -> Result<()> {
    fs::create_dir_all(home).map_err(|e| e.to_string())?;
    let mut c = db(home)?;
    // Never change the journal mode or tables of a newer installation.
    let prior = schema_version(&c)?;
    // Early history builds may already have child rows. Keep them in place while
    // the version table is rebuilt, then validate the complete graph before commit.
    let rebuild = matches!(prior, 7 | 8);
    if rebuild {
        c.pragma_update(None, "foreign_keys", false)
            .map_err(db_err)?;
    }
    c.execute_batch("PRAGMA journal_mode=WAL;")
        .map_err(db_err)?;
    fs::create_dir_all(home.join("Thumbnails")).map_err(|e| e.to_string())?;

    // Check again after acquiring the write lock. Two concurrent first runs must seed only once.
    let tx = c
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let current = schema_version(&tx)?;
    if current > 0 && current < SCHEMA_VERSION {
        backup_index(home, current)?;
    }
    if current < 1 {
        tx.execute_batch(include_str!("../migrations/001_initial.sql"))
            .map_err(db_err)?;
    }
    if current < 2 {
        tx.execute_batch(include_str!("../migrations/002_workspace.sql"))
            .map_err(db_err)?;
    }
    if current < 3 {
        if current == 2 {
            upgrade_preview(&tx)?;
        }
        tx.pragma_update(None, "user_version", 3).map_err(db_err)?;
    }
    if current < 4 {
        tx.execute_batch(include_str!("../migrations/004_assets.sql"))
            .map_err(db_err)?;
        tx.pragma_update(None, "user_version", 4).map_err(db_err)?;
    }
    if current < 5 {
        let has_mode: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('projects') WHERE name='workflow')",
                [],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if !has_mode {
            tx.execute_batch(include_str!("../migrations/005_workflow.sql"))
                .map_err(db_err)?;
        }
        tx.pragma_update(None, "user_version", 5).map_err(db_err)?;
    }
    if current < 6 {
        tx.execute_batch(include_str!("../migrations/006_classifications.sql"))
            .map_err(db_err)?;
        tx.pragma_update(None, "user_version", 6).map_err(db_err)?;
    }
    if current < 7 {
        tx.execute_batch(include_str!("../migrations/007_history.sql"))
            .map_err(db_err)?;
        tx.pragma_update(None, "user_version", 7).map_err(db_err)?;
    }
    if current < 8 {
        tx.execute_batch(include_str!("../migrations/008_library.sql"))
            .map_err(db_err)?;
        tx.pragma_update(None, "user_version", 8).map_err(db_err)?;
    }
    if current < 9 {
        tx.execute_batch(include_str!("../migrations/009_personal.sql"))
            .map_err(db_err)?;
        if tx
            .prepare("PRAGMA foreign_key_check")
            .map_err(db_err)?
            .exists([])
            .map_err(db_err)?
        {
            return Err(tr("升级时发现文件关系不完整，已取消并保留原索引", "File links are incomplete. The upgrade was canceled and the original index was kept.").into());
        }
        tx.pragma_update(None, "user_version", 9).map_err(db_err)?;
    }
    if current < 10 {
        tx.execute_batch(include_str!("../migrations/010_relink_checks.sql"))
            .map_err(db_err)?;
        tx.pragma_update(None, "user_version", 10).map_err(db_err)?;
    }
    for path in templates {
        if current < 3 {
            crate::samples::seed(&tx, home, path, current == 0)?;
        }
    }
    tx.commit().map_err(db_err)?;
    if rebuild {
        c.pragma_update(None, "foreign_keys", true)
            .map_err(db_err)?;
    }
    Ok(())
}
