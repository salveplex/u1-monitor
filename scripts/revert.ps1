# Go back to an earlier build. Usage:
#   scripts\revert.ps1            restore the most recent previous build
#   scripts\revert.ps1 -List      show what can be restored
#   scripts\revert.ps1 -Name previous-20260101-120000.exe
param([string]$Name, [switch]$List)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$releases = Join-Path $root 'releases'
$exe = Join-Path $root 'src-tauri\target\release\u1monitorrustprototype.exe'
$files = @(Get-ChildItem $releases -Filter '*.exe' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending)
if ($List -or -not $files) {
    if (-not $files) { Write-Host 'No saved builds yet. Run scripts\release.ps1 first.' }
    $files | ForEach-Object { '{0}  {1}' -f $_.LastWriteTime.ToString('yyyy-MM-dd HH:mm'), $_.Name }
    if (Test-Path "$root\.git") { Write-Host "`nSource tags:"; git -C $root tag --list 'release-*' }
    return
}
$target = if ($Name) { $files | Where-Object Name -eq $Name | Select-Object -First 1 } else { $files | Where-Object Name -like 'previous-*' | Select-Object -First 1 }
if (-not $target) { throw 'No matching build. Use -List to see the options.' }
Get-Process u1monitorrustprototype -ErrorAction SilentlyContinue | Stop-Process -Force
Copy-Item $target.FullName $exe -Force
Write-Host "Restored $($target.Name)"
Write-Host 'To revert the source too: git checkout <release tag> -- .   (see git tag --list)'
