# Modara 1.0 · Windows quick start

A local workspace for 3D models, source files, textures and animation. Extract the complete ZIP to a writable folder. Keep `Examples` and `Tools` next to the program. Windows x64 and the Microsoft Edge WebView2 runtime are required.

## Switch to English

Modara starts in Simplified Chinese. Near the bottom of the sidebar, choose **语言** (the translation icon above the theme control), then **English**. With the sidebar collapsed, look for the same icon in the title bar. It is also available in the model viewer. To switch back, select **Language → 简体中文**.

The setting takes effect immediately and is remembered in this WebView profile. Switching languages preserves the active project, selection and camera. Project and asset names, file paths, tags, animation names and notes stay as written. This includes the Chinese names of sample assets. Native system buttons and third-party tool messages may use another language.

## Open a project

- Open **Modara.exe** to use your own library. Select **New project**, enter a name and choose General 3D, Game art, Architectural visualization or Characters. Use **Link folder** to index existing work or **Import files** to add individual files.
- Open **Modara Demo.cmd** for four samples in a separate portable library. Press Esc to return from a model to its project. Use Projects to switch workspaces. Opening the same library a second time activates the existing window.
- Press **Ctrl+Shift+N** to create a folder on disk. Check its destination before confirming. In a project without a linked folder, Modara creates the first folder inside the library. Press **F5** to refresh after external edits. If an entire folder moved, choose **Locate folder** and review the matched, changed and missing files.

## Inspect a model

1. Select files in a project and press **Ctrl+G**. Choose a primary 3D model and assign the source, textures and exports. Grouping keeps the original files in place.
2. Double-click the asset. Drag to orbit, right-drag to pan, scroll to zoom and double-click the canvas to reset. The neutral gray background and contact shadow belong to the viewer. Neither is exported.
3. Select a clip to play, pause, scrub or loop it. Playback requires animation in the selected file. Interactions such as opening a door still run in the target engine.
4. Use **Project check** to find duplicate models and missing dependencies. Keep local glTF buffers and images in or below the model folder. External preview resources are limited to 192 MB in total.
5. For a trusted Blender project, generate a preview with a local Blender installation. Maya binary and 3ds Max projects may need an exported preview beside the source. The scripts in `Tools` run in the corresponding authoring application.

## Sync previews from a modeling app

Save a trusted scene first. Keep the three scripts together. Replace the sample paths below with the extracted Tools directory. The scripts write a preview and a receipt next to the scene. They do not save the source project. If a preview already exists without a matching receipt, back up and move both files before retrying.

- **Blender** — In the Python Console, run `import runpy; runpy.run_path(r"D:\Modara\Tools\modara-blender.py")["register"]()` once per session. Choose **File → Export → Modara · Sync preview (.glb)**. The menu follows the Blender interface language at registration. The active scene is exported with its animations.
- **Maya** — Run `import runpy; runpy.run_path(r"D:\Modara\Tools\modara-preview.py", run_name="__main__")` from the Python tab of the Script Editor. Check the FBX plug-in and preset first.
- **3ds Max** — Check your FBX preset and run `modara-preview.ms` from the Tools folder. Maya and 3ds Max need their own exporters. Their native UI and exporter messages are independent of the Modara language setting.

Refresh the project in Modara. Inspect the generated preview before sharing it.

## Save, reuse and deliver

In **Version history**, enter optional notes and save a version. Compare versions with linked cameras or restore an independent copy in a new folder. Add a saved version to **Asset library** to reuse it in another project. Copies stay on their chosen version until you upgrade them. An upgrade stops if the destination has local edits.

Use **Deliver** for a separate import. For later updates at a stable destination, start with **Deliver this version** on a saved version. Choose Unity or Unreal Engine for FBX, or Godot or Custom engine for a self-contained GLB or FBX. Check the file list, then create the package. This does not modify the engine project.

Each delivery includes `manifest.json`, `payload`, `README.txt` and `import_project.py`. Verify trusted packages with `python -I import_project.py --verify`. For Unity, Godot and custom targets, preview an update on a copy of the project with `python -I import_project.py --project "PATH" --sync --dry-run`. Review the plan before removing `--dry-run`. Unreal Engine uses the editor integration. The receiving scripts need Python 3.9 or later.

## Protect your library

Open **Local library** in the sidebar to inspect storage or clear stale previews. The normal Windows library lives at `%LOCALAPPDATA%\studio.forma.desktop\Library`. The demo and `--portable` use `Forma-data` beside the executable. This folder can contain real project files, saved versions, restored copies and deliveries. Quit Modara before backing up the whole library, and back up linked originals separately. Keep these files when replacing the application.
