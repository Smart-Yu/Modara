//! Read-only game asset metadata. The frontend can only request an indexed model
//! and a position in its freshly resolved, bounded texture list.
use crate::locale::tr;
use crate::{catalog, database::Result, deps};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const MAX_DOC: u64 = 16 * 1024 * 1024;
const MAX_IMAGE: u64 = 32 * 1024 * 1024;
const MAX_MAPS: usize = 128;
const BASE: &str = "基础色";
const NORMAL: &str = "法线";
const ORM: &str = "遮蔽 / 粗糙度 / 金属度";
const MR: &str = "粗糙度 / 金属度";
const AO: &str = "环境遮蔽";
const EMISSION: &str = "自发光";
fn unsupported_texture() -> &'static str {
    tr(
        "仅支持预览有效的 PNG、JPEG 或 WebP 格式贴图",
        "Only valid PNG, JPEG and WebP textures can be previewed.",
    )
}
fn texture_unavailable() -> &'static str {
    tr(
        "无法读取贴图，请确认文件存在且不超过 32 MB",
        "Could not read the texture. Check that the file exists and is no larger than 32 MB.",
    )
}

#[derive(Default, Serialize)]
pub struct GameInfo {
    textures: Vec<Texture>,
    triangles: Option<u64>,
    materials: Option<usize>,
    bones: Option<usize>,
    animations: Option<usize>,
}
#[derive(Serialize)]
struct Texture {
    name: String,
    #[serde(
        rename = "generatedNameNumber",
        skip_serializing_if = "Option::is_none"
    )]
    generated_name_number: Option<usize>,
    path: String,
    usage: &'static str,
    evidence: &'static str,
    missing: bool,
    candidate: bool,
    embedded: bool,
    #[serde(skip)]
    source: Source,
}

enum Source {
    File,
    Bin { offset: u64, size: u64 },
    Inline(String),
    Embedded(Vec<u8>),
    Unavailable,
}

fn usage(label: &str) -> Option<&'static str> {
    let key = label.to_lowercase().replace([' ', '.', '-', '_'], "");
    Some(match key.as_str() {
        "basecolor" | "basecolour" | "bc" | "albedo" | "diffuse" | "color" | "d" | "c"
        | "基础色" | "颜色" | "漫反射" => BASE,
        "normal" | "normalmap" | "normaldx" | "normalgl" | "n" | "nrm" | "法线" => NORMAL,
        "orm" | "arm" | "occlusionroughnessmetallic" | "aoroughnessmetallic" => ORM,
        "mra" | "mrao" => "金属度 / 粗糙度 / 遮蔽",
        "rma" => "粗糙度 / 金属度 / 遮蔽",
        "metallicroughness" | "roughnessmetallic" | "mr" => MR,
        "roughness" | "rough" | "r" | "粗糙度" => "粗糙度",
        "metallic" | "metalness" | "metal" | "m" | "金属度" => "金属度",
        "emission" | "emissive" | "e" | "自发光" => EMISSION,
        "occlusion" | "ambientocclusion" | "ao" | "环境遮蔽" => AO,
        "height" | "displacement" | "h" | "高度" => "高度",
        "alpha" | "opacity" | "透明度" => "透明度",
        "mask" | "masks" | "遮罩" => "遮罩",
        "spec" | "specular" | "s" | "高光" => "高光",
        _ => return None,
    })
}

fn stem(path: &Path) -> String {
    let name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    for prefix in ["sk_", "sm_", "t_", "skm_", "tex_"] {
        if let Some(value) = name.strip_prefix(prefix) {
            return value.to_owned();
        }
    }
    name
}

fn guessed_usage(name: &str) -> Option<&'static str> {
    let suffixes = name
        .match_indices(['_', '.', ' ', '-'])
        .map(|(i, _)| &name[i + 1..]);
    std::iter::once(name).chain(suffixes).find_map(usage)
}

pub(crate) fn convention(path: &Path) -> Option<&'static str> {
    guessed_usage(&stem(path))
}
fn evidence(role: Option<&str>, guess: Option<&str>) -> &'static str {
    if role.is_some() {
        "material"
    } else if guess.is_some() {
        "name"
    } else {
        "unknown"
    }
}
fn discover_usage(model: &str, path: &Path) -> Option<&'static str> {
    if model.is_empty() {
        return None;
    }
    let texture = stem(path);
    let tail = texture.strip_prefix(model)?;
    let suffix = tail.strip_prefix(['_', '.', ' ', '-'])?;
    usage(suffix)
}

fn is_image(path: &Path) -> bool {
    ["png", "jpg", "jpeg", "webp"]
        .iter()
        .any(|ext| deps::extension(path, ext))
}

