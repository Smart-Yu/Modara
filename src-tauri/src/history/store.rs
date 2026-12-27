//! The workbench never returns a writable link to an immutable object.
use super::*;
use crate::locale::{tr, tr_fmt};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};

pub(super) fn folder(home: &Path, component: &str) -> Result<PathBuf> {
    if deps::local_directory(home) != Ok(true) {
        return Err(tr(
            "请使用可用的本地资料库",
            "Select an available local library.",
        )
        .into());
    }
    let d = home.join(component);
    if !d.exists() {
        if let Err(e) = fs::create_dir(&d) {
            if e.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(tr(
                    "无法创建版本目录，请检查空间和权限",
                    "Could not create the version folder. Check disk space and permissions.",
                )
                .into());
            }
        }
    }
    if deps::local_directory(&d) != Ok(true) {
        return Err(tr(
            "版本目录不可用，请检查链接与位置",
            "The version folder is unavailable. Check its location and links.",
        )
        .into());
    }
    Ok(d)
}
pub(crate) fn path(home: &Path, hash: &str) -> Result<PathBuf> {
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(tr("版本文件摘要无效", "Invalid version file checksum.").into());
    }
    Ok(home.join("Objects").join(hash))
}

fn label(p: &Path) -> String {
    p.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}
#[derive(PartialEq, Eq, Debug)]
pub(super) struct Stamp {
    pub bytes: i64,
    pub mtime: i64,
    modified: std::time::SystemTime,
}
pub(super) fn stat(p: &Path) -> Result<Stamp> {
    let missing = || {
        tr_fmt!(
            "文件缺失、离线或不可用 · {}",
            "File missing, offline or unavailable · {}",
            label(p)
        )
    };
    if deps::local_file(p) != Ok(true) {
        return Err(missing());
    }
    let meta = fs::metadata(p).map_err(|_| missing())?;
    let bytes = i64::try_from(meta.len()).map_err(|_| missing())?;
    let modified = meta.modified().map_err(|_| missing())?;
    let mtime = modified
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    Ok(Stamp {
        bytes,
        mtime,
        modified,
    })
}

// Stream large scenes using bounded memory. Check both sides of the read.
fn stream(p: &Path, out: &mut dyn Write, before: &Stamp) -> Result<String> {
    if deps::local_file(p) != Ok(true) {
        return Err(tr_fmt!("文件不可读 · {}", "File unreadable · {}", label(p)));
    }
    let io = || {
        tr_fmt!(
            "文件读取或写入失败，请检查可用空间 · {}",
            "Could not read or write the file. Check the available disk space · {}",
            label(p)
        )
    };
    let mut file = File::open(p).map_err(|_| io())?.take(before.bytes as u64);
    let mut digest = Sha256::new();
    let mut left = before.bytes;
    let mut buf = vec![0; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|_| io())?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n]).map_err(|_| io())?;
        digest.update(&buf[..n]);
        left -= n as i64;
    }
    if left != 0 || stat(p)? != *before {
        return Err(tr_fmt!(
            "读取期间文件发生变化，请重试 · {}",
            "The file changed while being read. Try again · {}",
            label(p)
        ));
    }
    use std::fmt::Write as _;
    let mut hex = String::with_capacity(64);
    for byte in digest.finalize() {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}
pub(crate) fn digest(p: &Path) -> Result<String> {
    stream(p, &mut std::io::sink(), &stat(p)?)
}

