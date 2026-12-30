# Build the Windows installer (per-user, no admin rights) and copy it to releases/
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
npx tauri build --bundles nsis
if ($LASTEXITCODE -ne 0) { throw 'Installer build failed' }
$setup = Get-ChildItem "$root\src-tauri\target\release\bundle\nsis\*.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
New-Item -ItemType Directory -Force "$root\releases" | Out-Null
$dest = "$root\releases\U1-Monitor-$version-Setup.exe"
Copy-Item $setup.FullName $dest -Force
Write-Host "Installer: $dest ($([int]($setup.Length/1KB)) KB)"
