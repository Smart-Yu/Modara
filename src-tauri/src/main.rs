#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    forma::run(tauri::generate_context!());
}
