import { invoke } from "@tauri-apps/api/core";
import { updateDialog } from "./dialog";
import { t } from "./i18n";

/** Checks for a new version shortly after start and then a few times a day, and offers it in a window. */
type Check = { current: string; latest: string; available: boolean; bytes: number };
const SNOOZE_KEY = "u1-update-snooze";
const DAY = 24 * 60 * 60 * 1000;
let showing = false;

const snoozed = (version: string) => {
  try {
    const s = JSON.parse(localStorage.getItem(SNOOZE_KEY) || "null");
    return !!s && s.version === version && Date.now() < s.until;
  } catch {
    return false;
  }
};

/** Show the window for a known new version; returns true when the update was started. */
export async function offerUpdate(check: Check, toast: (message: string) => void): Promise<boolean> {
  if (showing) return false;
  showing = true;
  try {
    const accept = await updateDialog(
      check.current,
      check.latest,
      check.bytes / 1048576,
      () => void invoke("open_whats_new", { version: check.latest }),
    );
    if (!accept) {
      localStorage.setItem(SNOOZE_KEY, JSON.stringify({ version: check.latest, until: Date.now() + DAY }));
      return false;
    }
    localStorage.removeItem(SNOOZE_KEY);
    toast(t("downloading"));
    await invoke("install_latest");
    return true;
  } catch (e) {
    toast(`${t("updateFailed")}: ${e}`);
    return false;
  } finally {
    showing = false;
  }
}

async function run(toast: (message: string) => void) {
  try {
    const check = await invoke<Check>("check_update");
    if (!check.available || snoozed(check.latest)) return;
    // Wait until a window is on screen, so the question is not hidden away in the tray.
    for (let i = 0; i < 240 && !(await invoke<boolean>("app_active")); i++) await new Promise((r) => setTimeout(r, 15000));
    await offerUpdate(check, toast);
  } catch {
    /* Offline or the site is down: try again at the next round. */
  }
}

export function startUpdateChecks(toast: (message: string) => void) {
  setTimeout(() => void run(toast), 20000);
  setInterval(() => void run(toast), 6 * 60 * 60 * 1000);
}
