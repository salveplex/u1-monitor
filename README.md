# U1 Monitor

A free, open-source Windows desktop monitor for the **Snapmaker U1** 3D printer. It talks to the printer's Moonraker/Klipper API on your local network.

Download the installer and screenshots: **https://u1monitor.salvemeum.eu**

> Unofficial community project. Not affiliated with or endorsed by Snapmaker.

## Features

- Live view of the built-in camera, the USB camera and the printer screen, with snapshots saved to `Pictures\U1 Monitor`.
- Print progress, layer, time left and estimated finish, nozzle and bed temperatures, pause/resume, stop with confirmation and speed control.
- System tray progress icon next to the clock, and Windows notifications when a print finishes, fails, or the connection is lost or restored.
- Finds printers on your local network and remembers the ones you use.
- Timelapse on/off and finished videos, history with thumbnails, statistics.
- Mini view with three small always-on-top camera windows, detachable camera and print-status windows. Window positions are remembered.
- Norwegian, English, German, French and Spanish. System, light and dark themes.
- NSIS installer (no administrator rights), optional start with Windows, in-app update check with a way to go back to the previous version.

## Build

Requirements: Windows, [Node.js](https://nodejs.org/), [Rust](https://rustup.rs/) and the WebView2 runtime.

```
npm install
npx tauri build --no-bundle      # builds src-tauri/target/release/u1monitorrustprototype.exe
npx tauri build                  # also builds the NSIS installer
```

Useful scripts in `scripts/` (PowerShell):

| Script | What it does |
|---|---|
| `selftest.ps1` | Runs the app in an isolated profile and checks the main features against a real printer (default `10.0.0.16`, pass `-PrinterIp`). |
| `screenshots.ps1` | Takes the screenshots used on the website. |
| `installer.ps1` | Builds the installer. |
| `release.ps1`, `revert.ps1` | Build and archive a release; switch back to an archived one. |

## Safety

The app sends pause, stop, speed, reprint and delete actions to the selected printer. Test these only when you intend to perform them.

## License

[MIT](LICENSE) © SalveMeum
