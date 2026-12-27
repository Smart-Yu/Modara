use crate::audit::audit;
use crate::catalog::*;
use crate::database::{db, init};
use std::{fs, path::PathBuf};
struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Sandbox {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let seq = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("forma-test-{}-{nonce}-{seq}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Sandbox(path)
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn directory_index_tracks_changes_without_altering_the_source() {
    let s = Sandbox::new();
    let home = s.0.join("索引");
    init(&home).unwrap();
    let source = s.0.join("新建 测试项目");
    fs::create_dir(&source).unwrap();
    let model = source.join("test.stl");
    fs::write(&model, b"mesh").unwrap();
    connect(&home, vec![source.clone()], None).unwrap();
    connect(&home, vec![source.clone()], None).unwrap();
    let c = db(&home).unwrap();
    assert_eq!(projects(&c).unwrap().len(), 2);
    let (id, pid): (i64, i64) = c
        .query_row(
            "SELECT id,project_id FROM models WHERE name='test'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    edit(&home, id, "新模型".into(), vec!["壁灯".into()], true, 123).unwrap();
    fs::write(&model, b"mesh-2").unwrap();
    refresh(&home, Some(pid)).unwrap();
    let status = || {
        c.query_row(
            "SELECT name,bytes,favorite,missing,tags FROM models WHERE id=?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, bool>(3)?,
                    r.get::<_, String>(4)?,
                ))
            },
        )
        .unwrap()
    };
    assert_eq!(
        status(),
        ("新模型".into(), 6, true, false, "[\"壁灯\"]".into())
    );
    let moved = source.join("test.tmp");
    fs::rename(&model, &moved).unwrap();
    refresh(&home, None).unwrap();
    assert!(status().3);
    fs::rename(moved, &model).unwrap();
    refresh(&home, None).unwrap();
    assert!(!status().3);
    change_project(&home, Some(pid), String::new(), true, None).unwrap();
    assert_eq!(fs::read(&model).unwrap(), b"mesh-2");
    assert!(lookup(&home, id).is_err());
    assert_eq!(projects(&c).unwrap().len(), 1);
}

