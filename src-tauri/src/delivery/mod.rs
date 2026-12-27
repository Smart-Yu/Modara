//! Local handoff. Only IDs are accepted from the UI. Packages never overwrite earlier revisions.
use crate::locale::{tr, tr_fmt};
mod frozen;
#[cfg(test)]
mod tests;
use crate::{
    catalog,
    database::{db, db_err, Result},
    deps, history, scan,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    version_id: Option<i64>,
    asset_id: i64,
    model_id: i64,
    target: String,
}
#[derive(Serialize)]
struct Item {
    path: String,
    role: &'static str,
    bytes: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    sha256: String,
    #[serde(skip)]
    original: PathBuf,
    #[serde(skip)]
    mtime: Option<i64>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    schema: &'static str,
    library_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    version_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version_number: Option<i64>,
    asset_id: String,
    project_id: i64,
    name: String,
    workflow: String,
    target: String,
    entry: String,
    files: Vec<Item>,
}
#[derive(Serialize)]
pub struct Receipt {
    path: String,
    count: usize,
    entry: String,
}
pub(crate) fn portable(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && path.split('/').all(|p| {
            let stem = p.split('.').next().unwrap_or_default().to_ascii_uppercase();
            !p.is_empty()
                && p.len() <= 255
                && !p.ends_with(['.', ' '])
                && !p.contains(['\\', '<', '>', ':', '"', '|', '?', '*'])
                && !p.contains(char::is_control)
                && !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !(stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.as_bytes()[3].is_ascii_digit())
        })
}
fn stable_id(pid: i64, entity: i64) -> String {
    let key = if entity < 0 { "A" } else { "M" };
    format!("P{pid}_{key}{}", entity.unsigned_abs())
}
fn identity(c: &Connection, r: &Request) -> Result<Plan> {
    let library_id = history::library_id(c)?;
    let sql = if r.asset_id < 0 {
        "SELECT a.project_id,a.name,p.workflow
     FROM asset_groups a JOIN projects p ON p.id=a.project_id
     JOIN asset_members m ON m.asset_id=a.id JOIN models f ON f.id=m.model_id AND f.project_id=a.project_id
     WHERE a.id=-?1 AND f.id=?2 AND m.role NOT IN ('texture','reference','material') AND p.archived=0"
    } else {
        "SELECT a.project_id,a.name,p.workflow FROM models a JOIN projects p ON p.id=a.project_id
    WHERE a.id=?1 AND a.id=?2 AND p.archived=0 AND NOT EXISTS(SELECT 1 FROM asset_members m WHERE m.model_id=a.id)"
    };
    c.query_row(sql, params![r.asset_id, r.model_id], |row| {
        let pid: i64 = row.get(0)?;

        Ok(Plan {
            schema: "modara.delivery/1",
            project_id: pid,
            library_id,
            version_id: None,
            version_number: None,
            asset_id: stable_id(pid, r.asset_id),
            name: row.get(1)?,
            workflow: row.get(2)?,
            target: r.target.clone(),
            entry: String::new(),
            files: Vec::new(),
        })
    })
    .map_err(|_| {
        tr(
            "所选模型不属于当前可用资产",
            "The selected model does not belong to an available asset.",
        )
        .into()
    })
}
fn checked(home: &Path, id: i64) -> Result<PathBuf> {
    let (path, t, b) = catalog::lookup(home, id)?;
    if deps::local_file(&path) != Ok(true) {
        return Err(tr_fmt!(
            "文件缺失或离线 · {}",
            "File missing or offline · {}",
            basename(&path)?
        ));
    }
    let entry = scan::inspect_file(&path)?;
    if entry.mtime != t || entry.bytes != b {
        return Err(tr_fmt!(
            "{} 已变更，请刷新索引后重试",
            "{} has changed. Refresh the index and try again.",
            basename(&path)?
        ));
    }
    Ok(path)
}
fn basename(path: &Path) -> Result<&str> {
    path.file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| tr("文件名无效", "Invalid file name.").into())
}
impl Plan {
    fn add(&mut self, source: &Path, rel: &str, role: &'static str) -> Result<()> {
        let path = format!("payload/{rel}");
        if !portable(&path) {
            return Err(tr_fmt!(
                "无法跨平台交付该路径 · {rel}",
                "This path is not portable across platforms · {rel}"
            ));
        }
        if deps::local_file(source) != Ok(true) {
            return Err(tr_fmt!(
                "文件缺失或不可读 · {rel}",
                "File missing or unreadable · {rel}"
            ));
        }
        let meta = scan::inspect_file(source)?;
        if role == "texture" && !scan::TEXTURES.contains(&meta.format.as_str()) {
            return Err(tr_fmt!(
                "不支持的贴图类型 · {rel}",
                "Unsupported texture type · {rel}"
            ));
        }
        if let Some(old) = self
            .files
            .iter()
            .find(|f| f.path.to_lowercase() == path.to_lowercase())
        {
            if old.original == source {
                return Ok(());
            }
            return Err(tr_fmt!(
                "存在同名文件，请先处理冲突 · {rel}",
                "Resolve the duplicate file name first · {rel}"
            ));
        }
        if meta.bytes <= 0 {
            return Err(tr_fmt!("空文件 · {rel}", "Empty file · {rel}"));
        }
        self.files.push(Item {
            path,
            role,
            original: source.to_owned(),
            mtime: Some(meta.mtime),
            bytes: meta.bytes as u64,
            sha256: String::new(),
        });
        Ok(())
    }
}
fn validate_target(target: &str, format: &str) -> Result<()> {
    let accept = match target {
        "unity" | "unreal" => format == "fbx",
        "godot" | "custom" => matches!(format, "fbx" | "glb"),
        _ => return Err(tr("未知交付目标", "Unknown delivery target.").into()),
    };
    if !accept {
        return Err(tr(
            "当前目标需要可用的 FBX 或兼容的 GLB 导出件",
            "This target requires a valid FBX or compatible GLB export.",
        )
        .into());
    }
    Ok(())
}
pub fn plan(home: &Path, r: &Request) -> Result<Plan> {
    let c = db(home)?;
    if let Some(id) = r.version_id {
        return frozen::plan(home, &c, r, id);
    }
    let mut manifest = identity(&c, r)?;
    let model = checked(home, r.model_id)?;
    let fbx = deps::extension(&model, "fbx");
    validate_target(
        &r.target,
        &model
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase(),
    )?;
    let name = basename(&model)?;
    manifest.add(&model, name, "model")?;
    manifest.entry = format!("payload/{name}");
    if fbx {
        for t in crate::fbx::inspect(&model)?.textures {
            if t.embedded.is_none() {
                manifest.add(
                    &t.path,
                    &t.relative.to_string_lossy().replace('\\', "/"),
                    "texture",
                )?
            }
        }
    } else {
        crate::game::validate_delivery_glb(&model)?;
    }
    if r.asset_id < 0 {
        let mut stmt=c.prepare("SELECT model_id FROM asset_members WHERE asset_id=-?1 AND role='texture' ORDER BY position").map_err(db_err)?;
        let ids = stmt
            .query_map([r.asset_id], |row| row.get::<_, i64>(0))
            .map_err(db_err)?;
        for id in ids {
            let image = checked(home, id.map_err(db_err)?)?;
            if !manifest.files.iter().any(|f| f.original == image) {
                manifest.add(&image, basename(&image)?, "texture")?
            }
        }
    }
    Ok(manifest)
}
fn verify(item: &Item) -> Result<()> {
    if deps::local_file(&item.original) != Ok(true) {
        return Err(tr_fmt!(
            "源文件不可用 · {}",
            "Source file unavailable · {}",
            item.path
        ));
    }
    if item.mtime.is_none() {
        return if fs::metadata(&item.original).map(|m| m.len()).ok() == Some(item.bytes) {
            Ok(())
        } else {
            Err(tr_fmt!(
                "版本文件变化 · {}",
                "Version file changed · {}",
                item.path
            ))
        };
    }
    let meta = scan::inspect_file(&item.original)?;
    if item.mtime != Some(meta.mtime) || item.bytes != meta.bytes as u64 {
        return Err(tr_fmt!(
            "打包期间文件已变更 · {}",
            "File changed during packaging · {}",
            item.path
        ));
    }
    Ok(())
}
fn copy(item: &mut Item, dir: &Path) -> Result<()> {
    verify(item)?;
    let dest = dir.join(&item.path);
    let result = (|| -> std::io::Result<String> {
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?
        }
        let mut src = fs::File::open(&item.original)?.take(item.bytes);
        let mut out = fs::File::create_new(&dest)?;
        let mut hash = Sha256::new();
        let mut buf = vec![0; 256 * 1024];
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
        }
        out.sync_all()?;
        let mut hex = String::with_capacity(64);
        for byte in hash.finalize() {
            use std::fmt::Write as _;
            let _ = write!(hex, "{byte:02x}");
        }
        Ok(hex)
    })()
    .map_err(|_| {
        tr_fmt!(
            "无法复制文件，请检查空间和权限 · {}",
            "Could not copy the file. Check disk space and permissions · {}",
            item.path
        )
    })?;
    if fs::metadata(dest).map(|m| m.len()).ok() != Some(item.bytes) {
        return Err(tr_fmt!(
            "文件长度已变更 · {}",
            "File size changed · {}",
            item.path
        ));
    }
    if !item.sha256.is_empty() && item.sha256 != result {
        return Err(tr_fmt!(
            "复制的文件与版本摘要不符 · {}",
            "The copied file does not match the version checksum · {}",
            item.path
        ));
    }
    item.sha256 = result;
    verify(item)
}
pub fn publish(home: &Path, r: &Request) -> Result<Receipt> {
    let mut manifest = plan(home, r)?;
    let root = home.join("Deliveries");
    fs::create_dir_all(&root)
        .map_err(|_| tr("无法创建交付目录", "Could not create the delivery folder."))?;
    if deps::local_directory(&root) != Ok(true) {
        return Err(tr("请选择本地可写的资料库", "Choose a writable local library.").into());
    }
    let nonce = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_err(|_| tr("请检查系统时间", "Check the system clock."))?
        .as_nanos();
    let name = format!(
        "MD_{}_{}_{}_{}",
        manifest.asset_id,
        manifest
            .version_number
            .map(|n| format!("v{n}"))
            .unwrap_or_else(|| "work".to_owned()),
        manifest.target,
        nonce
    );
    let dir = root.join(format!(".{name}.tmp"));
    let dest = root.join(name);
    fs::create_dir(&dir).map_err(|_| {
        tr(
            "无法创建临时交付目录",
            "Could not create the temporary delivery folder.",
        )
    })?;
    let result = (|| -> Result<()> {
        for item in &mut manifest.files {
            copy(item, &dir)?
        }
        for item in &manifest.files {
            verify(item)?
        }
        let data = serde_json::to_vec_pretty(&manifest)
            .map_err(|_| tr("无法生成清单", "Could not generate the manifest."))?;
        fs::write(dir.join("manifest.json"), data)
            .map_err(|_| tr("无法写入交付清单", "Could not write the delivery manifest."))?;
        fs::write(
            dir.join("import_project.py"),
            include_bytes!("import_project.py"),
        )
        .map_err(|_| tr("无法写入导入脚本", "Could not write the import script."))?;
        fs::write(
            dir.join("README.txt"),
            instructions(&manifest.target, manifest.version_number),
        )
        .map_err(|_| {
            tr(
                "无法写入交付说明",
                "Could not write the delivery instructions.",
            )
        })?;
        if dest.exists() {
            return Err(tr(
                "同名交付包已存在，请重试",
                "A package with this name already exists. Try again.",
            )
            .into());
        }
        let mut c = db(home)?;
        let tx = c.transaction().map_err(db_err)?;
        tx.execute(
            "INSERT INTO delivery_log(entity,version_id,target,entry,folder,count,digest,created)
     VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                r.asset_id,
                manifest.version_id,
                manifest.target,
                manifest.entry,
                dest.to_string_lossy(),
                manifest.files.len(),
                manifest.files[0].sha256,
                history::now()
            ],
        )
        .map_err(db_err)?;
        fs::rename(&dir, &dest).map_err(|_| {
            tr(
                "无法发布完整交付包",
                "Could not publish the complete delivery package.",
            )
        })?;
        if tx.commit().is_err() {
            if fs::rename(&dest, &dir).is_err() {
                return Err(tr_fmt!("交付包已写入 {}，但记录未保存。请保留此包并检查空间", "The package was written to {}, but its record could not be saved. Keep the package and check the available disk space.",
                    dest.display()
                ));
            }
            return Err(tr(
                "无法保存交付记录，已取消打包",
                "Could not save the delivery record. Packaging was canceled.",
            )
            .into());
        }
        Ok(())
    })();
    if let Err(err) = result {
        // This private directory was created exclusively for this operation.
        let _ = fs::remove_dir_all(&dir);
        return Err(err);
    }
    Ok(Receipt {
        path: dest.to_string_lossy().into_owned(),
        count: manifest.files.len(),
        entry: manifest.entry,
    })
}
pub fn folder(home: &Path, path: &Path) -> Result<()> {
    if path.parent() != Some(&home.join("Deliveries"))
        || !basename(path)?.starts_with("MD_")
        || deps::local_file(&path.join("manifest.json")) != Ok(true)
    {
        return Err(tr("交付包不可用", "The delivery package is unavailable.").into());
    }
    Ok(())
}

