//! Bounded, read-only checks for sidecar files. Never open texture or buffer contents.
use crate::locale::{tr, tr_fmt};
use std::collections::{BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

const MAX_DOCUMENT: u64 = 16 * 1024 * 1024;
const MAX_MATERIAL: u64 = 1024 * 1024;
fn blocked() -> &'static str {
    tr(
        "已跳过外部路径、网络资源或符号链接",
        "Skipped an external path, network resource or symbolic link.",
    )
}
fn limited() -> &'static str {
    tr(
        "依赖数量过多，部分文件未检查",
        "Too many dependencies. Some files were not checked.",
    )
}

pub(crate) fn extension(path: &Path, expected: &str) -> bool {
    path.extension()
        .and_then(|x| x.to_str())
        .is_some_and(|x| x.eq_ignore_ascii_case(expected))
}

// Check components in order. Calling canonicalize on an unchecked link could access a network share.
pub(crate) fn local_file(path: &Path) -> Result<bool, &'static str> {
    local_path(path, false)
}

pub(crate) fn local_directory(path: &Path) -> Result<bool, &'static str> {
    local_path(path, true)
}

#[cfg(windows)]
fn disk_is_remote(letter: u8, kind: impl FnOnce(&[u16; 4]) -> u32) -> bool {
    let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
    kind(&root) == windows_sys::Win32::System::WindowsProgramming::DRIVE_REMOTE
}

fn local_path(path: &Path, directory: bool) -> Result<bool, &'static str> {
    let raw = path.to_string_lossy();
    if raw.starts_with("//") || raw.starts_with(r"\\") {
        return Err(blocked());
    }
    let mut current = PathBuf::new();
    for component in path.components() {
        if let Component::Prefix(p) = component {
            let std::path::Prefix::Disk(_letter) = p.kind() else {
                return Err(blocked());
            };
            #[cfg(windows)]
            if disk_is_remote(_letter, |root| {
                // SAFETY: root is the null-terminated UTF-16 drive root, including the trailing separator.
                unsafe { windows_sys::Win32::Storage::FileSystem::GetDriveTypeW(root.as_ptr()) }
            }) {
                return Err(blocked());
            }
        }
        if component == Component::ParentDir {
            return Err(blocked());
        }
        current.push(component);
        if !matches!(component, Component::Normal(_)) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&current) else {
            return Ok(false);
        };
        if meta.file_type().is_symlink() {
            return Err(blocked());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(blocked());
            }
        }
        if current == path {
            return Ok(if directory {
                meta.is_dir()
            } else {
                meta.is_file()
            });
        }
        if !meta.is_dir() {
            return Ok(false);
        }
    }
    // A drive root consists solely of a prefix and a root separator.
    if directory && path.is_absolute() && path.parent().is_none() {
        return Ok(fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !m.is_symlink()));
    }
    Ok(false)
}

pub(crate) fn read_text(path: &Path, limit: u64) -> Result<String, &'static str> {
    let file = File::open(path).map_err(|_| tr("无法读取文件", "Could not read the file."))?;
    if file
        .metadata()
        .map_err(|_| tr("无法读取文件信息", "Could not read file information."))?
        .len()
        > limit
    {
        return Err(tr(
            "文件过大，未检查依赖",
            "The file is too large to check its dependencies.",
        ));
    }
    let mut data = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| tr("无法读取文件", "Could not read the file."))?;
    if data.len() as u64 > limit {
        return Err(tr(
            "文件过大，未检查依赖",
            "The file is too large to check its dependencies.",
        ));
    }
    String::from_utf8(data).map_err(|_| {
        tr(
            "文件不是有效的 UTF-8 文本，无法解析依赖",
            "Could not parse dependencies. The file is not valid UTF-8 text.",
        )
    })
}

fn decode(value: &str) -> Result<String, &'static str> {
    let mut input = value.as_bytes().iter().copied().peekable();
    let mut bytes = Vec::with_capacity(value.len());
    while let Some(byte) = input.next() {
        if byte == b'%' && input.peek().is_some_and(u8::is_ascii_hexdigit) {
            let mut pair = input.clone();
            if let (Some(a), Some(b)) = (pair.next(), pair.next()) {
                if let (Some(hi), Some(lo)) = ((a as char).to_digit(16), (b as char).to_digit(16)) {
                    bytes.push((hi * 16 + lo) as u8);
                    input = pair;
                    continue;
                }
            }
        }
        bytes.push(byte);
    }
    String::from_utf8(bytes)
        .map_err(|_| tr("依赖路径编码无效", "Invalid dependency path encoding."))
}

pub(crate) fn resolve(root: &Path, base: &Path, raw: &str) -> Result<PathBuf, &'static str> {
    if raw.len() > 4096 {
        return Err(tr("依赖路径过长", "The dependency path is too long."));
    }
    let raw = raw.trim().trim_matches(['"', '\'']).replace("\\ ", " ");
    let decoded = decode(&raw)?.replace('\\', "/");
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.contains(':')
        || decoded.contains(char::is_control)
    {
        return Err(blocked());
    }
    let mut path = base.to_owned();
    for part in decoded.split('/') {
        match part {
            "" | "." => continue,
            ".." if path != root => {
                path.pop();
            }
            ".." => return Err(blocked()),
            _ if part.ends_with([' ', '.']) => return Err(blocked()),
            _ => path.push(part),
        }
    }
    Ok(path)
}