#[test]
fn audit_compares_content_and_ignores_shared_references() {
    let root = Sandbox::new();
    let home = root.0.join("本地库");
    init(&home).unwrap();
    let dir = root.0.join("fixture");
    fs::create_dir(&dir).unwrap();
    fs::write(dir.join("a.glb"), b"equal").unwrap();
    fs::write(dir.join("b.glb"), b"equal").unwrap();
    fs::write(dir.join("c.glb"), b"other").unwrap();
    fs::write(dir.join("d.gltf"), br#"{"buffers":[{"uri":"model.bin"}]}"#).unwrap();
    connect(&home, vec![dir.clone()], None).unwrap();
    connect(&home, vec![dir.join("a.glb")], None).unwrap();
    let result = audit(&home, None).unwrap();
    assert_eq!(result.files, 19);
    assert_eq!(result.duplicates.len(), 1);
    assert_eq!(result.duplicates[0].len(), 2);
    assert_eq!(result.dependencies.len(), 1);
}
#[test]
fn samples_and_individual_files_are_persistent() {
    let s = Sandbox::new();
    let home = s.0.join("库");
    init(&home).unwrap();
    let c = db(&home).unwrap();
    let size = || {
        c.query_row("SELECT count(*) FROM models", [], |r| r.get::<_, usize>(0))
            .unwrap()
    };
    assert_eq!(size(), 15);
    let p = s.0.join("x.glb");
    fs::write(&p, b"hello").unwrap();
    change_project(&home, None, "工作项目".into(), false, None).unwrap();
    let id = projects(&c).unwrap()[0].id;
    connect(&home, vec![p.clone(), p.clone()], Some(id)).unwrap();
    init(&home).unwrap();
    refresh(&home, None).unwrap();
    assert_eq!(size(), 16);
    let saved = c
        .query_row("SELECT id FROM models WHERE project_id=?1", [id], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap();
    assert_eq!(
        current_file(&home, saved).unwrap().canonicalize().unwrap(),
        p.canonicalize().unwrap()
    );
    assert!(fs::read(current_file(&home, 1).unwrap())
        .unwrap()
        .starts_with(b"glTF"));
    let (_, t, b) = lookup(&home, 1).unwrap();
    assert!(thumbnail(&home, 1, t, b).exists());
}

#[test]
fn legacy_v1_preserves_user_metadata_without_restoring_removed_samples() {
    let s = Sandbox::new();
    let home = &s.0;
    let c = db(home).unwrap();
    c.execute_batch(include_str!("../migrations/001_initial.sql"))
        .unwrap();
    c.execute_batch(
        "PRAGMA user_version=1;
        INSERT INTO projects(id,name,root) VALUES (41,'旧项目','');
        INSERT INTO models(project_id,name,path,relative,format,bytes,mtime,favorite,viewed,tags)
        VALUES(41,'我的茶杯','cup.glb','cup.glb','glb',100,10,1,123,'[\"器皿\"]');",
    )
    .unwrap();
    drop(c);
    init(home).unwrap();
    let c = db(home).unwrap();
    assert_eq!(projects(&c).unwrap().len(), 1);
    assert_eq!(projects(&c).unwrap()[0].id, 41);
    let model = c
        .query_row(
            "SELECT name,tags,favorite,viewed FROM models WHERE project_id=41",
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            },
        )
        .unwrap();
    assert_eq!(model, ("我的茶杯".into(), "[\"器皿\"]".into(), true, 123));
    assert!(!home.join("示例项目").exists());
}

#[test]
fn future_database_is_not_downgraded() {
    let s = Sandbox::new();
    let home = &s.0;
    db(home)
        .unwrap()
        .execute_batch("PRAGMA user_version=99;")
        .unwrap();
    assert!(init(home).unwrap_err().contains("99"));
    let c = db(home).unwrap();
    assert_eq!(
        c.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap(),
        99
    );
    assert_eq!(
        c.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn failed_seed_rolls_back_and_can_retry() {
    let s = Sandbox::new();
    let home = &s.0;
    let blocked = home.join("示例项目");
    fs::write(&blocked, b"already exists").unwrap();
    assert!(init(home).is_err());
    let c = db(home).unwrap();
    assert_eq!(
        c.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(c.prepare("SELECT * FROM projects").is_err());
    drop(c);
    assert_eq!(fs::read(&blocked).unwrap(), b"already exists");
    fs::rename(blocked, home.join("saved.txt")).unwrap();
    init(home).unwrap();
    assert_eq!(projects(&db(home).unwrap()).unwrap().len(), 1);
}

#[test]
fn remove_reference_only_removes_manual_links() {
    let s = Sandbox::new();
    let home = s.0.join("库");
    init(&home).unwrap();
    let model = s.0.join("asset.glb");
    fs::write(&model, b"untouched").unwrap();
    connect(&home, vec![model.clone()], None).unwrap();
    let c = db(&home).unwrap();
    let link = c
        .query_row("SELECT id FROM models WHERE name='asset'", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap();
    assert!(remove_reference(&home, 1).is_err());
    assert!(lookup(&home, 1).is_ok());
    remove_reference(&home, link).unwrap();
    assert!(lookup(&home, link).is_err());
    assert_eq!(fs::read(model).unwrap(), b"untouched");
}

fn user_project(home: &std::path::Path, name: &str) -> i64 {
    let catalog = change_project(home, None, name.to_string(), false, None).unwrap();
    serde_json::to_value(catalog).unwrap()["activeId"]
        .as_i64()
        .unwrap()
}

fn records(home: &std::path::Path, pid: i64) -> Vec<serde_json::Value> {
    let snapshot = serde_json::to_value(read(home, None, 0).unwrap()).unwrap();
    snapshot["models"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["projectId"] == pid)
        .cloned()
        .collect()
}

#[test]
fn v1_wal_backup_rolls_back_a_failed_upgrade_and_retries() {
    let s = Sandbox::new();
    let home = &s.0;
    let c = db(home).unwrap();
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
        .unwrap();
    c.execute_batch(include_str!("../migrations/001_initial.sql"))
        .unwrap();
    c.execute_batch(
        "PRAGMA user_version=1;
        INSERT INTO projects(id,name,root,offline) VALUES (72,'外置盘','F:/工程',1);
        INSERT INTO models(project_id,name,path,relative,format,bytes,mtime,tags,missing)
        VALUES(72,'交付件','F:/工程/a.glb','a.glb','glb',394,10,'[]',1);
        CREATE TABLE folders(unexpected INTEGER);",
    )
    .unwrap();
    assert!(init(home).is_err());
    assert!(c.prepare("SELECT status FROM projects").is_err());
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    c.execute_batch("ALTER TABLE folders RENAME TO legacy_folders;")
        .unwrap();
    init(home).unwrap();
    init(home).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        crate::database::SCHEMA_VERSION
    );
    let copies = fs::read_dir(home.join("Backups"))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(copies.len(), 2);
    for backup in copies {
        let copy = rusqlite::Connection::open(backup.path()).unwrap();
        assert_eq!(
            copy.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            copy.query_row("SELECT name FROM models WHERE project_id=72", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "交付件"
        );
    }
    let p = projects(&c).unwrap();
    assert_eq!(p.len(), 1);
    assert_eq!(p[0].folders[0].path, "F:/工程");
    assert!(p[0].folders[0].offline);
    let rows = records(home, 72);
    assert_eq!(rows[0]["offline"], true);
    assert_eq!(rows[0]["missing"], false);
    assert_eq!(rows[0]["manual"], false);
    assert_eq!(
        c.query_row("SELECT missing FROM models WHERE project_id=72", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap(),
        1
    );
}

#[test]
fn connected_roots_overlap_and_coexist_with_individual_files() {
    let s = Sandbox::new();
    let home = s.0.join("库");
    init(&home).unwrap();
    let pid = user_project(&home, "客厅");
    let other = user_project(&home, "同一原件的另一个项目");
    let parent = s.0.join("工程");
    let child = parent.join("交付");
    let manual = s.0.join("单独文件.stl");
    let asset = child.join("样板间.glb");
    fs::create_dir_all(&child).unwrap();
    fs::write(&asset, b"v1").unwrap();
    fs::write(&manual, b"manual").unwrap();
    connect(
        &home,
        vec![parent.clone(), child.clone(), manual.clone()],
        Some(pid),
    )
    .unwrap();
    connect(&home, vec![child.clone()], Some(pid)).unwrap();
    connect(&home, vec![child.clone()], Some(other)).unwrap();
    let all = projects(&db(&home).unwrap()).unwrap();
    let p = all.iter().find(|p| p.id == pid).unwrap();
    assert_eq!(p.folders.len(), 2);
    let a = &p.folders[0].path;
    let b = &p.folders[1].path;
    assert_eq!(p.root, *a);
    assert!(project_root(&home, pid, Some(b)).is_ok());
    assert!(project_root(&home, other, Some(a)).is_err());
    // A second, reachable directory still supplies this model.
    db(&home)
        .unwrap()
        .execute(
            "UPDATE folders SET offline=1 WHERE project_id=?1 AND path=?2",
            rusqlite::params![pid, b],
        )
        .unwrap();
    assert!(records(&home, pid).iter().all(|r| r["offline"] == false));
    let rows = records(&home, pid);
    assert_eq!(rows.len(), 2);
    let row = rows.iter().find(|r| r["name"] == "样板间").unwrap();
    assert_eq!(row["manual"], false);
    let id = row["id"].as_i64().unwrap();
    assert!(remove_reference(&home, id).is_err());
    edit(&home, id, "改名".into(), vec!["酒店".into()], true, 5).unwrap();
    disconnect(&home, pid, b, false).unwrap();
    assert_eq!(records(&home, pid).len(), 2);
    fs::write(&asset, b"v2 large").unwrap();
    refresh(&home, Some(pid)).unwrap();
    let rows = records(&home, pid);
    let row = rows.iter().find(|row| row["id"] == id).unwrap();
    assert_eq!(row["bytes"], 8);
    assert_eq!(row["favorite"], true);
    assert_eq!(row["tags"][0], "酒店");
    assert_eq!(row["name"], "改名");
    assert_eq!(row["manual"], false);
    disconnect(&home, pid, a, true).unwrap();
    assert!(records(&home, pid).iter().all(|row| row["manual"] == true));
    connect(&home, vec![parent.clone()], Some(pid)).unwrap();
    disconnect(&home, pid, a, false).unwrap();
    let retained = records(&home, pid);
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0]["name"], "单独文件");
    assert_eq!(records(&home, other)[0]["name"], "样板间");
    assert_eq!(fs::read(asset).unwrap(), b"v2 large");
    assert_eq!(fs::read(manual).unwrap(), b"manual");
}

#[test]
fn unavailable_folder_is_distinct_from_a_missing_file_in_a_second_folder() {
    let s = Sandbox::new();
    let home = s.0.join("库");
    init(&home).unwrap();
    let pid = user_project(&home, "测试项目");
    let external = s.0.join("移动硬盘");
    let unplugged = s.0.join("断开");
    let local = s.0.join("本机");
    for dir in [&external, &local] {
        fs::create_dir(dir).unwrap();
        fs::write(dir.join("同名.glb"), b"content").unwrap();
    }
    connect(&home, vec![external.clone(), local.clone()], Some(pid)).unwrap();
    let p = &projects(&db(&home).unwrap()).unwrap()[0];
    let label = &p.folders[0].path;
    fs::rename(&external, &unplugged).unwrap();
    fs::rename(local.join("同名.glb"), local.join("临时.bak")).unwrap();
    refresh(&home, Some(pid)).unwrap();
    let models = records(&home, pid);
    assert_eq!(models.len(), 2);
    for m in models {
        let offline = m["path"].as_str().unwrap().starts_with(label);
        assert_eq!(m["offline"], offline);
        assert_eq!(m["missing"], !offline);
    }
    let report = audit(&home, Some(pid)).unwrap();
    assert_eq!(report.files, 1);
    assert_eq!(report.missing.len(), 1);
    fs::rename(&unplugged, &external).unwrap();
    fs::rename(local.join("临时.bak"), local.join("同名.glb")).unwrap();
    refresh(&home, Some(pid)).unwrap();
    let models = records(&home, pid);
    assert_eq!(models.len(), 2);
    assert!(models
        .iter()
        .all(|m| m["offline"] == false && m["missing"] == false));
}

#[test]
fn archive_stops_scans_and_restore_preserves_user_metadata() {
    let s = Sandbox::new();
    let home = s.0.join("库");
    init(&home).unwrap();
    let sample_count = audit(&home, None).unwrap().files;
    let pid = user_project(&home, "客房");
    let root = s.0.join("交付件");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("床.obj"), b"v").unwrap();
    connect(&home, vec![root.clone()], Some(pid)).unwrap();
    let initial = records(&home, pid);
    let id = initial[0]["id"].as_i64().unwrap();
    edit(&home, id, "双人床".into(), vec!["家具".into()], true, 10).unwrap();
    touch_project(&home, pid, 1234).unwrap();
    touch_project(&home, pid, 100).unwrap();
    assert!(update_project_info(&home, pid, "invalid", "", false, None).is_err());
    assert_eq!(watch_roots(&home).unwrap().len(), 2);
    update_project_info(&home, pid, "review", "  等待确认  ", true, None).unwrap();
    init(&home).unwrap();
    assert_eq!(watch_roots(&home).unwrap().len(), 1);
    assert_eq!(audit(&home, None).unwrap().files, sample_count);
    fs::write(root.join("柜子.obj"), b"v").unwrap();
    touch_project(&home, pid, 99999).unwrap();
    assert!(connect(&home, vec![root], Some(pid)).is_err());
    refresh(&home, None).unwrap();
    assert_eq!(records(&home, pid).len(), 1);
    let snapshot = serde_json::to_value(read(&home, None, 0).unwrap()).unwrap();
    let archived = &snapshot["projects"][0];
    assert_eq!(archived["status"], "review");
    assert_eq!(archived["openedAt"], 1234);
    assert_eq!(archived["description"], "等待确认");
    assert_eq!(archived["archived"], true);
    update_project_info(&home, pid, "review", "等待确认", false, None).unwrap();
    assert_eq!(watch_roots(&home).unwrap().len(), 2);
    let models = records(&home, pid);
    assert_eq!(models.len(), 2);
    assert!(models
        .iter()
        .any(|m| m["id"] == id && m["favorite"] == true && m["tags"][0] == "家具"));
    assert_eq!(
        audit(&home, None).unwrap().files,
        sample_count + models.len()
    );
}

#[test]
fn batch_favorites_are_atomic_and_never_overwrite_other_metadata() {
    let s = Sandbox::new();
    let home = &s.0;
    init(home).unwrap();
    let pid = user_project(home, "项目甲");
    let other = user_project(home, "项目乙");
    let path = s.0.join("家具.glb");
    fs::write(&path, b"original").unwrap();
    for project in [pid, other] {
        connect(home, vec![path.clone()], Some(project)).unwrap();
    }
    let first = records(home, pid)[0]["id"].as_i64().unwrap();
    let second = records(home, other)[0]["id"].as_i64().unwrap();
    edit(
        home,
        first,
        "个人名称".into(),
        vec!["办公室".into(), "已定稿".into()],
        false,
        123,
    )
    .unwrap();
    let mut expected = records(home, pid);
    expected[0]["favorite"] = serde_json::json!(true);
    set_favorites(home, &[first, second, first], true).unwrap();
    set_favorites(home, &[first, second], true).unwrap();
    assert_eq!(records(home, pid), expected);
    assert_eq!(records(home, other)[0]["favorite"], true);
    assert!(set_favorites(home, &[first, 999999], false).is_err());
    assert_eq!(records(home, pid), expected);
    update_project_info(home, other, "active", "", true, None).unwrap();
    assert!(set_favorites(home, &[first, second], false).is_err());
    assert_eq!(records(home, pid), expected);
    set_favorites(home, &[first], false).unwrap();
    expected[0]["favorite"] = serde_json::json!(false);
    assert_eq!(records(home, pid), expected);
    assert_eq!(records(home, other)[0]["favorite"], true);
    assert_eq!(fs::read(path).unwrap(), b"original");
}

fn preview_library(home: &std::path::Path, version: i64, demo: bool) -> rusqlite::Connection {
    let c = db(home).unwrap();
    c.execute_batch(include_str!("../migrations/001_initial.sql"))
        .unwrap();
    c.execute(
        "INSERT INTO projects(id,name,root,demo) VALUES(84,'原项目','',?1)",
        [demo],
    )
    .unwrap();
    c.execute_batch("INSERT INTO models(id,project_id,name,path,relative,format,bytes,mtime,favorite,tags,viewed)
        VALUES(102,84,'旧模型','桌子.glb','桌子.glb','glb',18,2,1,'[\"家具\"]',123);").unwrap();
    if version == 2 {
        c.execute_batch(include_str!("../migrations/002_workspace.sql"))
            .unwrap();
    }
    c.pragma_update(None, "user_version", version).unwrap();
    c
}

#[test]
fn existing_demo_libraries_get_one_game_project_with_linked_models_on_upgrade() {
    for version in [1, 2] {
        let fixture = Sandbox::new();
        let home = &fixture.0;
        let c = preview_library(home, version, true);
        if version == 2 {
            c.execute_batch(
                "ALTER TABLE models DROP COLUMN owner;
                ALTER TABLE models DROP COLUMN stage;
                ALTER TABLE models DROP COLUMN revision;",
            )
            .unwrap();
        }
        init(home).unwrap();
        init(home).unwrap();
        assert_eq!(
            c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            crate::database::SCHEMA_VERSION
        );
        let projects_before = projects(&c).unwrap();
        assert_eq!(projects_before.len(), 2);
        let original = &records(home, 84)[0];
        assert_eq!(original["name"], "旧模型");
        assert_eq!(original["favorite"], true);
        assert_eq!(original["tags"][0], "家具");
        assert_eq!(original["viewed"], 123);
        assert!(
            original.get("owner").is_none()
                && original.get("revision").is_none()
                && original.get("stage").is_none()
        );
        let game = projects_before.iter().find(|p| p.id != 84).unwrap();
        assert_eq!(game.folders.len(), 1);
        let models = records(home, game.id);
        let template: serde_json::Value =
            serde_json::from_str(include_str!("../../assets/demo.json")).unwrap();
        let expected: usize = template["assets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["files"].as_array().unwrap().len())
            .sum();
        assert_eq!(models.len(), expected);
        assert!(models.iter().all(|m| m["manual"] == false));
        assert!(models.iter().all(|m| m.get("stage").is_none()));
        let backups = fs::read_dir(home.join("Backups"))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(backups.len(), 1);
        assert!(backups[0]
            .file_name()
            .to_string_lossy()
            .starts_with(&format!("forma-v{version}-")));
        let before = rusqlite::Connection::open(backups[0].path()).unwrap();
        assert_eq!(
            before
                .query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            version
        );
        assert_eq!(
            before
                .query_row("SELECT count(*) FROM projects", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(before.prepare("SELECT stage FROM models").is_err());
        change_project(home, Some(game.id), String::new(), true, None).unwrap();
        init(home).unwrap();
        assert_eq!(projects(&c).unwrap().len(), 1);
    }
}

#[test]
fn partial_v2_keeps_original_backup_and_does_not_recreate_removed_samples() {
    let fixture = Sandbox::new();
    let home = &fixture.0;
    let c = preview_library(home, 2, false);
    c.execute_batch(
        "ALTER TABLE models DROP COLUMN stage;
        UPDATE models SET owner='原负责人',revision=7;
        UPDATE projects SET status='review', description='保留项目说明',opened_at=678;",
    )
    .unwrap();
    init(home).unwrap();
    let model = &records(home, 84)[0];
    assert!(model.get("owner").is_none());
    assert_eq!(
        rusqlite::Connection::open(
            fs::read_dir(home.join("Backups"))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path()
        )
        .unwrap()
        .query_row("SELECT revision FROM models LIMIT 1", [], |r| r
            .get::<_, i64>(0))
        .unwrap(),
        7
    );
    let project = &serde_json::to_value(projects(&c).unwrap()).unwrap()[0];
    assert_eq!(project["status"], "review");
    assert_eq!(project["openedAt"], 678);
    assert_eq!(project["description"], "保留项目说明");
    assert!(!home.join("示例项目").exists());
}

#[test]
fn complete_v2_preserves_renamed_game_project_and_personal_metadata() {
    let fixture = Sandbox::new();
    let home = &fixture.0;
    let c = preview_library(home, 2, true);
    let template: serde_json::Value =
        serde_json::from_str(include_str!("../../assets/demo.json")).unwrap();
    let root = home
        .join("示例项目")
        .join(template["name"].as_str().unwrap());
    c.execute("UPDATE projects SET root=?1,name='更名后的游戏示例',description='自己填写的说明',archived=1",[root.to_string_lossy()]).unwrap();
    c.execute_batch("UPDATE models SET owner='原负责人',stage='integrated',revision=17;")
        .unwrap();
    init(home).unwrap();
    let list = serde_json::to_value(projects(&c).unwrap()).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["name"], "更名后的游戏示例");
    assert_eq!(list[0]["description"], "自己填写的说明");
    assert_eq!(list[0]["archived"], true);
    let model = &records(home, 84)[0];
    assert_eq!(model["tags"], serde_json::json!(["家具"]));
    assert_eq!(model["favorite"], true);
    assert!(c.prepare("SELECT owner FROM models").is_err());
}

#[test]
fn empty_preview_remains_empty() {
    let fixture = Sandbox::new();
    let home = &fixture.0;
    let c = preview_library(home, 2, false);
    c.execute_batch("DELETE FROM projects;").unwrap();
    init(home).unwrap();
    assert!(projects(&c).unwrap().is_empty());
    assert!(!home.join("示例项目").exists());
}

#[test]
fn failed_preview_upgrade_rolls_back_columns_and_can_retry() {
    let fixture = Sandbox::new();
    let home = &fixture.0;
    let c = preview_library(home, 2, true);
    c.execute_batch("ALTER TABLE models DROP COLUMN stage; UPDATE models SET owner='保留';")
        .unwrap();
    let blocked = home.join("示例项目");
    fs::write(&blocked, b"existing file").unwrap();
    assert!(init(home).is_err());
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert!(c.prepare("SELECT stage FROM models").is_err());
    assert_eq!(fs::read(&blocked).unwrap(), b"existing file");
    fs::rename(blocked, home.join("saved.txt")).unwrap();
    init(home).unwrap();
    assert!(records(home, 84)[0].get("owner").is_none());
    assert_eq!(
        rusqlite::Connection::open(
            fs::read_dir(home.join("Backups"))
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path()
        )
        .unwrap()
        .query_row("SELECT owner FROM models LIMIT 1", [], |r| r
            .get::<_, String>(0))
        .unwrap(),
        "保留"
    );
    assert_eq!(projects(&c).unwrap().len(), 2);
}

#[test]
fn import_uses_chosen_mode_only_for_new_projects() {
    let s = Sandbox::new();
    let home = s.0.join("工作台");
    crate::database::init_library(&home, None).unwrap();
    let path = s.0.join("随机名");
    fs::create_dir(&path).unwrap();
    fs::write(path.join("prop.obj"), b"mesh").unwrap();
    let import = |mode: &str| connect_with_workflow(&home, vec![path.clone()], None, mode);
    assert!(import("invalid").is_err());
    import("architecture").unwrap();
    import("character").unwrap();
    let conn = db(&home).unwrap();
    let current = || {
        conn.query_row("SELECT workflow FROM projects", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
    };
    assert_eq!(current(), "architecture");
    let id = projects(&conn).unwrap()[0].id;
    update_project_info(&home, id, "active", "", false, Some("character")).unwrap();
    assert_eq!(current(), "character");
    assert_eq!(projects(&conn).unwrap().len(), 1);
}

#[test]
fn relink_checks_upgrade_existing_personal_libraries_once() {
    let fixture = Sandbox::new();
    let home = &fixture.0;
    init(home).unwrap();
    let c = db(home).unwrap();
    c.execute_batch("DROP TABLE IF EXISTS relink_checks; PRAGMA user_version=9;")
        .unwrap();
    let original: String = c
        .query_row("SELECT uid FROM library_identity", [], |r| r.get(0))
        .unwrap();
    init(home).unwrap();
    init(home).unwrap();
    assert!(c.prepare("SELECT file_id FROM relink_checks").is_ok());
    assert_eq!(
        c.query_row("SELECT uid FROM library_identity", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        original
    );
    assert!(c
        .execute("INSERT INTO relink_checks(file_id) VALUES (9999999)", [])
        .is_err());
    assert_eq!(fs::read_dir(home.join("Backups")).unwrap().count(), 1);
}

#[test]
fn library_size_excludes_linked_sources_and_cleans_only_obsolete_cache_entries() {
    use crate::storage::{clean, usage};
    let s = Sandbox::new();
    let home = s.0.join("Forma-data");
    crate::database::init_templates(&home, &[]).unwrap();
    let source = s.0.join("original.glb");
    fs::write(&source, b"external").unwrap();
    connect(&home, vec![source.clone()], None).unwrap();
    let db = db(&home).unwrap();
    let (id, time, size) = db
        .query_row("SELECT id,mtime,bytes FROM models", [], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
            ))
        })
        .unwrap();
    let cover = thumbnail(&home, id, time, size);
    let expired = thumbnail(&home, id, 1, 10);
    let copy = home.join("Projects/P1/demo.glb");
    let object = home.join("Objects/keep");
    let archive = home.join("Deliveries/export/asset.glb");
    let unrelated = home.join("Thumbnails/notes.txt");
    let disguised = home.join("Thumbnails/123-1-10.cover");
    let nested = home.join("Thumbnails/custom/99-1-10.cover");
    let preview = home.join("Previews/blend-999-1-10.glb");
    let current = home.join(format!("Previews/blend-{id}-{time}-{size}.glb"));
    let webp = b"RIFF\x04\0\0\0WEBP";
    let glb = b"glTF\x02\0\0\0\x0c\0\0\0";
    for path in [
        &copy, &object, &archive, &unrelated, &disguised, &nested, &preview, &current,
    ] {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"keep").unwrap();
    }
    for path in [&cover, &expired, &nested] {
        fs::write(path, webp).unwrap();
    }
    for path in [&current, &preview] {
        fs::write(path, glb).unwrap();
    }
    let before = usage(&home).unwrap();
    assert!(before.portable);
    assert_eq!(
        (before.managed, before.versions, before.deliveries),
        (4, 4, 4)
    );
    assert_eq!((before.stale_count, before.stale_bytes), (2, 24));
    assert!(clean(&home, "other").is_err());
    assert!(expired.exists());
    clean(&home, &before.token).unwrap();
    assert!(!expired.exists() && !preview.exists());
    for path in [
        &cover, &current, &copy, &object, &archive, &unrelated, &disguised, &nested, &source,
    ] {
        assert!(path.exists(), "{path:?}");
    }
    assert_eq!(fs::read(&source).unwrap(), b"external");
    assert_eq!(usage(&home).unwrap().stale_count, 0);
}

#[test]
fn cache_clean_requires_the_same_preview_and_never_follows_another_directory() {
    use crate::storage::{clean, usage};
    let s = Sandbox::new();
    let home = s.0.join("Library");
    crate::database::init_templates(&home, &[]).unwrap();
    let path = thumbnail(&home, 7, 1, 2);
    let image = b"RIFF\x04\0\0\0WEBP";
    fs::write(&path, image).unwrap();
    let state = usage(&home).unwrap();
    assert!(!state.portable);
    let renamed = thumbnail(&home, 8, 1, 2);
    fs::rename(&path, &renamed).unwrap();
    assert!(clean(&home, &state.token).is_err());
    assert_eq!(fs::read(&renamed).unwrap(), image);
    #[cfg(unix)]
    {
        let other = s.0.join("originals");
        fs::create_dir(&other).unwrap();
        let source = other.join("blend-7-1-1.glb");
        fs::write(&source, b"glTF\x02\0\0\0\x0c\0\0\0").unwrap();
        std::os::unix::fs::symlink(&other, home.join("Previews")).unwrap();
        let current = usage(&home).unwrap();
        assert_eq!(current.stale_count, 1);
        let _ = clean(&home, &current.token);
        assert!(source.exists());
    }
}

#[test]
fn unchanged_folder_refresh_avoids_inserts_and_only_changed_rows_move() {
    let s = Sandbox::new();
    let home = s.0.join("library");
    crate::database::init_templates(&home, &[]).unwrap();
    let folder = s.0.join("assets");
    fs::create_dir(&folder).unwrap();
    let model = folder.join("model.obj");
    let material = folder.join("color.mtl");
    fs::write(&model, b"one").unwrap();
    fs::write(&material, b"two").unwrap();
    connect(&home, vec![folder.clone()], None).unwrap();
    let c = db(&home).unwrap();
    c.execute_batch(
        "UPDATE models SET name='手工名称',favorite=1 WHERE format='obj';
         CREATE TRIGGER verify_no_redundant_insert BEFORE INSERT ON models
         WHEN EXISTS(SELECT 1 FROM models m WHERE m.path=NEW.path AND m.project_id=NEW.project_id
                     AND m.mtime=NEW.mtime AND m.bytes=NEW.bytes AND m.missing=0)
         BEGIN SELECT RAISE(ABORT,'unexpected write of unchanged metadata'); END;",
    )
    .unwrap();
    refresh(&home, None).unwrap();
    let row = || {
        c.query_row(
            "SELECT id,name,favorite,bytes,missing FROM models WHERE format='obj' AND favorite=1",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, bool>(4)?,
                ))
            },
        )
        .unwrap()
    };
    let id = row().0;
    assert_eq!(row(), (id, "手工名称".into(), true, 3, false));
    fs::write(&model, b"updated").unwrap();
    fs::write(folder.join("new.obj"), b"new").unwrap();
    refresh(&home, None).unwrap();
    assert_eq!(row(), (id, "手工名称".into(), true, 7, false));
    assert_eq!(
        c.query_row("SELECT count(*) FROM folder_models", [], |r| r
            .get::<_, usize>(0))
            .unwrap(),
        3
    );
    fs::remove_file(&model).unwrap();
    refresh(&home, None).unwrap();
    assert!(row().4);
    fs::write(&model, b"updated").unwrap();
    refresh(&home, None).unwrap();
    assert_eq!(row(), (id, "手工名称".into(), true, 7, false));
}

#[test]
fn changing_language_preserves_the_catalog_and_only_localizes_audit_messages() {
    let s = Sandbox::new();
    let home = s.0.join("本地索引读写失败");
    crate::database::init_templates(&home, &[]).unwrap();
    let dir = s.0.join("未知的工作模式");
    fs::create_dir(&dir).unwrap();
    let model = dir.join("项目不存在.gltf");
    let original = r#"{"buffers":[{"uri":"../outside.bin"},{"uri":"无法读取文件.bin"}]}"#;
    fs::write(&model, original).unwrap();
    connect_with_workflow(&home, vec![dir], None, "game").unwrap();
    let id = db(&home)
        .unwrap()
        .query_row("SELECT id FROM models WHERE format='gltf'", [], |r| {
            r.get(0)
        })
        .unwrap();
    edit(
        &home,
        id,
        "项目不存在".into(),
        vec!["无效的请求".into()],
        true,
        42,
    )
    .unwrap();
    classify(&home, id, "game", Some("家具")).unwrap();

    let snapshot = || serde_json::to_value(read(&home, None, 0).unwrap()).unwrap();
    let before = snapshot();
    assert_eq!(before["models"][0]["classification"], "家具");
    assert_eq!(before["models"][0]["tags"][0], "无效的请求");
    assert_eq!(before["projects"][0]["workflow"], "game");

    let issues = || audit(&home, None).unwrap().dependencies.remove(0).1;
    let zh = issues();
    crate::locale::with_language(true, || {
        assert_eq!(snapshot(), before);
        assert_eq!(
            crate::studio::cache_path(&home, id).unwrap_err(),
            "This action is only available for Blender projects."
        );
        let en = issues();
        assert_eq!(en.len(), 2);
        assert!(en.iter().any(|s| s == "无法读取文件.bin"));
        assert!(en
            .iter()
            .any(|s| s == "Skipped an external path, network resource or symbolic link."));
        let err = crate::history::save(&home, id, "无法读取文件").unwrap_err();
        assert!(err.starts_with("Fix these dependencies first"));
        assert!(err.contains("无法读取文件.bin"));
    });
    assert_eq!(issues(), zh);
    assert_eq!(snapshot(), before);
    assert_eq!(fs::read_to_string(model).unwrap(), original);
}

#[test]
fn loose_imports_preserve_project_identity_across_languages() {
    let sandbox = Sandbox::new();
    let home = sandbox.0.join("library");
    crate::database::init_library(&home, None).unwrap();
    let db = db(&home).unwrap();
    // A user-created project must never become the inbox just because its name matches.
    for name in ["单独导入", "Imported files"] {
        change_project(&home, None, name.into(), false, None).unwrap();
    }
    let add = |name: &str, english| {
        let file = sandbox.0.join(format!("{name}.obj"));
        fs::write(&file, b"v 1 2 3").unwrap();
        crate::locale::with_language(english, || connect(&home, vec![file], None)).unwrap();
        db.query_row(
            "SELECT p.id,p.name FROM models m JOIN projects p ON p.id=m.project_id WHERE m.name=?1",
            [name],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .unwrap()
    };
    let inbox = add("first", true);
    assert_eq!(inbox.1, "Imported files");
    assert_eq!(projects(&db).unwrap().len(), 3);
    crate::database::init_library(&home, None).unwrap();
    assert_eq!(add("second", false), inbox);
    change_project(&home, Some(inbox.0), "My work".into(), false, None).unwrap();
    let next = add("third", false);
    assert_ne!(next.0, inbox.0);
    assert_eq!(next.1, "单独导入");
    assert_eq!(projects(&db).unwrap().len(), 4);
    db.execute("UPDATE projects SET archived=1 WHERE id=?1", [next.0])
        .unwrap();
    let last = add("fourth", true);
    assert_ne!(last.0, next.0);
    let dir = sandbox.0.join("linked");
    fs::create_dir(&dir).unwrap();
    connect(&home, vec![dir], Some(last.0)).unwrap();
    assert_ne!(add("fifth", false).0, last.0);
    assert_eq!(projects(&db).unwrap().len(), 6);
}
