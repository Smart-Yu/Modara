use super::*;
use crate::{catalog, database};
use std::fs;

struct Fixture {
    root: PathBuf,
    home: PathBuf,
    src: String,
    dest: PathBuf,
    state: RelinkState,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "md-relink-{}-{:?}-{}",
            std::process::id(),
            std::thread::current().id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        #[cfg(unix)]
        let root = root.canonicalize().unwrap();
        let home = root.join("Library");
        let old = root.join("外置盘");
        let dest = root.join("新盘");
        database::init_library(&home, None).unwrap();
        fs::create_dir_all(old.join("模型/空目录")).unwrap();
        fs::write(old.join("模型/A.glb"), b"mesh a").unwrap();
        fs::write(old.join("模型/B.glb"), b"mesh b").unwrap();
        fs::write(old.join("贴图.png"), b"pixels").unwrap();
        catalog::connect(&home, vec![old.clone()], None).unwrap();
        let src = catalog::projects(&db(&home).unwrap()).unwrap()[0]
            .root
            .clone();
        fs::rename(&old, &dest).unwrap();
        Self {
            root,
            home,
            src,
            dest,
            state: RelinkState::default(),
        }
    }
    fn preview(&self) -> Preview {
        preview(
            &self.home,
            &self.state,
            1,
            &self.src,
            Some(self.dest.clone()),
        )
        .unwrap()
        .unwrap()
    }
    fn registered(&self) -> String {
        catalog::projects(&db(&self.home).unwrap())
            .unwrap()
            .into_iter()
            .find(|p| p.id == 1)
            .unwrap()
            .root
    }
    fn confirm(&self, token: &str) -> Result<i64> {
        confirm(&self.home, &self.state, token, true)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn preview_is_read_only_and_confirm_rebases_the_existing_rows() {
    let f = Fixture::new();
    let before = f.registered();
    let report = f.preview();
    assert_eq!(report.matched.len(), 3);
    assert!(report.conflicts.is_empty());
    assert_eq!(f.registered(), before);
    let token = report.token.unwrap();
    assert_eq!(f.confirm(&token).unwrap(), 1);
    assert_eq!(f.registered(), report.destination);
    assert!(f.confirm(&token).is_err());
    assert_eq!(fs::read(f.dest.join("模型/A.glb")).unwrap(), b"mesh a");
    assert!(!Path::new(&before).exists());
    let refreshed = serde_json::to_value(catalog::refresh(&f.home, None).unwrap()).unwrap();
    assert_eq!(refreshed["models"].as_array().unwrap().len(), 3);
    assert_eq!(
        refreshed["projects"][0]["folders"][0]["directories"],
        serde_json::json!(["模型", "模型/空目录"])
    );
}

#[test]
fn preserving_shared_members_notes_classification_manual_files_and_filtered_folders() {
    use crate::{assets, history};
    let f = Fixture::new();
    fs::rename(&f.dest, &f.src).unwrap();
    let c = db(&f.home).unwrap();
    let file = |name: &str| -> i64 {
        c.query_row("SELECT id FROM models WHERE name=?1", [name], |r| r.get(0))
            .unwrap()
    };
    let image = file("贴图");
    let mut groups = Vec::new();
    for name in ["A", "B"] {
        let mesh = file(name);
        let draft = assets::Draft {
            id: None,
            generation: None,
            name: format!("组合 {name}"),
            project_id: 1,
            preview_id: mesh,
            members: vec![
                assets::Member {
                    file_id: mesh,
                    role: "source".into(),
                },
                assets::Member {
                    file_id: image,
                    role: "texture".into(),
                },
            ],
        };
        let id = -assets::save(&f.home, &draft).unwrap().0;
        catalog::edit(
            &f.home,
            id,
            format!("组合 {name}"),
            vec!["常用".into()],
            true,
            98,
        )
        .unwrap();
        catalog::classify(&f.home, id, "general", Some("家具")).unwrap();
        let v = history::save(&f.home, id, "木纹").unwrap();
        groups.push((id, v));
    }
    let manual = f.root.join("单独导入.glb");
    fs::write(&manual, b"manual").unwrap();
    catalog::connect(&f.home, vec![manual.clone()], Some(1)).unwrap();
    let external_id = file("单独导入");
    let other = f.root.join("外置盘-旧");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("A.glb"), b"another").unwrap();
    catalog::connect(&f.home, vec![other.clone()], None).unwrap();
    let views = serde_json::json!([{"folder":f.src},{"folder":Path::new(&f.src).join("模型"),"query":"A"},{"folder":":manual:"},{"folder":other}]);
    c.execute(
        "INSERT INTO workspace_preferences VALUES('views:1',?1),('views:2',?1)",
        [views.to_string()],
    )
    .unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let report = f.preview();
    f.confirm(&report.token.unwrap()).unwrap();
    let after = serde_json::to_value(catalog::refresh(&f.home, None).unwrap()).unwrap();
    assert_eq!(after["models"].as_array().unwrap().len(), 5);
    for group in after["groups"].as_array().unwrap() {
        assert_eq!(group["members"][1]["fileId"], image);
        assert_eq!(group["classification"], "家具");
        assert_eq!(group["favorite"], true);
        assert_eq!(group["tags"][0], "常用");
    }
    for (entity, key) in groups {
        assert!(history::changes(&f.home, entity, true).unwrap().is_empty());
        let v = history::version(&c, key).unwrap();
        assert_eq!(v.note, "木纹");
        assert_eq!(
            history::content(&f.home, v.files[1].id).unwrap().0,
            b"pixels"
        );
    }
    assert_eq!(catalog::current_file(&f.home, external_id).unwrap(), manual);
    let read = |key: &str| -> serde_json::Value {
        let data: String = c
            .query_row(
                "SELECT value FROM workspace_preferences WHERE key=?1",
                [key],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&data).unwrap()
    };
    assert_eq!(read("views:2"), views);
    let mut expected = views.clone();
    expected[0]["folder"] = serde_json::json!(f.dest);
    expected[1]["folder"] = serde_json::json!(f.dest.join("模型"));
    assert_eq!(read("views:1"), expected);
}

