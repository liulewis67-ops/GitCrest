#requires -Version 7.4
# Measure from each external operation's return to the NSH toolbar or native diff rendering the expected state.
# The window never needs input or focus. These timings exclude display presentation.
param(
  [string]$Binary = "$PSScriptRoot/../../crates/gitcrest-desktop/target/release/gitcrest-desktop.exe",
  [ValidateRange(1, 10)][int]$Rounds = 1
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'This probe requires Windows.' }
$Binary = (Resolve-Path -LiteralPath $Binary).Path
. "$PSScriptRoot/windows-nsh-probe.ps1"
if ($env:GIT_DIR -or $env:GIT_WORK_TREE -or $env:GIT_INDEX_FILE -or $env:GIT_COMMON_DIR) {
  throw 'Run this isolated probe outside a Git hook or overridden Git worktree.'
}
$dir = [IO.Directory]::CreateTempSubdirectory('gitcrest-refresh-').FullName
$repo = New-Item -ItemType Directory -Path "$dir/fixture"
$log = "$dir/render.log"
$PSNativeCommandUseErrorActionPreference = $true
git -C $repo init -q -b main
git -C $repo config user.email bench@example.invalid
git -C $repo config user.name bench
git -C $repo config commit.gpgsign false
'target/' | Set-Content "$repo/.gitignore"
$null = New-Item -ItemType Directory -Path "$repo/target"
'original' | Set-Content "$repo/file.txt"
git -C $repo add .
git -C $repo commit -qm base
git -C $repo remote add origin .
git -C $repo update-ref refs/remotes/origin/main HEAD
git -C $repo branch -q -u origin/main main
git -C $repo switch -qc topic
'topic' | Set-Content "$repo/topic.txt"
git -C $repo add .
git -C $repo commit -qm topic
git -C $repo switch -q main
'pending edit' | Set-Content "$repo/file.txt"

function Measure-WorkspaceRefresh {
  param([string]$Action, [scriptblock]$Operation, [string]$Branch = 'main',
    [int]$Changed = 0, [int]$Staged = 0, [int]$Ahead = 0, [int]$Behind = 0, [int]$Added = 0)
  $start = if ($Action -eq 'Startup') { 0 } else { (Get-Item -LiteralPath $log).Length }
  & $Operation
  $finished = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $budget = if ($Action -eq 'Startup') { 15000 } else { 2000 }
  $timer = [Diagnostics.Stopwatch]::StartNew()
  while ($timer.ElapsedMilliseconds -lt $budget -and !$app.HasExited) {
    Start-Sleep -Milliseconds 20
    $stream = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite')
    try {
      $stream.Position = $start
      $bytes = [byte[]]::new($stream.Length - $start)
      $stream.ReadExactly($bytes, 0, $bytes.Length)
    } finally { $stream.Close() }
    foreach ($line in ([Text.Encoding]::UTF8.GetString($bytes) -split '\r?\n')) {
      if ($Added) {
        if ($line -match "diff-render (\d+) added=$Added removed=") {
          return [pscustomobject]@{
            Action = $Action
            Milliseconds = [Math]::Max(0L, [long]$Matches[1] - $finished)
            Branch = $null
            Changed = $null
            Staged = $null
            Ahead = $null
            Behind = $null
            Added = $Added
          }
        }
        continue
      }
      if ($line -notmatch 'workspace-render (\d+) (\{.*\})') { continue }
      $rendered = [long]$Matches[1]
      $state = $Matches[2] | ConvertFrom-Json
      if ([string]$state.branch -ceq $Branch -and $state.changedCount -eq $Changed -and
          $state.staged -eq $Staged -and $state.ahead -eq $Ahead -and $state.behind -eq $Behind) {
        return [pscustomobject]@{
          Action = $Action
          Milliseconds = [Math]::Max(0L, $rendered - $finished)
          Branch = $state.branch
          Changed = $state.changedCount
          Staged = $state.staged
          Ahead = $state.ahead
          Behind = $state.behind
          Added = $null
        }
      }
    }
  }
  throw "No matching render for $Action within $budget ms. See $log"
}

$environment = @{
  GITCREST_DATABASE_PATH = "$dir/fixture.sqlite"
  GITCREST_TRACE_WORKSPACE = '1'
  NSH_FPS = 'hidden'
  RUST_LOG = 'warn,js=info,gitcrest::diff=trace'
}
$app = Start-Process -FilePath $Binary -ArgumentList ('"{0}"' -f $repo.FullName) -Environment $environment `
  -WindowStyle Hidden -PassThru -RedirectStandardError $log -RedirectStandardOutput "$dir/out.log"
try {
  $dpi = [NshScrollProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
  Start-Sleep -Milliseconds 3800
  for ($i = 0; $i -lt 100; $i++) {
    Start-Sleep -Milliseconds 100
    $window = [NshScrollProbe]::Find($app.Id)
    if ($window -ne [IntPtr]::Zero -or $app.HasExited) { break }
  }
  if ($window -eq [IntPtr]::Zero) { throw "No test window. See $log" }
  $null = Measure-WorkspaceRefresh Startup {} -Changed 1
  Start-Sleep -Milliseconds 500
  Measure-WorkspaceRefresh RepeatEdit { 'edited', 'again' | Set-Content "$repo/file.txt" } -Added 2
  Measure-WorkspaceRefresh AtomicSave {
    'one', 'two', 'three' | Set-Content "$repo/file.tmp"
    [IO.File]::Move("$repo/file.tmp", "$repo/file.txt", $true)
  } -Added 3
  Measure-WorkspaceRefresh FirstRestore { git -C $repo restore file.txt }
  for ($i = 0; $i -lt $Rounds; $i++) {
    Measure-WorkspaceRefresh Save { 'edited' | Set-Content "$repo/file.txt" } -Changed 1
    Measure-WorkspaceRefresh Stage { git -C $repo add file.txt } -Changed 1 -Staged 1
    Measure-WorkspaceRefresh Restore { git -C $repo restore --worktree --staged file.txt }
    Measure-WorkspaceRefresh Merge { git -C $repo merge --quiet --ff-only topic } -Ahead 1
    Measure-WorkspaceRefresh RemoteRef { git -C $repo update-ref refs/remotes/origin/main HEAD }
    Measure-WorkspaceRefresh Switch { git -C $repo switch -q topic } -Branch topic
    Measure-WorkspaceRefresh Detach { git -C $repo switch -q --detach HEAD } -Branch ''
    Measure-WorkspaceRefresh SwitchBack { git -C $repo switch -q main }
    Measure-WorkspaceRefresh Reset { git -C $repo reset -q --keep HEAD~1 } -Behind 1
    Measure-WorkspaceRefresh Sync { git -C $repo update-ref refs/remotes/origin/main HEAD }
  }
  Measure-WorkspaceRefresh MergeCommit { git -C $repo merge --quiet --no-ff -m merge topic } -Ahead 2
} finally {
  if ($dpi) { $null = [NshScrollProbe]::SetThreadDpiAwarenessContext($dpi) }
  if (!$app.HasExited) {
    $null = $app.CloseMainWindow()
    if (!$app.WaitForExit(3000)) { $app.Kill() }
  }
  Write-Host "Isolated fixture and raw logs saved in $dir"
}
