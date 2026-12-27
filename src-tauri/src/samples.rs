//! Optional data-only project templates. No sample content in a standard workspace.
use crate::locale::{tr, tr_fmt};
use crate::{
    assets::{store, Draft, Member},
    catalog::thumbnail,
    database::{db_err, Result},
    deps, scan,
};
use rusqlite::{params, Transaction};
use serde::Deserialize;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
#[derive(Deserialize)]
struct Template {
    name: String,
    workflow: String,
    description: String,
    assets: Vec<Example>,
}
#[derive(Deserialize)]
struct Example {
    name: String,
    tags: Vec<String>,
    favorite: bool,
    cover: Option<String>,
    files: Vec<Part>,
}
#[derive(Deserialize)]
struct Part {
    source: String,
    path: String,
    role: String,
}
fn join(base: &Path, value: &str) -> Result<PathBuf> {
    if value.is_empty()
        || value.contains([':', '\\'])
        || value
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == ".." || p.ends_with([' ', '.']))
        || Path::new(value)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(tr("示例路径无效", "Invalid sample path.").into());
    }
    Ok(base.join(value))
}
fn copy_new(from: &Path, to: &Path, max: u64) -> Result<()> {
    if deps::local_file(from) != Ok(true)
        || fs::metadata(from).map_err(|e| e.to_string())?.len() > max
    {
        return Err(tr(
            "示例素材不可用或过大",
            "Sample content is unavailable or too large.",
        )
        .into());
    }
    if deps::local_file(to).map_err(String::from)? {
        return Ok(());
    }
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?
    }
    let mut source = fs::File::open(from).map_err(|e| e.to_string())?;
    let mut output = fs::File::create_new(to).map_err(|e| e.to_string())?;
    std::io::copy(&mut source, &mut output).map_err(|e| e.to_string())?;
    output.flush().map_err(|e| e.to_string())
}
pub fn seed(tx: &Transaction<'_>, home: &Path, template: &Path, fresh: bool) -> Result<()> {
    let path = template
        .canonicalize()
        .map_err(|_| tr("找不到示例清单", "Sample manifest not found."))?;
    let base = template
        .parent()
        .ok_or(tr("缺少示例根目录", "Missing root folder for the sample."))?;
    // Normalize parent components for fixtures without retaining Windows verbatim prefixes.
    let base = base.components().fold(PathBuf::new(), |mut path, item| {
        if item == Component::ParentDir {
            path.pop();
        } else {
            path.push(item.as_os_str());
        }
        path
    });
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 1024 * 1024 {
        return Err(tr("示例清单过大", "The sample manifest is too large.").into());
    }
    let preset: Template = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| tr_fmt!("无效的示例清单 {e}", "Invalid sample manifest: {e}"))?;
    let folder = join(&home.join("示例项目"), &preset.name)?;
    if !fresh {
        let ok: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE demo=1)
     AND NOT EXISTS(SELECT 1 FROM projects WHERE root=?1 OR (demo=1 AND name=?2))
     AND NOT EXISTS(SELECT 1 FROM folders WHERE path=?1)",
                params![folder.to_string_lossy(), preset.name],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if !ok {
            return Ok(());
        }
    }
    tx.execute(
        "INSERT INTO projects(name,root,demo,workflow,description) VALUES(?1,?2,1,?3,?4)",
        params![
            preset.name,
            folder.to_string_lossy(),
            preset.workflow,
            preset.description
        ],
    )
    .map_err(db_err)?;
    let pid = tx.last_insert_rowid();
    tx.execute(
        "INSERT INTO folders(project_id,path) VALUES(?1,?2)",
        params![pid, folder.to_string_lossy()],
    )
    .map_err(db_err)?;
    let folder_id = tx.last_insert_rowid();
    let mut aux_rank = preset.assets.len();
    for (i, asset) in preset.assets.iter().enumerate() {
        let mut members = vec![];
        if asset.files.is_empty() {
            return Err(tr(
                "示例资产缺少主文件",
                "The sample asset has no primary file.",
            )
            .into());
        }
        for (j, part) in asset.files.iter().enumerate() {
            let source = join(&base, &part.source)?;
            let dest = join(&folder, &part.path)?;
            let ext = dest
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !scan::FORMATS.contains(&ext.as_str()) && !scan::auxiliary(&ext) {
                return Err(tr("不支持的示例文件类型", "Unsupported sample file type.").into());
            }
            copy_new(&source, &dest, 128 * 1024 * 1024)?;
            let m = scan::inspect_file(&dest)?;
            let rank = if j == 0 {
                i + 1
            } else {
                aux_rank += 1;
                aux_rank
            };
            let tags = serde_json::to_string(&asset.tags).map_err(|e| e.to_string())?;
            let name = if j == 0 { &asset.name } else { &m.name };
            tx.execute("INSERT INTO models(project_id,name,path,relative,format,bytes,mtime,tags,favorite,rank)
       VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
       params![pid,name,m.path,part.path,m.format,m.bytes,m.mtime,tags,j==0 && asset.favorite,rank]).map_err(db_err)?;
            let id = tx.last_insert_rowid();
            tx.execute(
                "INSERT INTO folder_models(folder_id,model_id) VALUES(?1,?2)",
                params![folder_id, id],
            )
            .map_err(db_err)?;
            if let Some(cover) = asset.cover.as_ref().filter(|_| j == 0) {
                copy_new(
                    &join(&base, cover)?,
                    &thumbnail(home, id, m.mtime, m.bytes),
                    4 * 1024 * 1024,
                )?;
            }
            members.push(Member {
                file_id: id,
                role: part.role.clone(),
            });
        }
        if members.len() > 1 {
            store(
                tx,
                &Draft {
                    id: None,
                    generation: None,
                    project_id: pid,
                    name: asset.name.clone(),
                    preview_id: members[0].file_id,
                    members,
                },
            )?;
        }
    }
    Ok(())
}
