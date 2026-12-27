use crate::{catalog, database};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

struct Library(PathBuf);
impl Library {
    fn new() -> Self {
        static SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let name = format!(
            "forma-assets-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let root = std::env::temp_dir().join(name);
        fs::create_dir(&root).unwrap();
        Self(root)
    }
    fn home(&self) -> PathBuf {
        self.0.join("library")
    }
}
impl Drop for Library {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn snapshot(home: &Path) -> Value {
    serde_json::to_value(catalog::read(home, None, 0).unwrap()).unwrap()
}
#[test]
fn user_category_is_scoped_to_workflow_and_keeps_every_tag() {
    let lib = Library::new();
    let home = lib.home();
    database::init(&home).unwrap();
    let view = snapshot(&home);
    let group = &view["groups"][0];
    let id = -group["id"].as_i64().unwrap();
    let pid = group["projectId"].as_i64().unwrap();
    let mid = group["previewId"].as_i64().unwrap();
    let old = group["tags"].clone();
    let set = |entity: i64, mode: &str, value: Option<&str>| {
        catalog::classify(&home, entity, mode, value)
    };
    let switch = |mode: &str| {
        catalog::update_project_info(&home, pid, "active", "", false, Some(mode)).unwrap()
    };
    set(id, "game", Some("场景")).unwrap();
    set(mid, "game", Some("角色")).unwrap();
    assert_eq!(snapshot(&home)["groups"][0]["classification"], "场景");
    switch("general");
    assert!(snapshot(&home)["groups"][0]["classification"].is_null());
    assert!(set(id, "game", Some("道具")).is_err());
    set(id, "general", Some("组件")).unwrap();
    assert_eq!(snapshot(&home)["groups"][0]["classification"], "组件");
    switch("game");
    let v = snapshot(&home);
    assert_eq!(v["groups"][0]["classification"], "场景");
    assert_eq!(v["groups"][0]["tags"], old);
    assert_eq!(
        v["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == mid)
            .unwrap()["classification"],
        "角色"
    );
    set(id, "game", None).unwrap();
    assert!(snapshot(&home)["groups"][0]["classification"].is_null());
    switch("general");
    assert_eq!(snapshot(&home)["groups"][0]["classification"], "组件");
}
#[test]
fn templates_are_explicit_independent_and_idempotent() {
    let lib = Library::new();
    let home = lib.home();
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("assets");
    let sources = [
        "general.json",
        "architecture.json",
        "demo.json",
        "studio.json",
    ]
    .map(|x| dir.join(x));
    let all = sources.each_ref().map(|p| p.as_path());
    database::init_templates(&home, &all).unwrap();
    database::init_templates(&home, &all).unwrap();
    let data = snapshot(&home);
    let projects = data["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 4);
    for mode in ["general", "character", "architecture", "game"] {
        assert_eq!(projects.iter().filter(|p| p["workflow"] == mode).count(), 1);
    }
    assert_eq!(data["groups"].as_array().unwrap().len(), 2);
    assert!(data["models"]
        .as_array()
        .unwrap()
        .iter()
        .all(|f| !f["missing"].as_bool().unwrap()));
}
#[test]
fn fresh_library_contains_six_real_files_for_one_knight() {
    let lib = Library::new();
    let home = lib.home();
    database::init(&home).unwrap();
    catalog::refresh(&home, None).unwrap();
    let view = snapshot(&home);
    let group = &view["groups"][0];
    assert_eq!(group["name"], "赤焰骑士");
    assert_eq!(group["members"].as_array().unwrap().len(), 6);
    assert_eq!(view["models"].as_array().unwrap().len(), 15);
    assert!(group.get("stage").is_none() && group.get("owner").is_none());
    for item in group["members"].as_array().unwrap() {
        let file = view["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == item["fileId"])
            .unwrap();
        assert!(!file["missing"].as_bool().unwrap());
        assert!(fs::metadata(file["path"].as_str().unwrap()).unwrap().len() > 100);
    }
}
#[test]
fn migration_preserves_v3_records_and_does_not_group_by_name() {
    let lib = Library::new();
    let home = lib.home();
    fs::create_dir(&home).unwrap();
    let c = database::db(&home).unwrap();
    c.execute_batch(include_str!("../migrations/001_initial.sql"))
        .unwrap();
    c.execute_batch(include_str!("../migrations/002_workspace.sql"))
        .unwrap();
    c.execute_batch("PRAGMA user_version=3;
    INSERT INTO projects(id,name,root) VALUES(1,'测试','');
    INSERT INTO models(id,project_id,name,path,relative,format,bytes,mtime,stage,owner,revision) VALUES
    (1,1,'Hero','A/Hero.glb','A/Hero.glb','glb',11,5,'review','张三',7),
    (2,1,'Hero','B/Hero.glb','B/Hero.glb','glb',20,2,'working','李四',2);").unwrap();
    database::init(&home).unwrap();
    database::init(&home).unwrap();
    assert_eq!(
        c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        crate::database::SCHEMA_VERSION
    );
    let v = snapshot(&home);
    assert_eq!(v["groups"], json!([]));
    assert!(v["models"][0].get("owner").is_none());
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
        .query_row("SELECT revision FROM models WHERE id=1", [], |r| r
            .get::<_, i64>(0))
        .unwrap(),
        7
    );
    assert_eq!(fs::read_dir(home.join("Backups")).unwrap().count(), 1);
}
#[test]
fn project_accepts_source_pair_textures_and_export_but_not_executables() {
    let lib = Library::new();
    let home = lib.home();
    database::init(&home).unwrap();
    let root = lib.0.join("骑士");
    fs::create_dir(&root).unwrap();
    for path in [
        "Knight.blend",
        "Hi.fbx",
        "Lo.obj",
        "T_Knight_BC.png",
        "T_Knight_ORM.tga",
        "SK_Knight.glb",
        "game.exe",
        "setup.cmd",
    ] {
        fs::write(root.join(path), b"asset").unwrap()
    }
    let r = serde_json::to_value(catalog::connect(&home, vec![root], None).unwrap()).unwrap();
    assert_eq!(
        r["models"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["projectId"] == r["activeId"])
            .count(),
        6
    );
}

fn save(home: &Path, draft: Value) -> Result<i64, String> {
    let d = serde_json::from_value(draft).unwrap();
    crate::assets::save(home, &d).map(|(id, _)| id)
}
#[test]
fn grouping_preserves_files_and_original_metadata() {
    let lib = Library::new();
    let home = lib.home();
    database::init(&home).unwrap();
    let source = lib.0.join("hero.blend");
    let export = lib.0.join("hero.glb");
    let tex = lib.0.join("armor.png");
    for p in [&source, &export, &tex] {
        fs::write(p, p.to_str().unwrap().as_bytes()).unwrap();
    }
    let before = fs::metadata(&source).unwrap().modified().unwrap();
    let raw = serde_json::to_value(
        catalog::connect(
            &home,
            vec![source.clone(), export.clone(), tex.clone()],
            None,
        )
        .unwrap(),
    )
    .unwrap();
    let pid = raw["activeId"].as_i64().unwrap();
    let file = |format: &str| {
        raw["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["projectId"] == pid && m["format"] == format)
            .unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let (a, b, c) = (file("blend"), file("glb"), file("png"));
    catalog::edit(&home, b, "原导出".into(), vec!["角色".into()], true, 44).unwrap();
    let prior = snapshot(&home)["models"].clone();
    let mut d = json!({"projectId":pid,"name":"骑士","previewId":b,"members":[{"fileId":a,"role":"source"},{"fileId":b,"role":"export"},{"fileId":c,"role":"texture"}]});
    let group = save(&home, d.clone()).unwrap();
    assert!(group > 0);
    let current = || {
        snapshot(&home)["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|x| x["id"] == group)
            .cloned()
    };
    let g = current().unwrap();
    assert!(g.get("owner").is_none());
    assert_eq!(g["favorite"], true);
    assert_eq!(g["tags"], json!(["角色"]));
    assert!(save(&home, d.clone()).is_err());
    assert!(catalog::remove_reference(&home, a).is_err());
    d["id"] = json!(group);
    d["generation"] = g["generation"].clone();
    d["name"] = json!("新骑士");
    d["previewId"] = json!(c);
    assert!(save(&home, d.clone()).is_err());
    assert_eq!(current().unwrap(), g);
    d["previewId"] = json!(b);
    d["members"][1]["fileId"] = json!(a);
    assert!(save(&home, d.clone()).is_err());
    assert_eq!(current().unwrap(), g);
    d["members"][1]["fileId"] = json!(b);
    d["members"][1]["role"] = json!("low");
    assert_eq!(save(&home, d.clone()).unwrap(), group);
    assert!(save(&home, d).is_err());
    assert!(crate::assets::split(&home, pid, group, 1).is_err());
    catalog::set_favorites(&home, &[-group], false).unwrap();
    catalog::edit(
        &home,
        -group,
        "分组名称".into(),
        vec!["战士".into()],
        false,
        120,
    )
    .unwrap();
    database::init(&home).unwrap();
    catalog::refresh(&home, None).unwrap();
    let edited = current().unwrap();
    assert_eq!(edited["name"], "分组名称");
    assert_eq!(edited["tags"], json!(["战士"]));
    assert_eq!(edited["members"][1]["role"], "low");
    assert!(edited.get("revision").is_none());
    let generation = edited["generation"].as_i64().unwrap();
    catalog::update_project_info(&home, pid, "active", "", true, None).unwrap();
    assert!(crate::assets::split(&home, pid, group, generation).is_err());
    catalog::update_project_info(&home, pid, "active", "", false, None).unwrap();
    crate::assets::split(&home, pid, group, generation).unwrap();
    assert!(current().is_none());
    assert_eq!(snapshot(&home)["models"], prior);
    assert_eq!(fs::metadata(&source).unwrap().modified().unwrap(), before);
    for p in [&source, &export, &tex] {
        assert_eq!(fs::read(p).unwrap(), p.to_str().unwrap().as_bytes())
    }
}
#[test]
fn shared_textures_and_disconnect_do_not_break_other_groups() {
    let lib = Library::new();
    let home = lib.home();
    database::init(&home).unwrap();
    let root = lib.0.join("asset");
    fs::create_dir(&root).unwrap();
    for name in ["a.glb", "b.glb", "map.png"] {
        fs::write(root.join(name), name).unwrap()
    }
    let raw = serde_json::to_value(catalog::connect(&home, vec![root], None).unwrap()).unwrap();
    let pid = raw["activeId"].as_i64().unwrap();
    let id = |n: &str| {
        raw["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["name"] == n)
            .unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let draft = |m: i64, t: i64| json!({"projectId":pid,"name":"重名","previewId":m,"members":[{"fileId":m,"role":"export"},{"fileId":t,"role":"texture"}]});
    let first = save(&home, draft(id("a"), id("map"))).unwrap();
    let from_other = raw["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["name"] == "T_Knight_ORM")
        .unwrap()["id"]
        .as_i64()
        .unwrap();
    assert!(save(&home, draft(id("b"), from_other)).is_err());
    let second = save(&home, draft(id("b"), id("map"))).unwrap();
    assert_ne!(first, second);
    let path = raw["projects"][0]["root"].as_str().unwrap();
    assert!(catalog::disconnect(&home, pid, path, false).is_err());
    crate::assets::split(&home, pid, first, 1).unwrap();
    let current = snapshot(&home);
    assert!(current["groups"]
        .as_array()
        .unwrap()
        .iter()
        .any(|g| g["id"] == second && g["members"][1]["fileId"] == id("map")));
    catalog::change_project(&home, Some(pid), String::new(), true, None).unwrap();
    assert_eq!(snapshot(&home)["groups"].as_array().unwrap().len(), 1);
}

#[test]
fn modes_are_local_to_the_project_and_persist_after_restart() {
    let root = Library::new();
    let home = root.home();
    database::init(&home).unwrap();
    let old = snapshot(&home);
    assert_eq!(old["projects"][0]["workflow"], "game");
    let c = catalog::change_project(
        &home,
        None,
        "人物设计".to_string(),
        false,
        Some("character"),
    )
    .unwrap();
    let id = serde_json::to_value(c).unwrap()["activeId"]
        .as_i64()
        .unwrap();
    let mode = || {
        snapshot(&home)["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id)
            .unwrap()["workflow"]
            .clone()
    };
    assert_eq!(mode(), "character");
    assert!(
        catalog::update_project_info(&home, id, "review", "no", false, Some("unknown")).is_err()
    );
    assert_eq!(mode(), "character");
    catalog::update_project_info(&home, id, "active", "", false, Some("architecture")).unwrap();
    crate::database::init(&home).unwrap();
    assert_eq!(mode(), "architecture");
    assert_eq!(snapshot(&home)["groups"], old["groups"]);
    drop(root);
}

#[test]
fn ordinary_launch_does_not_include_demo_files_or_projects() {
    let lib = Library::new();
    database::init_library(&lib.home(), None).unwrap();
    let empty = snapshot(&lib.home());
    for table in ["projects", "models", "groups"] {
        assert_eq!(empty[table].as_array().unwrap().len(), 0);
    }
    assert!(!lib.home().join("示例项目").exists());
}

#[test]
fn reverse_refs_group_once_skip_nearby_and_match_full_path() {
    let lib = Library::new();
    let home = lib.home();
    database::init_library(&home, None).unwrap();
    let root = lib.0.join("贴图反向引用");
    fs::create_dir_all(root.join("other")).unwrap();
    for (path, data) in [
        ("joint.gltf", r#"{"images":[{"uri":"a_BC.png"}]}"#),
        ("explicit.gltf", "{}"),
        ("a.gltf", "{}"),
        ("wall.obj", "mtllib wall.mtl"),
        ("wall.mtl", "map_Kd a_BC.png"),
        ("unrelated.gltf", r#"{"images":[{"uri":"other/a_BC.png"}]}"#),
        ("a_BC.png", "local"),
        ("other/a_BC.png", "different"),
    ] {
        fs::write(root.join(path), data).unwrap();
    }
    let raw =
        serde_json::to_value(catalog::connect(&home, vec![root.clone()], None).unwrap()).unwrap();
    let pid = raw["activeId"].as_i64().unwrap();
    let id = |name: &str| {
        raw["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| Path::new(m["path"].as_str().unwrap()) == root.join(name))
            .unwrap()["id"]
            .as_i64()
            .unwrap()
    };
    let image = id("a_BC.png");
    let group = |name: &str| {
        save(&home,json!({"projectId":pid,"name":name,"previewId":id(name),"members":[{"fileId":id(name),"role":"export"},{"fileId":image,"role":"texture"}]})).unwrap()
    };
    let a = group("joint.gltf");
    let b = group("explicit.gltf");
    let users = |mid, index| crate::references::find(&home, mid, index).unwrap().users;
    let found = users(image, None);
    assert_eq!(found.len(), 3);
    assert!(found
        .iter()
        .any(|r| r.entity == -a && r.declared && r.assigned));
    assert!(found
        .iter()
        .any(|r| r.entity == -b && !r.declared && r.assigned));
    assert!(found
        .iter()
        .any(|r| r.entity == id("wall.obj") && r.declared && !r.assigned));
    assert_eq!(found, users(id("joint.gltf"), Some(0)));
    assert_eq!(users(id("other/a_BC.png"), None).len(), 1);
    assert!(crate::references::find(&home, id("joint.gltf"), None).is_err());
    assert!(crate::references::find(&home, id("joint.gltf"), Some(5000)).is_err());
    let info = serde_json::to_value(crate::game::info(&home, id("a.gltf")).unwrap()).unwrap();
    assert_eq!(info["textures"][0]["candidate"], true);
    crate::assets::split(&home, pid, b, 1).unwrap();
    assert_eq!(users(image, None).len(), 2);
    fs::write(root.join("wall.mtl"), "map_Kd other/a_BC.png").unwrap();
    assert_eq!(users(image, None).len(), 1);
    fs::remove_file(root.join("a_BC.png")).unwrap();
    assert_eq!(users(image, None).len(), 1);
    catalog::update_project_info(&home, pid, "active", "", true, None).unwrap();
    assert!(users(image, None).is_empty());
}
