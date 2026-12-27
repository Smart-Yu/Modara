param([string]$Exe, [switch]$Gallery, [switch]$Assets, [switch]$Empty, [switch]$Studio, [switch]$Lifecycle, [switch]$Languages, [string]$Blender, [string]$Godot, [switch]$KeepScreenshots)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!$Exe) {
  $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri/target' }
  $Exe = Join-Path $target 'release/forma.exe'
}
. (Join-Path $PSScriptRoot 'windows-harness.ps1')
$dir = New-MeshTestWorkspace $Exe
try {
$folder = Join-Path $dir '验收项目'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$binary = Join-Path $dir 'Modara.exe'
Copy-Item -LiteralPath $Exe -Destination $binary
$examples = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $Exe).Path) 'Examples'
# Cargo creates target/release/examples even for products without Rust examples.
if ((Split-Path -Leaf $Exe) -eq 'forma.exe' -and !(Test-Path -LiteralPath (Join-Path $examples 'demo.json') -PathType Leaf)) {
  $examples = Join-Path $PWD 'assets'
}
if (!$Empty -and !(Test-Path -LiteralPath (Join-Path $examples 'demo.json') -PathType Leaf)) {
  throw "Missing example manifest in $examples"
}
$env:MODARA_TEST_BLENDER = ''
if ($Studio) {
  # Synthetic containers only exercise the fallback UI. They never ship with the product.
  [IO.File]::WriteAllBytes((Join-Path $folder 'Tower.mb'),[Text.Encoding]::ASCII.GetBytes("FOR4    MayaVERS    2025"))
  [IO.File]::WriteAllBytes((Join-Path $folder 'Detail.max'),[Text.Encoding]::ASCII.GetBytes("No embedded metadata"))
  Copy-Item -LiteralPath 'src-tauri/icons/forma-16.png' -Destination (Join-Path $folder 'Tower.preview.png')
  Copy-Item -LiteralPath 'tests/fixtures/rocket.glb' -Destination (Join-Path $folder 'Tower.preview.glb')
} elseif ($Assets) {
  Copy-Item -LiteralPath 'assets/game/knight.glb' -Destination (Join-Path $folder 'SK_Hero.glb')
  foreach ($file in (Get-ChildItem -LiteralPath 'assets/knight' -File)) {
    Copy-Item -LiteralPath $file.FullName -Destination $folder
  }
} else {
  $testModel = if ($Empty) { 'assets/samples/chair.glb' } else { 'tests\fixtures\rocket.glb' }
  Copy-Item -LiteralPath $testModel -Destination (Join-Path $folder '模型 A.glb')
}
$modes = if ($Languages) { 'language', 'language-restart' } elseif ($Lifecycle) { 'lifecycle','lifecycle-restart' } elseif ($Empty) { 'empty','empty-restart','empty-drop' } elseif ($Studio) { 'studio','studio-restart' } elseif ($Assets) { 'assets','assets-restart' } elseif ($Gallery) { 'gallery' } else { 'first','restart' }
Write-Output "Smoke test scratch directory $dir"
foreach ($mode in $modes) {
  $port = Get-Random -Minimum 23100 -Maximum 35100
  Set-MeshTestProfile $dir $port
  $arguments = @('--portable')
  if ($Languages) {
    foreach ($sample in 'studio.json','demo.json','architecture.json','general.json') {
      $arguments += ('"--examples=' + (Join-Path $examples $sample) + '"')
    }
  } elseif ($Lifecycle) {
    $arguments += ('"--examples=' + (Join-Path $examples 'studio.json') + '"')
  } elseif ($Studio) {
    foreach ($sample in 'studio.json','demo.json','architecture.json','general.json') {
      $arguments += ('"--examples=' + (Join-Path $examples $sample) + '"')
    }
    $arguments += '--showcase'
    if ($mode -eq 'studio-restart') {
      $arguments += '--workflow=architecture'
      $arguments += ('"' + $folder + '"')
    }
    if ($Blender) { $env:MODARA_TEST_BLENDER = '1'; $arguments += ('"--blender=' + $Blender + '"') }
  } elseif (!$Empty) {
    $arguments += ('"--examples=' + (Join-Path $examples 'demo.json') + '"')
    $arguments += '--workflow=game'
  }
  if ($mode -eq 'empty-drop') { $arguments += ('"' + $folder + '"') }
  if ($mode -eq 'assets-restart') { $arguments += '--showcase' }
  if ($mode -eq 'first' -or $mode -eq 'assets') { $arguments += ('"' + $folder + '"') }
  $client = Start-Process -FilePath $binary -ArgumentList $arguments -PassThru -WindowStyle Hidden
  try {
    node tests/check-client.mjs $port $folder $mode
    if ($LASTEXITCODE -ne 0) { throw 'Client smoke test failed' }
    $hwnd=Assert-MeshTestWindow $client
    $expectedTitle=if ($Languages) { 'Modara · Local 3D Asset Workspace' } else { '模栈 Modara · 本地三维资产工作台' }
    if ([MeshTestWindows]::Title($hwnd) -cne $expectedTitle) { throw 'Unexpected native window title' }
    Write-Output "PASS $mode with hidden window"
  } finally {
    Stop-MeshTestProcess $client $binary
  }
}

if ($Studio) {
  $packages = Join-Path $dir 'Forma-data\Deliveries'
  if ($Godot) {
    python tests/receive.py $packages $Godot
  } else {
    python tests/receive.py $packages
  }
  if ($LASTEXITCODE -ne 0) { throw 'Delivery receiver checks failed' }
}
} finally {
  Clear-MeshTestWorkspace $dir -KeepScreenshots:$KeepScreenshots
}
