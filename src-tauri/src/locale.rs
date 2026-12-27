//! Native UI language is shared by the single window and its blocking workers.
//! Keep catalog identifiers, user data and file formats independent of this setting.
use crate::database::Result;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};

pub(crate) struct Labels {
    window: &'static str,
    pub folder: &'static str,
    pub files: &'static str,
    pub filters: [&'static str; 3],
    pub relink: &'static str,
    pub blender: &'static str,
}

const CHINESE: Labels = Labels {
    window: "模栈 Modara · 本地三维资产工作台",
    folder: "选择要连接的模型文件夹",
    files: "选择模型、工程或贴图",
    filters: ["美术文件", "三维模型", "贴图"],
    relink: "选择移动后的目录",
    blender: "选择可信的 Blender 4.2 或更高版本可执行文件",
};

const ENGLISH: Labels = Labels {
    window: "Modara · Local 3D Asset Workspace",
    folder: "Select model folders to connect",
    files: "Select models, project files or textures",
    filters: ["Art files", "3D models", "Textures"],
    relink: "Select the moved folder",
    blender: "Select a trusted Blender executable (Blender 4.2 or later)",
};

static USE_ENGLISH: AtomicBool = AtomicBool::new(false);
thread_local! {
    static TASK_LANGUAGE: Cell<Option<bool>> = const { Cell::new(None) };
}

pub(crate) fn english() -> bool {
    TASK_LANGUAGE
        .get()
        .unwrap_or_else(|| USE_ENGLISH.load(Ordering::Relaxed))
}

// A long-running audit or relink operation must not mix languages in one report.
// Restore the previous setting even when a pooled worker unwinds.
pub(crate) fn with_language<T>(english: bool, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<bool>);
    impl Drop for Restore {
        fn drop(&mut self) {
            TASK_LANGUAGE.set(self.0);
        }
    }
    let _restore = Restore(TASK_LANGUAGE.replace(Some(english)));
    f()
}

/// Only translate app-owned literals. Filenames, identifiers and system details
/// are passed separately to a format string, never inspected or rewritten.
pub(crate) fn tr(zh: &'static str, en: &'static str) -> &'static str {
    if english() {
        en
    } else {
        zh
    }
}

// Both templates are checked by the compiler. Format only the selected one.
macro_rules! tr_fmt {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::locale::english() {
            format!($en $(, $arg)*)
        } else {
            format!($zh $(, $arg)*)
        }
    };
}
pub(crate) use tr_fmt;

pub(crate) fn restart() -> &'static str {
    tr("请重新打开客户端", "Restart Modara.")
}

pub(crate) fn index_unavailable() -> &'static str {
    tr("索引暂不可用", "The index is temporarily unavailable.")
}

pub(crate) fn choose_workflow() -> &'static str {
    tr("请先选择工作模式", "Choose a workflow first.")
}

pub(crate) fn labels() -> &'static Labels {
    if english() {
        &ENGLISH
    } else {
        &CHINESE
    }
}

fn select(code: &str, set_title: impl FnOnce(&str) -> Result<()>) -> Result<()> {
    let (is_english, labels) = match code {
        "zh-CN" => (false, &CHINESE),
        "en" => (true, &ENGLISH),
        _ => return Err(tr("不支持的界面语言", "Unsupported interface language.").into()),
    };
    set_title(labels.window)?;
    #[cfg(not(test))]
    USE_ENGLISH.store(is_english, Ordering::Relaxed);
    // Keep language changes isolated from unrelated tests running in parallel.
    #[cfg(test)]
    TASK_LANGUAGE.set(Some(is_english));
    Ok(())
}

