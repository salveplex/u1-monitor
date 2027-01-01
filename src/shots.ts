import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { subscribeCamera } from "./camera";
import { offerUpdate } from "./updatecheck";

/** Used by scripts/screenshots.ps1: walk through the main views and signal when each one is ready to capture. */
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Second self-test launch: report where the main window opened (it should be where the first launch left it). */
async function restoreCheck() {
  await wait(5000);
  const win = getCurrentWindow();
  const pos = await win.outerPosition();
  const size = await win.innerSize();
  await invoke("shot_mark", { name: "selftest", text: JSON.stringify({ x: pos.x, y: pos.y, w: size.width, h: size.height }) });
  await wait(1000);
  await invoke("quit_app");
}

/** Automatic checks of the 3.0.2 features, run by scripts/selftest.ps1 without any mouse input. */
async function selftest() {
  const results: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown> | unknown) => {
    await invoke("shot_mark", { name: "starting", text: name }).catch(() => {});
    try {
      results[name] = await fn();
    } catch (e) {
      results[name] = "ERROR: " + String(e);
    }
    await invoke("shot_mark", { name: "progress", text: JSON.stringify(results) }).catch(() => {});
  };
  const q = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;
  await wait(9000);
  await step("snapshot_built", () => invoke("save_snapshot", { camera: "built", stamp: "00000000-000000" }));
  await step("snapshot_usb", () => invoke("save_snapshot", { camera: "usb", stamp: "00000000-000000" }));
  await step("snapshot_screen", () => invoke("save_snapshot", { camera: "screen", stamp: "00000000-000000" }));
  await step(
    "snapshot_bad_stamp",
    async () =>
      await invoke("save_snapshot", { camera: "built", stamp: "../x" }).then(
        () => "ACCEPTED",
        () => "rejected",
      ),
  );
  await step("snapshot_button", async () => {
    q<HTMLButtonElement>('[data-snap="built"]').click();
    await wait(1500);
    return q("#toast").textContent;
  });
  await step("printer_name", () => invoke("printer_name"));
  await step("printer_menu_search", async () => {
    q<HTMLButtonElement>("#connect").click();
    await wait(400);
    const menu = q<HTMLElement>("#printer-menu");
    const opened = !menu.hidden;
    q<HTMLButtonElement>("#pm-search").click();
    await wait(9000);
    return { opened, rows: menu.querySelectorAll("[data-ip]").length, text: menu.innerText.replace(/\s+/g, " ").slice(0, 160) };
  });
  await step("timelapse", async () => ({
    settings: await invoke("timelapse_get"),
    files: await invoke<unknown[]>("timelapse_files").then((f) => f.length),
    rowVisible: !q<HTMLElement>("#tl-row").hidden,
  }));
  await step("notifications_config", () =>
    invoke("set_notifications", { enabled: true, done: "d", cancelled: "c", failed: "f", lost: "l", restored: "r" }).then(() => "ok"),
  );
  await step("status_window", async () => {
    q<HTMLButtonElement>("#status-detach").click();
    await wait(3000);
    const opened = !!(await WebviewWindow.getByLabel("feed-status"));
    const cardHidden = q(".status").classList.contains("hidden-card");
    q<HTMLButtonElement>("#status-chip button").click();
    await wait(2500);
    const closed = !(await WebviewWindow.getByLabel("feed-status"));
    return { opened, cardHidden, closedAfterDock: closed, cardBack: !q(".status").classList.contains("hidden-card") };
  });
  await step("fits_without_scrolling", () => {
    const m = q<HTMLElement>("main");
    return { overflowPx: m.scrollHeight - m.clientHeight, windowInner: window.innerHeight };
  });
  await step("rests_when_hidden", async () => {
    let frames = 0;
    await subscribeCamera("built", () => frames++);
    await wait(3000);
    const whileShown = frames;
    await invoke("hide_to_tray");
    await wait(2500);
    const start = frames;
    const state = document.visibilityState;
    await wait(3000);
    const whileHidden = frames - start;
    await invoke("shot_show_main");
    await wait(3500);
    const after = frames - start - whileHidden;
    return { framesIn3sShown: whileShown, framesIn3sHidden: whileHidden, framesAfterShow: after, visibilityWhileHidden: state };
  });
  await step("update_window", async () => {
    const done = offerUpdate({ current: "3.0.4", latest: "9.9.9", available: true, bytes: 8300000 }, () => {});
    await wait(500);
    const box = document.querySelector(".dialog-box");
    const shown = !!box;
    const text = box?.textContent || "";
    const link = box?.querySelector<HTMLButtonElement>(".dialog-link")?.textContent || "";
    const buttons = Array.from(box?.querySelectorAll<HTMLButtonElement>(".dialog-actions button") || []).map((b) => b.textContent);
    await invoke("shot_mark", { name: "update-dialog" });
    await wait(1200);
    box?.querySelector<HTMLButtonElement>(".dialog-actions button")?.click();
    const accepted = await done;
    const snoozed = JSON.parse(localStorage.getItem("u1-update-snooze") || "null");
    localStorage.removeItem("u1-update-snooze");
    const badVersionRejected = await invoke("open_whats_new", { version: "1.0 & calc" }).then(
      () => false,
      () => true,
    );
    return {
      shown,
      hasVersion: text.includes("v9.9.9"),
      link,
      buttons,
      laterReturnsFalse: accepted === false,
      snoozedVersion: snoozed?.version,
      dialogGone: !document.querySelector(".dialog-box"),
      badVersionRejected,
    };
  });
  await step("window_memory_move", async () => {
    await invoke("shot_move_main", { x: 137, y: 143, w: 640, h: 860 });
    await wait(1500);
    const win = getCurrentWindow();
    const pos = await win.outerPosition();
    const size = await win.innerSize();
    return `asked 137,143 / 640x860; window reports ${pos.x},${pos.y} / ${size.width}x${size.height}`;
  });
  await invoke("shot_mark", { name: "selftest", text: JSON.stringify(results) });
  await wait(1500);
  await invoke("quit_app");
}

