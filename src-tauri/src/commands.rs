use crate::catalog::{self, Catalog};
use crate::database::Result;
use crate::locale::{self, tr, tr_fmt};
use crate::watch::Active;
use crate::{audit, scan};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};

pub struct Workspace {
    pub home: PathBuf,
    pub dropped: Mutex<Vec<PathBuf>>,
    watches: Mutex<Option<Active>>,
    pub(crate) index: Mutex<()>,
}
impl Workspace {
    pub fn new(home: PathBuf) -> Self {
        Self {
            home,
            dropped: Mutex::new(Vec::new()),
            watches: Mutex::new(None),
            index: Mutex::new(()),
        }
    }
    pub fn watch(&self, app: &AppHandle) {
        if let Ok(mut current) = self.watches.lock() {
            let _ = Active::install(&mut current, &self.home, app);
        }
    }
}
pub(crate) fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T> + Send + 'static,
) -> impl std::future::Future<Output = Result<T>> {
    let english = locale::english();
    let task = tauri::async_runtime::spawn_blocking(move || locale::with_language(english, f));
    async move {
        task.await.map_err(|e| {
            locale::with_language(english, || {
                tr_fmt!("后台任务未能完成：{e}", "Background task failed: {e}")
            })
        })?
    }
}

#[tauri::command]
pub async fn classify_asset(
    app: AppHandle,
    id: i64,
    workflow: String,
    kind: Option<String>,
) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::index_unavailable())?;
        catalog::classify(&ws.home, id, &workflow, kind.as_deref())
    })
    .await
}
#[tauri::command]
pub async fn delivery_plan(
    app: AppHandle,
    request: crate::delivery::Request,
) -> Result<crate::delivery::Plan> {
    blocking(move || crate::delivery::plan(&app.state::<Workspace>().home, &request)).await
}
#[tauri::command]
pub async fn publish_delivery(
    app: AppHandle,
    request: crate::delivery::Request,
) -> Result<crate::delivery::Receipt> {
    blocking(move || {
        let state = app.state::<Workspace>();
        let _guard = state
            .index
            .lock()
            .map_err(|_| locale::index_unavailable())?;
        crate::delivery::publish(&state.home, &request)
    })
    .await
}
#[tauri::command]
pub async fn convert_blend(app: AppHandle, id: i64, choose: bool) -> Result<()> {
    blocking(move || crate::studio::convert(&app.state::<Workspace>().home, id, choose)).await
}
#[tauri::command]
pub async fn studio_info(app: AppHandle, id: i64) -> Result<crate::studio::Info> {
    blocking(move || crate::studio::info(&app.state::<Workspace>().home, id)).await
}
#[tauri::command]
pub async fn inspect_project(app: AppHandle, project_id: Option<i64>) -> Result<audit::Audit> {
    blocking(move || audit::audit(&app.state::<Workspace>().home, project_id)).await
}
#[tauri::command]
pub async fn remove_reference(app: AppHandle, id: i64) -> Result<Catalog> {
    blocking(move || {
        let state = app.state::<Workspace>();
        let _guard = state.index.lock().map_err(|_| locale::restart())?;
        let result = catalog::remove_reference(&state.home, id)?;
        state.watch(&app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn load_catalog(app: AppHandle) -> Result<(Catalog, bool, bool)> {
    blocking(move || {
        let catalog = catalog::read(&app.state::<Workspace>().home, None, 0)?;
        let showcase = std::env::args_os().any(|arg| arg == "--showcase");
        let pending = !app
            .state::<Workspace>()
            .dropped
            .lock()
            .map_err(|_| tr("无法读取导入列表", "Could not read the import list."))?
            .is_empty();
        Ok((catalog, showcase, pending))
    })
    .await
}
#[tauri::command]
pub async fn rescan(app: AppHandle, project_id: Option<i64>) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        let result = catalog::refresh(&ws.home, project_id)?;
        ws.watch(&app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn import_models(
    app: AppHandle,
    mode: String,
    project_id: Option<i64>,
    workflow: Option<String>,
) -> Result<Option<Catalog>> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let labels = locale::labels();
        let [art, models, textures] = labels.filters;
        let paths = match mode.as_str() {
            "drop" => std::mem::take(
                &mut *ws
                    .dropped
                    .lock()
                    .map_err(|_| tr("拖放失败", "Could not import the dropped items."))?,
            ),
            "folder" => rfd::FileDialog::new()
                .set_title(labels.folder)
                .pick_folders()
                .unwrap_or_default(),
            "files" => rfd::FileDialog::new()
                .set_title(labels.files)
                .add_filter(
                    art,
                    &[scan::FORMATS, scan::TEXTURES, scan::SUPPORT].concat(),
                )
                .add_filter(models, scan::FORMATS)
                .add_filter(textures, scan::TEXTURES)
                .pick_files()
                .unwrap_or_default(),
            _ => return Err(tr("未知的导入方式", "Unknown import method.").into()),
        };
        if paths.is_empty() {
            return Ok(None);
        }
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        let mode = match project_id {
            Some(_) => "general",
            None => workflow.as_deref().ok_or(locale::choose_workflow())?,
        };
        let result = catalog::connect_with_workflow(&ws.home, paths, project_id, mode)?;
        ws.watch(&app);
        Ok(Some(result))
    })
    .await
}
#[tauri::command]
pub async fn create_project_folder(
    app: AppHandle,
    project_id: i64,
    parent: Option<String>,
    name: String,
) -> Result<(Catalog, String)> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::index_unavailable())?;
        let item = crate::folders::create_child(&ws.home, project_id, parent.as_deref(), &name)?;
        ws.watch(&app);
        Ok(item)
    })
    .await
}
#[tauri::command]
pub async fn edit_project(
    app: AppHandle,
    id: Option<i64>,
    name: String,
    remove: bool,
    workflow: Option<String>,
) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        if id.is_none() && !remove && workflow.is_none() {
            return Err(locale::choose_workflow().into());
        }
        let result = catalog::change_project(&ws.home, id, name, remove, workflow.as_deref())?;
        ws.watch(&app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub async fn update_project_info(
    app: AppHandle,
    id: i64,
    status: String,
    description: String,
    archived: bool,
    workflow: Option<String>,
) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        let result = catalog::update_project_info(
            &ws.home,
            id,
            &status,
            &description,
            archived,
            workflow.as_deref(),
        )?;
        ws.watch(&app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub fn touch_project(state: State<'_, Workspace>, id: i64, opened_at: i64) -> Result<()> {
    catalog::touch_project(&state.home, id, opened_at)
}
#[tauri::command]
pub async fn disconnect_folder(
    app: AppHandle,
    id: i64,
    path: String,
    keep: bool,
) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        let result = catalog::disconnect(&ws.home, id, &path, keep)?;
        ws.watch(&app);
        Ok(result)
    })
    .await
}
#[tauri::command]
pub fn update_model(
    state: State<'_, Workspace>,
    id: i64,
    name: String,
    tags: Vec<String>,
    favorite: bool,
    viewed: i64,
) -> Result<()> {
    catalog::edit(&state.home, id, name, tags, favorite, viewed)
}
#[tauri::command]
pub async fn store_cover(
    app: AppHandle,
    id: i64,
    mtime: i64,
    bytes: i64,
    image: Vec<u8>,
) -> Result<()> {
    blocking(move || {
        if image.len() > 4_194_304
            || image.get(0..4) != Some(b"RIFF")
            || image.get(8..12) != Some(b"WEBP")
        {
            return Err(tr("无效的预览图", "Invalid preview image.").into());
        }
        let ws = app.state::<Workspace>();
        let (_, t, b) = catalog::lookup(&ws.home, id)?;
        if (t, b) != (mtime, bytes) {
            return Err(tr("模型已更新", "The model has changed.").into());
        }
        let output = catalog::thumbnail(&ws.home, id, t, b);
        fs::write(output, image).map_err(|e| {
            tr_fmt!(
                "无法保存预览图：{e}",
                "Could not save the preview image: {e}"
            )
        })
    })
    .await
}
fn open_path(path: &Path, select: bool) -> Result<()> {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("explorer.exe");
        if select {
            c.arg(format!("/select,{}", path.display()));
        } else {
            c.arg(path);
        }
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = Command::new("open");
        if select {
            c.arg("-R");
        }
        c.arg(path);
        c
    };
    #[cfg(not(any(windows, target_os = "macos")))]
    let mut cmd = {
        let mut c = Command::new("xdg-open");
        c.arg(if select {
            path.parent().unwrap_or(path)
        } else {
            path
        });
        c
    };
    cmd.spawn()
        .map_err(|e| tr_fmt!("无法打开文件：{e}", "Could not open the file: {e}"))?;
    Ok(())
}
#[tauri::command]
pub fn open_location(
    state: State<'_, Workspace>,
    kind: String,
    id: i64,
    path: Option<String>,
) -> Result<()> {
    match kind.as_str() {
        "restored" => {
            let selected = Path::new(
                path.as_deref()
                    .ok_or(tr("请选择已恢复副本", "Select a restored copy."))?,
            );
            if selected.parent() != Some(state.home.join("Restored").as_path())
                || !selected
                    .file_name()
                    .is_some_and(|x| x.to_string_lossy().starts_with("MD_"))
                || crate::deps::local_directory(selected) != Ok(true)
            {
                return Err(tr(
                    "没有找到该副本目录",
                    "The folder for this copy was not found.",
                )
                .into());
            }
            open_path(selected, false)
        }
        "delivery" => {
            let selected = Path::new(
                path.as_deref()
                    .ok_or(tr("请选择交付包", "Select a delivery package."))?,
            );
            crate::delivery::folder(&state.home, selected)?;
            open_path(selected, false)
        }
        "tools" => {
            let tools = std::env::current_exe()
                .map_err(|_| {
                    tr(
                        "无法确定客户端位置",
                        "Could not locate the Modara application.",
                    )
                })?
                .with_file_name("Tools");
            if crate::deps::local_directory(&tools) != Ok(true) {
                return Err(tr("未找到配套工具，请保留完整发行包中的 Tools 目录", "Companion tools not found. Keep the Tools folder from the full Modara package.").into());
            }
            open_path(&tools, false)
        }
        "data" => open_path(&state.home, false),
        "folder" => open_path(&catalog::project_root(&state.home, id, None)?, false),
        "project_folder" => open_path(
            &catalog::project_root(&state.home, id, path.as_deref())?,
            false,
        ),
        "reveal" | "open" => {
            let path = catalog::current_file(&state.home, id)?;
            open_path(&path, kind == "reveal")
        }
        _ => Err(tr("无效的请求", "Invalid request.").into()),
    }
}