pub(super) fn capture(home: &Path, source: &Path) -> Result<(String, Stamp)> {
    let before = stat(source)?;
    let dir = folder(home, "Objects")?;
    let tmp = dir.join(format!(".{}-{}.partial", std::process::id(), nonce()));
    let mut out = File::create_new(&tmp)
        .map_err(|_| tr("不能暂存版本文件", "Could not stage the version file."))?;
    let hash = stream(source, &mut out, &before).and_then(|h| {
        out.sync_all().map_err(|_| {
            tr(
                "版本写入失败，请检查可用空间",
                "Could not write the version. Check the available disk space.",
            )
        })?;
        Ok(h)
    });
    drop(out);
    let result = hash.and_then(|h| {
        let dest = path(home, &h)?;
        if dest
            .try_exists()
            .map_err(|_| tr("不能访问版本文件", "Could not access the version file."))?
        {
            if digest(&dest)? != h {
                return Err(tr_fmt!(
                    "版本文件损坏 · {}",
                    "Damaged version file · {}",
                    label(source)
                ));
            }
        } else {
            fs::rename(&tmp, &dest).map_err(|_| {
                tr(
                    "不能存入版本，请重试",
                    "Could not store this version. Try again.",
                )
            })?;
        }
        Ok((h, before))
    });
    // This uniquely named scratch file belongs to this call.
    let _ = fs::remove_file(tmp);
    result
}

fn verify(home: &Path, f: &VersionFile, out: &mut dyn Write) -> Result<()> {
    let p = path(home, &f.digest)?;
    let stamp = stat(&p).map_err(|_| {
        tr_fmt!(
            "找不到版本文件 · {}",
            "Version file not found · {}",
            f.relative
        )
    })?;
    if stamp.bytes != f.bytes || stream(&p, out, &stamp)? != f.digest {
        return Err(tr_fmt!(
            "版本内容校验失败 · {}",
            "Version verification failed · {}",
            f.relative
        ));
    }
    Ok(())
}

pub fn content(home: &Path, file: i64) -> Result<(Vec<u8>, &'static str)> {
    let f = db(home)?
        .query_row(
            &format!("SELECT {COLUMNS} FROM version_files WHERE id=?1"),
            [file],
            read_file,
        )
        .map_err(|_| tr("没有这个版本文件", "Version file not found."))?;
    let mime = match f.format.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "fbx" | "glb" | "gltf" | "stl" | "obj" | "ma" | "3ds" | "ply" | "bin" => {
            "application/octet-stream"
        }
        _ => {
            return Err(tr(
                "此版本文件不支持直接预览",
                "This version file cannot be previewed directly.",
            )
            .into())
        }
    };
    let limit = if mime.starts_with("image/") { 32 } else { 256 };
    if !(0..=limit * 1024 * 1024).contains(&f.bytes) {
        return Err(tr(
            "版本文件超出预览上限",
            "The version file exceeds the preview size limit.",
        )
        .into());
    }
    let mut data = Vec::new();
    verify(home, &f, &mut data)?;
    Ok((data, mime))
}

// A private scratch directory is removed on failure. Publishing only happens after all files pass.
pub(super) struct CopyTree {
    pub dir: PathBuf,
    keep: bool,
}
impl CopyTree {
    pub fn new(home: &Path, folder_name: &str, v: &Version) -> Result<Self> {
        let root = folder(home, folder_name)?;
        let dir = root.join(format!("MD_{}_v{:02}_{}", v.id, v.number, nonce()));
        fs::create_dir(&dir).map_err(|_| tr("无法创建新副本", "Could not create a new copy."))?;
        let tree = Self { dir, keep: false };
        for f in &v.files {
            let dest = tree.dir.join(safe_rel(&f.relative)?);
            let parent = dest
                .parent()
                .ok_or(tr("副本路径无效", "Invalid path for the copy."))?;
            fs::create_dir_all(parent).map_err(|_| {
                tr(
                    "无法创建副本子目录",
                    "Could not create a subfolder for the copy.",
                )
            })?;
            if deps::local_directory(parent) != Ok(true) {
                return Err(tr("副本目录不可用", "The copy folder is unavailable.").into());
            }
            let mut out = File::create_new(&dest).map_err(|_| {
                tr_fmt!(
                    "文件名冲突或无法写入 · {}",
                    "File name conflict or write error · {}",
                    f.relative
                )
            })?;
            verify(home, f, &mut out)?;
            out.sync_all()
                .map_err(|_| tr("无法完整写入副本", "Could not finish writing the copy."))?;
        }
        Ok(tree)
    }
    pub fn commit(mut self) -> String {
        self.keep = true;
        self.dir.to_string_lossy().into_owned()
    }
}
impl Drop for CopyTree {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}
