//! Read-only model index. Keep native paths for filesystem calls, including extended Windows paths.
use crate::locale::tr;
use std::fs::{self, File, Metadata};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct Entry {
    pub path: String,
    pub relative: String,
    pub name: String,
    pub format: String,
    pub bytes: i64,
    pub mtime: i64,
}

#[derive(Debug)]
pub struct Scan {
    /// Normalized root from the same traversal that produced the entries.
    pub root: String,
    pub files: Vec<Entry>,
    pub directories: Vec<String>,
    /// Entries that could not be read. Intentionally ignored files do not count as errors.
    pub skipped: usize,
}

pub const FORMATS: &[&str] = &[
    "glb", "gltf", "obj", "stl", "ply", "fbx", "blend", "3ds", "usd", "usda", "usdc", "usdz",
    "splat", "spz", "sog", "dae", "step", "stp", "3mf", "max", "c4d", "ma", "mb", "ztl", "zpr",
    "skp",
];

pub const TEXTURES: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "tga", "exr", "hdr", "tif", "tiff", "bmp", "dds", "ktx2", "psd",
];
pub const SUPPORT: &[&str] = &["mtl", "spp", "sbs", "sbsar"];
pub fn auxiliary(format: &str) -> bool {
    TEXTURES.contains(&format) || SUPPORT.contains(&format)
}
fn model_format(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    (FORMATS.contains(&ext.as_str()) || auxiliary(&ext)).then_some(ext)
}

fn is_link(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT also covers junctions and mounted volumes.
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn ignored(path: &Path, meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x2 != 0 {
            return true; // FILE_ATTRIBUTE_HIDDEN
        }
    }
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    name.starts_with('.') || (meta.is_dir() && name.eq_ignore_ascii_case("node_modules"))
}

#[cfg(any(windows, test))]
fn windows_path(raw: &str) -> Result<String, String> {
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return Ok(format!(r"\\{unc}"));
    }
    if let Some(disk) = raw.strip_prefix(r"\\?\") {
        if disk.as_bytes().get(1) != Some(&b':') {
            return Err(tr(
                "无法将该设备路径转换为普通文件路径",
                "Could not convert this device path to a regular file path.",
            )
            .into());
        }
        return Ok(disk.to_owned());
    }
    Ok(raw.to_owned())
}

fn text_path(path: &Path) -> Result<String, String> {
    let raw = path.to_str().ok_or(tr(
        "文件路径不能转换为 UTF-8",
        "Could not convert the file path to UTF-8.",
    ))?;
    #[cfg(windows)]
    return windows_path(raw);
    #[cfg(not(windows))]
    Ok(raw.to_owned())
}

fn unix_millis(time: SystemTime) -> Result<i64, String> {
    let ms = match time.duration_since(UNIX_EPOCH) {
        Ok(span) => span.as_millis() as i128,
        Err(before) => (-(before.duration().as_nanos() as i128)).div_euclid(1_000_000),
    };
    i64::try_from(ms).map_err(|_| {
        tr(
            "文件修改时间超出支持范围",
            "The file modification time is outside the supported range.",
        )
        .into()
    })
}

fn stamp(meta: &Metadata) -> Result<(i64, i64), String> {
    if !meta.is_file() || is_link(meta) {
        return Err(tr("请选择普通模型文件", "Select a regular model file.").into());
    }
    Ok((
        i64::try_from(meta.len())
            .map_err(|_| tr("模型文件过大", "The model file is too large."))?,
        unix_millis(meta.modified().map_err(|_| {
            tr(
                "无法读取文件修改时间",
                "Could not read the file modification time.",
            )
        })?)?,
    ))
}

