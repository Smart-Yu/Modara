param([string]$Exe, [switch]$Visible)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
if (!$Exe) { $Exe='src-tauri/target/release/forma.exe' }
. (Join-Path $PSScriptRoot 'windows-harness.ps1')
$dir = New-MeshTestWorkspace $Exe
try {
$folder=Join-Path $dir '单实例启动'
New-Item -ItemType Directory -Path $folder | Out-Null
$client=Join-Path $dir 'Modara.exe'
Copy-Item -LiteralPath $Exe -Destination $client
Copy-Item -LiteralPath 'tests/fixtures/rocket.glb' -Destination (Join-Path $folder '模型 A.glb')
Write-Output "Smoke test scratch directory $dir"
$port = Get-Random -Minimum 23100 -Maximum 35100
Set-MeshTestProfile $dir $port -Visible:$Visible
function Start-TestModara([string[]]$extras=@()){
   Start-Process -FilePath $client -ArgumentList (@('--portable')+$extras) -WindowStyle Hidden -PassThru
}
$launched=@()
try{
 foreach($i in 1..5){$launched+=Start-TestModara}
 $until=[DateTime]::UtcNow.AddSeconds(22)
 do {
  Start-Sleep -Milliseconds 200
  $live=@($launched|Where-Object {!$_.HasExited})
  foreach($proc in $live){$proc.Refresh()}
 }until(($live.Count -eq 1 -and [MeshTestWindows]::Find($live[0].Id) -ne [IntPtr]::Zero) -or [DateTime]::UtcNow -ge $until)
 if($live.Count -ne 1){throw "Expected one process from five cold starts. Found $($live.Count)"}
 $first=$live[0]
 $hwnd=Assert-MeshTestWindow $first -Visible:$Visible
 node tests/check-client.mjs $port $folder 'instance-start'
 if($LASTEXITCODE){throw 'No WebView'}
 if($Visible){
   [void][MeshTestWindows]::ShowWindowAsync($hwnd,6)
   Start-Sleep -Milliseconds 600
   if(![MeshTestWindows]::IsIconic($hwnd)){throw 'Minimize failed'}
 }
 $second=Start-TestModara
 $launched+=$second
 if(!$second.WaitForExit(6500) -or $second.ExitCode -ne 0){throw 'Second launch did not exit cleanly'}
 if($Visible){
   $until=[DateTime]::UtcNow.AddSeconds(5)
   while([MeshTestWindows]::IsIconic($hwnd) -and [DateTime]::UtcNow -lt $until){Start-Sleep -Milliseconds 100}
   if([MeshTestWindows]::IsIconic($hwnd) -or $first.HasExited){throw 'Minimized original was not restored'}
   Write-Output 'PASS relaunch restores the minimized original.'
 }
 Write-Output 'PASS five simultaneous launches keep one HWND.'
 $third=Start-TestModara @('"' + $folder + '"')
 $launched+=$third
 if(!$third.WaitForExit(6500) -or $third.ExitCode -ne 0){throw 'Import launch did not exit cleanly'}
 node tests/check-client.mjs $port $folder 'instance-import'
 if($LASTEXITCODE){throw 'Did not forward import'}
 $file=Join-Path $folder '模型 A.glb'
 $fourth=Start-TestModara @('"' + $file + '"')
 $launched+=$fourth
 if(!$fourth.WaitForExit(6500) -or $fourth.ExitCode -ne 0){throw 'File launch did not exit cleanly'}
 node tests/check-client.mjs $port $folder 'instance-file'
 if($LASTEXITCODE){throw 'Did not forward a single file in English'}
 $first.Refresh()
 if((Assert-MeshTestWindow $first -Visible:$Visible) -ne $hwnd){throw 'Original window changed'}
}finally{
 foreach($item in $launched){
   Stop-MeshTestProcess $item $client
 }
}
} finally {
 Clear-MeshTestWorkspace $dir
}