struct Check<'a> {
    root: &'a Path,
    seen: HashSet<PathBuf>,
    materials: HashSet<PathBuf>,
    issues: BTreeSet<String>,
    count: usize,
}

impl Check<'_> {
    fn reference(&mut self, base: &Path, value: &str, material: bool) {
        let value = value.trim();
        if value
            .get(..5)
            .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
        {
            return;
        }
        self.count += 1;
        if self.count > 2048 || self.issues.len() >= 128 {
            self.issues.insert(limited().into());
            return;
        }
        let path = match resolve(self.root, base, value) {
            Ok(path) => path,
            Err(message) => {
                self.issues.insert(message.into());
                return;
            }
        };
        if !material && !self.seen.insert(path.clone()) {
            return;
        }
        let relative = path
            .strip_prefix(self.root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        match local_file(&path) {
            Err(message) => {
                self.issues.insert(message.into());
            }
            Ok(false) => {
                self.issues.insert(relative);
            }
            Ok(true) if material && extension(&path, "mtl") => {
                if self.materials.len() >= 32 {
                    self.issues.insert(limited().into());
                    return;
                }
                if !self.materials.insert(path.clone()) {
                    return;
                }
                match read_text(&path, MAX_MATERIAL) {
                    Err(message) => {
                        self.issues
                            .insert(tr_fmt!("{relative}（{message}）", "{relative} ({message})"));
                    }
                    Ok(text) => {
                        let parent = path.parent().unwrap_or(self.root);
                        for (key, args) in directives(&text) {
                            let key = key.to_ascii_lowercase();
                            if key.starts_with("map_")
                                || matches!(
                                    key.as_str(),
                                    "bump" | "disp" | "decal" | "norm" | "refl"
                                )
                            {
                                self.reference(parent, texture_path(args), false);
                            }
                        }
                    }
                }
            }
            Ok(true) => {}
        }
    }
}

pub(crate) fn directives(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.trim_start_matches('\u{feff}')
        .lines()
        .filter_map(|line| {
            let line = line.split('#').next()?.trim();
            let (key, args) = line.split_once(char::is_whitespace)?;
            Some((key, args.trim_start()))
        })
}

// MTL options precede the filename. Preserve spaces in the remaining path.
pub(crate) fn texture_path(mut args: &str) -> &str {
    while args.starts_with('-') {
        let Some((key, rest)) = args.split_once(char::is_whitespace) else {
            break;
        };
        args = rest.trim_start();
        let vector = matches!(key, "-o" | "-s" | "-t");
        let arity = if vector {
            3
        } else if key == "-mm" {
            2
        } else {
            1
        };
        for _ in 0..arity {
            let Some((word, rest)) = args.split_once(char::is_whitespace) else {
                break;
            };
            if vector && word.parse::<f32>().is_err() {
                break;
            }
            args = rest.trim_start();
        }
    }
    args
}

pub fn missing_dependencies(path: &Path) -> Vec<String> {
    check_dependencies(path, &mut Vec::new())
}