impl GameInfo {
    fn external(&mut self, path: &Path, role: Option<&'static str>, hint: Option<&'static str>) {
        if self.textures.len() >= MAX_MAPS || !is_image(path) {
            return;
        }
        let Some(raw) = path.to_str() else {
            return;
        };
        let already = self
            .textures
            .iter()
            .any(|t| t.path == raw || (cfg!(windows) && t.path.eq_ignore_ascii_case(raw)));
        if already {
            return;
        }
        let Ok(present) = deps::local_file(path) else {
            return;
        };
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let guess = hint.or_else(|| convention(path));
        let usage = role.or(guess).unwrap_or("用途未标注");
        self.textures.push(Texture {
            name,
            generated_name_number: None,
            path: raw.to_owned(),
            usage,
            evidence: evidence(role, guess),
            candidate: false,
            missing: !present,
            embedded: false,
            source: Source::File,
        });
    }

    fn nearby(&mut self, path: &Path) {
        let Some(root) = path.parent() else {
            return;
        };
        let model = stem(path);
        let mut directories = vec![root.to_owned(), root.join("Textures"), root.join("贴图")];
        if !cfg!(windows) {
            directories.push(root.join("textures"));
        }
        let mut found = Vec::new();
        for dir in directories {
            if deps::local_directory(&dir) != Ok(true) {
                continue;
            }
            let Ok(entries) = fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.take(4096).flatten() {
                let file = entry.path();
                if is_image(&file) {
                    if let Some(kind) = discover_usage(&model, &file) {
                        found.push((file, kind));
                    }
                }
            }
        }
        found.sort_unstable();
        for (file, kind) in found {
            if self.textures.len() >= MAX_MAPS {
                break;
            }
            let before = self.textures.len();
            self.external(&file, None, Some(kind));
            if self.textures.len() > before {
                self.textures[before].candidate = true
            }
        }
    }

    fn inspect(path: &Path) -> Result<Self> {
        if deps::local_file(path) != Ok(true) {
            return Err(tr(
                "请确认模型为可读取的本地文件",
                "Check that the model is a readable local file.",
            )
            .into());
        }
        let root = path.parent().ok_or(tr(
            "无法识别模型所在目录",
            "Could not identify the model folder.",
        ))?;
        let mut info = Self::default();
        if deps::extension(path, "fbx") {
            let scene = crate::fbx::inspect(path)?;
            info.bones = Some(scene.bones);
            info.triangles = Some(scene.triangles);
            info.materials = Some(scene.materials);
            info.animations = Some(scene.animations);
            for tex in scene.textures {
                if let Some(data) = tex.embedded {
                    let guess =
                        convention(Path::new(&tex.name)).or_else(|| guessed_usage(&tex.name));
                    info.textures.push(Texture {
                        evidence: evidence(None, guess),
                        usage: guess.unwrap_or("用途未标注"),
                        name: tex.name,
                        generated_name_number: None,
                        path: String::new(),
                        candidate: false,
                        missing: false,
                        embedded: true,
                        source: Source::Embedded(data),
                    });
                } else {
                    let before = info.textures.len();
                    info.external(&tex.path, None, None);
                    if info.textures.len() > before {
                        info.textures[before].candidate =
                            tex.declared.is_none_or(|p| root.join(p) != tex.path)
                    }
                }
            }
        } else if deps::extension(path, "obj") {
            info.obj(root, path);
        } else if deps::extension(path, "glb") || deps::extension(path, "gltf") {
            if let Some((doc, bin)) = document(path) {
                info.gltf(root, &doc, bin);
            }
        }
        info.nearby(path);
        Ok(info)
    }
}

#[derive(Clone, Copy)]
struct Binary {
    offset: u64,
    size: u64,
}

fn word(bytes: &[u8], offset: usize) -> u64 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as u64
}

fn document(path: &Path) -> Option<(Value, Option<Binary>)> {
    if deps::extension(path, "gltf") {
        let text = deps::read_text(path, MAX_DOC).ok()?;
        return Some((
            serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?,
            None,
        ));
    }
    let mut file = File::open(path).ok()?;
    let mut header = [0; 20];
    file.read_exact(&mut header).ok()?;
    let size = word(&header, 8);
    let len = word(&header, 12);
    if &header[..4] != b"glTF"
        || word(&header, 4) != 2
        || &header[16..] != b"JSON"
        || size > file.metadata().ok()?.len()
        || len > MAX_DOC
        || 20 + len > size
    {
        return None;
    }
    let mut json = vec![0; len as usize];
    file.read_exact(&mut json).ok()?;
    let doc = serde_json::from_slice(&json).ok()?;
    // Only inspect the BIN chunk header. Image bytes are fetched on demand.
    let offset = 28 + len;
    let mut chunk = [0; 8];
    let bin = if offset <= size && file.read_exact(&mut chunk).is_ok() && &chunk[4..] == b"BIN\0" {
        let length = word(&chunk, 0);
        (length <= size - offset).then_some(Binary {
            offset,
            size: length,
        })
    } else {
        None
    };
    Some((doc, bin))
}