#[tauri::command]
pub fn set_ui_language(window: tauri::WebviewWindow, language: String) -> Result<()> {
    select(&language, |title| {
        window.set_title(title).map_err(|e| e.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_launch_and_language_changes_use_only_known_titles_and_dialogs() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            labels().window,
            config["app"]["windows"][0]["title"].as_str().unwrap()
        );
        assert_eq!(
            select("zh", |_| unreachable!()).unwrap_err(),
            "不支持的界面语言"
        );
        assert_eq!(labels().folder, "选择要连接的模型文件夹");
        assert_eq!(labels().files, "选择模型、工程或贴图");
        assert_eq!(labels().filters, ["美术文件", "三维模型", "贴图"]);
        assert_eq!(labels().relink, "选择移动后的目录");
        assert_eq!(
            labels().blender,
            "选择可信的 Blender 4.2 或更高版本可执行文件"
        );

        select("en", |title| {
            assert_eq!(title, "Modara · Local 3D Asset Workspace");
            Ok(())
        })
        .unwrap();
        assert_eq!(labels().folder, "Select model folders to connect");
        assert_eq!(labels().files, "Select models, project files or textures");
        assert_eq!(labels().filters, ["Art files", "3D models", "Textures"]);
        assert_eq!(labels().relink, "Select the moved folder");
        assert!(labels().blender.contains("Blender 4.2 or later"));
        for invalid in ["", "en-US", "EN", "zh", "zh-cn", "en ", "Arbitrary title"] {
            let error = select(invalid, |_| {
                panic!("Invalid language must not change the title")
            })
            .unwrap_err();
            assert_eq!(error, "Unsupported interface language.");
        }
        assert_eq!(labels().files, "Select models, project files or textures");

        let detail = r"系统错误 · D:\项目不存在\模型.fbx";
        assert_eq!(select("zh-CN", |_| Err(detail.into())).unwrap_err(), detail);
        assert_eq!(labels().filters[1], "3D models");
        select("zh-CN", |title| {
            assert_eq!(title, "模栈 Modara · 本地三维资产工作台");
            Ok(())
        })
        .unwrap();
        assert_eq!(labels().relink, "选择移动后的目录");
    }

    #[test]
    fn project_validation_and_model_errors_follow_the_language() {
        use std::path::Path;
        let workflow = || crate::catalog::valid_workflow(Some("other")).unwrap_err();
        let path = Path::new("../离线/模型.fbx");
        assert_eq!(workflow(), "未知的工作模式");
        select("en", |_| Ok(())).unwrap();
        assert_eq!(workflow(), "Unknown workflow.");
        assert_eq!(
            crate::deps::missing_dependencies(path),
            ["The FBX file is unavailable."]
        );
        assert_eq!(
            crate::deps::resolve(Path::new("."), Path::new("."), "../external").unwrap_err(),
            "Skipped an external path, network resource or symbolic link."
        );
        assert_eq!(
            crate::game::convention(Path::new("Hero_Normal.png")),
            Some("法线")
        );
        select("zh-CN", |_| Ok(())).unwrap();
        assert_eq!(workflow(), "未知的工作模式");
        assert_eq!(crate::deps::missing_dependencies(path), ["FBX 文件不可用"]);
    }

    #[test]
    fn background_commands_keep_the_language_they_started_with() {
        use crate::commands::blocking;
        use tauri::async_runtime::block_on;

        let (send, receive) = std::sync::mpsc::channel();
        select("en", |_| Ok(())).unwrap();
        let first = blocking(move || {
            receive.recv().unwrap();
            crate::catalog::valid_workflow(Some("bad"))
        });
        select("zh-CN", |_| Ok(())).unwrap();
        send.send(()).unwrap();
        assert_eq!(block_on(first).unwrap_err(), "Unknown workflow.");
        let next = blocking(|| crate::catalog::valid_workflow(Some("bad")));
        assert_eq!(block_on(next).unwrap_err(), "未知的工作模式");
    }

    #[test]
    fn localized_errors_preserve_dynamic_paths_names_and_database_details() {
        use std::path::Path;
        let path = Path::new("../项目不存在/无法读取文件/空文件 · {name}.fbx");
        let storage = crate::folders::default_root(path, 42);
        select("en", |_| Ok(())).unwrap();
        assert_eq!(storage, crate::folders::default_root(path, 42));
        let err = rusqlite::Error::InvalidPath(path.into());
        let detail = err.to_string();
        assert_eq!(
            crate::database::db_err(err),
            format!("Could not read or write the local index: {detail}")
        );
        let missing = || crate::history::store::digest(path).unwrap_err();
        assert_eq!(
            missing(),
            "File missing, offline or unavailable · 空文件 · {name}.fbx"
        );
        select("zh-CN", |_| Ok(())).unwrap();
        assert_eq!(missing(), "文件缺失、离线或不可用 · 空文件 · {name}.fbx");
    }
}
