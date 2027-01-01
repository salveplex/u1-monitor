import { invoke } from "@tauri-apps/api/core";
import { subscribeCamera } from "./camera";
import { stamp } from "./stamp";
import { t } from "./i18n";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";

type Camera = "built" | "screen" | "usb";
const camera = new URLSearchParams(location.search).get("detached") as Camera;
const mini = new URLSearchParams(location.search).has("mini");

const title = t(camera);
const win = getCurrentWindow();
let pinned = false,
  busy = false;
document.body.classList.add("detached-body");
if (mini) document.body.classList.add("mini-body");
const returnText = t("backToApp");
document.getElementById("app")!.innerHTML =
  `<div class="detached-layout"><div class="detached-video" id="detached-drag"><img id="detached-image" alt="${title}"><span class="detached-wait" id="detached-wait">${t("connecting")} ${title}…</span><span class="detached-label">● ${title}</span>${mini ? `<button id="mini-restore" title="${returnText}">↩ <span>${returnText}</span></button>` : ""}<div class="resize-grip" id="resize-grip">⌟</div></div><aside class="detached-pill"><button id="detached-pin" title="Pin window">♟</button><button id="detached-snap" title="${t("snapshot")}">⌑</button><button id="detached-size" title="Video size">1×</button><button id="detached-full" title="Full screen">⛶</button><button id="detached-close" title="Close">✕</button></aside><div id="detached-size-menu" class="detached-size-menu"><div>${[0.5, 1, 1.5, 2].map((n) => `<button data-preset="${n}">${n}×</button>`).join("")}</div><input id="detached-slider" type="range" min="0.5" max="2" step="0.05" value="1"><span id="detached-readout">1×</span></div></div>`;
const $ = (id: string) => document.getElementById(id)!;
function show(src: string) {
  ($("detached-image") as HTMLImageElement).src = src;
  $("detached-wait").classList.add("hidden");
}
if (camera === "screen") {
  async function update() {
    if (busy) return;
    busy = true;
    try {
      show(await invoke<string>("snapshot"));
    } catch (e) {
      if (String(e) !== "paused") {
        $("detached-wait").textContent = t("reconnecting") + "…";
        $("detached-wait").classList.remove("hidden");
      }
    } finally {
      busy = false;
    }
  }
  update();
  setInterval(update, 700);
} else {
  let last = 0;
  subscribeCamera(camera as "built" | "usb", (url) => {
    last = Date.now();
    show(url);
  }).catch(() => {});
  setInterval(() => {
    if (last && Date.now() - last > 7000) {
      $("detached-wait").textContent = t("reconnecting") + "…";
      $("detached-wait").classList.remove("hidden");
    }
  }, 1000);
}
$("detached-drag").addEventListener("pointerdown", (e) => {
  if (!(e.target as HTMLElement).closest("button,.resize-grip")) win.startDragging();
});
$("resize-grip").addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  win.startResizeDragging("SouthEast");
});
if (mini) $("mini-restore").onclick = () => invoke("exit_miniview");
$("detached-pin").onclick = async () => {
  pinned = !pinned;
  await win.setAlwaysOnTop(pinned);
  $("detached-pin").classList.toggle("selected", pinned);
};
$("detached-close").onclick = () => (mini ? invoke("exit_miniview") : win.close());
$("detached-snap").onclick = async () => {
  try {
    const path = await invoke<string>("save_snapshot", { camera, stamp: stamp() });
    $("detached-wait").textContent = t("snapshotSaved");
    $("detached-wait").classList.remove("hidden");
    setTimeout(() => $("detached-wait").classList.add("hidden"), 1800);
    void path;
  } catch (e) {
    $("detached-wait").textContent = String(e);
    $("detached-wait").classList.remove("hidden");
  }
};
$("detached-full").onclick = async () => {
  await win.setFullscreen(!(await win.isFullscreen()));
};
$("detached-size").onclick = () => $("detached-size-menu").classList.toggle("open");
async function setScale(value: number) {
  $("detached-size").textContent = `${Number(value.toFixed(1))}×`;
  $("detached-readout").textContent = `${Number(value.toFixed(2))}×`;
  await win.setSize(new LogicalSize(Math.max(250, 550 * value), Math.max(190, 380 * value)));
}
document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach(
  (b) =>
    (b.onclick = () => {
      const v = Number(b.dataset.preset);
      ($("detached-slider") as HTMLInputElement).value = String(v);
      setScale(v);
    }),
);
($("detached-slider") as HTMLInputElement).oninput = () => setScale(Number(($("detached-slider") as HTMLInputElement).value));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") win.setFullscreen(false);
});
// Keep the same theme preference as the main window.
const system = window.matchMedia("(prefers-color-scheme: light)");
const theme = localStorage.getItem("u1-theme") || "system";
document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "light" : "dark") : theme;