// Resolved paths are used internally. Never expose a general path resolver to the webview.
pub(crate) fn check_dependencies(path: &Path, files: &mut Vec<PathBuf>) -> Vec<String> {
    if extension(path, "fbx") {
        return match crate::fbx::inspect(path) {
            Ok(scene) => scene
                .textures
                .into_iter()
                .filter(|t| t.embedded.is_none())
                .filter_map(|t| {
                    if local_file(&t.path) == Ok(true) {
                        files.push(t.path);
                        None
                    } else {
                        Some(t.relative.to_string_lossy().into_owned())
                    }
                })
                .collect(),
            Err(message) => vec![message],
        };
    }
    let glb = extension(path, "glb");
    let gltf = extension(path, "gltf") || glb;
    if !gltf && !extension(path, "obj") {
        return vec![];
    }
    let Some(root) = path.parent() else {
        return vec![tr(
            "无法识别模型所在目录",
            "Could not identify the model folder.",
        )
        .into()];
    };
    match local_file(path) {
        Ok(true) => {}
        Ok(false) => {
            return vec![tr(
                "模型文件不存在或无法访问",
                "The model file is missing or inaccessible.",
            )
            .into()]
        }
        Err(message) => return vec![message.into()],
    }
    let text = if glb {
        String::new()
    } else {
        match read_text(path, MAX_DOCUMENT) {
            Ok(text) => text,
            Err(message) => return vec![message.into()],
        }
    };
    let mut check = Check {
        root,
        seen: HashSet::new(),
        materials: HashSet::new(),
        issues: BTreeSet::new(),
        count: 0,
    };
    if gltf {
        let parsed = if glb {
            let Some(json) = crate::game::glb_document(path) else {
                return vec![];
            };
            Some(json)
        } else {
            serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
        };
        let Some(serde_json::Value::Object(doc)) = parsed else {
            return vec![tr(
                "glTF 解析失败，请检查 JSON 内容",
                "Could not parse the glTF file. Check the JSON.",
            )
            .into()];
        };
        for field in ["buffers", "images"] {
            let Some(items) = doc.get(field) else {
                continue;
            };
            let Some(items) = items.as_array() else {
                return vec![tr("glTF 依赖列表格式错误", "Invalid glTF dependency list.").into()];
            };
            for item in items {
                if let Some(uri) = item.get("uri") {
                    if let Some(uri) = uri.as_str() {
                        check.reference(root, uri.split(['?', '#']).next().unwrap_or(""), false);
                    } else {
                        check.issues.insert(
                            tr("glTF 资源地址格式错误", "Invalid glTF resource URI.").into(),
                        );
                    }
                }
            }
        }
    } else {
        for (key, args) in directives(&text) {
            if !key.eq_ignore_ascii_case("mtllib") {
                continue;
            }
            // One mtllib line may list several libraries, each with spaces in its name.
            let mut start = 0;
            let mut end = 0;
            for token in args.split_inclusive(char::is_whitespace) {
                end += token.len();
                if extension(
                    Path::new(token.trim_end().trim_end_matches(['"', '\''])),
                    "mtl",
                ) {
                    check.reference(root, &args[start..end], true);
                    start = end;
                }
            }
            if !args[start..].trim().is_empty() {
                check.reference(root, &args[start..], true);
            }
        }
    }
    files.extend(check.seen);
    files.extend(check.materials);
    check.issues.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn accepts_ordinary_local_filesystem_roots_but_not_unc_or_empty_paths() {
        let here = std::env::current_dir().unwrap();
        let root = here.ancestors().last().unwrap();
        assert!(root.is_absolute());
        assert_eq!(local_directory(root), Ok(true));
        assert_ne!(local_file(root), Ok(true));
        assert_ne!(local_directory(Path::new("")), Ok(true));
        assert_ne!(local_directory(Path::new("//server/data")), Ok(true));
    }

    #[cfg(windows)]
    #[test]
    fn mapped_drive_is_refused_before_reading_files_without_rejecting_offline_disk_letters() {
        use windows_sys::Win32::System::WindowsProgramming::{
            DRIVE_FIXED, DRIVE_NO_ROOT_DIR, DRIVE_REMOTE, DRIVE_REMOVABLE,
        };
        for kind in [
            DRIVE_REMOTE,
            DRIVE_FIXED,
            DRIVE_REMOVABLE,
            DRIVE_NO_ROOT_DIR,
        ] {
            let remote = disk_is_remote(b'Z', |path| {
                assert_eq!(path, &[90, 58, 92, 0]);
                kind
            });
            assert_eq!(remote, kind == DRIVE_REMOTE);
        }
        assert!(local_directory(Path::new(r"\\server\share\art")).is_err());
    }
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let id = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("forma-deps-{}-{id}", std::process::id()));
            fs::create_dir(&root).unwrap();
            #[cfg(unix)]
            let root = root.canonicalize().unwrap();
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn gltf_handles_escaped_paths_inline_images_and_invalid_json() {
        let fixture = Fixture::new();
        let path = fixture.0.join("model.glTF");
        fs::write(fixture.0.join("mesh A.bin"), "ok").unwrap();
        fs::write(&path, r#"{"buffers":[{"uri":"mesh%20A.bin"}],"images":[{"uri":"data:image/png;base64,AA=="},{"bufferView":2},{"uri":"wood%20grain.png"},{"uri":"wood grain.png"}]}"#).unwrap();
        assert_eq!(missing_dependencies(&path), ["wood grain.png"]);
        fs::write(&path, "{").unwrap();
        assert!(missing_dependencies(&path)[0].contains("解析失败"));
    }

    #[test]
    fn obj_resolves_materials_and_texture_options() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        fs::create_dir(root.join("lib")).unwrap();
        fs::write(
            root.join("model.obj"),
            "mtllib lib/first one.mtl second.mtl\n",
        )
        .unwrap();
        fs::write(
            root.join("lib/first one.mtl"),
            "map_Kd -s 1 1 1 ../exists.png\nbump -bm 0.5 raw%20map.png\nmap_Ks raw map.png",
        )
        .unwrap();
        fs::write(root.join("exists.png"), "ok").unwrap();
        assert_eq!(
            missing_dependencies(&root.join("model.obj")),
            ["lib/raw map.png", "second.mtl"]
        );
    }

    #[test]
    fn refuses_remote_paths_and_directory_escapes() {
        let fixture = Fixture::new();
        let path = fixture.0.join("model.obj");
        fs::write(&path, "mtllib %2e%2e/outside.mtl\nmtllib https://example.org/a.mtl\nmtllib //server/share/a.mtl").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&fixture.0, fixture.0.join("linked")).unwrap();
            assert!(local_file(&fixture.0.join("linked/test.mtl")).is_err());
        }
        assert_eq!(
            missing_dependencies(&path),
            ["已跳过外部路径、网络资源或符号链接"]
        );
    }
}
