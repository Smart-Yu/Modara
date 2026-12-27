//! Trace one indexed image to explicit groups and local file references.
//! No path argument is accepted from the webview. A matching filename is never evidence.
use crate::locale::tr;
use crate::{
    catalog,
    commands::{blocking, Workspace},
    database::{db, db_err, Result},
    deps, game, scan,
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

#[derive(Debug, PartialEq, Serialize)]
pub struct Reference {
    pub entity: i64,
    pub declared: bool,
    pub assigned: bool,
}
#[derive(Serialize)]
pub struct Impact {
    pub users: Vec<Reference>,
    path: String,
    partial: usize,
}

fn normalized(p: &Path) -> PathBuf {
    #[cfg(windows)]
    return PathBuf::from(p.to_string_lossy().to_lowercase());
    #[cfg(not(windows))]
    p.to_path_buf()
}

fn references(path: &Path, target: &Path) -> (bool, bool) {
    if deps::local_file(path) != Ok(true) {
        return (false, true);
    }
    if deps::extension(path, "fbx") {
        let Ok(scene) = crate::fbx::inspect(path) else {
            return (false, true);
        };
        let Some(base) = path.parent() else {
            return (false, true);
        };
        // A nearby fallback is useful in previews but is not a declared relative path.
        let mut partial = false;
        for tex in scene.textures {
            if tex.embedded.is_some() {
                continue;
            }
            if let Some(relative) = tex.declared {
                if normalized(&base.join(relative)) == target {
                    return (true, partial);
                }
            } else {
                partial = true
            }
        }
        return (false, partial);
    }
    let mut files = Vec::new();
    let issues = deps::check_dependencies(path, &mut files);
    let found = files.iter().any(|file| normalized(file) == target);
    (found, !issues.is_empty())
}

pub fn find(home: &Path, id: i64, index: Option<usize>) -> Result<Impact> {
    let raw = match index {
        Some(i) => game::external_image(home, id, i)?,
        None => {
            let (path, _, _) = catalog::lookup(home, id)?;
            if !scan::TEXTURES.iter().any(|ext| deps::extension(&path, ext)) {
                return Err(tr("请选择已收录的贴图文件", "Select an indexed texture file.").into());
            }
            path
        }
    };
    let target = normalized(&raw);
    let mut users = BTreeMap::new();
    let mut partial = 0;
    let candidates = {
        let c = db(home)?;
        let mut q=c.prepare(
           "SELECT COALESCE(-a.asset_id,m.id),m.path,a.role='texture',m.id IN (SELECT model_id FROM offline_models)
            FROM models m JOIN projects p ON p.id=m.project_id
            LEFT JOIN asset_members a ON a.model_id=m.id
            WHERE p.archived=0 AND (a.role='texture' OR m.format IN ('obj','glb','gltf','fbx'))"
        ).map_err(db_err)?;
        let mut files = BTreeMap::<PathBuf, Vec<i64>>::new();
        let mut rows = q.query([]).map_err(db_err)?;
        while let Some(row) = rows.next().map_err(db_err)? {
            let entity = row.get::<_, i64>(0).map_err(db_err)?;
            let path = PathBuf::from(row.get::<_, String>(1).map_err(db_err)?);
            let assigned = row
                .get::<_, Option<bool>>(2)
                .map_err(db_err)?
                .unwrap_or(false);
            if assigned {
                if normalized(&path) == target {
                    users.insert(
                        entity,
                        Reference {
                            entity,
                            assigned: true,
                            declared: false,
                        },
                    );
                }
            } else if path
                .parent()
                .is_some_and(|base| target.starts_with(normalized(base)))
            {
                if row.get::<_, bool>(3).map_err(db_err)? {
                    partial += 1;
                    continue;
                }
                files.entry(path).or_default().push(entity);
            }
        }
        files
    };
    // No database lock during model parsing. Restrict this pass to directories where
    // resolved local references are allowed to point at the selected image.
    for (path, entities) in candidates {
        let (found, limited) = references(&path, &target);
        if limited {
            partial += 1
        }
        if !found {
            continue;
        }
        for entity in entities {
            users
                .entry(entity)
                .or_insert(Reference {
                    entity,
                    declared: false,
                    assigned: false,
                })
                .declared = true;
        }
    }
    Ok(Impact {
        users: users.into_values().collect(),
        path: raw.to_string_lossy().into_owned(),
        partial,
    })
}

#[tauri::command]
pub async fn texture_references(app: AppHandle, id: i64, index: Option<usize>) -> Result<Impact> {
    blocking(move || find(&app.state::<Workspace>().home, id, index)).await
}
