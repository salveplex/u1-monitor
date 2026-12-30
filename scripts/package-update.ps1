# Make the release ZIP for the Rust app. Run scripts\installer.ps1 first.
# It holds U1Monitor.exe (used by the in-app updater), U1Monitor-Setup.exe (the installer on the download page) and
# screenshots\*.png (the server uses them on the home page for this version). Run scripts\screenshots.ps1 before this.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$exe = Join-Path $root 'src-tauri\target\release\u1monitorrustprototype.exe'
$setup = Join-Path $root "releases\U1-Monitor-$version-Setup.exe"
if (-not (Test-Path $exe) -or -not (Test-Path $setup)) { throw 'Build first with scripts\installer.ps1' }
$stage = Join-Path $env:TEMP "u1pack-$version"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory $stage | Out-Null
Copy-Item $exe (Join-Path $stage 'U1Monitor.exe')
Copy-Item $setup (Join-Path $stage 'U1Monitor-Setup.exe')
$shots = Join-Path $root "releases\screenshots\$version"
if (-not (Test-Path (Join-Path $shots 'monitor.png'))) { throw "No screenshots for $version. Run scripts\screenshots.ps1 first." }
Copy-Item $shots (Join-Path $stage 'screenshots') -Recurse
$out = Join-Path $root "releases\U1-Monitor-$version-rust.zip"
Remove-Item $out -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $out
Write-Host "Created $out"
Write-Host "sha256 $((Get-FileHash $out -Algorithm SHA256).Hash.ToLower())"
