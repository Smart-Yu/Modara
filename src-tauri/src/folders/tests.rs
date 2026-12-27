use super::*;
use crate::database;

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
#[test]
fn project_folder_creation_is_nested_durable_and_local() {
    let tmp = Scratch(std::env::temp_dir().join(format!(
        "md-folders-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    )));
    std::fs::create_dir(&tmp.0).unwrap();
    let home = tmp.0.join("library");
    database::init_library(&home, None).unwrap();
    let c = db(&home).unwrap();
    c.execute(
        "INSERT INTO projects(name,root) VALUES('测试 / 角色','')",
        [],
    )
    .unwrap();
    let id = c.last_insert_rowid();
    let (_, path) = create_child(&home, id, None, "  武器  ").unwrap();
    let root = Path::new(&path).parent().unwrap().to_str().unwrap();
    assert!(Path::new(&path).is_dir());
    assert!(Path::new(&path).starts_with(home.join("Projects")));
    assert!(create_child(&home, id, None, "外部").is_err());
    assert!(create_child(&home, id, Some(root), "武器").is_err());
    for invalid in [
        "",
        "..",
        "../越界",
        r"反\斜杠",
        "a/b",
        ".git",
        "CON.txt",
        "LPT1",
        "chapter.",
        "node_modules",
        "bad:ads",
    ] {
        assert!(
            create_child(&home, id, Some(root), invalid).is_err(),
            "{invalid}"
        );
    }
    assert!(create_child(&home, id, Some(tmp.0.to_str().unwrap()), "越界").is_err());
    assert!(create_child(&home, id, Some(&format!("{root}/..")), "越界").is_err());
    let (_, sub) = create_child(&home, id, Some(&path), "细节 A").unwrap();
    assert!(Path::new(&sub).is_dir());
    assert_eq!(
        project_root(&home, id, Some(&sub)).unwrap(),
        PathBuf::from(&sub)
    );
    let external = Path::new(&sub).join("无模型");
    std::fs::create_dir(&external).unwrap();
    refresh(&home, None).unwrap();
    assert!(list(&c, id).unwrap()[0]
        .directories
        .contains(&"武器/细节 A/无模型".to_owned()));
    std::fs::remove_dir(external).unwrap();
    refresh(&home, None).unwrap();
    assert_eq!(list(&c, id).unwrap()[0].directories.len(), 2);
    c.execute("UPDATE projects SET archived=1", []).unwrap();
    assert!(create_child(&home, id, Some(&path), "已归档").is_err());
    assert!(!tmp.0.join("越界").exists());
}

#[test]
fn broad_roots_do_not_grant_write_access_to_internal_storage_or_other_projects() {
    let tmp = Scratch(std::env::temp_dir().join(format!(
        "md-broad-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    )));
    std::fs::create_dir(&tmp.0).unwrap();
    let home = tmp.0.join("library");
    database::init_library(&home, None).unwrap();
    let c = db(&home).unwrap();
    let sub = tmp.0.join("second");
    std::fs::create_dir(&sub).unwrap();
    let reserved = home.join("Objects");
    std::fs::create_dir_all(&reserved).unwrap();
    connect(&home, vec![tmp.0.clone()], None).unwrap();
    connect(&home, vec![sub.clone()], None).unwrap();
    let parent = tmp.0.to_str();
    let child = sub.to_str();
    for location in [child, reserved.to_str(), home.to_str()] {
        assert!(create_child(&home, 1, location, "误写").is_err());
    }
    assert!(!sub.join("误写").exists());
    for invalid in ["树".repeat(86), "nul .txt".into(), "COM¹".into()] {
        assert!(create_child(&home, 1, parent, &invalid).is_err());
    }
    create_child(&home, 2, child, "自己").unwrap();
    connect(&home, vec![sub.clone()], Some(1)).unwrap();
    create_child(&home, 1, child, "已共享").unwrap();
    c.execute(
        "UPDATE folders SET offline=1 WHERE path=?1",
        [child.unwrap()],
    )
    .unwrap();
    assert!(create_child(&home, 1, child, "离线").is_err());
    create_child(&home, 1, parent, "主项目").unwrap();
}

fn root_fixture() -> (Scratch, PathBuf, PathBuf) {
    let tmp = Scratch(std::env::temp_dir().join(format!(
        "md-root-test-{}-{:?}",
        std::process::id(),
        std::thread::current().id()
    )));
    std::fs::create_dir(&tmp.0).unwrap();
    let home = tmp.0.join("library");
    database::init_library(&home, None).unwrap();
    let root = tmp.0.join("Projects").join("Art");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("old.glb"), b"old").unwrap();
    connect(&home, vec![root.clone()], None).unwrap();
    (tmp, home, root)
}
#[test]
fn a_registered_noncanonical_root_is_offline_without_importing_its_current_target() {
    let (_tmp, home, root) = root_fixture();
    let c = db(&home).unwrap();
    let alias = root.join("..").join("Art");
    c.execute("UPDATE folders SET path=?1", [alias.to_str().unwrap()])
        .unwrap();
    std::fs::write(root.join("foreign.glb"), b"other").unwrap();
    refresh(&home, None).unwrap();
    assert!(list(&c, 1).unwrap()[0].offline);
    assert_eq!(
        indexed_paths(&c, "SELECT id,path FROM models WHERE project_id=?1", 1)
            .unwrap()
            .len(),
        1
    );
}

#[cfg(any(windows, unix))]
#[test]
fn a_link_in_an_ancestor_cannot_attach_another_tree_to_the_registered_root() {
    let (tmp, home, root) = root_fixture();
    let parent = root.parent().unwrap();
    let other = tmp.0.join("other");
    std::fs::create_dir_all(other.join("Art")).unwrap();
    std::fs::write(other.join("Art/foreign.glb"), b"other").unwrap();
    std::fs::rename(parent, tmp.0.join("offline")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&other, parent).unwrap();
    #[cfg(windows)]
    if let Err(err) = std::os::windows::fs::symlink_dir(&other, parent) {
        if err.raw_os_error() == Some(1314) {
            return;
        }
        panic!("{err}");
    }
    let c = db(&home).unwrap();
    refresh(&home, None).unwrap();
    assert!(list(&c, 1).unwrap()[0].offline);
    let models = indexed_paths(&c, "SELECT id,path FROM models WHERE project_id=?1", 1).unwrap();
    assert_eq!(models.len(), 1);
    assert!(models[0].1.ends_with("old.glb"));
    let missing: bool = c
        .query_row("SELECT missing FROM models", [], |r| r.get(0))
        .unwrap();
    assert!(!missing);
}
#[cfg(windows)]
#[test]
fn matching_a_returned_file_by_case_is_rejected_when_two_index_records_claim_it() {
    let (_tmp, home, root) = root_fixture();
    let c = db(&home).unwrap();
    c.execute("UPDATE models SET missing=1", []).unwrap();
    let conflict = root.join("OLD.GLB");
    c.execute(
        "INSERT INTO models(project_id,name,path,relative,format,bytes,mtime,missing)
        VALUES(1,'duplicate',?1,'OLD.GLB','glb',3,0,1)",
        [conflict.to_str().unwrap()],
    )
    .unwrap();
    let duplicate = c.last_insert_rowid();
    c.execute(
        "INSERT INTO folder_models SELECT id,?1 FROM folders",
        [duplicate],
    )
    .unwrap();
    std::fs::rename(root.join("old.glb"), root.join("tmp")).unwrap();
    std::fs::rename(root.join("tmp"), root.join("Old.glb")).unwrap();
    assert!(refresh(&home, None).is_err());
    assert_eq!(
        c.query_row("SELECT count(*) FROM models WHERE missing=1", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        c.query_row("SELECT count(*) FROM models", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        2
    );
}
