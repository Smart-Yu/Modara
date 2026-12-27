use super::*;
use crate::database;
use serde_json::Value;
use std::path::Path;
struct Sample(PathBuf);
impl Sample {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!(
            "modara-delivery-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("assets/studio.json");
        database::init_library(&p, Some(&manifest)).unwrap();
        Self(p)
    }
    fn request(&self, target: &str) -> Request {
        let c = database::db(&self.0).unwrap();
        let format = if matches!(target, "godot" | "custom") {
            "glb"
        } else {
            "fbx"
        };
        c.query_row("SELECT -asset_id,model_id FROM asset_members JOIN models ON models.id=model_id WHERE format=?1",[format],|r|Ok(Request{version_id:None,asset_id:r.get(0)?,model_id:r.get(1)?,target:target.to_owned()})).unwrap()
    }
}
impl Drop for Sample {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn four_targets_emit_only_the_selected_model_and_textures() {
    let s = Sample::new();
    for target in ["unity", "unreal", "godot", "custom"] {
        let r = s.request(target);
        let p = plan(&s.0, &r).unwrap();
        assert_eq!(p.files.len(), 2);
        let out = publish(&s.0, &r).unwrap();
        let folder = Path::new(&out.path);
        let text = fs::read_to_string(folder.join("manifest.json")).unwrap();
        assert!(!text.contains("RedKnight.blend"));
        assert!(!text.contains("Forma-data"));
        let j: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(j["target"], target);
        assert!(j.get("versionNumber").is_none());
        assert!(j.get("versionId").is_none());
        assert_eq!(j["libraryId"].as_str().unwrap().len(), 32);
        assert_eq!(j["workflow"], "character");
        assert!(
            j.get("stage").is_none() && j.get("owner").is_none() && j.get("revision").is_none()
        );
        assert_eq!(j["files"].as_array().unwrap().len(), 2);
        for f in j["files"].as_array().unwrap() {
            let rel = f["path"].as_str().unwrap();
            assert!(rel.starts_with("payload/") && !rel.contains(".."));
            assert_eq!(f["sha256"].as_str().unwrap().len(), 64);
            assert_eq!(
                fs::metadata(folder.join(rel)).unwrap().len(),
                f["bytes"].as_u64().unwrap()
            );
        }
        assert!(folder.join("import_project.py").is_file());
        assert!(folder.join(j["entry"].as_str().unwrap()).is_file());
        let again = publish(&s.0, &r).unwrap();
        assert_ne!(again.path, out.path);
        assert!(folder.is_dir());
    }
}
#[test]
fn forged_selection_unknown_target_and_missing_dependency_block_delivery() {
    let s = Sample::new();
    let home = &s.0;
    let mut r = s.request("invalid");
    assert!(publish(home, &r).is_err());
    r.target = "unity".into();
    let c = database::db(home).unwrap();
    let id = c
        .query_row("SELECT id FROM models WHERE format='blend'", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap();
    r.model_id = id;
    assert!(publish(home, &r).is_err());
    r.model_id = c
        .query_row(
            "SELECT id FROM models WHERE id NOT IN (SELECT model_id FROM asset_members) LIMIT 1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    r.target = "custom".into();
    assert!(publish(home, &r).is_err());
    let r = s.request("unity");
    let texture = c
        .query_row("SELECT path FROM models WHERE format='png'", [], |row| {
            row.get::<_, String>(0)
        })
        .unwrap();
    fs::rename(&texture, format!("{texture}.hidden")).unwrap();
    assert!(publish(home, &r).is_err());
    assert!(!home.join("Deliveries").exists());
}
#[test]
fn rejects_paths_that_can_escape_or_alias_another_platform_file() {
    for p in [
        "../a.png",
        "C:/b.png",
        "name:alt.png",
        "A//b",
        "a/CON.png",
        "T/test. ",
        "a\\..\\x",
    ] {
        assert!(!portable(p), "{p}")
    }
    assert!(portable("Tex/材质.png"));
}

#[test]
fn version_delivery_uses_immutable_members_and_preserves_provenance() {
    let s = Sample::new();
    let h = &s.0;
    let mut a = s.request("unity");
    let mut b = s.request("godot");
    let id = crate::history::save(h, a.asset_id, "出样").unwrap();
    let c = database::db(h).unwrap();
    let v = crate::history::version(&c, id).unwrap();
    let library = crate::history::library_id(&c).unwrap();
    for f in &v.files {
        fs::rename(&f.original, format!("{}.away", f.original)).unwrap();
    }
    assert!(plan(h, &a).is_err());
    assert!(plan(h, &b).is_err());
    for r in [&mut a, &mut b] {
        r.version_id = Some(id);
        let out = publish(h, r).unwrap();
        let j: Value =
            serde_json::from_slice(&fs::read(Path::new(&out.path).join("manifest.json")).unwrap())
                .unwrap();
        assert_eq!(j["versionId"], id);
        assert_eq!(j["versionNumber"], 1);
        assert_eq!(j["libraryId"], library);
        assert_eq!(j["files"].as_array().unwrap().len(), 2);
        let orig = v
            .files
            .iter()
            .find(|f| f.model_id == Some(r.model_id))
            .unwrap();
        assert_eq!(j["files"][0]["sha256"], orig.digest);
        assert!(!j.to_string().contains("Objects"));
        let instructions = fs::read_to_string(Path::new(&out.path).join("README.txt")).unwrap();
        assert!(instructions.contains("--sync --dry-run"));
    }
    let mut wrong = s.request("custom");
    wrong.asset_id = 867;
    wrong.version_id = Some(id);
    assert!(publish(h, &wrong).is_err());
    wrong.asset_id = a.asset_id;
    wrong.model_id = 867;
    assert!(publish(h, &wrong).is_err());
    let f = v
        .files
        .iter()
        .find(|f| f.model_id == Some(a.model_id))
        .unwrap();
    let p = crate::history::store::path(h, &f.digest).unwrap();
    let mut bytes = fs::read(&p).unwrap();
    bytes[0] ^= 1;
    fs::write(p, bytes).unwrap();
    assert!(publish(h, &a).is_err());
    let timeline = serde_json::to_value(crate::history::timeline(h, a.asset_id).unwrap()).unwrap();
    let records = timeline["deliveries"].as_array().unwrap();
    assert_eq!(records.len(), 2);
    assert_eq!(records[1]["versionId"], id);
    assert_eq!(records[1]["digest"], f.digest);
}

#[test]
fn package_instructions_cover_both_languages_and_delivery_modes() {
    for target in ["unity", "unreal", "godot", "custom"] {
        for number in [None, Some(7)] {
            for english in [true, false] {
                let text = crate::locale::with_language(english, || instructions(target, number));
                assert!(text.starts_with("模栈 · Modara\n"));
                assert_eq!(text.matches("import_project.py --verify").count(), 2);
                let en = text.find("Standalone import").unwrap();
                let zh = text.find("独立导入").unwrap();
                assert_eq!(en < zh, english);
                let versioned = number.is_some();
                assert_eq!(text.contains("V7"), versioned);
                assert_eq!(
                    text.matches("--sync --dry-run").count(),
                    if versioned && target != "unreal" {
                        2
                    } else {
                        0
                    }
                );
                assert_eq!(
                    text.matches("sync_unreal").count(),
                    if versioned && target == "unreal" {
                        2
                    } else {
                        0
                    }
                );
            }
        }
    }
}
