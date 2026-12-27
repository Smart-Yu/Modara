param(
  [string]$Exe,
  [ValidateSet('All', 'Search', 'Stress')]
  [string]$Scenario = 'All'
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
if (!$Exe) { $Exe = Join-Path $repo 'src-tauri\target\release\forma.exe' }
$binary = (Resolve-Path -LiteralPath $Exe).Path
if (!(Test-Path -LiteralPath $binary -PathType Leaf) -or [IO.Path]::GetExtension($binary) -ne '.exe') {
  throw 'Expected a Modara .exe'
}
node (Join-Path $PSScriptRoot 'check-perf.mjs') $Scenario.ToLowerInvariant() $binary
if ($LASTEXITCODE -ne 0) { throw 'Performance validation failed. See the report path above.' }