fn inspect(
    path: &Path,
    relative: &Path,
    format: String,
    meta: &Metadata,
    known: impl FnOnce(&Entry) -> bool,
) -> Result<Entry, String> {
    let (bytes, mtime) = stamp(meta)?;
    let name = path.file_stem().and_then(|name| name.to_str()).ok_or(tr(
        "无法识别模型名称",
        "Could not determine the model name.",
    ))?;
    let relative = text_path(relative)?;
    #[cfg(windows)]
    let relative = relative.replace('\\', "/");
    let mut entry = Entry {
        path: text_path(path)?,
        relative,
        name: name.to_owned(),
        format,
        bytes,
        mtime,
    };
    // Directory enumeration already supplied metadata. Reopen only changed,
    // new or previously missing files. Direct reads always verify access.
    if !known(&entry) {
        let fresh = File::open(path).and_then(|f| f.metadata()).map_err(|_| {
            tr(
                "无法读取模型，请检查文件和访问权限",
                "Could not read the model. Check the file and access permissions.",
            )
        })?;
        (entry.bytes, entry.mtime) = stamp(&fresh)?;
    }
    Ok(entry)
}

pub fn inspect_file(path: &Path) -> Result<Entry, String> {
    let meta = fs::symlink_metadata(path).map_err(|_| {
        tr(
            "模型文件不存在或无法访问",
            "The model file is missing or inaccessible.",
        )
    })?;
    if !meta.is_file() || is_link(&meta) {
        return Err(tr(
            "请选择普通模型文件，不能使用链接或目录",
            "Select a regular model file. Links and folders are not supported.",
        )
        .into());
    }
    let path = fs::canonicalize(path).map_err(|_| {
        tr(
            "无法解析模型文件路径",
            "Could not resolve the model file path.",
        )
    })?;
    let format = model_format(&path).ok_or(tr(
        "暂不支持此模型格式",
        "This model format is not supported yet.",
    ))?;
    let filename = path.file_name().ok_or(tr(
        "无法识别模型文件名",
        "Could not determine the model file name.",
    ))?;
    inspect(&path, Path::new(filename), format, &meta, |_| false)
}

pub fn scan_folder(root: &Path) -> Result<Scan, String> {
    scan_folder_reusing(root, |_| false)
}

