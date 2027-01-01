# Runs the app in an isolated profile and checks the main features automatically (no mouse input, nothing on your own profile).
param([string]$PrinterIp = '10.0.0.16')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$exe = Join-Path $root 'src-tauri\target\release\u1monitorrustprototype.exe'
$work = Join-Path $env:TEMP 'u1shot-selftest'
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $work | Out-Null
$pictures = Join-Path ([Environment]::GetFolderPath('MyPictures')) 'U1 Monitor'
$env:U1_SHOT = '1'; $env:U1_SHOT_DIR = $work; $env:U1_SHOT_IP = $PrinterIp
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $work 'u1shot-profile'

function Invoke-SelfTest([string]$mode) {
    $env:U1_SELFTEST = $mode
    $marker = Join-Path $work 'selftest.ready'
    Remove-Item $marker, (Join-Path $work 'starting.ready'), (Join-Path $work 'progress.ready') -ErrorAction SilentlyContinue
    $proc = Start-Process $exe -PassThru
    try {
        $deadline = (Get-Date).AddSeconds(120)
        while (-not (Test-Path $marker)) {
            if ((Get-Date) -gt $deadline -or $proc.HasExited) {
                Write-Host "Stopped while running: $(Get-Content (Join-Path $work 'starting.ready') -ErrorAction SilentlyContinue)"
                Write-Host (Get-Content (Join-Path $work 'progress.ready') -ErrorAction SilentlyContinue)
                throw 'The self-test did not finish'
            }
            Start-Sleep -Milliseconds 300
        }
        Start-Sleep -Milliseconds 300
        $text = Get-Content $marker -Raw
        [void]$proc.WaitForExit(10000)
        return $text | ConvertFrom-Json
    } finally { if (-not $proc.HasExited) { $proc.Kill() } }
}

try {
    # A busy PC or printer can make one run fail by chance, so a failed run is repeated once before giving up
    $full = Invoke-SelfTest 'full'
    if (@($full.PSObject.Properties | Where-Object { "$($_.Value)" -like 'ERROR*' }).Count -gt 0) {
        Write-Host 'Self-test had errors, trying once more...'
        Start-Sleep -Seconds 10
        $full = Invoke-SelfTest 'full'
    }
    $full | ConvertTo-Json -Depth 6
    $failed = @($full.PSObject.Properties | Where-Object { "$($_.Value)" -like 'ERROR*' })
    $overflow = [int]$full.fits_without_scrolling.overflowPx
    $rest = $full.rests_when_hidden
    $upd = $full.update_window
    foreach ($f in Get-ChildItem $pictures -Filter '*-00000000-000000.*' -ErrorAction SilentlyContinue) {
        $b = [IO.File]::ReadAllBytes($f.FullName)
        $kind = if ($b[0] -eq 0xFF -and $b[1] -eq 0xD8) { 'JPEG' } elseif ($b[1] -eq 0x50 -and $b[2] -eq 0x4E) { 'PNG' } elseif ($b[0] -eq 0x42 -and $b[1] -eq 0x4D) { 'BMP' } else { 'unknown' }
        "{0}: {1} KB, content is {2}" -f $f.Name, [int]($f.Length / 1KB), $kind
        Remove-Item $f.FullName -Force
    }
    if ((Test-Path $pictures) -and -not (Get-ChildItem $pictures -Force)) { Remove-Item $pictures -Force }
    "saved window file: " + (Get-Content (Join-Path $work 'windows.json') -ErrorAction SilentlyContinue)
    $again = Invoke-SelfTest 'restore'
    "second launch opened at: " + ($again | ConvertTo-Json -Compress)
    $restoredOk = ($again.x -eq 137 -and $again.y -eq 143 -and $again.w -eq 640)
    if ($failed.Count -gt 0) { throw "Self-test failed: $($failed.Name -join ', ')" }
    if ($rest.framesIn3sHidden -gt 3) { throw "The camera streams keep running while the window is hidden ($($rest.framesIn3sHidden) frames)" }
    if ($rest.framesAfterShow -lt 5) { throw "The camera did not resume after the window was shown ($($rest.framesAfterShow) frames)" }
    if (-not ($upd.shown -and $upd.hasVersion -and $upd.laterReturnsFalse -and $upd.snoozedVersion -eq '9.9.9' -and $upd.dialogGone -and $upd.badVersionRejected -and $upd.buttons.Count -eq 2)) { throw 'The update window does not work' }
    if ($overflow -gt 2) { throw "The Monitor view needs scrolling ($overflow px)" }
    if (-not $restoredOk) { throw 'Window position was not restored' }
    'SELF-TEST PASSED'
} finally {
    Get-Process u1monitorrustprototype -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    # Leave no test settings behind for the next script in the same session
    foreach ($name in 'U1_SHOT', 'U1_SELFTEST', 'U1_SHOT_DIR', 'U1_SHOT_IP', 'WEBVIEW2_USER_DATA_FOLDER') { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
}
