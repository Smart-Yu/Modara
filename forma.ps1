param(
  [Parameter(Position=0)]
  [ValidateSet('setup', 'dev', 'check', 'test', 'build', 'package:win', 'test:win', 'test:win:assets', 'test:win:gallery',
    'test:win:modes', 'test:win:studio', 'test:win:lifecycle', 'test:win:single', 'test:win:perf', 'test:tools', 'format')]
  [string]$Task = 'dev'
)
$ErrorActionPreference = 'Stop'
$oldPath = $env:PATH
$oldCargo = $env:CARGO_HOME
$oldRustup = $env:RUSTUP_HOME
Push-Location $PSScriptRoot
try {
  $nodeVersion = (Get-Content .nvmrc -Raw).Trim()
  if ($env:NVM_HOME -and (Test-Path "$env:NVM_HOME\v$nodeVersion\node.exe")) {
    $env:PATH = "$env:NVM_HOME\v$nodeVersion;$env:PATH"
  }
  if (Test-Path '.tools\cargo\bin\cargo.exe') {
    $env:RUSTUP_HOME = "$PWD\.tools\rustup"
    $env:CARGO_HOME = "$PWD\.tools\cargo"
    $env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
  }
  if (!(Get-Command node.exe -ErrorAction SilentlyContinue) -or [version](node -p 'process.versions.node') -lt [version]$nodeVersion) {
    throw "Node.js $nodeVersion or newer is required. See README.md."
  }
  if (!(Get-Command cargo.exe -ErrorAction SilentlyContinue)) { throw 'Rust is required. See README.md.' }
  if ($Task -eq 'setup') {
    npm.cmd ci
  } else {
    if (!(Test-Path 'node_modules\.bin\vite.cmd')) { throw 'Run .\forma.ps1 setup first.' }
    npm.cmd run $Task
  }
  if ($LASTEXITCODE -ne 0) { throw "Task $Task failed with code $LASTEXITCODE." }
} finally {
  $env:PATH = $oldPath
  $env:CARGO_HOME = $oldCargo
  $env:RUSTUP_HOME = $oldRustup
  Pop-Location
}
