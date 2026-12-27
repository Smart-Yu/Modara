//! Acquire the library before Tauri creates its window. An OS lock is released even
//! on process termination. Secondary launches can only request focus or an import
//! confirmation. They never connect folders or change project settings directly.
use crate::locale::tr;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::VecDeque,
    fs::{self, File, OpenOptions, TryLockError},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

const LIMIT: u64 = 512 * 1024;
pub struct Primary {
    dir: PathBuf,
    _guard: File,
}

pub fn enter(home: &Path, paths: &[PathBuf]) -> io::Result<Option<Primary>> {
    let dir = home.join(".activation");
    fs::create_dir_all(&dir)?;
    if !fs::symlink_metadata(&dir)?.is_dir() || fs::symlink_metadata(&dir)?.is_symlink() {
        return Err(io::Error::other(tr(
            "无法使用本地启动目录",
            "The local startup folder is unavailable.",
        )));
    }
    let lock = dir.join("instance.lock");
    let guard = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock)?;
    match guard.try_lock() {
        Ok(()) => {
            #[cfg(windows)]
            announce_owner(&dir);
            Ok(Some(Primary { dir, _guard: guard }))
        }
        Err(TryLockError::WouldBlock) => {
            let json = serde_json::to_vec(paths)?;
            if json.len() as u64 > LIMIT {
                return Err(io::Error::other(tr(
                    "请分批选择导入文件",
                    "Select files in smaller batches.",
                )));
            }
            #[cfg(windows)]
            foreground(&dir);
            let stem = format!(
                "request-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let part = dir.join(format!("{stem}.tmp"));
            let mut file = File::create_new(&part)?;
            file.write_all(&json)?;
            drop(file);
            fs::rename(&part, dir.join(format!("{stem}.msg")))?;
            Ok(None)
        }
        Err(TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(windows)]
fn announce_owner(dir: &Path) {
    let pid = std::process::id();
    let temp = dir.join(format!("owner-{pid}.tmp"));
    if let Ok(mut file) = File::create_new(&temp) {
        let wrote = write!(file, "{pid}").is_ok();
        drop(file);
        if wrote {
            let _ = fs::rename(temp, dir.join("owner.pid"));
        }
    }
}

// Only transfer foreground permission to another instance of this executable.
#[cfg(windows)]
fn foreground(dir: &Path) {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        },
        UI::WindowsAndMessaging::AllowSetForegroundWindow,
    };
    let p = dir.join("owner.pid");
    if crate::deps::local_file(&p) != Ok(true) {
        return;
    }
    let mut text = String::new();
    if File::open(p)
        .and_then(|f| f.take(12).read_to_string(&mut text))
        .is_err()
    {
        return;
    }
    let Ok(pid) = text.parse::<u32>() else { return };
    if pid == 0 || pid == u32::MAX {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let mut image = vec![0u16; 32768];
    let mut size = image.len() as u32;
    // SAFETY: OpenProcess returns a handle for a query only. The writable UTF-16
    // buffer holds size elements. Every successful open is closed exactly once.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return;
        }
        let valid = QueryFullProcessImageNameW(process, 0, image.as_mut_ptr(), &mut size) != 0;
        if valid && OsString::from_wide(&image[..size as usize]) == exe {
            AllowSetForegroundWindow(pid);
        }
        CloseHandle(process);
    }
}

fn is_request(p: &Path) -> bool {
    let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    name.strip_prefix("request-")
        .and_then(|s| s.strip_suffix(".msg"))
        .is_some_and(|s| {
            s.split_once('-').is_some_and(|(pid, time)| {
                pid.parse::<u32>().is_ok() && time.parse::<u128>().is_ok()
            })
        })
}

fn read_requests(dir: &Path) -> Vec<Vec<PathBuf>> {
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    let mut result = vec![];
    for e in entries.flatten() {
        let p = e.path();
        if !is_request(&p)
            || !e.file_type().is_ok_and(|t| t.is_file())
            || !e.metadata().is_ok_and(|m| m.len() <= LIMIT)
        {
            continue;
        }
        let Ok(file) = File::open(&p) else { continue };
        let Ok(items) = serde_json::from_reader::<_, Vec<PathBuf>>(file.take(LIMIT)) else {
            continue;
        };
        if fs::remove_file(&p).is_err() {
            continue;
        }
        let mut paths = vec![];
        for item in items {
            if item.is_absolute()
                && (crate::deps::local_file(&item) == Ok(true)
                    || crate::deps::local_directory(&item) == Ok(true))
            {
                paths.push(item)
            }
        }
        result.push(paths)
    }
    result
}

