//! Local thumbnails and metadata. Parsing never starts a DCC application.
use crate::locale::tr;
mod blend;
mod convert;
pub use convert::convert;
mod max;
#[cfg(test)]
mod tests;
use crate::{catalog, database::Result, deps, scan};
use serde::Serialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
const MAX: usize = 10 * 1024 * 1024;
#[derive(Default, Serialize)]
pub struct Info {
    version: String,
    application: String,
    title: String,
    author: String,
    source: String,
    #[serde(skip)]
    image: Option<Vec<u8>>,
    pub cached: bool,
}
fn encode(w: usize, h: usize, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut writer = png::Encoder::new(&mut out, w.try_into().ok()?, h.try_into().ok()?);
        writer.set_color(png::ColorType::Rgba);
        writer.set_depth(png::BitDepth::Eight);
        writer.write_header().ok()?.write_image_data(rgba).ok()?;
    }
    Some(out)
}
fn word(data: &[u8], p: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(p..p + 4)?.try_into().ok()?))
}
fn image_bytes(b: &[u8]) -> Option<Vec<u8>> {
    if b.len() > MAX || b.len() < 20 {
        return None;
    }
    (b.starts_with(b"\x89PNG\r\n\x1a\n")
        || b.starts_with(b"\xff\xd8\xff")
        || (b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP")))
    .then(|| b.to_vec())
}
fn read_limited(path: &Path, limit: usize) -> Option<Vec<u8>> {
    if deps::local_file(path) != Ok(true) {
        return None;
    }
    let mut data = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(limit as u64)
        .read_to_end(&mut data)
        .ok()?;
    Some(data)
}
fn companion(path: &Path) -> Option<Vec<u8>> {
    let root = path.parent()?;
    let stem = path.file_stem()?.to_str()?;
    let name = path.file_name()?.to_str()?;
    let mut names = Vec::new();
    for ext in ["png", "jpg", "jpeg", "webp"] {
        for prefix in [
            format!("{stem}.preview"),
            format!("{name}.preview"),
            name.to_owned(),
            stem.to_owned(),
        ] {
            names.push(root.join(format!("{prefix}.{ext}")));
        }
    }
    names.push(root.join(".mayaSwatches").join(format!("{name}.swatch")));
    for p in names {
        if let Some(bytes) = read_limited(&p, MAX + 1) {
            if let Some(data) = image_bytes(&bytes) {
                return Some(data);
            }
        }
    }
    None
}
fn maya(path: &Path, info: &mut Info) {
    let Some(bytes) = read_limited(path, 65536) else {
        return;
    };
    if deps::extension(path, "mb") && !(bytes.starts_with(b"FOR4") || bytes.starts_with(b"FOR8")) {
        return;
    }
    let header = String::from_utf8_lossy(&bytes);
    for key in [
        "VERS",
        "Maya ASCII",
        "fileInfo \"version\"",
        "requires maya",
        "FINF",
    ] {
        if let Some((_, suffix)) = header.split_once(key) {
            let bytes = suffix.as_bytes();
            if let Some(start) = bytes.iter().take(64).position(u8::is_ascii_digit) {
                let digits = bytes[start..]
                    .iter()
                    .take(12)
                    .take_while(|d| d.is_ascii_digit() || **d == b'.')
                    .count();
                if digits >= 2 {
                    info.version = suffix[start..start + digits].trim_matches('.').to_owned();
                    break;
                }
            }
        }
    }
}
fn read_info(path: &Path) -> Result<Info> {
    if deps::local_file(path) != Ok(true) {
        return Err(tr("工程不可用", "The project is unavailable.").into());
    }
    let mut info = Info::default();
    if deps::extension(path, "max") {
        max::read(path, &mut info);
        if info.application.is_empty() {
            info.application = "3ds Max".into()
        }
    } else if deps::extension(path, "blend") {
        info.application = "Blender".into();
        if let Some(bytes) = read_limited(path, MAX) {
            blend::read(&bytes, &mut info);
        }
    } else if deps::extension(path, "ma") || deps::extension(path, "mb") {
        info.application = "Maya".into();
        maya(path, &mut info);
    } else {
        return Err(tr("请选择支持的工程文件", "Select a supported project file.").into());
    }
    if info.image.is_some() {
        info.source = "内嵌缩略图".into()
    } else if let Some(data) = companion(path) {
        info.source = "相邻预览图".into();
        info.image = Some(data)
    }
    Ok(info)
}
pub fn cache_path(home: &Path, id: i64) -> Result<PathBuf> {
    let (path, mtime, bytes) = catalog::lookup(home, id)?;
    if !deps::extension(&path, "blend") {
        return Err(tr(
            "仅适用于 Blender 工程",
            "This action is only available for Blender projects.",
        )
        .into());
    }
    let current = scan::inspect_file(&path)?;
    if current.mtime != mtime || current.bytes != bytes {
        return Err(tr(
            "工程已更改，请先刷新索引",
            "The project has changed. Refresh the index first.",
        )
        .into());
    }
    Ok(home
        .join("Previews")
        .join(format!("blend-{id}-{mtime}-{bytes}.glb")))
}
pub fn info(home: &Path, id: i64) -> Result<Info> {
    let mut info = read_info(&catalog::current_file(home, id)?)?;
    info.cached = cache_path(home, id).is_ok_and(|path| deps::local_file(&path) == Ok(true));
    Ok(info)
}
pub fn thumb(home: &Path, id: i64) -> Result<Vec<u8>> {
    read_info(&catalog::current_file(home, id)?)?
        .image
        .ok_or(tr("未找到预览图", "Preview image not found.").into())
}
