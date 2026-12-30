#requires -Version 7.4
# Measure the native release (GPUI CPU draw time and list positions, not display presents).
# Run with pwsh -File scripts/performance/windows-nsh-scroll.ps1 after pnpm desktop:build.
param(
  [string]$Binary = "$PSScriptRoot/../../crates/gitcrest-desktop/target/release/gitcrest-desktop.exe",
  [ValidateRange(2, 30)][int]$Seconds = 5,
  [switch]$NoTrace,
  [ValidateSet('detents','fractional','files','toolbar','idle')]
  [string[]]$Stages = @('detents','fractional','files','toolbar','idle')
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This probe requires Windows.' }
$Binary = (Resolve-Path -LiteralPath $Binary).Path

# Address only the test process. No SendInput, cursor moves, or display changes.
if (!('NshScrollProbe' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class NshScrollProbe {
    struct Rect { public int left, top, right, bottom; }
    struct Point { public int x, y; }
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out Rect bounds);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr h, ref Point point);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
    delegate bool Callback(IntPtr h, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr data);

    public static IntPtr Find(int pid) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((h, _) => {
            if (GetWindowThreadProcessId(h, out int owner) != 0 && owner == pid &&
                GetClientRect(h, out Rect r) && r.right > 700 && r.bottom > 480) {
                found = h;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        if (found != IntPtr.Zero && !SetWindowPos(found, (IntPtr)1,
            GetSystemMetrics(76) + GetSystemMetrics(78) + 100, 50, 0, 0, 0x0051))
            throw new Exception("Could not place the test window offscreen.");
        return found;
    }

    public static int Run(IntPtr h, int pid, string stage, int seconds) {
        var origin = new Point();
        if (!GetClientRect(h, out Rect r) || !ClientToScreen(h, ref origin))
            throw new Exception("Missing client area.");
        double dpi = GetDpiForWindow(h) / 96.0;
        bool fine = stage == "fractional", hover = stage == "toolbar";
        int hz = fine || hover ? 120 : 8;
        if (stage == "idle") { Thread.Sleep(seconds * 1000); return 0; }
        int n = 0;
        var clock = Stopwatch.StartNew();
        while (clock.Elapsed.TotalSeconds < seconds) {
            double t = clock.Elapsed.TotalSeconds;
            if (t * hz < n) { Thread.Sleep(1); continue; }
            if (GetWindowThreadProcessId(h, out int owner) == 0 || owner != pid)
                throw new Exception("Test window exited.");
            int x = r.right * 2 / 3, y = r.bottom / 2;
            if (stage == "files") { x = (int)(125 * dpi); y = (int)(230 * dpi); }
            int delta = ((n / hz) % 2 == 0 ? -1 : 1) * (fine ? 8 : 120);
            if (hover) {
                x = (int)((.06 + .88 * Math.Abs(1 - (t * 2) % 2)) * r.right);
                y = (int)(62 * dpi);
            } else { x += origin.x; y += origin.y; }
            if (!PostMessageW(h, hover ? 0x200u : 0x20Au, hover ? IntPtr.Zero : (IntPtr)(delta << 16),
                              (IntPtr)((x & 65535) | (y << 16))))
                throw new Exception("Failed to post test input.");
            n++;
        }
        return n;
    }
}
'@
}

$dir = [IO.Directory]::CreateTempSubdirectory('gitcrest-nsh-').FullName
$repo = New-Item -ItemType Directory -Path "$dir/fixture"
$log = "$dir/frames.log"
$PSNativeCommandUseErrorActionPreference = $true
git -C $repo init --quiet
'fn main() {}' | Set-Content "$repo/000-main.rs"
git -C $repo add 000-main.rs
git -C $repo -c user.email=bench@example.invalid -c user.name=bench -c commit.gpgsign=false commit -qm base
1..10000 | ForEach-Object { "pub fn compute_$_() -> u32 { let n = $_; n + 4 }" } | Set-Content "$repo/000-main.rs"
1..96 | ForEach-Object { "fn change_$_() {}" | Set-Content "$repo/extra-$_.rs" }
$environment = @{
  GITCREST_DATABASE_PATH = "$dir/fixture.sqlite"
  GPUI_MEASUREMENTS = '1'
  NSH_FPS = 'hidden'
  RUST_LOG = 'warn,nsh::fps=info,gitcrest_desktop=info'
}
if (!$NoTrace) { $environment.RUST_LOG += ',gitcrest::scroll=trace' }
$app = Start-Process -FilePath $Binary -ArgumentList ('"{0}"' -f $repo.FullName) -Environment $environment `
  -WindowStyle Hidden -PassThru -RedirectStandardError $log -RedirectStandardOutput "$dir/out.log"
try {
  $dpi = [NshScrollProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
  # Allow the hidden window to load its CLI repository. Moving it after
  # startup also wakes the compositor for the first populated frame.
  Start-Sleep -Milliseconds 3800
  for ($i = 0; $i -lt 100; $i++) {
    Start-Sleep -Milliseconds 100
    $window = [NshScrollProbe]::Find($app.Id)
    if ($window -ne [IntPtr]::Zero -or $app.HasExited) { break }
  }
  if ($window -eq [IntPtr]::Zero) { throw "No test window. See $log" }
  Start-Sleep -Milliseconds 1400
  foreach ($stage in $Stages) {
    Start-Sleep -Milliseconds 800
    $start = (Get-Item $log).Length
    $events = [NshScrollProbe]::Run($window, $app.Id, $stage.ToLowerInvariant(), $Seconds)
    if ($app.HasExited) { throw "Test process exited. See $log" }
    $stream = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    try {
      $stream.Position = $start
      $bytes = [byte[]]::new($stream.Length - $start)
      $stream.ReadExactly($bytes, 0, $bytes.Length)
    } finally { $stream.Close() }
    $lines = [Text.Encoding]::UTF8.GetString($bytes) -split '\r?\n'
    $lines | Set-Content "$dir/$stage.log"
    $times = @($lines | ForEach-Object {
      if ($_ -match '^frame duration: ([\d.]+)(\S+)$') {
        $scale = switch ($Matches[2]) { 'ms' {1} 'ns' {0.000001} 's' {1000} default {0.001} }
        [double]$Matches[1] * $scale
      }
    } | Sort-Object)
    $positions = @($lines | ForEach-Object {
      if ($_ -match 'gitcrest::scroll\].* y=(-?[\d.]+)$') { [double]$Matches[1] }
    })
    $moves = 0
    for ($i = 1; $i -lt $positions.Count; $i++) {
      if ($positions[$i] -ne $positions[$i - 1]) { $moves++ }
    }
    $n = $times.Count
    if (!$n -and $stage -ne 'idle') { throw "No draws during $stage. Check $log" }
    [pscustomobject]@{
      Stage = $stage
      Seconds = $Seconds
      Events = $events
      Draws = $n
      DiffMoves = if ($positions.Count) { $moves }
      P50ms = if ($n) { $times[[Math]::Floor(0.5 * $n)] }
      P95ms = if ($n) { $times[[Math]::Floor(0.95 * $n)] }
      MaxMs = if ($n) { $times[-1] }
      OverBudget = @($times | Where-Object { $_ -gt (1000 / 120) }).Count
    }
  }
} finally {
  if ($dpi) { $null = [NshScrollProbe]::SetThreadDpiAwarenessContext($dpi) }
  if (!$app.HasExited) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(3000)) { $app.Kill() }
  }
  Write-Host "Isolated fixture and raw logs saved in $dir"
}
