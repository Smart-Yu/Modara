use super::*;
use crate::{catalog, database};
use std::fs;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "md-history-{}-{}-{:?}",
            std::process::id(),
            nonce(),
            std::thread::current().id()
        ));
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn home(&self) -> PathBuf {
        self.0.join("Library")
    }
    fn studio(&self) -> (PathBuf, i64) {
        let h = self.home();
        let example = Path::new(env!("CARGO_MANIFEST_DIR")).join("../assets/studio.json");
        database::init_library(&h, Some(&example)).unwrap();
        let id = sql(&h, "SELECT -id FROM asset_groups");
        (h, id)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn sql(h: &Path, query: &str) -> i64 {
    db(h).unwrap().query_row(query, [], |r| r.get(0)).unwrap()
}
fn project(h: &Path, name: &str) -> i64 {
    catalog::change_project(h, None, name.into(), false, Some("general")).unwrap();
    sql(h, "SELECT MAX(id) FROM projects")
}
#[test]
fn migrate_v6_keeps_records_and_persistent_distinct_library_id() {
    let t = Temp::new();
    let h = t.home();
    fs::create_dir(&h).unwrap();
    let c = db(&h).unwrap();
    for stmt in [
        include_str!("../../migrations/001_initial.sql"),
        include_str!("../../migrations/002_workspace.sql"),
        include_str!("../../migrations/004_assets.sql"),
        include_str!("../../migrations/005_workflow.sql"),
        include_str!("../../migrations/006_classifications.sql"),
    ] {
        c.execute_batch(stmt).unwrap();
    }
    c.execute_batch("INSERT INTO projects(name,root) VALUES('保留项目','');PRAGMA user_version=6;")
        .unwrap();
    drop(c);
    database::init_library(&h, None).unwrap();
    let key = library_id(&db(&h).unwrap()).unwrap();
    assert_eq!(key.len(), 32);
    assert_eq!(sql(&h, "PRAGMA user_version"), database::SCHEMA_VERSION);
    assert_eq!(
        sql(&h, "SELECT COUNT(*) FROM projects WHERE name='保留项目'"),
        1
    );
    assert_eq!(fs::read_dir(h.join("Backups")).unwrap().count(), 1);
    database::init_library(&h, None).unwrap();
    assert_eq!(key, library_id(&db(&h).unwrap()).unwrap());
    let other = Temp::new();
    database::init_library(&other.home(), None).unwrap();
    assert_ne!(key, library_id(&db(&other.home()).unwrap()).unwrap());
}
#[test]
fn versions_go_directly_to_library_and_restore_independent_copies() {
    let t = Temp::new();
    let (h, id) = t.studio();
    let a = save(&h, id, "  首次提交 ").unwrap();
    let v = version(&db(&h).unwrap(), a).unwrap();
    assert_eq!(v.note, "首次提交");
    assert_eq!((v.number, v.files.len()), (1, 6));
    assert_eq!(v.files.iter().filter(|f| f.preview).count(), 1);
    let png = v.files.iter().find(|f| f.format == "png").unwrap();
    let before = fs::read(&png.original).unwrap();
    assert!(changes(&h, id, true).unwrap().is_empty());
    set_shared(&h, a, true).unwrap();
    assert!(serde_json::to_value(&v).unwrap().get("status").is_none());
    assert_eq!(library::list(&h).unwrap().len(), 1);
    let mut edited = before.clone();
    edited[5] ^= 1;
    fs::write(&png.original, &edited).unwrap();
    let changeset = changes(&h, id, true).unwrap();
    assert_eq!(changeset.len(), 1);
    assert_eq!(changeset[0].kind, "modified");
    let b = save(&h, id, "仅修改颜色").unwrap();
    assert_eq!(version(&db(&h).unwrap(), b).unwrap().number, 2);
    assert_eq!(
        sql(&h, "SELECT count(DISTINCT digest) FROM version_files"),
        7
    );
    assert!(changes(&h, id, true).unwrap().is_empty());
    assert_eq!(content(&h, png.id).unwrap().0, before);
    let copy = library::restore(&h, a).unwrap();
    assert_eq!(
        fs::read(Path::new(&copy).join(&png.relative)).unwrap(),
        before
    );
    assert_eq!(fs::read(&png.original).unwrap(), edited);
    assert_ne!(copy, library::restore(&h, a).unwrap());
    assert!(version(&db(&h).unwrap(), a).unwrap().shared);
    set_shared(&h, a, false).unwrap();
    assert!(library::list(&h).unwrap().is_empty());
}
#[test]
fn single_file_collects_real_sidecars_and_rejects_missing_and_nonlocal_members() {
    let t = Temp::new();
    let h = t.home();
    database::init_library(&h, None).unwrap();
    let folder = t.0.join("输入");
    fs::create_dir_all(folder.join("Maps")).unwrap();
    let model = folder.join("外壳.gltf");
    let img = folder.join("Maps/col.png");
    fs::write(
        &model,
        r#"{"buffers":[{"uri":"data.bin"}],"images":[{"uri":"Maps/col.png"}]}"#,
    )
    .unwrap();
    fs::write(folder.join("data.bin"), b"geometry").unwrap();
    fs::write(&img, b"colour").unwrap();
    catalog::connect(&h, vec![model.clone()], None).unwrap();
    let id = sql(&h, "SELECT id FROM models WHERE format='gltf'");
    let a = save(&h, id, "").unwrap();
    let v = version(&db(&h).unwrap(), a).unwrap();
    assert_eq!(v.files.len(), 3);
    fs::write(&img, b"colour new").unwrap();
    assert_eq!(changes(&h, id, true).unwrap()[0].relative, "Maps/col.png");
    assert_eq!(pending(&h).unwrap().len(), 1);
    fs::remove_file(&img).unwrap();
    assert!(save(&h, id, "").is_err());
    assert_eq!(changes(&h, id, true).unwrap()[0].kind, "missing");
    let copy = library::restore(&h, a).unwrap();
    assert_eq!(
        fs::read(Path::new(&copy).join("Maps/col.png")).unwrap(),
        b"colour"
    );
    fs::write(&model, r#"{"buffers":[{"uri":"../hidden.txt"}]}"#).unwrap();
    assert!(save(&h, id, "").is_err());
    assert_eq!(sql(&h, "SELECT count(*) FROM versions"), 1);
    assert!(save(&h, 999999, "").is_err());
    assert!(save(&h, i64::MIN, "").is_err());
}
#[test]
fn cross_project_use_is_pinned_tracks_upgrades_and_protects_local_edits() {
    let t = Temp::new();
    let (h, id) = t.studio();
    let a = save(&h, id, "A").unwrap();
    let p = project(&h, "第一项目");
    let q = project(&h, "第二项目");
    assert!(library::reuse(&h, a, p, None).is_err());
    set_shared(&h, a, true).unwrap();
    let one = library::reuse(&h, a, p, None).unwrap();
    let two = library::reuse(&h, a, q, None).unwrap();
    assert_ne!(one, two);
    assert!(one < 0 && two < 0);
    let texture = |asset: i64| {
        db(&h).unwrap().query_row("SELECT path FROM models JOIN asset_members ON model_id=id WHERE asset_id=-?1 AND role='texture'",[asset],|r| r.get::<_,String>(0)).unwrap()
    };
    let original = texture(id);
    let target = texture(one);
    let bytes = fs::read(&original).unwrap();
    fs::write(&original, b"v2").unwrap();
    let b = save(&h, id, "B").unwrap();
    set_shared(&h, b, true).unwrap();
    fs::write(&target, b"local edits").unwrap();
    assert!(library::reuse(&h, b, p, Some(one)).is_err());
    assert_eq!(fs::read(&target).unwrap(), b"local edits");
    fs::write(&target, &bytes).unwrap();
    assert_eq!(library::reuse(&h, b, p, Some(one)).unwrap(), one);
    assert_eq!(fs::read(texture(one)).unwrap(), b"v2");
    assert_eq!(fs::read(texture(two)).unwrap(), bytes);
    assert!(library::reuse(&h, a, p, Some(one)).is_err());
    assert_eq!(sql(&h, "SELECT COUNT(*) FROM asset_origins"), 2);
    assert_eq!(timeline(&h, one).unwrap().origin.unwrap().number, 2);
}
#[test]
fn invalid_blob_cannot_be_restored_and_archive_cannot_write() {
    let t = Temp::new();
    let (h, id) = t.studio();
    let a = save(&h, id, "").unwrap();
    let v = version(&db(&h).unwrap(), a).unwrap();
    let f = &v.files[0];
    assert!(content(&h, 9_999_999).is_err());
    assert!(store::path(&h, "../bad").is_err());
    fs::write(store::path(&h, &f.digest).unwrap(), b"bad").unwrap();
    assert!(content(&h, f.id).is_err());
    assert!(library::restore(&h, a).is_err());
    assert!(save(&h, id, "bad").is_err());
    db(&h)
        .unwrap()
        .execute("UPDATE projects SET archived=1", [])
        .unwrap();
    assert!(save(&h, id, "").is_err());
    assert!(set_shared(&h, a, true).is_err());
}

// The collection and delivery history survive retirement of the old team-only fields.
#[test]
fn personal_schema_retains_version_files_origins_and_receipts_without_team_state() {
    let t = Temp::new();
    let h = t.home();
    fs::create_dir(&h).unwrap();
    let c = db(&h).unwrap();
    for sql in [
        include_str!("../../migrations/001_initial.sql"),
        include_str!("../../migrations/002_workspace.sql"),
        include_str!("../../migrations/004_assets.sql"),
        include_str!("../../migrations/005_workflow.sql"),
        include_str!("../../migrations/006_classifications.sql"),
        include_str!("../../migrations/007_history.sql"),
        include_str!("../../migrations/008_library.sql"),
    ] {
        c.execute_batch(sql).unwrap();
    }
    c.execute_batch("PRAGMA user_version=8;
 INSERT INTO projects(id,name,root) VALUES(42,'保留','');
 INSERT INTO versions(id,entity,project_id,project,name,tags,workflow,stage,revision,number,note,created)
 VALUES(80,7,31,'原件','模型','[]','general','working',1,3,'原说明',101);
 INSERT INTO version_files(id,version_id,model_id,role,relative,original,format,bytes,mtime,digest,preview)
 VALUES(95,80,7,'source','a.obj','a.obj','obj',3,3,lower(hex(zeroblob(32))),1);
 INSERT INTO asset_origins(entity,project_id,version_id,directory,created) VALUES(82,42,80,'root',43);
 INSERT INTO library_items(version_id,added) VALUES(80,42);
 INSERT INTO delivery_log(entity,version_id,revision,target,entry,folder,count,digest,created)
 VALUES(7,80,1,'godot','scene','folder',1,'a',102);").unwrap();
    drop(c);
    database::init_library(&h, None).unwrap();
    let c = db(&h).unwrap();
    for table in ["models", "asset_groups", "versions", "delivery_log"] {
        assert_eq!(sql(&h,&format!("SELECT count(*) FROM pragma_table_info('{table}') WHERE name IN ('owner','stage','revision','status','shared','ticket','budget')")),0,"{table}");
    }
    assert_eq!(
        sql(
            &h,
            "SELECT count(*) FROM sqlite_schema WHERE name='review_events'"
        ),
        0
    );
    assert_eq!(sql(&h, "PRAGMA foreign_keys"), 1);
    assert_eq!(sql(&h, "SELECT count(*) FROM pragma_foreign_key_check"), 0);
    assert_eq!(
        sql(&h, "SELECT version_id FROM delivery_log WHERE entity=7"),
        80
    );
    let v = version(&c, 80).unwrap();
    assert!(v.shared);
    assert_eq!(v.number, 3);
    assert_eq!(v.note, "原说明");
    assert_eq!(v.files[0].id, 95);
    assert_eq!(
        sql(&h, "SELECT version_id FROM asset_origins WHERE entity=82"),
        80
    );
    assert_eq!(fs::read_dir(h.join("Backups")).unwrap().count(), 1);
}

#[test]
fn watch_manual_inputs_and_only_the_latest_local_dependencies() {
    let t = Temp::new();
    let home = t.home();
    database::init_library(&home, None).unwrap();
    let root = t.0.join("manual");
    fs::create_dir_all(root.join("maps")).unwrap();
    let model = root.join("a.gltf");
    let map = root.join("maps/a.png");
    fs::write(&map, "a").unwrap();
    fs::write(&model, r#"{"images":[{"uri":"maps/a.png"}]}"#).unwrap();
    catalog::connect(&home, vec![model.clone()], None).unwrap();
    let id = sql(&home, "SELECT id FROM models");
    save(&home, id, "A").unwrap();
    let plan = crate::watch::Plan::read(&home).unwrap();
    assert!(plan.relevant(&model));
    assert!(plan.relevant(&map));
    assert!(!plan.relevant(&root.join("elsewhere.glb")));
    assert!(!plan.relevant(&home.join("forma.sqlite-wal")));
    fs::write(&model, "{}").unwrap();
    save(&home, id, "B").unwrap();
    assert!(!crate::watch::Plan::read(&home).unwrap().relevant(&map));
    catalog::connect(&home, vec![root.clone()], None).unwrap();
    let plan = crate::watch::Plan::read(&home).unwrap();
    assert!(plan.relevant(&root.join("new.glb")));
    assert!(!plan.relevant(&t.0.join("manual-sibling/test.glb")));
}
