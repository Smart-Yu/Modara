param([Parameter(Mandatory=$true)][string]$Exe, [switch]$KeepScreenshots)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
. (Join-Path $PSScriptRoot 'windows-harness.ps1')
$exePath=(Resolve-Path -LiteralPath $Exe).Path
$source=Split-Path -Parent $exePath
if (![Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($exePath)).Contains('webview-default-test')) {
  throw 'Rebuild the client for isolated no-argument entry checks.'
}
$dir=New-MeshTestWorkspace $exePath
$binary=Join-Path $dir 'Modara.exe'
$dummy=Join-Path $dir '验收项目'
try {
  Copy-Item -LiteralPath $exePath -Destination $binary
  [void](New-Item -ItemType Directory -Path $dummy)
  foreach ($name in 'Examples','Tools','Modara Demo.cmd') {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination $dir -Recurse
  }
  $demo=Join-Path $dir 'Modara Demo.cmd'
  $lines=[IO.File]::ReadAllLines($demo)
  $expected='start "" "%~dp0Modara.exe" --portable --showcase "--examples=%~dp0Examples\studio.json" "--examples=%~dp0Examples\demo.json" "--examples=%~dp0Examples\architecture.json" "--examples=%~dp0Examples\general.json"'
  if ($lines.Count -ne 2 -or $lines[0] -cne '@echo off' -or $lines[1] -cne $expected) { throw 'Unexpected demo entry' }
  Write-Output "Smoke test scratch directory $dir"
  foreach ($mode in 'entry-default','entry-demo') {
    $port=Get-Random -Minimum 23100 -Maximum 35100
    Set-MeshTestProfile $dir $port
    if ($mode -eq 'entry-default') {
      $env:MODARA_TEST_PROFILE=Join-Path $dir 'webview-default-test'
      $env:WEBVIEW2_USER_DATA_FOLDER=$env:MODARA_TEST_PROFILE
      $client=Start-Process -FilePath $binary -WorkingDirectory $dir -WindowStyle Hidden -PassThru
    } else {
      $launcher=Start-Process -FilePath $demo -WorkingDirectory $dir -WindowStyle Hidden -PassThru
      if (!$launcher.WaitForExit(12000)) { throw 'Demo entry did not return' }
      $until=[DateTime]::UtcNow.AddSeconds(15)
      do {
        Start-Sleep -Milliseconds 150
        $client=Get-Process -Name Modara -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $binary } | Select-Object -First 1
      } until ($client -or [DateTime]::UtcNow -gt $until)
      if (!$client) { throw 'Demo client unavailable' }
    }
    try {
      node tests/check-client.mjs $port $dummy $mode
      if ($LASTEXITCODE) { throw "Entry check failed: $mode" }
      [void](Assert-MeshTestWindow $client)
    } finally {
      Stop-MeshTestProcess $client $binary
    }
    if ($mode -eq 'entry-default' -and (Test-Path -LiteralPath (Join-Path $dir 'Forma-data'))) { throw 'Unexpected portable library' }
  }
  foreach($db in 'Forma-data\forma.sqlite','TestLocalAppData\studio.forma.desktop\Library\forma.sqlite'){
    if (!(Test-Path -LiteralPath (Join-Path $dir $db) -PathType Leaf)) { throw "Missing database $db" }
  }
  Write-Output 'PASS both packaged entry points create distinct libraries'
} finally {
  Clear-MeshTestWorkspace $dir -KeepScreenshots:$KeepScreenshots
}