#[tauri::command]
pub async fn set_favorites(app: AppHandle, ids: Vec<i64>, favorite: bool) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        catalog::set_favorites(&ws.home, &ids, favorite)
    })
    .await
}

#[tauri::command]
pub async fn game_model_info(app: AppHandle, id: i64) -> Result<crate::game::GameInfo> {
    blocking(move || crate::game::info(&app.state::<Workspace>().home, id)).await
}

#[tauri::command]
pub async fn read_gltf_part(
    app: AppHandle,
    id: i64,
    image: bool,
    index: usize,
) -> Result<tauri::ipc::Response> {
    blocking(move || {
        let bytes = crate::game::preview_part(&app.state::<Workspace>().home, id, image, index)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn read_game_texture(
    app: AppHandle,
    id: i64,
    index: usize,
) -> Result<tauri::ipc::Response> {
    blocking(move || {
        let (bytes, _) = crate::game::texture(&app.state::<Workspace>().home, id, index)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub async fn reveal_game_texture(app: AppHandle, id: i64, index: usize) -> Result<()> {
    blocking(move || {
        let (_, path) = crate::game::texture(&app.state::<Workspace>().home, id, index)?;
        open_path(
            &path.ok_or(tr(
                "内嵌贴图没有单独的文件路径",
                "Embedded textures do not have a separate file path.",
            ))?,
            true,
        )
    })
    .await
}

#[tauri::command]
pub async fn save_asset(app: AppHandle, draft: crate::assets::Draft) -> Result<(i64, Catalog)> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        crate::assets::save(&ws.home, &draft)
    })
    .await
}
#[tauri::command]
pub async fn split_asset(
    app: AppHandle,
    project_id: i64,
    id: i64,
    generation: i64,
) -> Result<Catalog> {
    blocking(move || {
        let ws = app.state::<Workspace>();
        let _guard = ws.index.lock().map_err(|_| locale::restart())?;
        let result = crate::assets::split(&ws.home, project_id, id, generation)?;
        ws.watch(&app);
        Ok(result)
    })
    .await
}
