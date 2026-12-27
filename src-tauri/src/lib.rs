#[cfg(test)]
mod asset_tests;
mod assets;
mod audit;
mod catalog;
mod commands;
mod database;
mod delivery;
mod deps;
mod fbx;
mod folders;
mod game;
mod history;
mod instance;
mod locale;
mod protocol;
mod references;
mod relink;
mod samples;
mod scan;
mod storage;
mod studio;
#[cfg(windows)]
mod test_profile;
#[cfg(test)]
mod tests;
mod watch;
use crate::locale::tr;
use commands::*;
use tauri::{Emitter, Manager};

pub fn run(mut context: tauri::Context<tauri::Wry>) {
    #[cfg(windows)]
    let isolated = test_profile::requested();
    #[cfg(not(windows))]
    let isolated = false;
    if isolated {
        for window in &mut context.config_mut().app.windows {
            window.visible = false;
            window.focus = false;
            window.skip_taskbar = true;
        }
    }
    if let Err(error) = launch(context, isolated) {
        if isolated {
            eprintln!("Modara test startup failed: {error}");
            std::process::exit(1);
        }
        rfd::MessageDialog::new()
            .set_title(tr("模栈 Modara 启动失败", "Modara failed to start"))
            .set_level(rfd::MessageLevel::Error)
            .set_description(error.to_string())
            .show();
    }
}
fn launch(
    context: tauri::Context<tauri::Wry>,
    isolated: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let portable = args.iter().any(|a| a == "--portable");
    let home = if portable {
        std::env::current_exe()?.with_file_name("Forma-data")
    } else {
        let local = if isolated {
            std::env::current_exe()?.with_file_name("TestLocalAppData")
        } else {
            dirs::data_local_dir().ok_or_else(|| {
                std::io::Error::other(tr("未找到用户数据目录", "User data folder not found."))
            })?
        };
        local.join(&context.config().identifier).join("Library")
    };
    let initial: Vec<_> = args
        .iter()
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute() && p.exists())
        .collect();
    let Some(instance) = instance::enter(&home, &initial)? else {
        return Ok(());
    };
    tauri::Builder::default()
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor() {
                    let screen = monitor
                        .work_area()
                        .size
                        .to_logical::<f64>(monitor.scale_factor());
                    let width = (screen.width * 0.95).clamp(900.0, 1390.0);
                    let height = (screen.height * 0.91).clamp(610.0, 895.0);
                    let _ = window.set_size(tauri::LogicalSize::new(width, height));
                    let _ = window.center();
                }
            }
            let templates: Vec<_> = args
                .iter()
                .filter_map(|v| v.to_str())
                .filter_map(|v| v.strip_prefix("--examples="))
                .map(std::path::Path::new)
                .collect();
            database::init_templates(&home, &templates).map_err(std::io::Error::other)?;
            let workflow = args
                .iter()
                .filter_map(|item| item.to_str())
                .find_map(|flag| flag.strip_prefix("--workflow="))
                .map(str::to_owned);
            let mut workspace = Workspace::new(home);
            if !initial.is_empty() {
                if let Some(workflow) = workflow {
                    catalog::connect_with_workflow(&workspace.home, initial, None, &workflow)
                        .map_err(std::io::Error::other)?;
                } else {
                    workspace.dropped = std::sync::Mutex::new(initial);
                }
            }
            app.manage(workspace);
            app.manage(relink::RelinkState::default());
            instance.listen(app.handle())?;
            app.state::<Workspace>().watch(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let ws = window.state::<Workspace>();
                if let Ok(mut pending) = ws.dropped.lock() {
                    pending.clone_from(paths);
                    let _ = window.emit("drop-ready", ());
                };
            }
        })
        .register_asynchronous_uri_scheme_protocol("model", |ctx, req, responder| {
            let home = ctx.app_handle().state::<Workspace>().home.clone();
            protocol::respond(home, req.uri().path().to_owned(), responder)
        })
        .invoke_handler(tauri::generate_handler![
            locale::set_ui_language,
            load_catalog,
            storage::library_usage,
            storage::clean_stale_previews,
            relink::preview_relink,
            relink::confirm_relink,
            instance::next_launch,
            instance::complete_launch,
            history::commands::asset_history,
            history::commands::version_changes,
            history::commands::save_version,
            history::commands::share_version,
            history::commands::shared_library,
            history::commands::restore_version,
            history::commands::reuse_version,
            history::commands::preference,
            studio_info,
            classify_asset,
            delivery_plan,
            publish_delivery,
            convert_blend,
            rescan,
            import_models,
            edit_project,
            create_project_folder,
            update_project_info,
            touch_project,
            disconnect_folder,
            set_favorites,
            save_asset,
            split_asset,
            update_model,
            store_cover,
            open_location,
            inspect_project,
            game_model_info,
            references::texture_references,
            read_gltf_part,
            read_game_texture,
            reveal_game_texture,
            remove_reference
        ])
        .run(context)?;
    Ok(())
}