pub(crate) fn scan_folder_reusing(
    root: &Path,
    known: impl Fn(&Entry) -> bool,
) -> Result<Scan, String> {
    let meta = fs::symlink_metadata(root).map_err(|_| {
        tr(
            "文件夹不存在或无法访问",
            "The folder is missing or inaccessible.",
        )
    })?;
    if !meta.is_dir() || is_link(&meta) {
        return Err(tr(
            "请选择真实文件夹，不能使用链接或目录联接",
            "Select a regular folder. Links and junctions are not supported.",
        )
        .into());
    }
    let root = fs::canonicalize(root)
        .map_err(|_| tr("无法解析文件夹路径", "Could not resolve the folder path."))?;
    let mut result = Scan {
        root: text_path(&root)?,
        files: Vec::new(),
        directories: Vec::new(),
        skipped: 0,
    };
    let mut pending: Vec<PathBuf> = vec![root.clone()];
    // On Unix a bind mount can point back at a parent even without a symlink.
    #[cfg(unix)]
    let mut seen = std::collections::HashSet::new();

    while let Some(dir) = pending.pop() {
        let meta = match fs::symlink_metadata(&dir) {
            Ok(meta) if meta.is_dir() && !is_link(&meta) => meta,
            _ if dir == root => {
                return Err(tr("无法读取文件夹", "Could not read the folder.").into())
            }
            _ => {
                result.skipped += 1;
                continue;
            }
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if !seen.insert((meta.dev(), meta.ino())) {
                continue;
            }
        }
        #[cfg(not(unix))]
        let _ = meta;
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) if dir == root => {
                return Err(tr(
                    "无法读取文件夹，请检查访问权限",
                    "Could not read the folder. Check access permissions.",
                )
                .into())
            }
            Err(_) => {
                result.skipped += 1;
                continue;
            }
        };
        for item in entries {
            // DirEntry::metadata does not follow symbolic links.
            let (path, meta) = match item.and_then(|e| Ok((e.path(), e.metadata()?))) {
                Ok(pair) => pair,
                Err(_) => {
                    result.skipped += 1;
                    continue;
                }
            };
            if is_link(&meta) || ignored(&path, &meta) {
                continue;
            }
            if meta.is_dir() {
                if let Some(relative) = path.strip_prefix(&root).ok().and_then(Path::to_str) {
                    result.directories.push(relative.replace('\\', "/"));
                    pending.push(path);
                } else {
                    result.skipped += 1;
                }
            } else if meta.is_file() {
                if let Some(format) = model_format(&path) {
                    let relative = path.strip_prefix(&root).map_err(|_| {
                        tr(
                            "文件路径不在所选目录中",
                            "The file path is outside the selected folder.",
                        )
                    })?;
                    match inspect(&path, relative, format, &meta, &known) {
                        Ok(entry) => result.files.push(entry),
                        Err(_) => result.skipped += 1,
                    }
                }
            }
        }
    }
    result.directories.sort_unstable();
    result
        .files
        .sort_unstable_by(|a, b| a.relative.cmp(&b.relative));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path =
                std::env::temp_dir().join(format!("forma-scan-{}-{stamp}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn indexes_nested_files_without_changing_them() {
        let fixture = Fixture::new();
        let dir = &fixture.0;
        for sub in ["模型", ".cache", "node_modules", "模型/.tmp"] {
            fs::create_dir_all(dir.join(sub)).unwrap();
            fs::write(dir.join(sub).join("chair.v2.GLB"), b"demo").unwrap();
        }
        fs::write(dir.join("preview.txt"), b"jpg").unwrap();
        fs::write(dir.join("chair.v2.GLB"), b"other").unwrap();
        let path = dir.join("模型").join("chair.v2.GLB");
        let before = fs::metadata(&path).unwrap().modified().unwrap();
        let scan = scan_folder(dir).unwrap();
        assert_eq!(scan.files.len(), 2);
        assert_eq!(scan.skipped, 0);
        let nested = &scan.files[1];
        assert_eq!(nested.relative, "模型/chair.v2.GLB");
        assert_eq!(nested.name, "chair.v2");
        assert_eq!(nested.format, "glb");
        assert_eq!(nested.bytes, 4);
        assert_eq!(nested.mtime, unix_millis(before).unwrap());
        assert!(Path::new(&nested.path).is_absolute());
        assert!(!nested.path.starts_with(r"\\?\"));
        let direct = inspect_file(&path).unwrap();
        assert_eq!(direct.relative, "chair.v2.GLB");
        assert_eq!(direct.path, nested.path);
        assert_eq!(fs::read(&path).unwrap(), b"demo");
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), before);
        assert!(inspect_file(&dir.join("preview.txt")).is_err());
        assert!(inspect_file(dir).is_err());
        assert!(scan_folder(&path).is_err());
    }

    #[test]
    fn recognizes_asset_file_extensions_only() {
        for ext in "GLB glTF OBJ STL PLY FBX blend 3ds USD usda usdc usdz splat spz sog dae step stp 3mf max c4d png TGA PSD mtl mb".split_whitespace() {
            let name = format!("asset.{ext}");
            assert_eq!(model_format(Path::new(&name)).unwrap(), ext.to_ascii_lowercase());
        }
        assert!(model_format(Path::new("demo.exe")).is_none());
        assert!(model_format(Path::new("file.glb.bak")).is_none());
        assert!(model_format(Path::new("file")).is_none());
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn skips_directory_cycles() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let link = root.join("loop");
        #[cfg(unix)]
        std::os::unix::fs::symlink(root, &link).unwrap();
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_dir(root, &link) {
            if e.raw_os_error() == Some(1314) {
                return; // Creating symlinks requires developer mode on some Windows hosts.
            }
            panic!("{e}");
        }
        assert!(scan_folder(&link).is_err());
        assert!(scan_folder(root).unwrap().files.is_empty());
    }

    #[test]
    fn preserves_unc_and_handles_pre_epoch_timestamps() {
        assert_eq!(
            windows_path(r"\\?\C:\模型\a.OBJ").unwrap(),
            r"C:\模型\a.OBJ"
        );
        assert_eq!(
            windows_path(r"\\?\UNC\host\share\a.usd").unwrap(),
            r"\\host\share\a.usd"
        );
        assert_eq!(
            windows_path(r"\\host\share\a.usd").unwrap(),
            r"\\host\share\a.usd"
        );
        assert_eq!(
            unix_millis(UNIX_EPOCH - Duration::from_millis(20)).unwrap(),
            -20
        );
        assert_eq!(
            unix_millis(UNIX_EPOCH + Duration::from_millis(42)).unwrap(),
            42
        );
    }
}
