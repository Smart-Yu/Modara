//! Read-only duplicate and dependency checks, scoped to one project or the entire library.
use crate::database::{db, db_err, Result};
use crate::scan;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
pub struct Audit {
    pub files: usize,
    pub missing: Vec<i64>,
    pub dependencies: Vec<(i64, Vec<String>)>,
    pub duplicates: Vec<Vec<i64>>,
}
fn hash_file(path: &Path) -> std::io::Result<Vec<u8>> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = fs::File::open(path)?;
    let mut buf = vec![0; 256 * 1024];
    let mut hash = Sha256::new();
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash.finalize().to_vec())
}
pub fn audit(home: &Path, project_id: Option<i64>) -> Result<Audit> {
    use std::collections::{BTreeMap, HashSet};
    let mut result = Audit {
        files: 0,
        missing: vec![],
        dependencies: vec![],
        duplicates: vec![],
    };
    let mut paths = HashSet::new();
    let mut by_size = BTreeMap::<i64, Vec<(i64, PathBuf)>>::new();
    // Release the read transaction before touching large files on disk.
    let candidates = {
        let c = db(home)?;
        let mut q = c
            .prepare(
                "SELECT m.id,m.path,m.format FROM models m
            JOIN projects p ON p.id=m.project_id
            WHERE ((?1 IS NULL AND p.archived=0) OR m.project_id=?1)
            AND m.id NOT IN (SELECT model_id FROM offline_models)
            ORDER BY p.demo, m.rank, m.id DESC",
            )
            .map_err(db_err)?;
        let rows = q
            .query_map([project_id], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(db_err)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?
    };
    for (id, source, format) in candidates {
        if !paths.insert(source.clone()) {
            continue;
        }
        result.files += 1;
        let path = PathBuf::from(source);
        let Ok(meta) = scan::inspect_file(&path) else {
            result.missing.push(id);
            continue;
        };
        if path != Path::new(&meta.path) {
            result.missing.push(id);
            continue;
        }
        if matches!(format.as_str(), "obj" | "gltf" | "fbx" | "glb") {
            let missing = crate::deps::missing_dependencies(&path);
            if !missing.is_empty() {
                result.dependencies.push((id, missing))
            }
        }
        by_size.entry(meta.bytes).or_default().push((id, path));
    }
    for (_, candidates) in by_size
        .into_iter()
        .filter(|(size, set)| *size > 0 && set.len() > 1)
    {
        let mut by_hash = BTreeMap::<Vec<u8>, Vec<i64>>::new();
        for (id, path) in candidates {
            match hash_file(&path) {
                Ok(hash) => by_hash.entry(hash).or_default().push(id),
                Err(_) => result.missing.push(id),
            }
        }
        result
            .duplicates
            .extend(by_hash.into_values().filter(|g| g.len() > 1));
    }
    Ok(result)
}
