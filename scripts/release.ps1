# Build the app and archive the result so an update can be undone with scripts/revert.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$exe = Join-Path $root 'src-tauri\target\release\u1monitorrustprototype.exe'
$releases = Join-Path $root 'releases'
New-Item -ItemType Directory -Force $releases | Out-Null

# Keep the build that is currently in place before it gets overwritten
if (Test-Path $exe) {
    $backup = Join-Path $releases "previous-$stamp.exe"
    Copy-Item $exe $backup
    Write-Host "Saved the current build as $backup"
}

npx tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw 'Build failed - the previous build is still in releases/' }

Copy-Item $exe (Join-Path $releases "u1monitor-$version-$stamp.exe")
Write-Host "New build archived as u1monitor-$version-$stamp.exe"

if (Test-Path .git) {
    git add -A | Out-Null
    git -c user.name='U1 Monitor' -c user.email='u1@local' commit -qm "Release $version ($stamp)" 2>$null
    git tag "release-$version-$stamp" 2>$null
    Write-Host "Source tagged as release-$version-$stamp"
}
