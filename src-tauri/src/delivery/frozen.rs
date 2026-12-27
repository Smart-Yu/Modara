//! Build a delivery from verified immutable objects, never from the editable originals.
use super::*;
use crate::history::{store, VersionFile};
use crate::locale::{tr, tr_fmt};

impl Plan {
    fn insert_saved(
        &mut self,
        home: &Path,
        file: &VersionFile,
        relative: &str,
        role: &'static str,
    ) -> Result<()> {
        let path = format!("payload/{relative}");
        if !portable(&path)
            || file.bytes <= 0
            || (role == "texture" && !scan::TEXTURES.contains(&file.format.as_str()))
        {
            return Err(tr_fmt!(
                "版本文件不可交付 · {relative}",
                "Cannot include this version file in the delivery · {relative}"
            ));
        }
        if let Some(prev) = self
            .files
            .iter()
            .find(|f| f.path.to_lowercase() == path.to_lowercase())
        {
            if prev.sha256 == file.digest && prev.role == role {
                return Ok(());
            }
            return Err(tr_fmt!(
                "版本中存在同名文件 · {relative}",
                "Duplicate file name in the version · {relative}"
            ));
        }
        let original = store::path(home, &file.digest)?;
        if store::digest(&original).as_ref().ok() != Some(&file.digest) {
            return Err(tr_fmt!(
                "版本内容校验失败 · {relative}",
                "Version verification failed · {relative}"
            ));
        }
        self.files.push(Item {
            path,
            role,
            bytes: file.bytes as u64,
            sha256: file.digest.clone(),
            original,
            mtime: None,
        });
        Ok(())
    }
}

// Resolve against the saved relative tree using the same local alternatives as the FBX reader.
// Never search a different model folder by basename alone.
fn texture<'a>(
    files: &'a [VersionFile],
    base: &Path,
    rel: &Path,
    name: &str,
) -> Result<&'a VersionFile> {
    for candidate in [
        base.join(rel),
        base.join(name),
        base.join("Textures").join(name),
        base.join("textures").join(name),
        base.join("贴图").join(name),
    ] {
        let p = candidate.to_string_lossy().replace('\\', "/");
        if let Some(f) = files.iter().find(|f| {
            f.relative == p || (cfg!(windows) && f.relative.to_lowercase() == p.to_lowercase())
        }) {
            if !matches!(f.role.as_str(), "reference" | "material")
                && scan::TEXTURES.contains(&f.format.as_str())
            {
                return Ok(f);
            }
        }
    }
    Err(tr_fmt!(
        "版本缺少使用的贴图 · {name}",
        "Required texture missing from the version · {name}"
    ))
}

pub(super) fn plan(home: &Path, c: &Connection, r: &Request, key: i64) -> Result<Plan> {
    let v = history::version(c, key)?;
    if v.entity != r.asset_id
        || !c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND archived=0)",
                [v.project_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(db_err)?
    {
        return Err(tr(
            "版本与当前项目资产不匹配或已归档",
            "The version does not match this project asset or the project is archived.",
        )
        .into());
    }
    let model = v
        .files
        .iter()
        .find(|f| {
            f.model_id == Some(r.model_id)
                && !matches!(f.role.as_str(), "texture" | "reference" | "material")
        })
        .ok_or(tr(
            "该版本没有此导出件",
            "This version does not contain the selected export.",
        ))?;
    validate_target(&r.target, &model.format)?;
    let source = Path::new(&model.relative);
    let name = basename(source)?;
    let mut manifest = Plan {
        schema: "modara.delivery/1",
        library_id: history::library_id(c)?,
        version_id: Some(v.id),
        version_number: Some(v.number),
        asset_id: stable_id(v.project_id, v.entity),
        project_id: v.project_id,
        name: v.name,
        workflow: v.workflow,
        target: r.target.clone(),
        entry: format!("payload/{name}"),
        files: vec![],
    };
    manifest.insert_saved(home, model, name, "model")?;
    let mut used = std::collections::HashSet::new();
    let blob = &manifest.files[0].original;
    if model.format == "fbx" {
        let base = source.parent().ok_or(tr(
            "无法确定已保存文件的位置",
            "Could not locate the saved file.",
        ))?;
        for t in crate::fbx::inspect(blob)?.textures {
            if t.embedded.is_none() {
                let file = texture(&v.files, base, &t.relative, &t.name)?;
                used.insert(file.id);
                manifest.insert_saved(
                    home,
                    file,
                    &t.relative.to_string_lossy().replace('\\', "/"),
                    "texture",
                )?;
            }
        }
    } else {
        crate::game::validate_delivery_glb(blob)?;
    }
    for file in &v.files {
        if file.model_id.is_some() && file.role == "texture" && !used.contains(&file.id) {
            manifest.insert_saved(home, file, basename(Path::new(&file.relative))?, "texture")?;
        }
    }
    Ok(manifest)
}
