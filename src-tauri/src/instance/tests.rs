use super::*;
use std::sync::{Arc, Barrier};
struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "md-instance-{}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            std::thread::current().id()
        ));
        std::fs::create_dir(&root).unwrap();
        Self(root)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
#[test]
fn one_owner_across_concurrent_starts_including_cold_start() {
    let t = Temp::new();
    let b = Arc::new(Barrier::new(6));
    let handles: Vec<_> = (0..6)
        .map(|_| {
            let dir = t.0.clone();
            let barrier = b.clone();
            std::thread::spawn(move || {
                barrier.wait();
                enter(&dir, &[]).unwrap()
            })
        })
        .collect();
    let owners: Vec<_> = handles
        .into_iter()
        .filter_map(|h| h.join().unwrap())
        .collect();
    assert_eq!(owners.len(), 1);
    let messages = read_requests(&owners[0].dir);
    assert_eq!(messages.len(), 5);
    assert!(messages.iter().all(Vec::is_empty));
    assert!(read_requests(&owners[0].dir).is_empty());
    drop(owners);
    assert!(enter(&t.0, &[]).unwrap().is_some());
}

#[test]
fn activation_preserves_unicode_paths_and_library_isolation() {
    let t = Temp::new();
    let p = t.0.join("导入 作品.glb");
    std::fs::write(&p, b"fixture").unwrap();
    let own = enter(&t.0, &[]).unwrap().unwrap();
    let alt = enter(&t.0.join("Other"), &[]).unwrap().unwrap();
    assert!(enter(&t.0, std::slice::from_ref(&p)).unwrap().is_none());
    assert!(enter(&t.0, &[]).unwrap().is_none());
    let unrelated = own.dir.join("note.txt");
    std::fs::write(&unrelated, b"keep").unwrap();
    let messages = read_requests(&own.dir);
    assert_eq!(messages.len(), 2);
    assert!(messages.contains(&vec![p]));
    assert!(messages.contains(&vec![]));
    assert!(read_requests(&alt.dir).is_empty());
    assert_eq!(std::fs::read(&unrelated).unwrap(), b"keep");
}
