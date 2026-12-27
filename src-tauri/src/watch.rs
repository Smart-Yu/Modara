//! Watch connected folders recursively. For individually imported files, listen only
//! for the selected filenames and the sidecars of the latest saved version.
use crate::{
    catalog,
    database::{db, db_err, Result},
    deps,
};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::{BTreeSet, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::{AppHandle, Emitter};

fn key(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        PathBuf::from(value.strip_prefix(r"\\?\").unwrap_or(&value).to_lowercase())
    }
    #[cfg(not(windows))]
    path.to_path_buf()
}
#[derive(PartialEq)]
pub struct Plan {
    home: PathBuf,
    roots: BTreeSet<PathBuf>,
    folders: HashSet<PathBuf>,
    files: HashSet<PathBuf>,
    parents: BTreeSet<PathBuf>,
}
impl Plan {
    pub fn read(home: &Path) -> Result<Self> {
        let roots: BTreeSet<_> = catalog::watch_roots(home)?
            .into_iter()
            .filter(|p| deps::local_directory(p) == Ok(true))
            .collect();
        let folders = roots.iter().map(|p| key(p)).collect();
        let mut plan = Self {
            home: key(home),
            roots,
            folders,
            files: HashSet::new(),
            parents: BTreeSet::new(),
        };
        let c = db(home)?;
        let mut query=c.prepare("
            SELECT m.path FROM models m JOIN projects p ON p.id=m.project_id
              WHERE p.archived=0 AND NOT EXISTS(SELECT 1 FROM folder_models fm WHERE fm.model_id=m.id)
            UNION
            SELECT vf.original FROM version_files vf
              JOIN versions v ON vf.version_id=v.id JOIN projects p ON p.id=v.project_id
              WHERE p.archived=0 AND vf.model_id IS NULL
               AND v.id=(SELECT latest.id FROM versions latest WHERE latest.entity=v.entity ORDER BY latest.number DESC LIMIT 1)
               AND ((v.entity>0 AND EXISTS(SELECT 1 FROM models WHERE id=v.entity))
                 OR (v.entity<0 AND EXISTS(SELECT 1 FROM asset_groups WHERE id=-v.entity)))"
        ).map_err(db_err)?;
        let paths = query
            .query_map([], |r| r.get::<_, String>(0).map(PathBuf::from))
            .map_err(db_err)?;
        for path in paths {
            let path = path.map_err(db_err)?;
            let normalized = key(&path);
            if !path.is_absolute() || plan.under_root(&normalized) {
                continue;
            }
            if let Some(parent) = path.parent() {
                plan.parents.insert(parent.to_owned());
                plan.files.insert(normalized);
            }
        }
        plan.parents
            .retain(|path| deps::local_directory(path) == Ok(true));
        Ok(plan)
    }
    fn under_root(&self, path: &Path) -> bool {
        path.ancestors().any(|p| self.folders.contains(p))
    }
    pub fn relevant(&self, path: &Path) -> bool {
        let p = key(path);
        if p.starts_with(&self.home)
            && !["示例项目", "Projects", "Reused"]
                .iter()
                .any(|d| p.starts_with(self.home.join(key(Path::new(d)))))
        {
            return false;
        }
        self.files.contains(&p) || self.under_root(&p)
    }
}

pub struct Active {
    plan: Arc<Plan>,
    _watcher: RecommendedWatcher,
    complete: bool,
}
impl Active {
    pub fn install(current: &mut Option<Self>, home: &Path, app: &AppHandle) -> Result<()> {
        let plan = Arc::new(Plan::read(home)?);
        if current
            .as_ref()
            .is_some_and(|x| x.complete && x.plan == plan)
        {
            return Ok(());
        }
        let handle = app.clone();
        let filter = plan.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if let Ok(e) = event {
                    if matches!(
                        e.kind,
                        EventKind::Create(_)
                            | EventKind::Remove(_)
                            | EventKind::Modify(_)
                            | EventKind::Any
                    ) && (e.paths.is_empty() || e.paths.iter().any(|p| filter.relevant(p)))
                    {
                        let _ = handle.emit("directory-changed", ());
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let mut complete = true;
        for root in &plan.roots {
            complete &= watcher.watch(root, RecursiveMode::Recursive).is_ok();
        }
        for parent in &plan.parents {
            complete &= watcher.watch(parent, RecursiveMode::NonRecursive).is_ok();
        }
        *current = Some(Self {
            plan,
            _watcher: watcher,
            complete,
        });
        Ok(())
    }
}