#[derive(Clone, Serialize)]
pub struct Request {
    id: u64,
    paths: Vec<PathBuf>,
}
#[derive(Default)]
struct Queue {
    next: u64,
    items: VecDeque<Request>,
}
#[derive(Default)]
pub struct Inbox(Mutex<Queue>);

fn activate(app: &AppHandle, dir: &Path) {
    let state = app.state::<Inbox>();
    let Ok(mut queue) = state.0.lock() else {
        return;
    };
    let messages = read_requests(dir);
    if messages.is_empty() {
        return;
    }
    for paths in messages {
        if paths.is_empty() {
            continue;
        }
        queue.next += 1;
        let id = queue.next;
        queue.items.push_back(Request { id, paths });
    }
    let pending = !queue.items.is_empty();
    drop(queue);
    if let Some(win) = app.get_webview_window("main") {
        if app
            .config()
            .app
            .windows
            .iter()
            .any(|w| w.label == win.label() && w.visible)
        {
            if win.is_minimized().unwrap_or(false) {
                let _ = win.unminimize();
            }
            let _ = win.show();
            let _ = win.set_focus();
        }
        if pending {
            let _ = win.emit("launch-ready", ());
        }
    }
}
struct Running {
    _guard: Primary,
    _listener: Mutex<RecommendedWatcher>,
}
impl Primary {
    pub fn listen(self, app: &AppHandle) -> notify::Result<()> {
        app.manage(Inbox::default());
        let target = app.clone();
        let dir = self.dir.clone();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if let Ok(e) = event {
                    if !matches!(
                        e.kind,
                        notify::EventKind::Access(_) | notify::EventKind::Remove(_)
                    ) && (e.need_rescan()
                        || e.paths.is_empty()
                        || e.paths.iter().any(|p| is_request(p) || p == &dir))
                    {
                        activate(&target, &dir)
                    }
                }
            })?;
        watcher.watch(&self.dir, RecursiveMode::NonRecursive)?;
        // A simultaneous launch can arrive while the library and WebView are starting.
        activate(app, &self.dir);
        app.manage(Running {
            _guard: self,
            _listener: Mutex::new(watcher),
        });
        Ok(())
    }
}

#[tauri::command]
pub fn next_launch(inbox: State<'_, Inbox>) -> Result<Option<Request>, String> {
    Ok(inbox
        .0
        .lock()
        .map_err(|_| tr("无法读取启动请求", "Could not read the launch request."))?
        .items
        .front()
        .cloned())
}
#[tauri::command]
pub async fn complete_launch(
    app: AppHandle,
    id: u64,
    accept: bool,
    project_id: Option<i64>,
    workflow: Option<String>,
) -> Result<Option<crate::catalog::Catalog>, String> {
    crate::commands::blocking(move || {
        let inbox = app.state::<Inbox>();
        let ws = app.state::<crate::commands::Workspace>();
        let _busy = ws
            .index
            .lock()
            .map_err(|_| crate::locale::index_unavailable())?;
        let paths = inbox
            .0
            .lock()
            .map_err(|_| tr("无法读取启动请求", "Could not read the launch request."))?
            .items
            .front()
            .filter(|r| r.id == id)
            .ok_or(tr(
                "此请求已处理",
                "This request has already been processed.",
            ))?
            .paths
            .clone();
        let result = if accept {
            let mode = if project_id.is_some() {
                "general"
            } else {
                workflow
                    .as_deref()
                    .ok_or(crate::locale::choose_workflow())?
            };
            let result = crate::catalog::connect_with_workflow(&ws.home, paths, project_id, mode)?;
            ws.watch(&app);
            Some(result)
        } else {
            None
        };
        inbox
            .0
            .lock()
            .map_err(|_| tr("无法读取启动请求", "Could not read the launch request."))?
            .items
            .pop_front();
        Ok(result)
    })
    .await
}
#[cfg(test)]
mod tests;
