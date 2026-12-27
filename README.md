# 模栈 · Modara

[简体中文](#简体中文) · [English](#english)　|　[使用说明](使用说明.md#简体中文) · [User guide](使用说明.md#english)　|　[开发命令 · Commands](#commands)

## 简体中文

**本地三维资产工作台**。把源工程、模型、贴图和导出件归到一项资产下，查看动作，比较上次交付和当前文件，再把选定的版本用到下一个项目。项目文件保存在本机，无需登录。

### 在 Windows 上试用

解压完整的 Windows x64 包，保留同级的 `Examples` 和 `Tools`。需要 Microsoft Edge WebView2 运行时。1.0 提供未签名的本地试用包。macOS 和 Linux 共享桌面代码，构建检查见 [CI 配置](.github/workflows/ci.yml)。

| 想做什么       | 启动方式                                                                              |
| -------------- | ------------------------------------------------------------------------------------- |
| 管理自己的模型 | 双击 `Modara.exe`。首次打开为空库。新建项目后连接文件夹，或把目录拖到首页。           |
| 先看效果       | 双击 `Modara Demo.cmd`。从自带动作的模型开始，按 Esc 返回项目，切到首页查看其他模式。 |
| 切换到英文     | 在侧栏下方选择「语言 → English」。侧栏收起时用顶栏的翻译图标，模型详情页也有此入口。  |

体验入口根据 `Examples` 中的 JSON 文件加载示例项目。这些文件记录示例名称、模型与贴图的对应关系、文件分组和封面。**管理自己的目录时直接选文件夹即可，无需编写清单。** 日常库与体验库分开存放。

### 一次返修可以这样做

1. 选择通用三维、游戏美术、建筑可视化或人物与角色。用 Ctrl+Shift+N 创建磁盘目录，用 Ctrl+G 将同一资产的多个文件归组。
2. 双击资产，切换文件、播放自带动作、检查贴图使用位置。可调用本机 Blender 生成预览。MAX、MB 以工程信息、可用缩略图和关联导出件为主。
3. 在「版本记录」中保存版本，修改后与工作副本对比。原件丢失时可恢复独立副本。如果整个目录换了盘符，右键离线根目录，选择「重新定位目录」。
4. 将已保存版本加入个人资产库，在其他项目创建独立副本。向 Unity、Unreal Engine、Godot 或自研引擎交付时先生成包，再由接收方决定何时写入。

点「本地资料库」查看实际路径与占用。程序旁的 `Forma-data` 是便携资料库，可能包含项目文件、版本和恢复结果。替换程序前请备份。

### 操作指南

[找回移动的目录](guides/目录找回.md) · [从建模工具同步预览](guides/制作工具接入.md) · [交付到引擎](guides/工作模式与引擎交付.md) · [接收新版资产](guides/增量接收.md)

### 本地开发

使用 `.nvmrc` 指定的 Node.js 24.22.1、npm、Rust stable、rustfmt 和 Clippy。Windows 还需 MSVC C++ 构建工具、Windows SDK 和 WebView2。macOS 需要 Xcode 命令行工具，Ubuntu 的系统依赖参见 [CI](.github/workflows/ci.yml)。

```sh
npm ci
npm run dev
```

开发命令打开 Tauri 窗口，启动仅监听本机的 Vite 服务。开发库位于调试程序旁的 `Forma-data`。在 Windows PowerShell 中也可以依次执行 `.\forma.ps1 setup` 和 `.\forma.ps1 dev`，脚本优先使用项目级 Rust 工具与匹配的 NVM 版本，只调整当前进程的环境。

运行 `npm run check` 校验代码，在 Windows 上执行 `npm run package:win` 生成 `artifacts/Modara-1.0.0-windows-x64.zip` 和 SHA-256 校验文件。详见下方[命令表](#commands)。

---

## English

**Modara is a local workspace for 3D assets.** Group source scenes, models, textures and exports into one asset. Inspect animations, compare the current files with the last delivery and reuse a specific version in another project. Your files stay on your computer. No account is required.

### Try it on Windows

Extract the entire Windows x64 ZIP. Keep `Examples` and `Tools` next to the application. You need the Microsoft Edge WebView2 Runtime. This 1.0 trial is unsigned. macOS and Linux share the desktop code and have build checks in [CI](.github/workflows/ci.yml).

| Goal                 | How to start                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Work with your files | Open `Modara.exe`. A new library starts empty. Create a project and link a folder, or drop a folder on the Projects page.                                          |
| Explore the demo     | Open `Modara Demo.cmd`. Start with an animated model. Press Esc to return to its project, then open Projects to explore the other workflows.                       |
| Switch to English    | Choose **语言 → English** near the bottom of the sidebar. When the sidebar is collapsed, use the translation icon in the top bar. The viewer has the same control. |

The demo reads JSON files in `Examples` to find the sample projects, their models, textures, file groups and cover images. **For your own work, just choose a folder. You do not need to prepare a manifest.** The demo and your everyday library store their data separately.

### Work through a revision

1. Choose General 3D, Game art, Architectural visualization or Characters. Use Ctrl+Shift+N to create a folder on disk. Select related files and press Ctrl+G to group them.
2. Double-click an asset to switch files, play embedded clips and see where a texture is used. A local Blender installation can generate a preview. MAX and MB support project information, available thumbnails and linked exports.
3. Save a version in **Version history**. After editing, compare the working copy against it. Restore an independent copy if originals are missing. Use **Locate folder** when an entire project directory moves.
4. Add a saved version to **Asset library** and create independent copies in other projects. Modara prepares packages for Unity, Unreal Engine, Godot and custom engines. The recipient decides when to import them.

Open **Local library** to inspect storage. The portable `Forma-data` directory beside the executable can hold real project files, saved versions and restored copies. Back it up before replacing the app.

Read the [Windows quick start](guides/Quick-Start.md) or the [full English guide](使用说明.md#english).

### Develop locally

Use Node.js 24.22.1 as pinned in `.nvmrc`, npm, stable Rust, rustfmt and Clippy. On Windows, install the MSVC C++ build tools, Windows SDK and WebView2. On macOS, install the Xcode command line tools. For Ubuntu packages, see the [CI workflow](.github/workflows/ci.yml).

```sh
npm ci
npm run dev
```

Development opens a Tauri window and starts a Vite server on loopback. The development library lives in `Forma-data` beside the debug executable. On Windows, you can also run `.\forma.ps1 setup` followed by `.\forma.ps1 dev`. The helper prefers the project Rust tools and a matching NVM installation, and changes only its process environment.

Run `npm run check` to validate the code. On Windows, `npm run package:win` produces `artifacts/Modara-1.0.0-windows-x64.zip` and its SHA-256 checksum.

## Commands

Windows 桌面测试默认使用隐藏窗口、临时资料库和单独的 WebView2 配置。测试前先运行 `npm run build`。入口测试要求已打包的客户端。工具、交付和生命周期测试需要 Python 3.9 或更高版本。

Windows desktop tests use hidden windows, temporary libraries and isolated WebView2 profiles by default. Run `npm run build` first. The entry-point test needs the packaged application. Tool, delivery and lifecycle tests require Python 3.9 or later.

| 命令 · Command               | 中文                                     | English                                                          |
| ---------------------------- | ---------------------------------------- | ---------------------------------------------------------------- |
| `npm run check`              | 格式、静态分析、类型、构建前端与两端测试 | Check formatting, lint, types, the UI build and both test suites |
| `npm run format`             | 格式化前端、配置和 Rust                  | Format the frontend, configuration and Rust                      |
| `npm run test:ui`            | 项目、筛选、语言和缩略图队列             | Test projects, filters, languages and thumbnail scheduling       |
| `npm run test:rust`          | 原生逻辑与数据库                         | Test native code and the database                                |
| `npm run build`              | 构建当前平台的程序                       | Build for the current platform                                   |
| `npm run package:win`        | 打包 Windows x64 版                      | Package the Windows x64 build                                    |
| `npm run test:win:entries`   | 检查普通和体验入口，需传 `-Exe`          | Check both entry points with the `-Exe` argument                 |
| `npm run test:win`           | 启动、文件跟踪和重启                     | Check startup, file tracking and relaunch                        |
| `npm run test:win:gallery`   | 首页、筛选和多选                         | Check projects, filters and selection                            |
| `npm run test:win:assets`    | 多文件归组、重启和拆组                   | Group files, relaunch and ungroup                                |
| `npm run test:win:modes`     | 空库、工作模式和目录                     | Check an empty library, workflows and folders                    |
| `npm run test:win:studio`    | 动作、源工程和引擎交付                   | Check animation, source scenes and handoff                       |
| `npm run test:win:lifecycle` | 对比、恢复、复用和升级                   | Compare, restore, reuse and update versions                      |
| `npm run test:win:languages` | 中英文切换、标题、最小窗口和重启         | Check language switching, titles, compact layout and persistence |
| `npm run test:win:single`    | 重复启动与待确认导入                     | Verify a single window and queued imports                        |
| `npm run test:tools`         | 制作工具与接收器脚本                     | Test connectors and receiving scripts                            |
| `npm run test:win:perf`      | 万项检索、十万文件压力验证               | Measure search over 10,000 assets and refresh over 100,000 files |

验证解压版时，先把下方路径改成本机的实际位置。传入 `-KeepScreenshots` 可在运行检查后保留截图。未安装 Blender 或 Godot 时，省略对应参数。

To check an extracted build, substitute your local paths below. Use `-KeepScreenshots` to retain screenshots. Omit the optional Blender or Godot argument if that application is unavailable.

```powershell
$client = '.\artifacts\Modara-1.0.0-windows-x64\Modara.exe'
npm run test:win:entries -- -Exe $client
.\tests\windows-smoke.ps1 -Exe $client -Studio -KeepScreenshots -Blender 'C:\Tools\Blender\blender.exe' -Godot 'C:\Tools\Godot\godot_console.exe'
```

发布前请同步以下文件中的版本号。Keep the release version in sync across `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock` and `src-tauri/tauri.conf.json`.

[返回中文](#简体中文) · [Back to English](#english)
