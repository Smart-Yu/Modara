# The test binary must support hidden startup. Never run an older interactive build.
function New-MeshTestWorkspace([string]$Exe) {
  $path = (Resolve-Path -LiteralPath $Exe).Path
  $bytes = [IO.File]::ReadAllBytes($path)
  if (![Text.Encoding]::ASCII.GetString($bytes).Contains('MODARA_TEST_PROFILE')) {
    throw 'Rebuild Modara before running isolated desktop checks.'
  }
  $root = Join-Path (Split-Path -Parent $PSScriptRoot) '.build'
  [void][IO.Directory]::CreateDirectory($root)
  if ((Get-Item -LiteralPath $root -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Scratch root is a link' }
  $work = Join-Path $root ('verify-' + [Guid]::NewGuid().ToString('N'))
  [void](New-Item -ItemType Directory -Path $work -ErrorAction Stop)
  $work
}

function Set-MeshTestProfile([string]$Directory, [int]$Port, [switch]$Visible) {
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=$Port --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling"
  $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $Directory 'webview'
  if ($Visible) { $env:MODARA_TEST_PROFILE = $null }
  else { $env:MODARA_TEST_PROFILE = $env:WEBVIEW2_USER_DATA_FOLDER }
}

# CloseMainWindow ignores hidden windows. Ask only the matching test process's own
# titled top-level window to close so the normal Tauri shutdown path can finish.
if (!('MeshTestWindows' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MeshTestWindows {
  private delegate bool WindowVisitor(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor visit, IntPtr param);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  public static IntPtr Find(int process) {
    IntPtr result = IntPtr.Zero;
    EnumWindows(delegate(IntPtr h, IntPtr p) {
      uint id;
      GetWindowThreadProcessId(h, out id);
      if (id != process) return true;
      var title = new StringBuilder(256);
      GetWindowText(h, title, title.Capacity);
      if (!title.ToString().Contains("Modara")) return true;
      result = h;
      return false;
    }, IntPtr.Zero);
    return result;
  }
  public static string Title(IntPtr h) {
    var title = new StringBuilder(256);
    GetWindowText(h, title, title.Capacity);
    return title.ToString();
  }
  public static void Close(int process) {
    var h = Find(process);
    if (h != IntPtr.Zero) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero);
  }
}
"@
}

function Assert-MeshTestWindow($Process, [switch]$Visible) {
  if ($Process.HasExited) { throw "Unexpected test client exit code $($Process.ExitCode)" }
  $hwnd = [MeshTestWindows]::Find($Process.Id)
  if (!$hwnd.ToInt64()) { throw 'Test window unavailable' }
  if ([MeshTestWindows]::IsWindowVisible($hwnd) -ne [bool]$Visible) { throw 'Unexpected test window visibility' }
  $hwnd
}

function Stop-MeshTestProcess($Process, [string]$Binary) {
  if ($Process.HasExited) { return }
  if ($Process.Path -ne $Binary) { throw 'Unexpected test process path' }
  # A process found by PID (the demo command's child) needs a handle before it exits.
  [void]$Process.Handle
  [MeshTestWindows]::Close($Process.Id)
  if (!$Process.WaitForExit(6000) -and $Process.Path -eq $Binary) {
    $Process.Kill()
    [void]$Process.WaitForExit(5000)
    throw 'Test client did not close normally'
  }
  if ($Process.ExitCode -ne 0) { throw "Test client exited with code $($Process.ExitCode)" }
  Write-Output 'PASS native test process exited normally (0)'
}

function Clear-MeshTestWorkspace([string]$Directory, [switch]$KeepScreenshots) {
  $root = Join-Path (Split-Path -Parent $PSScriptRoot) '.build'
  $path = (Resolve-Path -LiteralPath $Directory).Path
  if ($path -ne $Directory -or [IO.Path]::GetDirectoryName($path) -ne $root -or
    [IO.Path]::GetFileName($path) -notmatch '^verify-[a-f0-9]{32}$') { throw 'Unexpected test path' }
  foreach ($location in $root,$path) {
    if ((Get-Item -LiteralPath $location -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
  }
  foreach ($item in Get-ChildItem -LiteralPath $path -Force -Recurse -ErrorAction Stop) {
    if (!$item.FullName.StartsWith("$path\", [StringComparison]::OrdinalIgnoreCase) -or
      ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link in test output' }
  }
  foreach ($item in Get-ChildItem -LiteralPath $path -Force) {
    if ($KeepScreenshots -and !$item.PSIsContainer -and $item.Extension -eq '.png') { continue }
    $target = (Resolve-Path -LiteralPath $item.FullName).Path
    if ([IO.Path]::GetDirectoryName($target) -ne $path -or $target -ne $item.FullName) { throw 'Unexpected test output' }
    # A WebView2 child can outlive the native process briefly while it flushes its disk cache.
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    while ($true) {
      try {
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction Stop }
        break
      } catch {
        if ([DateTime]::UtcNow -ge $deadline) { throw }
        Start-Sleep -Milliseconds 500
      }
    }
  }
  if (!(Get-ChildItem -LiteralPath $path -Force)) { [IO.Directory]::Delete($path, $false) }
}
