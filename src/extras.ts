import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { stamp } from "./stamp";
import { t } from "./i18n";

/** Snapshots, printer search / switching, timelapse and the detachable print-status card. */
const $ = (id: string) => document.getElementById(id)!;
const toast = (detail: string | { message: string; onClick?: () => void }) => window.dispatchEvent(new CustomEvent("u1-toast", { detail }));
const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ---- Snapshots ----
async function snapshot(camera: string) {
  try {
    const path = await invoke<string>("save_snapshot", { camera, stamp: stamp() });
    toast({ message: t("snapshotSaved"), onClick: () => void invoke("reveal_snapshot", { path }).catch(() => {}) });
  } catch (e) {
    toast(String(e));
  }
}
document.querySelectorAll<HTMLButtonElement>("[data-snap]").forEach((b) => {
  b.title = t("snapshot");
  b.onclick = () => void snapshot(b.dataset.snap!);
});

// ---- Printers ----
type Printer = { ip: string; name: string };
const load = (): Printer[] => {
  try {
    return JSON.parse(localStorage.getItem("u1-printers") || "[]");
  } catch {
    return [];
  }
};
let saved = load();
const store = () => localStorage.setItem("u1-printers", JSON.stringify(saved.slice(0, 12)));
const menu = document.createElement("div");
menu.id = "printer-menu";
menu.hidden = true;
document.querySelector(".selector")!.append(menu);
let found: Printer[] | null = null;
let searching = false;
const connectTo = (ip: string) => {
  menu.hidden = true;
  window.dispatchEvent(new CustomEvent("u1-connect-ip", { detail: ip }));
};
function draw() {
  const row = (p: Printer, removable: boolean) =>
    `<div class="pm-row"><button type="button" data-ip="${esc(p.ip)}"><b>${esc(p.name || p.ip)}</b><small>${esc(p.ip)}</small></button>${removable ? `<button type="button" class="pm-x" data-remove="${esc(p.ip)}" aria-label="Remove">✕</button>` : ""}</div>`;
  const others = found || [];
  menu.innerHTML =
    (saved.length ? `<small>${t("savedPrinters")}</small>${saved.map((p) => row(p, true)).join("")}` : "") +
    `<button type="button" class="pm-search" id="pm-search"${searching ? " disabled" : ""}>${searching ? t("searching") : t("searchPrinters")}</button>` +
    (found === null
      ? ""
      : found.length === 0
        ? `<small>${t("noPrinters")}</small>`
        : others.length
          ? `<small>${t("foundPrinters")}</small>${others.map((p) => row(p, false)).join("")}`
          : "");
  menu.querySelectorAll<HTMLButtonElement>("[data-ip]").forEach((b) => (b.onclick = () => connectTo(b.dataset.ip!)));
  menu.querySelectorAll<HTMLButtonElement>("[data-remove]").forEach(
    (b) =>
      (b.onclick = () => {
        saved = saved.filter((s) => s.ip !== b.dataset.remove);
        store();
        draw();
      }),
  );
  const search = menu.querySelector<HTMLButtonElement>("#pm-search");
  if (search)
    search.onclick = async () => {
      searching = true;
      draw();
      try {
        found = await invoke<Printer[]>("discover_printers");
      } catch (e) {
        found = [];
        toast(String(e));
      }
      searching = false;
      draw();
    };
}
window.addEventListener("u1-printer-menu", () => {
  menu.hidden = !menu.hidden;
  if (!menu.hidden) draw();
});
document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !(e.target as HTMLElement).closest(".selector")) menu.hidden = true;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") menu.hidden = true;
});
async function remember(ip: string) {
  const name = await invoke<string | null>("printer_name").catch(() => null);
  const known = saved.find((s) => s.ip === ip);
  if (known) known.name = name || known.name;
  else saved.unshift({ ip, name: name || "" });
  store();
}
window.addEventListener("u1-connected", (e) => {
  const ip = String((e as CustomEvent).detail);
  void remember(ip).then(refreshTimelapse);
});
setTimeout(() => {
  const ip = (document.getElementById("ip") as HTMLInputElement | null)?.value;
  if (ip) void remember(ip);
}, 4000);

// ---- Timelapse ----
const row = $("tl-row");
const toggle = $("tl-toggle") as HTMLInputElement;
const list = $("tl-list");
async function refreshTimelapse() {
  try {
    const data = await invoke<any>("timelapse_get");
    toggle.checked = data?.result?.enabled === true;
    const wasHidden = row.hidden;
    row.hidden = false;
    if (wasHidden) window.dispatchEvent(new Event("u1-refit"));
  } catch {
    row.hidden = true;
    list.hidden = true;
  }
}
$("tl-label").textContent = t("timelapse");
$("tl-files").textContent = t("tlVideos");
toggle.onchange = async () => {
  try {
    await invoke("timelapse_set", { enabled: toggle.checked });
  } catch (e) {
    toast(String(e));
    toggle.checked = !toggle.checked;
  }
};
$("tl-files").onclick = async () => {
  if (!list.hidden) {
    list.hidden = true;
    return;
  }
  try {
    const files = await invoke<any[]>("timelapse_files");
    list.innerHTML = files.length
      ? files
          .map(
            (f) =>
              `<button type="button" data-file="${esc(f.path)}"><span>${esc(String(f.path).split("/").pop())}</span><small>${f.modified ? new Date(f.modified * 1000).toLocaleDateString() : ""}</small></button>`,
          )
          .join("")
      : `<p>${t("tlNone")}</p>`;
    list
      .querySelectorAll<HTMLButtonElement>("[data-file]")
      .forEach((b) => (b.onclick = () => void invoke("open_timelapse", { name: b.dataset.file }).catch((e) => toast(String(e)))));
    list.hidden = false;
  } catch (e) {
    toast(t("tlUnavailable"));
  }
};
void refreshTimelapse();
window.addEventListener("u1-language-changed", () => {
  $("tl-label").textContent = t("timelapse");
  $("tl-files").textContent = t("tlVideos");
  document.querySelectorAll<HTMLButtonElement>("[data-snap]").forEach((b) => (b.title = t("snapshot")));
  $("status-detach").title = t("detachCard");
  if (!menu.hidden) draw();
});

// ---- Detachable print-status card ----
const card = document.querySelector<HTMLElement>(".status")!;
const chip = $("status-chip");
$("status-detach").title = t("detachCard");
$("status-detach").onclick = async () => {
  try {
    await invoke("detach_camera", { camera: "status" });
    card.classList.add("hidden-card");
    chip.innerHTML = `<button type="button">${t("current")} · ${t("bringBack")} ↙</button>`;
    chip.querySelector("button")!.onclick = () => void invoke("dock_camera", { camera: "status" }).catch((e) => toast(String(e)));
  } catch (e) {
    toast(String(e));
  }
};
listen<string>("camera-docked", (e) => {
  if (e.payload !== "status") return;
  card.classList.remove("hidden-card");
  chip.innerHTML = "";
});
