//! This is the sole path that starts Blender. Its executable is picked by the user or the launcher.
use super::{cache_path, word};
use crate::locale::tr;
use crate::{catalog, database::Result, deps};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};
static BLENDER: Mutex<Option<PathBuf>> = Mutex::new(None);
const SCRIPT: &str = include_str!("convert.py");

fn valid_exe(p: &Path) -> bool {
    let exe = if cfg!(windows) {
        "blender.exe"
    } else {
        "blender"
    };
    p.is_absolute()
        && p.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|v| v.eq_ignore_ascii_case(exe))
        && p.is_file()
}
fn detect() -> Option<PathBuf> {
    let arg = std::env::args_os()
        .filter_map(|a| a.into_string().ok())
        .find_map(|s| s.strip_prefix("--blender=").map(PathBuf::from));
    if let Some(path) = arg.filter(|p| valid_exe(p)) {
        return Some(path);
    }
    #[cfg(windows)]
    {
        let root = PathBuf::from(std::env::var_os("ProgramFiles")?).join("Blender Foundation");
        let mut installs: Vec<_> = fs::read_dir(root)
            .ok()?
            .flatten()
            .map(|d| d.path().join("blender.exe"))
            .filter(|p| valid_exe(p))
            .collect();
        installs.sort();
        installs.pop()
    }
    #[cfg(not(windows))]
    {
        [
            "/Applications/Blender.app/Contents/MacOS/Blender",
            "/usr/bin/blender",
            "/usr/local/bin/blender",
            "/snap/bin/blender",
        ]
        .into_iter()
        .map(PathBuf::from)
        .find(|p| valid_exe(p))
    }
}
fn pick() -> Result<PathBuf> {
    let selected = rfd::FileDialog::new()
        .set_title(crate::locale::labels().blender)
        .pick_file()
        .ok_or(tr("未选择 Blender", "No Blender executable selected."))?;
    #[cfg(target_os = "macos")]
    let selected = if selected.is_dir() {
        selected.join("Contents/MacOS/Blender")
    } else {
        selected
    };
    if !valid_exe(&selected) {
        return Err(tr(
            "请指定本机 Blender 程序",
            "Select the local Blender executable.",
        )
        .into());
    }
    Ok(selected)
}
fn valid_output(path: &Path) -> bool {
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let Ok(meta) = file.metadata() else {
        return false;
    };
    if !(24..=256 * 1024 * 1024).contains(&meta.len()) {
        return false;
    }
    let mut header = [0u8; 20];
    file.read_exact(&mut header).is_ok()
        && &header[..4] == b"glTF"
        && word(&header, 4) == Some(2)
        && word(&header, 8) == Some(meta.len() as u32)
        && &header[16..] == b"JSON"
}
fn run(exe: &Path, source: &Path, output: &Path) -> Result<()> {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .args([
            "--background",
            "--factory-startup",
            "--disable-autoexec",
            "--offline-mode",
            "--python-exit-code",
            "9",
            "--python-expr",
            SCRIPT,
            "--",
        ])
        .arg(source)
        .arg(output)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| {
            tr(
                "无法启动 Blender，请重新选择安装位置",
                "Could not start Blender. Select the installation location again.",
            )
        })?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() && valid_output(output) => return Ok(()),
            Ok(Some(_)) => {
                return Err(
                    tr("未生成有效的三维预览。请检查工程和 Blender 版本，或关联 GLB / FBX 导出件。", "Could not generate a valid 3D preview. Check the project and Blender version, or link a GLB or FBX export.")
                        .into(),
                )
            }
            Ok(None) if start.elapsed() < Duration::from_secs(120) => {
                std::thread::sleep(Duration::from_millis(120))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(tr("生成预览超时，请使用精简模型或关联导出件", "Preview generation timed out. Use a simpler model or link an export.").into());
            }
        }
    }
}
pub fn convert(home: &Path, id: i64, choose: bool) -> Result<()> {
    let mut choice = BLENDER.try_lock().map_err(|_| {
        tr(
            "已有 Blender 预览正在生成",
            "Blender is already generating a preview.",
        )
    })?;
    let cache = cache_path(home, id)?;
    let source = catalog::current_file(home, id)?;
    if deps::local_file(&source) != Ok(true) {
        return Err(tr("工程文件不可用", "The project file is unavailable.").into());
    }
    if choose {
        *choice = Some(pick()?)
    } else if choice.is_none() {
        *choice = Some(match detect() {
            Some(p) => p,
            None => pick()?,
        })
    }
    let exe = choice
        .as_ref()
        .ok_or(tr("请先选择 Blender", "Select Blender first."))?;
    let dir = cache
        .parent()
        .ok_or(tr("无效的预览目录", "Invalid preview folder."))?;
    fs::create_dir_all(dir)
        .map_err(|_| tr("无法创建预览目录", "Could not create the preview folder."))?;
    if deps::local_directory(dir) != Ok(true) {
        return Err(tr("预览目录不可写", "The preview folder is not writable.").into());
    }
    let tmp = dir.join(format!("render-{id}-{}", std::process::id()));
    fs::create_dir(&tmp).map_err(|_| tr("预览目录被占用", "The preview folder is in use."))?;
    let output = tmp.join("preview.glb");
    let result = run(exe, &source, &output).and_then(|_| {
        if cache_path(home, id)? != cache {
            return Err(tr(
                "工程已更新，请重新生成预览",
                "The project has changed. Generate the preview again.",
            )
            .into());
        }
        fs::rename(&output, &cache).map_err(|_| {
            tr(
                "无法写入本地预览缓存",
                "Could not write to the local preview cache.",
            )
            .to_string()
        })
    });
    let _ = fs::remove_file(output);
    let _ = fs::remove_dir(tmp);
    result
}
