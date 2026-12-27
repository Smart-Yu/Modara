//! Read the original file or thumbnail only for IDs already in the local catalog.
use crate::locale::tr;
use crate::{catalog, database::Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// URLs only contain a local database ID. Renderer code cannot supply a filesystem path.
fn body(home: &Path, key: &str) -> Result<(Vec<u8>, &'static str)> {
    let (kind, value) = key
        .trim_start_matches('/')
        .split_once('-')
        .ok_or(tr("请求无效", "Invalid request."))?;
    let id = value
        .parse::<i64>()
        .map_err(|_| tr("无效的编号", "Invalid ID."))?;
    if kind == "version" {
        return crate::history::content(home, id);
    }
    if kind == "thumb" {
        let data = crate::studio::thumb(home, id)?;
        let mime = if data.starts_with(b"RIFF") {
            "image/webp"
        } else if data.starts_with(b"\x89PNG") {
            "image/png"
        } else {
            "image/jpeg"
        };
        return Ok((data, mime));
    }
    let path = match kind {
        "preview" => crate::studio::cache_path(home, id)?,
        "cover" => {
            let (_, time, bytes) = catalog::lookup(home, id)?;
            catalog::thumbnail(home, id, time, bytes)
        }
        "source" => catalog::current_file(home, id)?,
        _ => return Err(tr("请求无效", "Invalid request.").into()),
    };
    let mime_image = match path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("webp") => Some("image/webp"),
        Some("bmp") => Some("image/bmp"),
        _ => None,
    };
    if mime_image.is_some()
        && fs::metadata(&path)
            .map_err(|_| tr("图片暂不可用", "The image is temporarily unavailable."))?
            .len()
            > 32 * 1024 * 1024
    {
        return Err(tr(
            "图片超过预览上限",
            "The image exceeds the preview size limit.",
        )
        .into());
    }
    let data = fs::read(path).map_err(|_| tr("文件无法读取", "Could not read the file."))?;
    let mime = if kind == "cover" {
        if data.starts_with(b"RIFF") {
            "image/webp"
        } else {
            "image/jpeg"
        }
    } else {
        mime_image.unwrap_or("application/octet-stream")
    };
    Ok((data, mime))
}
pub fn respond(home: PathBuf, key: String, responder: tauri::UriSchemeResponder) {
    tauri::async_runtime::spawn_blocking(move || {
        let (status, data, mime) = match body(&home, &key) {
            Ok((data, m)) => (200, data, m),
            Err(_) => (404, Vec::new(), "text/plain"),
        };
        let rsp = tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", mime)
            .header("X-Content-Type-Options", "nosniff")
            .header("Cache-Control", "no-store")
            .header("Access-Control-Allow-Origin", "*")
            .body(data)
            .unwrap();
        responder.respond(rsp)
    });
}
