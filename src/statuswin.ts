import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { confirmDialog } from "./dialog";
import { t } from "./i18n";
import { tempsHtml } from "./temps";

/** The print-status card in its own window: progress, Pause / Stop / Speed and temperatures. */
const win = getCurrentWindow();
const $ = (id: string) => document.getElementById(id)!;
let state = "standby";
let pinned = false;
let estimateKey = "";
let estimateSeconds = 0;

document.body.classList.add("status-window-body");
$("app").innerHTML = `<div class="shell status-shell"><header id="sw-drag" class="sw-head"><b>${t("current")}</b>
<div class="window"><button id="sw-pin" type="button" title="Pin">♟</button><button id="sw-close" type="button" title="Close">✕</button></div></header>
<main><section class="status"><div class="statushead"><div><div class="tagline"><small>${t("current")}</small><span id="state">…</span></div><h2 id="job">${t("waiting")}</h2></div><strong id="percent">—</strong></div>
<div class="track"><i id="progress"></i></div>
<div class="metrics"><div><small>${t("remaining")}</small><b id="remaining">—</b></div><div><small>${t("layer")}</small><b id="layer">—</b></div><div><small>${t("finish")}</small><b id="finish">—</b></div></div>
<div class="actions"><button id="pause" class="mainaction">Ⅱ&nbsp; ${t("pause")}</button><button id="speed">◴&nbsp; ${t("speed")} <span id="speed-value">100%</span></button><button id="stop" title="Stop">■</button></div>
<div id="speed-panel" class="speedpanel"><label>${t("printSpeed")} <strong id="speed-readout">100%</strong></label><input id="speed-range" type="range" min="10" max="200" value="100"><button id="apply-speed">${t("applySpeed")}</button></div>
<div id="temps" class="temperature-strip"></div></section></main><div class="sw-grip" id="sw-grip">⌟</div></div><div class="toast" id="toast"></div>`;

function toast(message: string) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 3000);
}
const duration = (seconds: number) => {
  if (!seconds || !Number.isFinite(seconds)) return "—";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
};

async function loadEstimate(filename: string) {
  if (!filename) {
    estimateKey = "";
    estimateSeconds = 0;
    return;
  }
  if (filename === estimateKey) return;
  estimateKey = filename;
  estimateSeconds = 0;
  try {
    estimateSeconds = Number(await invoke<number | null>("job_estimate", { filename })) || 0;
  } catch {
    /* no estimate */
  }
}

async function update() {
  let data: any;
  try {
    data = await invoke("status");
  } catch {
    $("state").textContent = t("reconnecting").toUpperCase();
    return;
  }
  const s = data?.result?.status;
  if (!s) return;
  const p = s.print_stats || {};
  state = p.state || "standby";
  const active = state === "printing" || state === "paused";
  const pct = active ? Math.round(Math.max(0, Math.min(1, s.display_status?.progress || 0)) * 100) : 0;
  $("state").textContent = t(active ? state : state === "complete" ? "complete" : "ready");
  $("job").textContent = p.filename || t("noPrint");
  $("percent").textContent = active ? `${pct}%` : "—";
  $("progress").style.width = `${pct}%`;
  await loadEstimate(active ? String(p.filename || "") : "");
  const remain = active && estimateSeconds > Number(p.print_duration || 0) ? estimateSeconds - Number(p.print_duration || 0) : 0;
  $("remaining").textContent = active ? duration(remain) : "—";
  $("layer").textContent = active ? `${p.info?.current_layer ?? "—"} / ${p.info?.total_layer ?? "—"}` : "—";
  $("finish").textContent =
    active && remain ? new Date(Date.now() + remain * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
  $("pause").textContent = state === "paused" ? "▶  " + t("resume") : "Ⅱ  " + t("pause");
  for (const id of ["pause", "speed", "stop"]) ($(id) as HTMLButtonElement).disabled = !active;
  const speed = Math.round(Number(s.gcode_move?.speed_factor || 1) * 100);
  $("speed-value").textContent = `${speed}%`;
  ($("speed-range") as HTMLInputElement).value = String(speed);
  $("speed-readout").textContent = `${speed}%`;
  $("temps").innerHTML = tempsHtml(s, t);
}

async function command(action: string, speed?: number) {
  try {
    await invoke("control", { action, speed });
    await update();
  } catch (e) {
    toast(String(e));
  }
}
$("pause").onclick = () => command(state === "paused" ? "resume" : "pause");
$("stop").onclick = async () => {
  if (await confirmDialog(t("stopPrint"))) command("stop");
};
$("speed").onclick = () => $("speed-panel").classList.toggle("open");
($("speed-range") as HTMLInputElement).oninput = () => {
  $("speed-readout").textContent = ($("speed-range") as HTMLInputElement).value + "%";
};
$("apply-speed").onclick = () => {
  command("speed", Number(($("speed-range") as HTMLInputElement).value));
  $("speed-panel").classList.remove("open");
};
$("sw-drag").addEventListener("pointerdown", (e) => {
  if (!(e.target as HTMLElement).closest("button")) win.startDragging();
});
$("sw-grip").addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  win.startResizeDragging("SouthEast");
});
$("sw-close").onclick = () => win.close();
$("sw-pin").onclick = async () => {
  pinned = !pinned;
  await win.setAlwaysOnTop(pinned);
  $("sw-pin").classList.toggle("selected", pinned);
};

const system = window.matchMedia("(prefers-color-scheme: light)");
const theme = localStorage.getItem("u1-theme") || "system";
document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "light" : "dark") : theme;

void update();
setInterval(update, 2000);
