use super::*;
use crate::locale::tr;
use crate::{
    catalog::{self, Catalog},
    commands::{blocking, Workspace},
};
use tauri::{AppHandle, Manager};

async fn write<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Path) -> Result<T> + Send + 'static,
) -> Result<T> {
    blocking(move || {
        let state = app.state::<Workspace>();
        let _guard = state
            .index
            .lock()
            .map_err(|_| crate::locale::index_unavailable())?;
        f(&state.home)
    })
    .await
}
#[tauri::command]
pub async fn asset_history(app: AppHandle, id: i64) -> Result<Timeline> {
    blocking(move || timeline(&app.state::<Workspace>().home, id)).await
}
#[tauri::command]
pub async fn version_changes(app: AppHandle) -> Result<Vec<working::Pending>> {
    blocking(move || pending(&app.state::<Workspace>().home)).await
}
#[tauri::command]
pub async fn save_version(app: AppHandle, id: i64, note: String) -> Result<i64> {
    let handle = app.clone();
    write(app, move |h| {
        let key = save(h, id, &note)?;
        handle.state::<Workspace>().watch(&handle);
        Ok(key)
    })
    .await
}
#[tauri::command]
pub async fn share_version(app: AppHandle, key: i64, shared: bool) -> Result<()> {
    write(app, move |h| set_shared(h, key, shared)).await
}
#[tauri::command]
pub async fn shared_library(app: AppHandle) -> Result<Vec<library::LibraryItem>> {
    blocking(move || library::list(&app.state::<Workspace>().home)).await
}
#[tauri::command]
pub async fn restore_version(app: AppHandle, key: i64) -> Result<String> {
    write(app, move |h| library::restore(h, key)).await
}
#[tauri::command]
pub async fn reuse_version(
    app: AppHandle,
    key: i64,
    pid: i64,
    upgrade: Option<i64>,
) -> Result<(i64, Catalog)> {
    let handle = app.clone();
    write(app, move |h| {
        let id = library::reuse(h, key, pid, upgrade)?;
        handle.state::<Workspace>().watch(&handle);
        Ok((id, catalog::read(h, Some(pid), 0)?))
    })
    .await
}

#[tauri::command]
pub async fn preference(
    app: AppHandle,
    key: String,
    value: Option<String>,
) -> Result<Option<String>> {
    if key.len() > 80
        || !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-:".contains(c))
    {
        return Err(tr("偏好名称不合法", "Invalid preference name.").into());
    }
    blocking(move||{
        let c=db(&app.state::<Workspace>().home)?;
        if let Some(json)=value{
            if json.len()>256*1024 || serde_json::from_str::<serde_json::Value>(&json).is_err(){
                return Err(tr("设置内容过大或格式错误", "The preference is too large or has an invalid format.").into());
            }
            c.execute("INSERT INTO workspace_preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,json]).map_err(db_err)?;
            return Ok(Some(json))
        }
        c.query_row("SELECT value FROM workspace_preferences WHERE key=?1",[key],|r|r.get(0)).optional().map_err(db_err)
    }).await
}