#[test]
fn changed_and_missing_are_separate_and_old_missing_id_returns_after_refresh() {
    let f = Fixture::new();
    fs::remove_file(f.dest.join("模型/B.glb")).unwrap();
    fs::write(f.dest.join("贴图.png"), b"new pixels").unwrap();
    fs::write(f.dest.join("新模型.glb"), b"added").unwrap();
    let c = db(&f.home).unwrap();
    let missing_id: i64 = c
        .query_row("SELECT id FROM models WHERE name='B'", [], |r| r.get(0))
        .unwrap();
    let report = f.preview();
    assert_eq!(report.changed, ["贴图.png"]);
    assert_eq!(report.matched, ["模型/A.glb"]);
    assert_eq!(report.missing, ["模型/B.glb"]);
    assert_eq!(report.added, ["新模型.glb"]);
    f.confirm(&report.token.unwrap()).unwrap();
    let missing = || {
        c.query_row(
            "SELECT missing FROM models WHERE id=?1",
            [missing_id],
            |r| r.get::<_, bool>(0),
        )
        .unwrap()
    };
    assert!(missing());
    fs::write(f.dest.join("模型/B.glb"), b"mesh b").unwrap();
    catalog::refresh(&f.home, None).unwrap();
    assert!(!missing());
    assert_eq!(
        catalog::current_file(&f.home, missing_id).unwrap(),
        f.dest.join("模型").join("B.glb")
    );
    assert_eq!(
        c.query_row("SELECT count(*) FROM models", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        4
    );
}

#[test]
fn preflight_rejects_online_or_unknown_sources_and_internal_storage() {
    let f = Fixture::new();
    let prepare = |src: &str, dst: &Path| preview(&f.home, &f.state, 1, src, Some(dst.into()));
    assert!(prepare("missing", &f.dest).is_err());
    assert!(prepare(&f.src, &f.home.join("Thumbnails")).is_err());
    assert!(prepare(&f.src, &f.root).is_err());
    fs::create_dir(&f.src).unwrap();
    assert!(prepare(&f.src, &f.dest).is_err());
    assert_eq!(f.registered(), f.src);
}

#[test]
fn cancel_stale_or_forged_previews_never_change_the_index() {
    let f = Fixture::new();
    let token = f.preview().token.unwrap();
    assert!(f.confirm("forged").is_err());
    assert!(preview(&f.home, &f.state, 1, &f.src, None)
        .unwrap()
        .is_none());
    assert!(f.confirm(&token).is_err());
    let token = f.preview().token.unwrap();
    let image = f.dest.join("贴图.png");
    let before = fs::metadata(&image).unwrap().modified().unwrap();
    fs::write(&image, b"edited").unwrap();
    fs::File::options()
        .write(true)
        .open(&image)
        .unwrap()
        .set_modified(before)
        .unwrap();
    assert!(f.confirm(&token).is_err());
    let next = f.preview().token.unwrap();
    fs::create_dir(&f.src).unwrap();
    assert!(f.confirm(&next).is_err());
    assert_eq!(f.registered(), f.src);
}

#[test]
fn occupied_paths_ambiguous_roots_and_no_matches_have_no_confirmation_token() {
    for mode in 0..5 {
        let f = Fixture::new();
        match mode {
            0 => {
                catalog::connect(&f.home, vec![f.dest.join("贴图.png")], Some(1)).unwrap();
            }
            1 => {
                catalog::connect(&f.home, vec![f.dest.join("模型")], None).unwrap();
            }
            2 => {
                fs::rename(&f.dest, &f.src).unwrap();
                catalog::connect(&f.home, vec![Path::new(&f.src).join("模型")], Some(1)).unwrap();
                fs::rename(&f.src, &f.dest).unwrap();
            }
            3 => {
                fs::rename(&f.dest, f.root.join("其他")).unwrap();
                fs::create_dir(&f.dest).unwrap();
            }
            _ => {
                fs::rename(&f.dest, &f.src).unwrap();
                catalog::change_project(&f.home, None, "其他项目".into(), false, Some("general"))
                    .unwrap();
                catalog::connect(&f.home, vec![PathBuf::from(&f.src)], Some(2)).unwrap();
                fs::rename(&f.src, &f.dest).unwrap();
            }
        }
        let report = f.preview();
        assert!(report.blocked(), "{mode}");
        assert!(report.token.is_none(), "{mode}");
        assert_eq!(f.registered(), f.src);
    }
}

#[test]
fn concurrent_archive_or_new_reference_and_failed_update_are_atomic() {
    for mode in 0..3 {
        let f = Fixture::new();
        let token = f.preview().token.unwrap();
        let c = db(&f.home).unwrap();
        match mode {
            0 => c.execute_batch("UPDATE projects SET archived=1").unwrap(),
            1 => {
                catalog::connect(&f.home, vec![f.dest.join("贴图.png")], None).unwrap();
            }
            _ => c
                .execute_batch(
                    "CREATE TRIGGER reject_move BEFORE UPDATE OF path ON models
                WHEN OLD.name='B' BEGIN SELECT RAISE(ABORT, 'fail'); END;",
                )
                .unwrap(),
        }
        assert!(f.confirm(&token).is_err());
        assert_eq!(f.registered(), f.src);
        let source: String = c
            .query_row("SELECT path FROM models WHERE name='A'", [], |r| r.get(0))
            .unwrap();
        assert!(Path::new(&source).starts_with(&f.src));
    }
}

#[test]
fn missing_empty_directories_and_blocking_files_are_reported() {
    let f = Fixture::new();
    let folder = f.dest.join("模型/空目录");
    fs::remove_dir(&folder).unwrap();
    let p = f.preview();
    assert_eq!(p.missing, ["模型/空目录/"]);
    assert!(p.token.is_some());
    fs::write(&folder, b"file in place of a folder").unwrap();
    let blocked = f.preview();
    assert!(blocked.token.is_none());
    assert!(blocked.conflicts.iter().any(|msg| msg.contains("空目录")));
}

#[test]
fn a_file_changed_after_hashing_rolls_back_the_whole_transaction() {
    let f = Fixture::new();
    let mut c = db(&f.home).unwrap();
    let tx = c.transaction().unwrap();
    let (plan, report) = preflight(&tx, &f.home, 1, &f.src, &f.dest).unwrap();
    assert!(report.conflicts.is_empty());
    fs::write(
        f.dest.join("模型/A.glb"),
        b"saved by editor after verification",
    )
    .unwrap();
    assert!(apply(&tx, 1, &f.src, &plan).is_err());
    drop(tx);
    assert_eq!(f.registered(), f.src);
}

#[test]
fn an_unindexed_saved_dependency_is_rebased_for_each_version_but_cannot_identify_a_project_alone() {
    let f = Fixture::new();
    let scene = f.dest.join("scene.gltf");
    let data = f.dest.join("data.bin");
    fs::write(
        &scene,
        r#"{"buffers":[{"uri":"data.bin"}],"images":[{"uri":"贴图.png"}]}"#,
    )
    .unwrap();
    fs::write(&data, b"original geometry").unwrap();
    fs::rename(&f.dest, &f.src).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let c = db(&f.home).unwrap();
    let id: i64 = c
        .query_row("SELECT id FROM models WHERE name='scene'", [], |r| r.get(0))
        .unwrap();
    let versions = [
        history::save(&f.home, id, "1").unwrap(),
        history::save(&f.home, id, "2").unwrap(),
    ];
    fs::rename(&f.src, &f.dest).unwrap();
    let report = f.preview();
    assert_eq!(report.matched.len(), 5);
    f.confirm(&report.token.unwrap()).unwrap();
    assert!(history::changes(&f.home, id, true).unwrap().is_empty());
    let before = fs::metadata(&data).unwrap().modified().unwrap();
    fs::write(&data, b"modified geometry").unwrap();
    fs::File::options()
        .write(true)
        .open(&data)
        .unwrap()
        .set_modified(before)
        .unwrap();
    let changes = history::changes(&f.home, id, true).unwrap();
    assert_eq!(changes[0].kind, "modified");
    assert_eq!(changes[0].relative, "data.bin");
    for v in versions {
        let saved = history::version(&c, v).unwrap();
        let bin = saved.files.iter().find(|r| r.format == "bin").unwrap();
        assert_eq!(Path::new(&bin.original), data);
        assert_eq!(
            history::content(&f.home, bin.id).unwrap().0,
            b"original geometry"
        );
    }
    fs::rename(&f.dest, &f.src).unwrap();
    let back = || {
        preview(
            &f.home,
            &f.state,
            1,
            &report.destination,
            Some(f.src.clone().into()),
        )
        .unwrap()
        .unwrap()
    };
    assert_eq!(back().changed, ["data.bin"]);
    fs::write(Path::new(&f.src).join("data.bin"), b"original geometry").unwrap();
    for p in ["模型/A.glb", "模型/B.glb", "贴图.png", "scene.gltf"] {
        fs::remove_file(Path::new(&f.src).join(p)).unwrap();
    }
    let only_buffer = back();
    assert_eq!(only_buffer.matched, ["data.bin"]);
    assert!(only_buffer.token.is_none());
}

#[test]
fn changes_need_an_explicit_acknowledgement_on_the_native_side() {
    let f = Fixture::new();
    fs::write(f.dest.join("模型/B.glb"), b"other model").unwrap();
    let report = f.preview();
    assert!(confirm(&f.home, &f.state, &report.token.unwrap(), false).is_err());
    assert_eq!(f.registered(), f.src);
}

#[test]
fn a_same_name_in_a_new_subfolder_is_not_matched_automatically() {
    let f = Fixture::new();
    fs::rename(f.dest.join("模型/B.glb"), f.dest.join("B.glb")).unwrap();
    let p = f.preview();
    assert!(p.token.is_none());
    assert!(p.conflicts.iter().any(|msg| msg.contains("B.glb")));
    assert_eq!(p.missing, ["模型/B.glb"]);
    assert_eq!(p.added, ["B.glb"]);
}

#[test]
fn a_discarded_superseded_or_expired_preview_is_not_replayable() {
    let f = Fixture::new();
    let stale = f.preview().token.unwrap();
    let active = f.preview().token.unwrap();
    assert!(take(&f.state, &stale).is_err());
    take(&f.state, &active).unwrap();
    assert!(f.confirm(&active).is_err());
    let expired = f.preview().token.unwrap();
    f.state.0.lock().unwrap().as_mut().unwrap().issued -= Duration::from_secs(3600);
    assert!(f.confirm(&expired).is_err());
    assert_eq!(f.registered(), f.src);
}

#[cfg(windows)]
#[test]
fn unavailable_drive_errors_are_distinct_from_access_denied() {
    use windows_sys::Win32::Foundation::{
        ERROR_ACCESS_DENIED, ERROR_DEVICE_NOT_CONNECTED, ERROR_INVALID_DRIVE, ERROR_NOT_READY,
        ERROR_NO_MEDIA_IN_DRIVE,
    };
    let detached = |code: u32| drive_missing(&std::io::Error::from_raw_os_error(code as i32));
    for code in [
        ERROR_INVALID_DRIVE,
        ERROR_NOT_READY,
        ERROR_NO_MEDIA_IN_DRIVE,
        ERROR_DEVICE_NOT_CONNECTED,
    ] {
        assert!(detached(code), "{code}");
    }
    assert!(!detached(ERROR_ACCESS_DENIED));
}

#[test]
fn occupancy_distinguishes_an_already_connected_project_from_file_conflicts() {
    let f = Fixture::new();
    catalog::connect(&f.home, vec![f.dest.clone()], None).unwrap();
    let report = serde_json::to_value(f.preview()).unwrap();
    assert!(report["token"].is_null());
    assert!(report["occupied"][0]
        .as_str()
        .is_some_and(|s| s.contains("新盘")));
}

#[test]
fn occupied_files_do_not_let_a_second_project_claim_the_same_directory() {
    let f = Fixture::new();
    let manual = f.dest.join("模型/B.glb");
    catalog::connect(&f.home, vec![manual.clone()], None).unwrap();
    let report = f.preview();
    assert!(report.token.is_none());
    let c = db(&f.home).unwrap();
    let path: String = c
        .query_row("SELECT path FROM models WHERE project_id=2", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(Path::new(&path), manual);
    assert_eq!(f.registered(), f.src);
}

#[cfg(any(windows, unix))]
#[test]
fn a_directory_link_cannot_redirect_a_tracked_subtree() {
    let f = Fixture::new();
    let from = f.dest.join("模型");
    let to = f.root.join("external");
    fs::rename(&from, &to).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&to, &from).unwrap();
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_dir(&to, &from) {
        if e.raw_os_error() == Some(1314) {
            return;
        } // Developer mode is optional.
        panic!("{e}");
    }
    let p = f.preview();
    assert!(p.token.is_none());
    assert!(p.conflicts.iter().any(|msg| msg.contains("模型")));
    assert_eq!(f.registered(), f.src);
}

#[test]
fn a_moved_version_buffer_cannot_be_accepted_as_an_ordinary_missing_file() {
    let f = Fixture::new();
    let scene = f.dest.join("scene.gltf");
    let data = f.dest.join("data.bin");
    fs::write(&scene, r#"{"buffers":[{"uri":"data.bin"}]}"#).unwrap();
    fs::write(&data, b"geometry").unwrap();
    fs::rename(&f.dest, &f.src).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let c = db(&f.home).unwrap();
    let id: i64 = c
        .query_row(
            "SELECT id FROM models WHERE relative='scene.gltf'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let version = history::save(&f.home, id, "换盘前").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    let folder = f.dest.join("子目录");
    fs::create_dir(&folder).unwrap();
    let other = folder.join("other.bin");
    fs::rename(&data, &other).unwrap();
    let missing = f.preview();
    assert_eq!(missing.missing, ["data.bin"]);
    let token = missing.token.unwrap();
    let moved = folder.join("data.bin");
    fs::rename(&other, &moved).unwrap();
    let (_, blocked) = preflight(&c, &f.home, 1, &f.src, &f.dest).unwrap();
    assert!(blocked.matched.iter().any(|s| s == "scene.gltf"));
    assert!(blocked
        .conflicts
        .iter()
        .any(|s| s.contains("子目录/data.bin")));
    assert!(f.confirm(&token).is_err(), "确认时也须重查新增的同名依赖");
    assert!(f.preview().token.is_none());
    assert!(blocked.added.is_empty());
    assert_eq!(f.registered(), f.src);
    let saved = history::version(&c, version).unwrap();
    let buffer = saved
        .files
        .iter()
        .find(|item| item.format == "bin")
        .unwrap();
    assert_eq!(
        Path::new(&buffer.original),
        Path::new(&f.src).join("data.bin")
    );
    assert_eq!(fs::read(&moved).unwrap(), b"geometry");
}

#[cfg(windows)]
#[test]
fn a_missing_file_in_a_recased_directory_keeps_its_id_tags_group_and_version_after_refresh() {
    use crate::assets;
    let f = Fixture::new();
    let original = f.dest.join("Models");
    fs::create_dir(&original).unwrap();
    fs::write(original.join("A.glb"), b"working model").unwrap();
    fs::write(original.join("B.glb"), b"other model").unwrap();
    fs::rename(&f.dest, &f.src).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let c = db(&f.home).unwrap();
    let file = |path: &str| -> i64 {
        c.query_row("SELECT id FROM models WHERE relative=?1", [path], |r| {
            r.get(0)
        })
        .unwrap()
    };
    let a = file("Models/A.glb");
    let b = file("Models/B.glb");
    catalog::edit(&f.home, b, "部件".into(), vec!["保留标签".into()], true, 15).unwrap();
    let group = assets::save(
        &f.home,
        &assets::Draft {
            id: None,
            generation: None,
            project_id: 1,
            name: "家具组合".into(),
            preview_id: a,
            members: vec![
                assets::Member {
                    file_id: a,
                    role: "source".into(),
                },
                assets::Member {
                    file_id: b,
                    role: "export".into(),
                },
            ],
        },
    )
    .unwrap()
    .0;
    history::save(&f.home, -group, "保留版本").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    fs::remove_file(original.join("B.glb")).unwrap();
    let actual = f.dest.join("models");
    let temp = f.dest.join("intermediate");
    fs::rename(&original, &temp).unwrap();
    fs::rename(&temp, &actual).unwrap();
    let report = f.preview();
    assert!(report.matched.iter().any(|s| s == "models/A.glb"));
    f.confirm(&report.token.unwrap()).unwrap();
    let target = actual.join("B.glb");
    fs::write(&target, b"other model").unwrap();
    let refreshed = serde_json::to_value(catalog::refresh(&f.home, Some(1)).unwrap()).unwrap();
    assert_eq!(file("models/B.glb"), b, "刷新不应为缺失文件另建卡片");
    assert_eq!(refreshed["models"].as_array().unwrap().len(), 5);
    assert_eq!(refreshed["groups"][0]["members"][1]["fileId"], b);
    let restored = refreshed["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == b)
        .unwrap();
    assert_eq!(restored["tags"][0], "保留标签");
    assert_eq!(restored["favorite"], true);
    assert_eq!(restored["missing"], false);
    assert!(history::changes(&f.home, -group, true).unwrap().is_empty());
    assert_eq!(catalog::current_file(&f.home, b).unwrap(), target);
    assert_eq!(report.missing, ["models/B.glb"]);
}

#[cfg(windows)]
#[test]
fn a_missing_file_restored_with_different_case_after_relink_stays_in_its_original_group() {
    use crate::assets;
    let f = Fixture::new();
    fs::rename(&f.dest, &f.src).unwrap();
    let c = db(&f.home).unwrap();
    let model = |name: &str| {
        c.query_row("SELECT id FROM models WHERE name=?1", [name], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let a = model("A");
    let b = model("B");
    catalog::edit(&f.home, b, "已有部件".into(), vec!["保留".into()], true, 11).unwrap();
    let group = assets::save(
        &f.home,
        &assets::Draft {
            id: None,
            generation: None,
            project_id: 1,
            name: "归组".into(),
            preview_id: a,
            members: vec![
                assets::Member {
                    file_id: a,
                    role: "source".into(),
                },
                assets::Member {
                    file_id: b,
                    role: "export".into(),
                },
            ],
        },
    )
    .unwrap()
    .0;
    let v = history::save(&f.home, -group, "大写文件名").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    fs::remove_file(f.dest.join("模型/B.glb")).unwrap();
    f.confirm(&f.preview().token.unwrap()).unwrap();
    let actual = f.dest.join("模型").join("b.glb");
    fs::write(&actual, b"mesh b").unwrap();
    let after = serde_json::to_value(catalog::refresh(&f.home, Some(1)).unwrap()).unwrap();
    assert_eq!(after["models"].as_array().unwrap().len(), 3);
    let restored = after["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == b)
        .unwrap();
    assert_eq!(restored["relative"], "模型/b.glb");
    assert_eq!(restored["path"], actual.to_str().unwrap());
    assert_eq!(restored["favorite"], true);
    assert_eq!(restored["tags"][0], "保留");
    assert_eq!(restored["missing"], false);
    assert_eq!(after["groups"][0]["members"][1]["fileId"], b);
    let saved = history::version(&c, v).unwrap();
    assert_eq!(saved.files[1].original, actual.to_str().unwrap());
    assert_eq!(saved.files[1].relative, "B.glb");
    assert!(history::changes(&f.home, -group, true).unwrap().is_empty());
}

#[test]
fn a_directory_change_after_digest_validation_always_rolls_back() {
    for mode in 0..4 {
        let f = Fixture::new();
        let old = f.dest.join("模型/B.glb");
        let extra = f.dest.join("other.glb");
        fs::remove_file(&old).unwrap();
        fs::write(&extra, b"new").unwrap();
        let mut c = db(&f.home).unwrap();
        let tx = c.transaction().unwrap();
        let (plan, report) = preflight(&tx, &f.home, 1, &f.src, &f.dest).unwrap();
        assert!(!report.blocked());
        match mode {
            0 => fs::write(f.dest.join("模型/空目录/B.glb"), b"mesh b").unwrap(),
            1 => fs::remove_file(extra).unwrap(),
            2 => fs::create_dir(f.dest.join("other")).unwrap(),
            _ => fs::write(extra, b"edited extra").unwrap(),
        }
        assert!(apply(&tx, 1, &f.src, &plan).is_err(), "mode {mode}");
        drop(tx);
        assert_eq!(f.registered(), f.src);
    }
}

#[test]
fn a_relinked_file_with_unchanged_size_and_time_cannot_reuse_a_stale_cover_or_evade_quick_comparison(
) {
    let f = Fixture::new();
    fs::rename(&f.dest, &f.src).unwrap();
    let c = db(&f.home).unwrap();
    let id = c
        .query_row("SELECT id FROM models WHERE name='A'", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap();
    let v = history::save(&f.home, id, "原件").unwrap();
    let frozen = history::version(&c, v).unwrap().files.remove(0);
    let cached = catalog::thumbnail(&f.home, id, frozen.mtime, frozen.bytes);
    fs::write(&cached, b"old cover").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    let mesh = f.dest.join("模型/A.glb");
    let time = fs::metadata(&mesh).unwrap().modified().unwrap();
    fs::write(&mesh, b"mesh x").unwrap();
    fs::File::options()
        .write(true)
        .open(&mesh)
        .unwrap()
        .set_modified(time)
        .unwrap();
    let plan = f.preview();
    assert_eq!(plan.changed, ["模型/A.glb"]);
    assert!(cached.exists());
    assert!(confirm(&f.home, &f.state, &plan.token.unwrap(), false).is_err());
    assert!(cached.exists());
    f.confirm(&f.preview().token.unwrap()).unwrap();
    assert!(!cached.exists());
    let current = history::version(&c, v).unwrap().files.remove(0);
    assert_eq!(
        (current.bytes, current.mtime, current.digest),
        (frozen.bytes, frozen.mtime, frozen.digest)
    );
    assert_eq!(history::content(&f.home, frozen.id).unwrap().0, b"mesh a");
    assert_eq!(history::pending(&f.home).unwrap().len(), 1);
    assert_eq!(
        history::changes(&f.home, id, false).unwrap()[0].kind,
        "modified"
    );
    fs::write(&mesh, b"mesh a").unwrap();
    fs::File::options()
        .write(true)
        .open(&mesh)
        .unwrap()
        .set_modified(time)
        .unwrap();
    assert!(history::pending(&f.home).unwrap().is_empty());
    fs::write(&mesh, b"mesh y").unwrap();
    fs::File::options()
        .write(true)
        .open(&mesh)
        .unwrap()
        .set_modified(time)
        .unwrap();
    history::save(&f.home, id, "更换模型").unwrap();
    assert!(history::pending(&f.home).unwrap().is_empty());
}

#[test]
fn a_late_unindexed_buffer_collision_is_also_checked_at_commit() {
    let f = Fixture::new();
    fs::write(
        f.dest.join("scene.gltf"),
        r#"{"buffers":[{"uri":"data.bin"}]}"#,
    )
    .unwrap();
    fs::write(f.dest.join("data.bin"), b"geometry").unwrap();
    fs::rename(&f.dest, &f.src).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let mut c = db(&f.home).unwrap();
    let id: i64 = c
        .query_row(
            "SELECT id FROM models WHERE relative='scene.gltf'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    history::save(&f.home, id, "换盘前").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    fs::remove_file(f.dest.join("data.bin")).unwrap();
    let tx = c.transaction().unwrap();
    let (plan, report) = preflight(&tx, &f.home, 1, &f.src, &f.dest).unwrap();
    assert!(!report.blocked());
    fs::write(f.dest.join("模型/data.bin"), b"geometry").unwrap();
    assert!(apply(&tx, 1, &f.src, &plan).is_err());
    drop(tx);
    assert_eq!(f.registered(), f.src);
}

fn blend_relocation(missing: bool, changed: bool) {
    let f = Fixture::new();
    let file = f.dest.join("Rig.blend");
    let original = b"BLENDERa";
    fs::write(&file, original).unwrap();
    let time = fs::metadata(&file).unwrap().modified().unwrap();
    fs::rename(&f.dest, &f.src).unwrap();
    catalog::refresh(&f.home, Some(1)).unwrap();
    let c = db(&f.home).unwrap();
    let id: i64 = c
        .query_row("SELECT id FROM models WHERE name='Rig'", [], |r| r.get(0))
        .unwrap();
    let version = history::save(&f.home, id, "原工程").unwrap();
    let frozen = history::version(&c, version).unwrap().files.remove(0);
    let cover = catalog::thumbnail(&f.home, id, frozen.mtime, frozen.bytes);
    let preview = crate::studio::cache_path(&f.home, id).unwrap();
    fs::create_dir_all(preview.parent().unwrap()).unwrap();
    let other = preview.with_file_name("blend-999-1-1.glb");
    fs::write(&cover, b"old cover").unwrap();
    fs::write(&preview, b"old preview").unwrap();
    fs::write(&other, b"unrelated preview").unwrap();
    fs::rename(&f.src, &f.dest).unwrap();
    if missing {
        fs::remove_file(&file).unwrap();
        let report = f.preview();
        assert_eq!(report.missing, ["Rig.blend"]);
        f.confirm(&report.token.unwrap()).unwrap();
        assert!(cover.exists() && preview.exists());
    }
    let contents = if changed { b"BLENDERb" } else { original };
    fs::write(&file, contents).unwrap();
    fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(time)
        .unwrap();
    if missing {
        catalog::refresh(&f.home, Some(1)).unwrap();
    } else {
        let report = f.preview();
        assert_eq!(report.changed, ["Rig.blend"]);
        f.confirm(&report.token.unwrap()).unwrap();
    }
    assert_eq!(
        history::pending(&f.home).unwrap().len(),
        usize::from(changed)
    );
    assert_eq!(
        history::changes(&f.home, id, false)
            .unwrap()
            .first()
            .map(|c| c.kind),
        changed.then_some("modified")
    );
    assert_eq!(crate::studio::cache_path(&f.home, id).unwrap(), preview);
    assert_eq!(cover.exists(), !changed);
    assert_eq!(preview.exists(), !changed);
    assert_eq!(fs::read(&other).unwrap(), b"unrelated preview");
    assert_eq!(fs::read(&file).unwrap(), contents);
    let object = history::store::path(&f.home, &frozen.digest).unwrap();
    assert_eq!(fs::read(object).unwrap(), original);
}

#[test]
fn changed_blend_invalidates_the_generated_scene_as_well_as_the_cover() {
    blend_relocation(false, true);
}

#[test]
fn restored_blend_with_matching_stat_is_verified_before_reusing_previews() {
    blend_relocation(true, true);
    blend_relocation(true, false);
}