pub(crate) fn glb_document(path: &Path) -> Option<Value> {
    document(path).map(|(doc, _)| doc)
}

pub(crate) fn validate_delivery_glb(path: &Path) -> Result<()> {
    let (doc, bin) = document(path).ok_or(tr(
        "GLB 文件头或场景数据无效",
        "Invalid GLB header or scene data.",
    ))?;
    if doc["asset"]["version"] != "2.0" || array(&doc["meshes"]).is_empty() {
        return Err(tr(
            "需要含网格的 GLB 2.0 模型",
            "A GLB 2.0 model containing a mesh is required.",
        )
        .into());
    }
    for part in array(&doc["buffers"]).iter().chain(array(&doc["images"])) {
        if part["uri"]
            .as_str()
            .is_some_and(|uri| !uri.starts_with("data:"))
        {
            return Err(tr(
                "GLB 仍有外部引用，请先导出内嵌资源的 GLB",
                "This GLB still uses external files. Export a GLB with embedded resources first.",
            )
            .into());
        }
    }
    if let Some(raw) = array(&doc["buffers"])
        .first()
        .filter(|raw| raw["uri"].is_null())
    {
        if bin.is_none_or(|b| raw["byteLength"].as_u64().is_none_or(|len| len > b.size)) {
            return Err(tr("GLB 内嵌数据不完整", "The embedded GLB data is incomplete.").into());
        }
    }
    Ok(())
}
fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn index(value: &Value) -> Option<usize> {
    usize::try_from(value.as_u64()?).ok()
}
fn triangle_count(doc: &Value) -> Option<u64> {
    let mut total = 0u64;
    for mesh in doc["meshes"].as_array()? {
        for primitive in mesh["primitives"].as_array()? {
            let mode = primitive["mode"].as_u64().unwrap_or(4);
            if mode < 4 {
                continue;
            }
            let id = if primitive.get("indices").is_some() {
                index(&primitive["indices"])?
            } else {
                index(&primitive["attributes"]["POSITION"])?
            };
            let count = doc["accessors"][id]["count"].as_u64()?;
            let faces = match mode {
                4 => count / 3,
                5 | 6 => count.saturating_sub(2),
                _ => return None,
            };
            total = total.checked_add(faces)?;
        }
    }
    Some(total)
}

fn image_roles(doc: &Value) -> HashMap<usize, &'static str> {
    let mut roles = HashMap::new();
    for mat in array(&doc["materials"]) {
        let pbr = &mat["pbrMetallicRoughness"];
        for (reference, role) in [
            (&pbr["baseColorTexture"], BASE),
            (&mat["normalTexture"], NORMAL),
            (&mat["emissiveTexture"], EMISSION),
            (&pbr["metallicRoughnessTexture"], MR),
            (&mat["occlusionTexture"], AO),
        ] {
            let Some(tex) = index(&reference["index"]) else {
                continue;
            };
            let texture = &doc["textures"][tex];
            let Some(image) = index(&texture["source"])
                .or_else(|| index(&texture["extensions"]["EXT_texture_webp"]["source"]))
            else {
                continue;
            };
            if image >= MAX_MAPS {
                continue;
            }
            let entry = roles.entry(image).or_insert(role);
            if (*entry == AO && role == MR) || (*entry == MR && role == AO) {
                *entry = ORM;
            }
        }
    }
    roles
}

fn embedded_source(doc: &Value, image: &Value, bin: Option<Binary>) -> Option<Source> {
    if let Some(uri) = image["uri"].as_str() {
        let (prefix, data) = uri.split_once(',')?;
        return matches!(
            prefix,
            "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
        )
        .then(|| Source::Inline(data.to_owned()));
    }
    let bin = bin?;
    let view = &doc["bufferViews"][index(&image["bufferView"])?];
    let buffer = &doc["buffers"][0];
    if view["buffer"].as_u64() != Some(0) || buffer.get("uri").is_some() {
        return None;
    }
    let offset = match view.get("byteOffset") {
        Some(v) => v.as_u64()?,
        None => 0,
    };
    let size = view["byteLength"].as_u64()?;
    let end = offset.checked_add(size)?;
    if size == 0 || end > bin.size || end > buffer["byteLength"].as_u64().unwrap_or(bin.size) {
        return None;
    }
    Some(Source::Bin {
        offset: bin.offset + offset,
        size,
    })
}