// Deliveries can be opened by someone using a different UI language.
fn instructions(target: &str, number: Option<i64>) -> String {
    let zh = chinese_instructions(target, number);
    let en = english_instructions(target, number);
    let (first, second) = if crate::locale::english() {
        (en, zh)
    } else {
        (zh, en)
    };
    format!("模栈 · Modara\n\n{first}\n{second}")
}

fn english_instructions(target: &str, number: Option<i64>) -> String {
    let line = match target {
        "unity" => r#"Unity · Run python -I import_project.py --project "Unity project root" to copy files into a new folder under Assets/Modara. You can also rename the entire payload folder and drag it into Assets. Wait for the editor to finish importing."#,
        "unreal" => "Unreal Engine · Enable the Python Editor Script Plugin and run import_project.py inside the editor. It creates an FBX import task in a new folder under /Game/Modara. Check materials, scale and animation.",
        "godot" => r#"Godot · Run python -I import_project.py --project "folder containing project.godot" or rename the entire payload folder and copy it into your project. Wait for the editor to finish importing."#,
        _ => "Custom engine · After verification, read the entry field in manifest.json and send the model and listed textures to your importer. Paths are relative to the package root.",
    };
    let sync = match (target, number) {
        (_, None) => "This working copy is for standalone import. To keep references stable across updates, save a version in Modara and deliver that version from Version history.".to_owned(),
        ("unreal", Some(n)) => format!(
            r#"Saved version V{n} · For a stable destination, use sync from the first import. Back up the project. In the Unreal Python console, replace the example script path and preview the changes.
import runpy; runpy.run_path(r"D:\package\import_project.py")["sync_unreal"](dry_run=True)
After review, change True to False, then check the result. A partial editor failure may require manual recovery."#
        ),
        (_, Some(n)) => format!(
            r#"Saved version V{n} · To preserve scene references, use sync from the first import. Back up the project and pause automatic imports. Replace the example project path and preview the changes without writing files.
python -I import_project.py --project "project root" --sync --dry-run
After review, apply the changes.
python -I import_project.py --project "project root" --sync
Local edits cause conflicts. Keep the .modara receipts in your project."#
        ),
    };
    format!("English\nOnly run scripts from trusted sources. Verify files with Python 3.9 or later.\npython -I import_project.py --verify\n\n{sync}\n\nStandalone import\n{line}\n\nReview materials, units and animation in your engine.\n")
}

