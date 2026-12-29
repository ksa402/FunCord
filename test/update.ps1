# On a throw-away computer only (it installs the program): an older copy must turn into the newest release by itself.
if (-not $env:GITHUB_ACTIONS) { throw 'Only for GitHub Actions: this installs over the Shoof on this computer.' }
$ErrorActionPreference = 'Stop'
$want = (Invoke-RestMethod "https://github.com/$env:GITHUB_REPOSITORY/releases/latest/download/latest.json").version
$setup = Get-ChildItem native/target/release/bundle/nsis/*_3.2.9_x64-setup.exe
Start-Process $setup -ArgumentList '/S' -Wait
$exe = Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Filter Shoof2.exe -ErrorAction SilentlyContinue | Select-Object -First 1
"installed: $($exe.FullName) $($exe.VersionInfo.ProductVersion), newest: $want"
if ($exe.VersionInfo.ProductVersion -notlike '3.2.9*') { throw 'the older copy is not in place' }
$first = Start-Process $exe.FullName -PassThru
$log = "$env:APPDATA\app.shoof.native\log.txt"; $settings = "$env:APPDATA\app.shoof.native\settings.bin"
$end = (Get-Date).AddMinutes(4); $done = $false
while ((Get-Date) -lt $end) {
  Start-Sleep 3
  $now = (Get-Item $exe.FullName -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
  $running = Get-Process Shoof2 -ErrorAction SilentlyContinue | Where-Object Id -ne $first.Id
  if ($now -like "$want*" -and $running) { $done = $true; break }
}
Start-Sleep 5
"now: $now, running again: $([bool]$running)"
Get-Content $log -ErrorAction SilentlyContinue | Select-Object -Last 25
if (-not $done) { throw 'it did not update by itself' }
Add-Type -AssemblyName System.Security
$kept = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($settings), $null, 'CurrentUser'))
if (-not $kept.Contains('backend.example.com')) { throw 'the backend it came with was lost' }
'ok it updated by itself, opened again, and kept its backend'