impl GameInfo {
    fn gltf(&mut self, root: &Path, doc: &Value, bin: Option<Binary>) {
        if !doc.is_object() {
            return;
        }
        self.triangles = triangle_count(doc);
        self.materials = Some(array(&doc["materials"]).len());
        self.animations = Some(array(&doc["animations"]).len());
        let joints: HashSet<_> = array(&doc["skins"])
            .iter()
            .flat_map(|skin| array(&skin["joints"]))
            .filter_map(index)
            .collect();
        self.bones = Some(joints.len());
        let roles = image_roles(doc);
        // Some exporters put the material label on the texture, not the image.
        let mut names = HashMap::new();
        for texture in array(&doc["textures"]) {
            if let (Some(id), Some(name)) = (index(&texture["source"]), texture["name"].as_str()) {
                if id < MAX_MAPS && !name.trim().is_empty() && name.len() <= 512 {
                    names.entry(id).or_insert(name.trim());
                }
            }
        }
        let mut seen_views = HashSet::new();
        for (i, image) in array(&doc["images"]).iter().take(MAX_MAPS).enumerate() {
            let role = roles.get(&i).copied();
            let label = image["name"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 512)
                .or_else(|| names.get(&i).copied())
                .unwrap_or("");
            let guess = guessed_usage(label);
            if let Some(uri) = image["uri"].as_str().filter(|s| !s.starts_with("data:")) {
                if let Ok(path) =
                    deps::resolve(root, root, uri.split(['?', '#']).next().unwrap_or(""))
                {
                    self.external(&path, role, guess);
                }
                continue;
            }
            if let Some(id) = index(&image["bufferView"]) {
                if !seen_views.insert(id) {
                    continue;
                }
            }
            let source = embedded_source(doc, image, bin);
            let usage = role.or(guess).unwrap_or("用途未标注");
            let name = if label.is_empty() {
                format!("内嵌贴图 {} · {usage}", i + 1)
            } else {
                label.to_owned()
            };
            self.textures.push(Texture {
                path: String::new(),
                name,
                generated_name_number: label.is_empty().then_some(i + 1),
                usage,
                evidence: evidence(role, guess),
                embedded: true,
                candidate: false,
                missing: source.is_none(),
                source: source.unwrap_or(Source::Unavailable),
            });
        }
    }

    fn obj(&mut self, root: &Path, path: &Path) {
        let Ok(doc) = deps::read_text(path, MAX_DOC) else {
            return;
        };
        let mut triangles = 0;
        let mut used = HashSet::new();
        let mut libraries = HashSet::new();
        let mut attempts = 0;
        for (key, args) in deps::directives(&doc) {
            if key.eq_ignore_ascii_case("f") {
                triangles += args.split_whitespace().count().saturating_sub(2) as u64;
            } else if key.eq_ignore_ascii_case("usemtl") {
                used.insert(args);
            } else if key.eq_ignore_ascii_case("mtllib") && attempts < 16 {
                let mut start = 0;
                let mut end = 0;
                for token in args.split_inclusive(char::is_whitespace) {
                    end += token.len();
                    if !deps::extension(
                        Path::new(token.trim_end().trim_end_matches(['"', '\''])),
                        "mtl",
                    ) {
                        continue;
                    }
                    attempts += 1;
                    if attempts > 16 {
                        break;
                    }
                    let raw = &args[start..end];
                    start = end;
                    let Ok(mtl) = deps::resolve(root, root, raw) else {
                        continue;
                    };
                    if !deps::extension(&mtl, "mtl")
                        || !libraries.insert(mtl.clone())
                        || deps::local_file(&mtl) != Ok(true)
                    {
                        continue;
                    }
                    let Ok(text) = deps::read_text(&mtl, 1024 * 1024) else {
                        continue;
                    };
                    let dir = mtl.parent().unwrap_or(root);
                    for (key, args) in deps::directives(&text).take(4096) {
                        if self.textures.len() >= MAX_MAPS {
                            break;
                        }
                        let role = match key.to_ascii_lowercase().as_str() {
                            "map_kd" => Some(BASE),
                            "map_bump" | "bump" | "norm" | "map_kn" | "map_normal" => Some(NORMAL),
                            "map_ks" => Some("高光"),
                            "map_ke" => Some(EMISSION),
                            "map_pr" => Some("粗糙度"),
                            "map_pm" => Some("金属度"),
                            "map_ao" => Some(AO),
                            "map_d" => Some("透明度"),
                            "disp" => Some("高度"),
                            key if key.starts_with("map_") => None,
                            _ => continue,
                        };
                        if let Ok(file) = deps::resolve(root, dir, deps::texture_path(args)) {
                            self.external(&file, role, None);
                        }
                    }
                }
            }
        }
        self.triangles = Some(triangles);
        self.materials = Some(used.len());
    }
}

fn base64(data: &str) -> Result<Vec<u8>> {
    let mut bits = 0;
    let mut value = 0u32;
    let mut output = Vec::with_capacity(data.len() / 4 * 3);
    for c in data.trim_end_matches('=').bytes() {
        let digit = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(unsupported_texture().into()),
        };
        value = (value << 6) | digit as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push((value >> bits) as u8);
        }
    }
    if bits == 6 {
        return Err(unsupported_texture().into());
    }
    Ok(output)
}

