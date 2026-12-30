# On a throw-away computer only (it installs the program): an older copy must turn into the newest release by itself.
if (-not $env:GITHUB_ACTIONS) { throw 'Only for GitHub Actions: this installs over the FunCord on this computer.' }
$ErrorActionPreference = 'Stop'
$want = (Invoke-RestMethod "https://github.com/$env:GITHUB_REPOSITORY/releases/latest/download/latest.json").version
$setup = Get-ChildItem native/target/release/bundle/nsis/*_3.2.9_x64-setup.exe
# As if the program were there under its old name, with a person's things.
Add-Type -AssemblyName System.Security
$old = New-Item -ItemType Directory -Force "$env:APPDATA\app.shoof.native"
[IO.File]::WriteAllBytes("$old\settings.bin", [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes('{"name":"Kept Name"}'), $null, 'CurrentUser'))
$gone = "$env:RUNNER_TEMP\old-removed.txt"; $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Shoof 2'
New-Item $key -Force | Out-Null; Set-ItemProperty $key UninstallString "`"$env:ComSpec`" /c echo removed > `"$gone`" & rem"
Start-Process $setup -ArgumentList '/S' -Wait
if (-not (Test-Path $gone)) { throw 'the program under its old name was not removed' }
Remove-Item $key
$exe = Get-ChildItem "$env:LOCALAPPDATA" -Recurse -Filter FunCord.exe -ErrorAction SilentlyContinue | Select-Object -First 1
"installed: $($exe.FullName) $($exe.VersionInfo.ProductVersion), newest: $want"
if ($exe.VersionInfo.ProductVersion -notlike '3.2.9*') { throw 'the older copy is not in place' }
$first = Start-Process $exe.FullName -PassThru
$log = "$env:APPDATA\app.funcord\log.txt"; $settings = "$env:APPDATA\app.funcord\settings.bin"
$end = (Get-Date).AddMinutes(4); $done = $false
while ((Get-Date) -lt $end) {
  Start-Sleep 3
  $now = (Get-Item $exe.FullName -ErrorAction SilentlyContinue).VersionInfo.ProductVersion
  $running = Get-Process FunCord -ErrorAction SilentlyContinue | Where-Object Id -ne $first.Id
  if ($now -like "$want*" -and $running) { $done = $true; break }
}
Start-Sleep 5
"now: $now, running again: $([bool]$running)"
Get-Content $log -ErrorAction SilentlyContinue | Select-Object -Last 25
if (-not $done) { throw 'it did not update by itself' }
$kept = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($settings), $null, 'CurrentUser'))
if (-not $kept.Contains('backend.example.com')) { throw 'the backend it came with was lost' }
if (-not $kept.Contains('Kept Name')) { throw 'the account from the old name was lost' }
# Found while the program is open: it goes in when the program is closed, without opening again.
Get-Process FunCord -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2
Start-Process $setup -ArgumentList '/S' -Wait
if ((Get-Item $exe.FullName).VersionInfo.ProductVersion -notlike '3.2.9*') { throw 'the older copy did not come back' }
$given = $kept | ConvertFrom-Json; if ($given.tried -ne $want) { throw 'it does not remember what it tried' } # so it only offers this one
Remove-Item $log -ErrorAction SilentlyContinue; $p = Start-Process $exe.FullName -PassThru
for ($i = 0; $i -lt 60 -and -not (Select-String 'in place when the program is closed' $log -Quiet -ErrorAction SilentlyContinue); $i++) { Start-Sleep 2 }
$p.CloseMainWindow() | Out-Null; $p.WaitForExit(15000) | Out-Null
for ($i = 0; $i -lt 40 -and (Get-Item $exe.FullName -ErrorAction SilentlyContinue).VersionInfo.ProductVersion -notlike "$want*"; $i++) { Start-Sleep 2 }
Get-Content $log -ErrorAction SilentlyContinue | Select-Object -Last 12
if ((Get-Item $exe.FullName).VersionInfo.ProductVersion -notlike "$want*") { throw 'it was not put in place on closing' }
Start-Sleep 4; if (Get-Process FunCord -ErrorAction SilentlyContinue) { throw 'it opened again after being closed' }
'ok one found while open went in on closing'
'ok the old name was replaced and its account kept'
'ok it updated by itself, opened again, and kept its backend'
