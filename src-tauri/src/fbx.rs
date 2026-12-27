//! Only interpret the FBX supplied by the catalog. Never delegate paths to the FBX parser.
use crate::locale::tr;
use crate::{database::Result, deps};
use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

pub struct Scene {
    pub triangles: u64,
    pub materials: usize,
    pub bones: usize,
    pub animations: usize,
    pub textures: Vec<Map>,
}
pub struct Map {
    pub name: String,
    pub relative: PathBuf,
    pub declared: Option<PathBuf>,
    pub path: PathBuf,
    pub embedded: Option<Vec<u8>>,
}
pub fn inspect(path: &Path) -> Result<Scene> {
    let root = path.parent().ok_or(tr(
        "无法识别 FBX 目录",
        "Could not identify the FBX folder.",
    ))?;
    if deps::local_file(path) != Ok(true) {
        return Err(tr("FBX 文件不可用", "The FBX file is unavailable.").into());
    }
    let mut data = Vec::new();
    const LIMIT: u64 = 256 * 1024 * 1024;
    let file = File::open(path).map_err(|_| tr("无法读取 FBX", "Could not read the FBX file."))?;
    if file
        .metadata()
        .map_err(|_| tr("无法读取文件信息", "Could not read file information."))?
        .len()
        > LIMIT
    {
        return Err(tr(
            "FBX 超过 256 MB，无法核对依赖",
            "The FBX file exceeds 256 MB. Its dependencies could not be checked.",
        )
        .into());
    }
    file.take(LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| tr("读取 FBX 失败", "Could not read the FBX file."))?;
    if data.len() as u64 > LIMIT {
        return Err(tr("FBX 超过读取上限", "The FBX file exceeds the read limit.").into());
    }
    let bounded = || ufbx::AllocatorOpts {
        memory_limit: 384 * 1024 * 1024,
        ..Default::default()
    };
    let scene = ufbx::load_memory(
        &data,
        ufbx::LoadOpts {
            file_format: ufbx::FileFormat::Fbx,
            load_external_files: false,
            temp_allocator: bounded(),
            result_allocator: bounded(),
            node_depth_limit: 256,
            ..Default::default()
        },
    )
    .map_err(|_| {
        tr(
            "无法解析 FBX，请检查文件内容和大小",
            "Could not parse the FBX file. Check its contents and size.",
        )
    })?;
    if scene.texture_files.len() > 128 {
        return Err(tr(
            "FBX 的贴图数量超过上限",
            "The FBX file has too many textures.",
        )
        .into());
    }
    let mut textures = vec![];
    for t in scene.texture_files.iter() {
        let raw = if !t.relative_filename.is_empty() {
            t.relative_filename.as_ref()
        } else if !t.filename.is_empty() {
            t.filename.as_ref()
        } else {
            t.absolute_filename.as_ref()
        };
        let raw: &str = raw;
        let name = raw.rsplit(['/', '\\']).next().unwrap_or_default();
        let Ok(flat) = deps::resolve(root, root, name) else {
            continue;
        };
        if flat.parent() != Some(root) {
            continue;
        }
        let exact = deps::resolve(root, root, raw).ok();
        let candidate = exact.as_ref().unwrap_or(&flat).clone();
        let file = [
            candidate.clone(),
            flat,
            root.join("Textures").join(name),
            root.join("textures").join(name),
            root.join("贴图").join(name),
        ]
        .into_iter()
        .find(|p| deps::local_file(p) == Ok(true))
        .unwrap_or_else(|| candidate.clone());
        textures.push(Map {
            name: name.to_string(),
            declared: exact.and_then(|p| p.strip_prefix(root).ok().map(Path::to_owned)),
            relative: candidate
                .strip_prefix(root)
                .map_err(|_| tr("无效贴图路径", "Invalid texture path."))?
                .to_owned(),
            path: file,
            embedded: (!t.content.is_empty()).then(|| t.content.to_vec()),
        });
    }
    Ok(Scene {
        triangles: scene.meshes.iter().map(|m| m.num_triangles as u64).sum(),
        bones: scene.bones.len(),
        materials: scene.materials.len(),
        animations: scene.anim_stacks.len(),
        textures,
    })
}