fn read_part(path: &Path, offset: u64, size: Option<u64>) -> Result<Vec<u8>> {
    if deps::local_file(path) != Ok(true) {
        return Err(texture_unavailable().into());
    }
    let mut file = File::open(path).map_err(|_| texture_unavailable())?;
    let length = file.metadata().map_err(|_| texture_unavailable())?.len();
    let bytes = size.unwrap_or(length);
    if bytes > MAX_IMAGE || bytes == 0 || offset > length || bytes > length - offset {
        return Err(texture_unavailable().into());
    }
    file.seek(SeekFrom::Start(offset))
        .map_err(|_| texture_unavailable())?;
    let mut image = vec![0; bytes as usize];
    file.read_exact(&mut image)
        .map_err(|_| texture_unavailable())?;
    Ok(image)
}

fn resolve_image(model: &Path, index: usize) -> Result<(Vec<u8>, Option<PathBuf>)> {
    let info = GameInfo::inspect(model)?;
    let texture = info
        .textures
        .get(index)
        .ok_or(tr("未找到关联贴图", "Linked texture not found."))?;
    let (bytes, path) = match &texture.source {
        Source::File => {
            let path = PathBuf::from(&texture.path);
            (read_part(&path, 0, None)?, Some(path))
        }
        Source::Bin { offset, size } => (read_part(model, *offset, Some(*size))?, None),
        Source::Embedded(data) if data.len() as u64 <= MAX_IMAGE => (data.clone(), None),
        Source::Embedded(_) => return Err(texture_unavailable().into()),
        Source::Inline(data) => (base64(data)?, None),
        Source::Unavailable => return Err(texture_unavailable().into()),
    };
    validate_image(&bytes)?;
    Ok((bytes, path))
}

fn validate_image(bytes: &[u8]) -> Result<()> {
    let png = bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.get(12..16) == Some(b"IHDR");
    let jpeg = bytes.starts_with(b"\xff\xd8\xff");
    let webp = bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP");
    if !(png || jpeg || webp) {
        return Err(unsupported_texture().into());
    }
    Ok(())
}

/// The caller supplies a document position, never a path. Resolve it against
/// the current catalog entry again before reading, including for GLB sidecars.
pub fn preview_part(home: &Path, id: i64, image: bool, index: usize) -> Result<Vec<u8>> {
    if index >= MAX_MAPS {
        return Err(tr("外部依赖过多", "Too many external dependencies.").into());
    }
    let model = model_path(home, id)?;
    if !deps::extension(&model, "gltf") && !deps::extension(&model, "glb") {
        return Err(tr("此文件不是 glTF 模型", "This file is not a glTF model.").into());
    }
    let (doc, _) =
        document(&model).ok_or(tr("无法读取 glTF 文件", "Could not read the glTF file."))?;
    let entry = &doc[if image { "images" } else { "buffers" }][index];
    let raw = entry["uri"]
        .as_str()
        .ok_or(tr("未找到外部依赖", "External dependency not found."))?;
    let root = model
        .parent()
        .ok_or(tr("模型缺少所在目录", "The model has no parent folder."))?;
    let path = deps::resolve(root, root, raw.split(['?', '#']).next().unwrap_or_default())?;
    if image {
        if !["png", "jpg", "jpeg", "webp"]
            .iter()
            .any(|ext| deps::extension(&path, ext))
        {
            return Err(unsupported_texture().into());
        }
        let bytes = read_part(&path, 0, None)?;
        validate_image(&bytes)?;
        return Ok(bytes);
    }
    let len = entry["byteLength"]
        .as_u64()
        .ok_or(tr("模型缓冲长度无效", "Invalid model buffer length."))?;
    if !deps::extension(&path, "bin")
        || !(1..=192 * 1024 * 1024).contains(&len)
        || deps::local_file(&path) != Ok(true)
    {
        return Err(tr(
            "仅可读取模型目录内的有效 BIN 文件",
            "Only valid BIN files inside the model folder can be read.",
        )
        .into());
    }
    let mut file = File::open(&path)
        .map_err(|_| tr("无法打开模型缓冲", "Could not open the model buffer."))?;
    if file
        .metadata()
        .map_err(|_| tr("无法读取模型缓冲", "Could not read the model buffer."))?
        .len()
        < len
    {
        return Err(tr("模型缓冲不完整", "The model buffer is incomplete.").into());
    }
    let mut bytes = vec![0; len as usize];
    file.read_exact(&mut bytes)
        .map_err(|_| tr("模型缓冲不完整", "The model buffer is incomplete."))?;
    Ok(bytes)
}

fn model_path(home: &Path, id: i64) -> Result<PathBuf> {
    let (path, _, _) = catalog::lookup(home, id)?;
    if deps::local_file(&path) != Ok(true) {
        return Err(tr("无法访问这个本地模型", "Could not access this local model.").into());
    }
    catalog::current_file(home, id)
}

