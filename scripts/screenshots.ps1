# Take the website screenshots (Monitor, Statistics, History, History detail) of the current build.
# The app runs in an isolated profile, in English with the dark theme, so your own settings are not touched.
# Output: releases\screenshots\<version>\{monitor,statistics,history,history-detail}.png
param([string]$PrinterIp = '10.0.0.16')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$exe = Join-Path $root 'src-tauri\target\release\u1monitorrustprototype.exe'
if (-not (Test-Path $exe)) { throw 'Build first with scripts\installer.ps1' }
$out = Join-Path $root "releases\screenshots\$version"
$work = Join-Path $env:TEMP 'u1shot-work'
Remove-Item $out, $work -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out, $work | Out-Null

Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static List<IntPtr> VisibleWindows(uint pid) {
    var list = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p == pid && IsWindowVisible(h)) list.Add(h); return true; }, IntPtr.Zero);
    return list;
  }
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
}
'@
[void][Win]::SetProcessDPIAware()

Remove-Item Env:U1_SELFTEST -ErrorAction SilentlyContinue   # make sure no self-test setting is left over
$env:U1_SHOT = '1'
$env:U1_SHOT_DIR = $work
$env:U1_SHOT_IP = $PrinterIp
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $work 'u1shot-profile'
$proc = Start-Process $exe -PassThru
try {
    foreach ($name in 'monitor', 'printer-menu', 'update-dialog', 'statistics', 'history', 'history-detail', 'mini') {
        $marker = Join-Path $work "$name.ready"
        $deadline = (Get-Date).AddSeconds(60)
        while (-not (Test-Path $marker)) {
            if ((Get-Date) -gt $deadline -or $proc.HasExited) { throw "Timed out waiting for the $name view" }
            Start-Sleep -Milliseconds 200
        }
        $proc.Refresh()
        if ($name -eq 'mini') {
            # The three small always-on-top camera windows, stacked on a plain background
            Start-Sleep -Milliseconds 700
            $shots = @()
            foreach ($wh in ([Win]::VisibleWindows([uint32]$proc.Id) | ForEach-Object { $_ })) {
                $wr = New-Object Win+RECT
                if ([Win]::DwmGetWindowAttribute($wh, 9, [ref]$wr, 16) -ne 0) { continue }
                if (($wr.R - $wr.L) -lt 150 -or ($wr.B - $wr.T) -lt 100) { continue }
                $part = New-Object System.Drawing.Bitmap ($wr.R - $wr.L - 4), ($wr.B - $wr.T - 4)
                $pg = [System.Drawing.Graphics]::FromImage($part); $pg.CopyFromScreen($wr.L + 2, $wr.T + 2, 0, 0, $part.Size); $pg.Dispose()
                $shots += [pscustomobject]@{ Top = $wr.T; Image = $part }
            }
            if ($shots.Count -lt 3) { throw "Expected 3 mini windows, found $($shots.Count)" }
            $shots = $shots | Sort-Object Top
            $pad = 24; $gap = 14
            $cw = ($shots | ForEach-Object { $_.Image.Width } | Measure-Object -Maximum).Maximum + 2 * $pad
            $ch = ($shots | ForEach-Object { $_.Image.Height } | Measure-Object -Sum).Sum + $gap * ($shots.Count - 1) + 2 * $pad
            $canvas = New-Object System.Drawing.Bitmap ([int]$cw), ([int]$ch)
            $cg = [System.Drawing.Graphics]::FromImage($canvas); $cg.Clear([System.Drawing.Color]::FromArgb(255, 17, 21, 30))
            $y = $pad
            foreach ($s in $shots) { $cg.DrawImage($s.Image, [int](($cw - $s.Image.Width) / 2), $y); $y += $s.Image.Height + $gap; $s.Image.Dispose() }
            $cg.Dispose()
            $canvas.Save((Join-Path $out 'mini.png'), [System.Drawing.Imaging.ImageFormat]::Png)
            Write-Host "Captured mini ($cw x $ch)"
            $canvas.Dispose()
            continue
        }
        $handle = $proc.MainWindowHandle
        [void][Win]::SetForegroundWindow($handle)
        Start-Sleep -Milliseconds 700
        $r = New-Object Win+RECT
        # The visible window, without the invisible resize border Windows adds around it
        if ([Win]::DwmGetWindowAttribute($handle, 9, [ref]$r, 16) -ne 0) { [void][Win]::GetWindowRect($handle, [ref]$r) }
        $crop = 2   # drop the outermost pixels, which can belong to the desktop behind the window
        $w = $r.R - $r.L - 2 * $crop; $h = $r.B - $r.T - 2 * $crop
        $bmp = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.CopyFromScreen($r.L + $crop, $r.T + $crop, 0, 0, $bmp.Size)
        $g.Dispose()
        # Windows 11 rounds the window corners; make those pixels transparent
        $radius = 12
        foreach ($cx in 0, ($w - $radius)) { foreach ($cy in 0, ($h - $radius)) {
            $centerX = if ($cx -eq 0) { $radius } else { $w - $radius }
            $centerY = if ($cy -eq 0) { $radius } else { $h - $radius }
            for ($x = $cx; $x -lt $cx + $radius; $x++) { for ($y = $cy; $y -lt $cy + $radius; $y++) {
                if (($x - $centerX) * ($x - $centerX) + ($y - $centerY) * ($y - $centerY) -gt $radius * $radius) { $bmp.SetPixel($x, $y, [System.Drawing.Color]::Transparent) }
            } }
        } }
        $bmp.Save((Join-Path $out "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
        Write-Host "Captured $name ($w x $h)"
    }
    [void]$proc.WaitForExit(15000)
} finally {
    if (-not $proc.HasExited) { $proc.Kill() }
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "Screenshots saved in $out"