async function run() {
  if (!sessionStorage.getItem("u1-shot")) return;
  if ((await invoke<string | null>("shot_mode").catch(() => null)) === null) return;
  const mode = await invoke<string | null>("shot_selftest").catch(() => null);
  if (mode === "restore") return restoreCheck();
  if (mode) return selftest();
  const view = (name: string) => document.querySelector<HTMLButtonElement>(`[data-view="${name}"]`)!.click();
  await getCurrentWindow().setAlwaysOnTop(true);
  await wait(7000);
  await invoke("shot_mark", { name: "monitor" });
  await wait(3500);
  document.querySelector<HTMLButtonElement>("#connect")!.click();
  await wait(600);
  await invoke("shot_mark", { name: "printer-menu" });
  await wait(3500);
  document.querySelector<HTMLButtonElement>("#connect")!.click();
  const offered = offerUpdate({ current: "3.0.4", latest: "3.0.5", available: true, bytes: 8300000 }, () => {});
  await wait(600);
  await invoke("shot_mark", { name: "update-dialog" });
  await wait(3500);
  document.querySelector<HTMLButtonElement>(".dialog-actions button")?.click();
  await offered;
  const win = getCurrentWindow();
  const full = (await win.innerSize()).toLogical(await win.scaleFactor());
  view("statistics");
  await win.setSize(new LogicalSize(full.width, 640));
  await wait(2500);
  await invoke("shot_mark", { name: "statistics" });
  await wait(3500);
  await win.setSize(new LogicalSize(full.width, full.height));
  view("history");
  await wait(3500);
  await invoke("shot_mark", { name: "history" });
  await wait(3500);
  document.querySelector<HTMLElement>(".history-row")?.click();
  await wait(1500);
  await invoke("shot_mark", { name: "history-detail" });
  await wait(3500);
  document.querySelector<HTMLElement>(".job-overlay")?.remove();
  document.querySelector<HTMLButtonElement>("#miniview")!.click();
  await wait(7000);
  await invoke("shot_mark", { name: "mini" });
  await wait(3500);
  await invoke("quit_app");
}

void run();