pub fn info(home: &Path, id: i64) -> Result<GameInfo> {
    GameInfo::inspect(&model_path(home, id)?)
}

pub(crate) fn external_image(home: &Path, id: i64, index: usize) -> Result<PathBuf> {
    let info = info(home, id)?;
    info.textures
        .get(index)
        .filter(|t| !t.embedded && !t.path.is_empty())
        .map(|t| PathBuf::from(&t.path))
        .ok_or_else(|| {
            tr(
                "没有找到外部贴图，请刷新",
                "No external texture found. Refresh and try again.",
            )
            .into()
        })
}

pub fn texture(home: &Path, id: i64, index: usize) -> Result<(Vec<u8>, Option<PathBuf>)> {
    resolve_image(&model_path(home, id)?, index)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    const PNG: &[u8] = include_bytes!("../icons/forma-16.png");
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let time = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let path =
                std::env::temp_dir().join(format!("forma-map-{}-{time}-{id}", std::process::id()));
            fs::create_dir(&path).unwrap();
            #[cfg(unix)]
            let path = path.canonicalize().unwrap();
            Self(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn glb(doc: Value, binary: &[u8]) -> Vec<u8> {
        let mut json = serde_json::to_vec(&doc).unwrap();
        json.resize(json.len().next_multiple_of(4), b' ');
        let bin_len = binary.len().next_multiple_of(4);
        let len = 28 + json.len() + bin_len;
        let mut bytes = b"glTF\x02\0\0\0".to_vec();
        bytes.extend((len as u32).to_le_bytes());
        bytes.extend((json.len() as u32).to_le_bytes());
        bytes.extend(b"JSON");
        bytes.extend(json);
        bytes.extend((bin_len as u32).to_le_bytes());
        bytes.extend(b"BIN\0");
        bytes.extend(binary);
        bytes.resize(len, 0);
        bytes
    }

    #[test]
    fn generated_texture_names_are_distinct_from_identical_user_labels() {
        let mut info = GameInfo::default();
        let doc = json!({
            "images":[
                {"uri":"data:image/png;base64,AA==","name":"内嵌贴图 2 · 用途未标注"},
                {"uri":"data:image/png;base64,AA=="}
            ]
        });
        info.gltf(Path::new("."), &doc, None);
        let images = serde_json::to_value(&info.textures).unwrap();
        assert_eq!(images[0]["name"], "内嵌贴图 2 · 用途未标注");
        assert_eq!(images[0]["name"], images[1]["name"]);
        assert!(images[0].get("generatedNameNumber").is_none());
        assert_eq!(images[1]["generatedNameNumber"], 2);
    }

    #[test]
    fn fbx_reads_animation_skin_and_only_local_texture_files() {
        let fixture = Fixture::new();
        let path = fixture.0.join("different.fbx");
        let asset = Path::new(env!("CARGO_MANIFEST_DIR")).join("../assets/studio/SK_RedKnight.fbx");
        fs::copy(asset, &path).unwrap();
        let info = GameInfo::inspect(&path).unwrap();
        assert_eq!(info.triangles, Some(9044));
        assert_eq!(info.animations, Some(2));
        assert_eq!(info.bones, Some(16));
        assert_eq!(info.textures.len(), 1);
        assert!(info.textures[0].missing);
        let map = fixture.0.join("T_Knight_BaseColor.png");
        fs::write(&map, PNG).unwrap();
        let (data, location) = resolve_image(&path, 0).unwrap();
        assert_eq!(data, PNG);
        assert_eq!(location, Some(map));
    }
    #[test]
    fn glb_reports_mesh_metrics_and_reads_material_textures_from_buffer_views() {
        let fixture = Fixture::new();
        let path = fixture.0.join("SK_Hero.glb");
        let data = [vec![1, 2, 3, 4], PNG.to_vec(), vec![0], PNG.to_vec()].concat();
        let doc = json!({
            "asset":{"version":"2.0"},
            "meshes":[{"primitives":[{"indices":0},{"mode":5,"attributes":{"POSITION":1}},{"mode":6,"indices":2},{"mode":0}]}],
            "accessors":[{"count":12},{"count":5},{"count":4}],
            "animations":[{},{}],
            "skins":[{"joints":[1,2,3]},{"joints":[2,3,4]}],
            "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":1},"metallicRoughnessTexture":{"index":0}},"occlusionTexture":{"index":0}}],
            "textures":[{"source":1,"name":"T_Hero_ORM"},{"source":0}],
            "images":[{"name":"盔甲","bufferView":0},{"bufferView":1}],
            "bufferViews":[{"buffer":0,"byteOffset":4,"byteLength":PNG.len()},{"buffer":0,"byteOffset":5+PNG.len(),"byteLength":PNG.len()}],
            "buffers":[{"byteLength":data.len()}]
        });
        fs::write(&path, glb(doc, &data)).unwrap();
        let home = fixture.0.join("库");
        crate::database::init(&home).unwrap();
        catalog::connect(&home, vec![path], None).unwrap();
        let id = crate::database::db(&home)
            .unwrap()
            .query_row("SELECT id FROM models WHERE name='SK_Hero'", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap();
        let info = info(&home, id).unwrap();
        assert_eq!(info.triangles, Some(9));
        assert_eq!(info.bones, Some(4));
        assert_eq!(info.animations, Some(2));
        assert_eq!(info.materials, Some(1));
        assert_eq!(info.textures.len(), 2);
        assert_eq!(info.textures[0].usage, BASE);
        assert_eq!(info.textures[1].usage, ORM);
        assert_eq!(info.textures[1].name, "T_Hero_ORM");
        for (i, map) in info.textures.iter().enumerate() {
            assert!(map.embedded);
            let (image, location) = texture(&home, id, i).unwrap();
            assert_eq!(image, PNG);
            assert!(location.is_none());
        }
        assert!(texture(&home, id, 2).is_err());
        assert!(texture(&home, -1, 0).is_err());
        let tags = serde_json::to_value(info).unwrap();
        assert_eq!(tags["textures"][0]["path"], "");
        assert!(tags["textures"][0].get("source").is_none());
    }

    #[test]
    fn gltf_only_resolves_local_related_images_and_flags_missing_files() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let path = root.join("SM_Crate.gltf");
        fs::create_dir(root.join("Textures")).unwrap();
        fs::create_dir(root.join("贴图")).unwrap();
        for file in [
            "T_Crate_BaseColor.png",
            "Textures/T_Crate_Normal.png",
            "贴图/Crate_ORM.png",
            "other_BaseColor.png",
            "Crate_preview.png",
            "CratePlanks_N.png",
            "T_Crate.png",
            "shared skin.png",
        ] {
            fs::write(root.join(file), PNG).unwrap();
        }
        fs::write(&path,json!({
            "asset":{"version":"2.0"},
            "images":[{"uri":"T_Crate_BaseColor.png"},{"uri":"shared%20skin.png"},{"uri":"unavailable.jpg"},
                {"uri":"https://example.org/a.jpg"},{"uri":"%2e%2e/outside.png"},{"uri":"//example.org/share/file.png"},{"uri":"file:///secret.jpg"}]
        }).to_string()).unwrap();
        let info = GameInfo::inspect(&path).unwrap();
        assert_eq!(info.textures.len(), 5);
        assert_eq!(info.textures[0].usage, BASE);
        assert_eq!(info.textures[1].name, "shared skin.png");
        assert!(info.textures[2].missing);
        assert!(resolve_image(&path, 2).is_err());
        assert!(info.textures.iter().any(|m| m.usage == ORM));
        assert!(info.textures.iter().any(|m| m.usage == NORMAL));
        let (bytes, location) = resolve_image(&path, 1).unwrap();
        assert_eq!(location.unwrap(), root.join("shared skin.png"));
        assert_eq!(bytes, PNG);
    }

    #[test]
    fn material_slot_wins_over_texture_name_and_distinguishes_unknown() {
        let fixture = Fixture::new();
        let path = fixture.0.join("oak.gltf");
        let doc = json!({
            "images":[{"uri":"oak_N.png"},{"uri":"oak_ORM.png"},{"uri":"misc.png"},{"uri":"oak_BC.png"}],
            "textures":[{"source":0},{"source":1}],
            "materials":[{"pbrMetallicRoughness":{"baseColorTexture":{"index":0},"metallicRoughnessTexture":{"index":1}}}]
        });
        fs::write(&path, doc.to_string()).unwrap();
        let info = GameInfo::inspect(&path).unwrap();
        let maps = &info.textures;
        assert_eq!(maps[0].usage, BASE);
        assert_eq!(maps[0].evidence, "material");
        assert_eq!(maps[1].usage, MR);
        assert_eq!(maps[2].evidence, "unknown");
        assert_eq!(maps[3].evidence, "name");
        assert_eq!(convention(Path::new("oak_n.png")), Some(NORMAL));
        assert_eq!(convention(Path::new("abnormal.png")), None);
    }
    #[test]
    fn obj_material_usage_and_texture_options_are_respected() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        fs::create_dir(root.join("Materials")).unwrap();
        fs::write(root.join("Materials/wood table.mtl"),"newmtl wood\nmap_Kd -s 1 1 1 ../wood%20grain.png\nbump -bm 0.6 nrm.png\nmap_Ks ../../outside.png").unwrap();
        let path = root.join("desk.obj");
        fs::write(
            &path,
            "mtllib Materials/wood table.mtl\nusemtl wood\nf 1 2 3 4\nf 4 5 6\n",
        )
        .unwrap();
        fs::write(root.join("wood grain.png"), PNG).unwrap();
        let info = GameInfo::inspect(&path).unwrap();
        assert_eq!(info.triangles, Some(3));
        assert_eq!(info.materials, Some(1));
        assert_eq!(info.bones, None);
        assert_eq!(info.textures.len(), 2);
        assert_eq!(info.textures[0].usage, BASE);
        assert_eq!(info.textures[1].usage, NORMAL);
        assert!(info.textures[1].missing);
    }

    #[test]
    fn rejects_corrupt_ranges_invalid_images_and_oversized_reads() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let path = root.join("SK_Dragon.glb");
        fs::write(&path,glb(json!({
            "images":[{"bufferView":0},{"bufferView":1}],
            "bufferViews":[{"buffer":0,"byteLength":1000},{"buffer":0,"byteOffset":u64::MAX,"byteLength":1}]
        }),PNG)).unwrap();
        assert!(resolve_image(&path, 0).is_err());
        assert!(resolve_image(&path, 1).is_err());
        let mut bytes = glb(json!({}), PNG);
        bytes[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        fs::write(&path, bytes).unwrap();
        assert!(document(&path).is_none());
        let fake = root.join("T_Dragon_D.png");
        fs::write(&fake, b"unrelated non-image").unwrap();
        assert!(resolve_image(&path, 0).is_err());
        let large = File::create(&fake).unwrap();
        large.set_len(MAX_IMAGE + 1).unwrap();
        assert!(resolve_image(&path, 0).is_err());
        assert_eq!(base64("aGVsbG8=").unwrap(), b"hello");
        assert!(base64("A?").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_followed_for_explicit_or_neighbor_textures() {
        let fixture = Fixture::new();
        let root = &fixture.0;
        let folder = root.join("sub");
        fs::create_dir(&folder).unwrap();
        fs::write(root.join("T_Object_Normal.png"), PNG).unwrap();
        std::os::unix::fs::symlink(root, folder.join("Textures")).unwrap();
        let model = folder.join("SM_Object.gltf");
        fs::write(
            &model,
            r#"{"images":[{"uri":"Textures/T_Object_Normal.png"}]}"#,
        )
        .unwrap();
        assert!(GameInfo::inspect(&model).unwrap().textures.is_empty());
    }

    #[test]
    fn preview_resources_are_bound_to_the_indexed_gltf_and_declared_position() {
        let fixture = Fixture::new();
        let home = fixture.0.join("library");
        crate::database::init_templates(&home, &[]).unwrap();
        let folder = fixture.0.join("assets");
        fs::create_dir_all(folder.join("贴图")).unwrap();
        fs::write(fixture.0.join("outside.bin"), [9; 4]).unwrap();
        fs::write(folder.join("part 1.bin"), [1, 2, 3, 4, 0, 0]).unwrap();
        fs::write(folder.join("unrelated.txt"), [4; 4]).unwrap();
        fs::write(folder.join("贴图/one.png"), PNG).unwrap();
        fs::write(folder.join("invalid.png"), [1; 10]).unwrap();
        let doc = json!({
            "asset":{"version":"2.0"},
            "buffers":[
                {"uri":"./part%201.bin?v=2","byteLength":4},
                {"uri":"%2e%2e/outside.bin","byteLength":4},
                {"uri":"unrelated.txt","byteLength":4},
                {"uri":"part%201.bin","byteLength":8},
                {"uri":"part%201.bin","byteLength":1073741824},
                {"uri":"https://example.invalid/part.bin","byteLength":4}
            ],
            "images":[{"uri":"贴图/one.png#diffuse"},{"uri":"invalid.png"},{"uri":"part%201.bin"},{"uri":"data:image/png;base64,AA=="}]
        });
        let a = folder.join("split.gltf");
        let b = folder.join("external.glb");
        fs::write(&a, doc.to_string()).unwrap();
        fs::write(&b, glb(doc, &[1; 4])).unwrap();
        catalog::connect(&home, vec![a, b], None).unwrap();
        let db = crate::database::db(&home).unwrap();
        let mut q = db
            .prepare("SELECT id FROM models WHERE format IN ('gltf','glb')")
            .unwrap();
        let ids = q
            .query_map([], |row| row.get::<_, i64>(0))
            .unwrap()
            .collect::<std::result::Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(ids.len(), 2);
        for id in ids {
            assert_eq!(preview_part(&home, id, false, 0).unwrap(), [1, 2, 3, 4]);
            assert_eq!(preview_part(&home, id, true, 0).unwrap(), PNG);
            for index in 1..7 {
                assert!(preview_part(&home, id, false, index).is_err());
                assert!(preview_part(&home, id, true, index).is_err());
            }
        }
        assert!(preview_part(&home, 123456, false, 0).is_err());
    }
}
