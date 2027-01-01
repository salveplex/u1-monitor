import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirmDialog } from "./dialog";
import { offerUpdate, startUpdateChecks } from "./updatecheck";
import { t } from "./i18n";

type AppInfo = { version: string; previous: string | null };

const toast = (message: string) => window.dispatchEvent(new CustomEvent("u1-toast", { detail: message }));
const wrapper = document.createElement("div");
wrapper.className = "app-menu";
wrapper.innerHTML = `<button id="menu-trigger" type="button" aria-haspopup="menu" aria-expanded="false" title="">☰</button>
<div id="menu-panel" role="menu">
  <small id="menu-version"></small>
  <button type="button" role="menuitem" data-menu="tray"></button>
  <button type="button" role="menuitem" data-menu="notify"></button>
  <button type="button" role="menuitem" data-menu="autostart"></button>
  <button type="button" role="menuitem" data-menu="update"></button>
  <button type="button" role="menuitem" data-menu="revert"></button>
  <hr>
  <button type="button" role="menuitem" data-menu="quit" class="danger"></button>
</div>`;
document.querySelector(".window")!.prepend(wrapper);

const trigger = wrapper.querySelector<HTMLButtonElement>("#menu-trigger")!;
const panel = wrapper.querySelector<HTMLElement>("#menu-panel")!;
const item = (name: string) => wrapper.querySelector<HTMLButtonElement>(`[data-menu="${name}"]`)!;
let info: AppInfo = { version: "", previous: null };
let autostart = false;
let notify = localStorage.getItem("u1-notify") !== "0";
const labelNotify = () => (item("notify").textContent = `${notify ? "✓ " : "    "}${t("notifyOn")}`);
const sendNotify = () =>
  invoke("set_notifications", {
    enabled: notify,
    done: t("nDone"),
    cancelled: t("nCancelled"),
    failed: t("nFailed"),
    lost: t("nLost"),
    restored: t("nRestored"),
  }).catch(() => {});

function close() {
  panel.classList.remove("open");
  trigger.setAttribute("aria-expanded", "false");
}

async function refresh() {
  try {
    info = await invoke<AppInfo>("app_info");
  } catch {
    /* keep the last known state */
  }
  wrapper.querySelector("#menu-version")!.textContent = `${t("version")} ${info.version}`;
  try {
    autostart = await invoke<boolean>("autostart_enabled");
  } catch {
    /* keep the last known state */
  }
  item("autostart").textContent = `${autostart ? "✓ " : "    "}${t("autostart")}`;
  labelNotify();
  sendNotify();
  item("tray").textContent = t("toTray");
  item("update").textContent = t("checkUpdate");
  item("revert").textContent = t("revertUpdate");
  item("revert").disabled = !info.previous;
  item("revert").title = info.previous ? "" : t("noPrevious");
  item("quit").textContent = t("quit");
  trigger.title = t("menu");
  invoke("set_tray_labels", { show: t("trayShow"), mini: t("mini"), quit: t("quit") }).catch(() => {});
}

trigger.onclick = () => {
  const open = panel.classList.toggle("open");
  trigger.setAttribute("aria-expanded", String(open));
  if (open) void refresh();
};
document.addEventListener("pointerdown", (e) => {
  if (!wrapper.contains(e.target as Node)) close();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") close();
});

item("tray").onclick = () => {
  close();
  invoke("hide_to_tray").catch((e) => toast(String(e)));
};
item("autostart").onclick = async () => {
  try {
    await invoke("set_autostart", { enabled: !autostart });
    autostart = !autostart;
    item("autostart").textContent = `${autostart ? "✓ " : "    "}${t("autostart")}`;
  } catch (e) {
    toast(String(e));
  }
};
item("notify").onclick = () => {
  notify = !notify;
  localStorage.setItem("u1-notify", notify ? "1" : "0");
  labelNotify();
  sendNotify();
};
item("quit").onclick = () => invoke("quit_app");
item("update").onclick = async () => {
  close();
  try {
    toast(t("checking"));
    const check = await invoke<{ current: string; latest: string; available: boolean; bytes: number }>("check_update");
    if (!check.available) {
      await confirmDialog(t("upToDate").replace("{v}", check.current), t("ok"), true);
      return;
    }
    await offerUpdate(check, toast);
  } catch (e) {
    toast(`${t("updateFailed")}: ${e}`);
  }
};
item("revert").onclick = async () => {
  close();
  if (!(await confirmDialog(t("confirmRevert")))) return;
  try {
    await invoke("revert_update");
  } catch (e) {
    toast(`${t("updateFailed")}: ${e}`);
  }
};

listen("tray-mini", () => document.getElementById("miniview")?.click());
window.addEventListener("u1-language-changed", () => void refresh());
void refresh();
// Look for new versions in the background, except while screenshots or the self-test run.
invoke<string | null>("shot_mode")
  .then((mode) => mode === null && startUpdateChecks(toast))
  .catch(() => {});
