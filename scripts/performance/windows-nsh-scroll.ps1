#requires -Version 7.4
# Measure the native release (GPUI CPU draw time and list positions, not display presents).
# For large repositories run node scripts/performance/nsh-scroll-fixture.mjs once.
# Then ./scripts/performance/windows-nsh-scroll.ps1 -Repository <fixture> -Seconds 10
# Add -Fast -FullSize for rapid scrolling at the screen's dimensions. -Drive120
# posts an extra paint request per fine input for synthetic throughput only.
# NSH smoothWheel may also draw on VSync, so DrawHz can exceed the input rate.
# -NoTrace disables position checks for timing-only comparisons with older builds.
# -ProbeDispatch records independent UI thread and DWM timing under the log
# directory. Use it for diagnosing stalls separately from the clean run.
param(
  [string]$Binary = "$PSScriptRoot/../../crates/gitcrest-desktop/target/release/gitcrest-desktop.exe",
  [ValidateRange(2, 30)][int]$Seconds = 5,
  [switch]$NoTrace,
  [switch]$Fast,
  [switch]$FullSize,
  [switch]$Drive120,
  [switch]$ProbeDispatch,
  [ValidateSet('split','unified')][string]$Layout = 'split',
  [string]$Repository,
  [ValidateSet('detents','fractional','files','files-fine','history','history-fine','toolbar','idle')]
  [string[]]$Stages
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This probe requires Windows.' }
if ($env:GIT_DIR -or $env:GIT_WORK_TREE -or $env:GIT_INDEX_FILE -or $env:GIT_COMMON_DIR) {
  throw 'Run this isolated probe outside a Git hook or overridden Git worktree.'
}
$Binary = (Resolve-Path -LiteralPath $Binary).Path

. "$PSScriptRoot/windows-nsh-probe.ps1"

$dir = [IO.Directory]::CreateTempSubdirectory('gitcrest-nsh-').FullName
$log = "$dir/frames.log"
$PSNativeCommandUseErrorActionPreference = $true
if ($Repository) {
  $repo = Get-Item -LiteralPath $Repository
  if (!$Stages) { $Stages = @('detents','fractional','files','files-fine','history','history-fine') }
} else {
  if (!$Stages) { $Stages = @('detents','fractional','files','toolbar','idle') }
  $repo = New-Item -ItemType Directory -Path "$dir/fixture"
  git -C $repo init --quiet
  'fn main() {}' | Set-Content "$repo/000-main.rs"
  git -C $repo add 000-main.rs
  git -C $repo -c user.email=bench@example.invalid -c user.name=bench -c commit.gpgsign=false commit -qm base
  1..10000 | ForEach-Object { "pub fn compute_$_() -> u32 { let n = $_; n + 4 }" } | Set-Content "$repo/000-main.rs"
  1..96 | ForEach-Object { "fn change_$_() {}" | Set-Content "$repo/extra-$_.rs" }
}
$environment = @{
  GITCREST_DATABASE_PATH = "$dir/fixture.sqlite"
  GPUI_MEASUREMENTS = '1'
  NSH_FPS = 'hidden'
  RUST_LOG = 'warn,nsh::fps=info,gitcrest_desktop=info'
}
@{ schemaVersion = 1; shortcuts = @{viewHistory = 'F8'}; diffLayout = $Layout } |
  ConvertTo-Json | Set-Content -LiteralPath "$dir/preferences.json"
if (!$NoTrace) {
  $environment.RUST_LOG += ',gitcrest::scroll=trace,js=info'
  $environment.GITCREST_TRACE_WORKSPACE = '1'
}
$info = [Diagnostics.ProcessStartInfo]::new($Binary)
$info.ArgumentList.Add($repo.FullName)
foreach ($key in $environment.Keys) { $info.Environment[$key] = $environment[$key] }
$app = [NshScrollProbe]::Launch($info, $log)
$sampler = $null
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
  if ($FullSize) { [NshScrollProbe]::Enlarge($window) }
  Start-Sleep -Milliseconds $(if ($Repository) { 4000 } else { 1400 })
  $history = $false
  foreach ($stage in $Stages) {
    if (!$history -and $stage -like 'history*') {
      [NshScrollProbe]::OpenHistory($window, $app.Id)
      $history = $true
      Start-Sleep -Milliseconds 2500
    } elseif ($history -and $stage -notlike 'history*') {
      throw "Place history stages last."
    }
    Start-Sleep -Milliseconds 800
    if ($ProbeDispatch) {
      $sampleDir = [IO.Directory]::CreateDirectory("$dir/$stage-samples").FullName
      $sampler = [NshScrollProbe+DispatchSampler]::new($window, $app.Id, $sampleDir)
    }
    $start = (Get-Item $log).Length
    $sent = [NshScrollProbe]::Run($window, $app.Id, $stage.ToLowerInvariant(), $Seconds, $Fast, $Drive120)
    if ($app.HasExited) { throw "Test process exited. See $log" }
    $stream = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    try {
      $stream.Position = $start
      $bytes = [byte[]]::new($stream.Length - $start)
      $stream.ReadExactly($bytes, 0, $bytes.Length)
    } finally { $stream.Close() }
    if ($sampler) { $sampler.Dispose(); $sampler = $null }
    $inputGaps = @(for ($i = 1; $i -lt $sent.Length; $i++) {
      ($sent[$i] - $sent[$i-1]) * 1000.0 / [Diagnostics.Stopwatch]::Frequency
    })
    $lines = [Text.Encoding]::UTF8.GetString($bytes) -split '\r?\n'
    $lines | Set-Content "$dir/$stage.log"
    $stamps = [Collections.Generic.List[long]]::new()
    $durations = @($lines | ForEach-Object {
      if ($_ -match '^(\d+) frame duration: ([\d.]+)(\S+)$') {
        $stamps.Add([long]$Matches[1])
        $scale = switch ($Matches[3]) { 'ms' {1} 'ns' {0.000001} 's' {1000} default {0.001} }
        [double]$Matches[2] * $scale
      }
    })
    $first = @($durations | Select-Object -First 8)
    $warm = @($durations | Select-Object -Skip 8 | Sort-Object)
    $times = @($durations | Sort-Object)
    $pattern = if ($stage -like 'files*') { 'files-scroll y=(-?[\d.]+)' } else { 'gitcrest::scroll\].* y=(-?[\d.]+)$' }
    # Native diff/history paint timestamps are taken inside the app, before
    # stderr buffering or probe scheduling can make two frames look bunched.
    $paintStamps = [Collections.Generic.List[long]]::new()
    $positions = @($lines | ForEach-Object {
      if ($_ -match $pattern) {
        [double]$Matches[1]
        if ($_ -match 'gitcrest::scroll\] at_us=(\d+) ') { $paintStamps.Add([long]$Matches[1]) }
      }
    })
    $paintGaps = @(for ($i = 1; $i -lt $paintStamps.Count; $i++) {
      ($paintStamps[$i] - $paintStamps[$i-1]) / 1000.0
    })
    # Include stationary samples and direction changes. Compare this only at
    # the same input speed, resolution, trace type and display cadence.
    $steps = @(for ($i = 1; $i -lt $positions.Count; $i++) {
      [Math]::Abs($positions[$i] - $positions[$i - 1])
    })
    $moves = @($steps | Where-Object { $_ -gt 0 }).Count
    $distance = $steps | Measure-Object -Average -StandardDeviation
    $n = $times.Count
    [double[]]$gaps = @(for ($i = 1; $i -lt $n; $i++) {
      ($stamps[$i] - $stamps[$i-1]) * 1000.0 / [Diagnostics.Stopwatch]::Frequency
    })
    [array]::Sort($gaps)
    if ($ProbeDispatch -and $n -gt 1) {
      # Match each long inter-draw gap with the slowest overlapping round
      # trip / DwmFlush. Timestamp units in the raw logs are Stopwatch ticks.
      $freq = [Diagnostics.Stopwatch]::Frequency
      $sent | Set-Content -LiteralPath "$sampleDir/input.txt"
      $gapsFile = Join-Path $dir "$stage-gaps.csv"
      $long = @(for ($i = 1; $i -lt $n; $i++) {
        $ms = ($stamps[$i] - $stamps[$i-1]) * 1000.0 / $freq
        if ($ms -gt 25) {
          $overlap = @(for ($j = 1; $j -lt $sent.Length; $j++) {
            if ($sent[$j-1] -lt $stamps[$i] -and $sent[$j] -gt $stamps[$i-1]) { $inputGaps[$j-1] }
          })
          [pscustomobject]@{
            Start = $stamps[$i-1]; End = $stamps[$i]; GapMs = $ms
            PreviousDrawMs = $durations[$i-1]; DrawMs = $durations[$i]
            DispatchMs = $null; DwmMs = $null; DispatchFailures = 0
            InputGapMs = ($overlap | Measure-Object -Maximum).Maximum
          }
        }
      })
      if ($long.Count) {
        foreach ($kind in 'dispatch','dwm') {
          $field = $kind + 'Ms'
          foreach ($sample in [IO.File]::ReadLines("$sampleDir/$kind.txt")) {
            # WM_NULL records include a third field (SendMessageTimeout result).
            $a, $b, $status = $sample.Split(' ')
            if (!$b) { continue }
            foreach ($gap in $long) {
              if ([long]$a -lt $gap.End -and [long]$b -gt $gap.Start) {
                if ($kind -eq 'dispatch' -and $status -eq '0') { $gap.DispatchFailures++ }
                $duration = ([long]$b - [long]$a) * 1000.0 / $freq
                if ($duration -gt $gap.$field) { $gap.$field = $duration }
              }
            }
          }
        }
        $long | Export-Csv -LiteralPath $gapsFile
      }
    }
    if (!$n -and $stage -ne 'idle') { throw "No draws during $stage. Check $log" }
    if (!$NoTrace -and $stage -notin 'idle','toolbar') {
      if (!$moves) { throw "No $stage motion detected. Check $log" }
      if ($history -and !($lines -match 'gitcrest::scroll\].* rows=100 y=')) {
        throw "Expected a full page of 100 commits. Check the history shortcut and $log"
      }
    }
    [pscustomobject]@{
      Stage = $stage
      Layout = $Layout
      SyntheticPaint = $Drive120.IsPresent -and ($stage -eq 'fractional' -or $stage -like '*-fine')
      Seconds = $Seconds
      Events = $sent.Length
      InputGapMaxMs = ($inputGaps | Measure-Object -Maximum).Maximum
      Draws = $n
      DrawHz = [math]::Round($n / $Seconds, 1)
      ListMoves = if ($positions.Count) { $moves }
      MeanStepPx = if ($steps.Count) { [Math]::Round($distance.Average, 2) }
      StepStdDevPx = if ($steps.Count -gt 1) { [Math]::Round($distance.StandardDeviation, 2) }
      First8MaxMs = ($first | Measure-Object -Maximum).Maximum
      First8OverBudget = @($first | Where-Object { $_ -gt (1000 / 120) }).Count
      WarmP95ms = if ($warm.Count) { $warm[[Math]::Floor(0.95 * $warm.Count)] }
      LatePaintRequests = if (!$NoTrace) { @($lines -match 'gitcrest::scroll\] overdue frame').Count }
      ListGapMaxMs = if ($paintGaps.Count) { ($paintGaps | Measure-Object -Maximum).Maximum }
      ListGapsOver25 = if ($paintGaps.Count) { @($paintGaps | Where-Object { $_ -gt 25 }).Count }
      P50ms = if ($n) { $times[[Math]::Floor(0.5 * $n)] }
      P95ms = if ($n) { $times[[Math]::Floor(0.95 * $n)] }
      P99ms = if ($n) { $times[[Math]::Floor(0.99 * $n)] }
      MaxMs = if ($n) { $times[-1] }
      OverBudget = @($times | Where-Object { $_ -gt (1000 / 120) }).Count
      GapP95 = if ($n -gt 1) { [math]::Round($gaps[[Math]::Floor(0.95 * ($n-1))], 2) }
      GapMax = if ($n -gt 1) { [math]::Round($gaps[-1], 2) }
      GapsOver12_5 = @($gaps | Where-Object { $_ -gt 12.5 }).Count
      GapsOver25 = @($gaps | Where-Object { $_ -gt 25 }).Count
      LogDirectory = $dir
    }
  }
} finally {
  if ($sampler) { $sampler.Dispose() }
  if ($dpi) { $null = [NshScrollProbe]::SetThreadDpiAwarenessContext($dpi) }
  if (!$app.HasExited) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(3000)) { $app.Kill() }
  }
  Write-Host "Isolated fixture and raw logs saved in $dir"
}
