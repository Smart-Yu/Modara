$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$package = Get-Content -LiteralPath 'package.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$tauri = Get-Content -LiteralPath 'src-tauri/tauri.conf.json' -Raw -Encoding UTF8 | ConvertFrom-Json
$manifest = Get-Content -LiteralPath 'src-tauri/Cargo.toml' -Raw -Encoding UTF8
if ($package.version -ne $tauri.version -or $manifest -notmatch ('(?m)^version\s*=\s*"' + [regex]::Escape($package.version) + '"')) {
  throw 'Version mismatch in package.json, Cargo.toml or tauri.conf.json.'
}
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri/target' }
$binary = Join-Path $target 'release/forma.exe'
$info = (Get-Item -LiteralPath $binary).VersionInfo
if ($tauri.productName -cne 'Modara' -or $info.ProductName -cne $tauri.productName -or
    $info.FileDescription -cne $tauri.productName -or $info.CompanyName -cne $tauri.bundle.publisher -or
    $info.ProductVersion -ne $package.version) {
  throw 'Build a matching Modara executable before packaging.'
}
$stream = [System.IO.File]::OpenRead((Resolve-Path -LiteralPath $binary).Path)
$reader = New-Object System.IO.BinaryReader($stream)
try {
  $stream.Position = 0x3c
  $stream.Position = $reader.ReadUInt32()
  if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
    throw 'This package requires a Windows x64 build.'
  }
} finally {
  $reader.Dispose()
}
$base = "Modara-$($package.version)-windows-x64"
$dest = Join-Path (Join-Path $PWD 'artifacts') $base
New-Item -ItemType Directory -Path $dest -Force | Out-Null
$exe = Join-Path $dest 'Modara.exe'
$guide = Join-Path $dest '使用说明.md'
Copy-Item -LiteralPath $binary -Destination $exe -Force
Copy-Item -LiteralPath '使用说明.md' -Destination $guide -Force
$quick = Join-Path $dest 'Quick Start.md'
Copy-Item -LiteralPath 'guides/Quick-Start.md' -Destination $quick -Force
$demo = Join-Path $dest 'Modara Demo.cmd'
$runDemo = "@echo off" + [Environment]::NewLine + 'start "" "%~dp0Modara.exe" --portable --showcase "--examples=%~dp0Examples\studio.json" "--examples=%~dp0Examples\demo.json" "--examples=%~dp0Examples\architecture.json" "--examples=%~dp0Examples\general.json"'
Set-Content -LiteralPath $demo -Value $runDemo -Encoding ASCII

# Zip an explicit allowlist. Never include portable libraries, user files or earlier demo files.
$entries = @{'Modara.exe'=$exe; '使用说明.md'=$guide; 'Quick Start.md'=$quick; 'Modara Demo.cmd'=$demo}
foreach ($tool in 'modara-preview.py','modara-preview.ms','modara-blender.py') {
  $path = Join-Path $dest "Tools/$tool"
  New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path 'scripts' $tool) -Destination $path -Force
  $entries["Tools/$tool"] = $path
}
# Include only reviewed user guides. Never enumerate a documentation folder.
foreach ($file in '制作工具接入.md','目录找回.md','增量接收.md','工作模式与引擎交付.md') {
  $path = Join-Path $dest "Tools/$file"
  Copy-Item -LiteralPath (Join-Path 'guides' $file) -Destination $path -Force
  $entries["Tools/$file"] = $path
}
foreach ($index in @('studio.json', 'demo.json','architecture.json','general.json')) {
  $manifest = Get-Content -LiteralPath (Join-Path 'assets' $index) -Encoding UTF8 -Raw | ConvertFrom-Json
  $sources = @($index)
  foreach ($item in $manifest.assets) {
    if ($item.cover) { $sources += $item.cover }
    foreach ($member in $item.files) { $sources += $member.source }
  }
  foreach ($file in $sources) {
    if (!$file -or $file -match '(^/|\\|:|(^|/)\.\.?(/|$))') { throw "Invalid demo entry $file" }
    $name = 'Examples/' + $file
    if ($entries.ContainsKey($name)) { continue }
    $source = Join-Path (Join-Path $PWD 'assets') $file
    $path = Join-Path $dest $name
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $path -Force
    $entries[$name] = $path
  }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = "$dest.zip"
$work = Join-Path (Join-Path $PWD 'artifacts') ($base + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
$writer = [IO.Compression.ZipFile]::Open($work,'Create')
try {
  foreach ($name in ($entries.Keys | Sort-Object)) {
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($writer,$entries[$name],$name)
  }
} finally {
  $writer.Dispose()
}
Move-Item -LiteralPath $work -Destination $zip -Force
$archive = [System.IO.File]::OpenRead((Resolve-Path -LiteralPath $zip).Path)
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
  $hash = [BitConverter]::ToString($sha.ComputeHash($archive)).Replace('-', '').ToLowerInvariant()
} finally {
  $sha.Dispose()
  $archive.Dispose()
}
"$hash  $base.zip" | Set-Content -LiteralPath "$zip.sha256" -Encoding ASCII
Write-Output "Built $zip"
Write-Output "SHA256 $hash"