fn chinese_instructions(target: &str, number: Option<i64>) -> String {
    let line = match target {
        "unity" => r#"Unity · 运行 python -I import_project.py --project "Unity 工程根目录"，将文件复制到新的 Assets/Modara 子目录。也可将 payload 整个文件夹改名后手动拖入 Assets，等待编辑器导入。"#,
        "unreal" => "Unreal Engine · 在启用了 Python Editor Script Plugin 的编辑器内执行 import_project.py。将 FBX 作为导入任务写入新的 /Game/Modara 子目录。请检查材质、缩放和动画。",
        "godot" => r#"Godot · 运行 python -I import_project.py --project "包含 project.godot 的目录"，或将 payload 整个文件夹改名后手动放入项目，等待编辑器导入。"#,
        _ => "自研引擎 · 完成校验后读取 manifest.json 的 entry 字段。路径均相对交付包根目录。将模型和所列贴图交给项目导入器。",
    };
    let sync = match (target, number) {
        (_, None) => "工作副本包用于独立导入。要更新同一条工程引用，请在工作台中保存版本，再从版本记录生成交付包。".to_owned(),
        ("unreal", Some(n)) => format!(
            r#"保存版本 V{n} · 如需固定导入路径，请从首次接收起使用增量方式。先备份工程。在 UE Python 控制台将路径换成实际脚本位置并预演。
import runpy; runpy.run_path(r"D:\交付包\import_project.py")["sync_unreal"](dry_run=True)
确认后将 True 改为 False，再检查导入结果。UE 编辑器内的部分失败可能需要手动恢复。"#
        ),
        (_, Some(n)) => format!(
            r#"保存版本 V{n} · 若希望原场景引用持续接收更新，请从首次接收起使用以下方式。先备份工程，关闭自动导入器。替换工程路径并预演，预演不会写入文件。
python -I import_project.py --project "工程根目录" --sync --dry-run
核对后执行以下命令。
python -I import_project.py --project "工程根目录" --sync
已修改的文件会触发冲突。请保留工程中的 .modara 接收记录。"#
        ),
    };
    format!("简体中文\n请只运行来自可信来源的脚本。用 Python 3.9 或更高版本核对文件。\npython -I import_project.py --verify\n\n{sync}\n\n独立导入\n{line}\n\n请在引擎内复核材质、单位和动作。\n")
}
