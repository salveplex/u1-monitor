import { invoke } from "@tauri-apps/api/core";

import { confirmDialog } from "./dialog";
import { t, currentLang, getChosen, setChosen } from "./i18n";
const $ = (id: string) => document.getElementById(id.replace(/^#/, ""))!;
let chosen = getChosen(),
  view = "monitor",
  start = 0,
  jobs: any[] = [];
const toastMessage = (m: string) => window.dispatchEvent(new CustomEvent("u1-toast", { detail: m }));
const jobLabel = (status: string) =>
  t(({ completed: "completeJob", cancelled: "cancelled", in_progress: "inProgress" } as Record<string, string>)[status] || status);
const timed = <T>(promise: Promise<T>) =>
  Promise.race([promise, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("Request timed out")), 10000))]);
(window as any).u1Translate = t;
const nav = document.createElement("div");
nav.className = "view-tabs";
nav.innerHTML = '<button data-view="monitor"></button><button data-view="history"></button><button data-view="statistics"></button>';
document.querySelector(".toolbar")!.before(nav);
const content = document.createElement("section");
content.id = "data-view";
content.className = "data-view";
document.querySelector(".feeds")!.after(content);
const languages = [
  ["auto", "System"],
  ["nb", "Norsk"],
  ["en", "English"],
  ["de", "Deutsch"],
  ["fr", "Français"],
  ["es", "Español"],
];
const selector = document.createElement("div");
selector.id = "language";
selector.className = "language-control";
selector.innerHTML = `<button id="language-trigger" type="button" aria-haspopup="menu" aria-expanded="false"><span></span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></button><div id="language-menu" role="menu">${languages.map(([code, label]) => `<button type="button" role="menuitemradio" data-lang="${code}">${label}</button>`).join("")}</div>`;
document.querySelector(".window")!.prepend(selector);
const trigger = selector.querySelector<HTMLButtonElement>("#language-trigger")!;
const menu = selector.querySelector<HTMLElement>("#language-menu")!;
function syncLanguageMenu() {
  trigger.querySelector("span")!.textContent = languages.find(([code]) => code === chosen)?.[1] || "System";
  menu.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((button) => {
    const selected = button.dataset.lang === chosen;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-checked", String(selected));
  });
}
function closeLanguageMenu() {
  menu.classList.remove("open");
  trigger.setAttribute("aria-expanded", "false");
}
trigger.onclick = () => {
  const open = menu.classList.toggle("open");
  trigger.setAttribute("aria-expanded", String(open));
};
menu.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach(
  (button) =>
    (button.onclick = () => {
      chosen = button.dataset.lang!;
      setChosen(chosen);
      syncLanguageMenu();
      closeLanguageMenu();
      applyLanguage();
      if (view === "history") renderHistory();
      if (view === "statistics") renderStatistics();
    }),
);
document.addEventListener("pointerdown", (event) => {
  if (!selector.contains(event.target as Node)) closeLanguageMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeLanguageMenu();
});
syncLanguageMenu();
function applyLanguage() {
  const set = (selector: string, key: string) => {
    const el = document.querySelector(selector);
    if (el) el.textContent = t(key);
  };
  document.documentElement.lang = currentLang();
  nav.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => (b.textContent = t(b.dataset.view!)));
  set(".heading small", "eye");
  set(".heading h1", "live");
  set(".tagline small", "current");
  set("#miniview", "mini");
  document.querySelectorAll(".metrics small").forEach((el, i) => (el.textContent = t(["remaining", "layer", "finish"][i])));
  for (const id of ["built", "screen", "usb"]) {
    set(`#card-${id} .caption span:first-child`, id);
    const button = document.querySelector(`[data-toggle="${id}"]`);
    button?.setAttribute("title", t(id));
  }
  set("#pause", (document.querySelector("#pause") as HTMLElement)?.dataset.paused === "true" ? "resume" : "pause");
  set("footer span:first-child", "local");
  set("footer span:last-child", "preview");
  const speed = document.querySelector("#speed");
  if (speed?.firstChild) speed.firstChild.textContent = "◴  " + t("speed") + " ";
  const speedLabel = document.querySelector(".speedpanel label");
  if (speedLabel?.firstChild) speedLabel.firstChild.textContent = t("printSpeed") + " ";
  set("#apply-speed", "applySpeed");
  window.dispatchEvent(new Event("u1-language-changed"));
}
applyLanguage();
nav.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => (b.onclick = () => show(b.dataset.view!)));
function show(next: string) {
  view = next;
  nav.querySelectorAll("button").forEach((b) => b.classList.toggle("active", (b as HTMLButtonElement).dataset.view === view));
  document.querySelector(".heading")!.classList.toggle("view-hidden", view !== "monitor");
  document.querySelector(".feeds")!.classList.toggle("view-hidden", view !== "monitor");
  document.querySelector(".status")!.classList.toggle("view-hidden", view !== "monitor");
  document.querySelector(".detached-chips")?.classList.toggle("view-hidden", view !== "monitor");
  content.classList.toggle("open", view !== "monitor");
  if (view === "history") renderHistory();
  if (view === "statistics") renderStatistics();
}
show("monitor");
window.dispatchEvent(new Event("u1-layout-ready"));
function esc(value: any) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
function formatDate(epoch: number) {
  return epoch ? new Date(epoch * 1000).toLocaleString(currentLang() === "nb" ? "nb-NO" : currentLang()) : "—";
}
function duration(sec: number) {
  if (!sec) return "—";
  const h = Math.floor(sec / 3600),
    m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m`;
}
async function renderHistory() {
  content.innerHTML = `<div class="data-heading"><div><small>${t("recent")}</small><h2>${t("history")}</h2></div><span id="history-count"></span></div><div id="history-list" class="history-list">…</div><div class="pagination"><button id="prev">${t("previous")}</button><span>${start + 1}–${start + 20}</span><button id="next">${t("next")}</button></div>`;
  try {
    const data: any = await timed(invoke("history", { start }));
    jobs = data?.result?.jobs || [];
    $("#history-count").textContent = String(data?.result?.count ?? "");
    $("#history-list").innerHTML = jobs.length
      ? jobs
          .map(
            (job, i) =>
              `<article class="history-row" data-index="${i}"><div class="history-thumb"><img id="thumb-${i}" alt=""></div><div class="history-body"><strong>${esc(job.filename)}</strong><small>${formatDate(job.start_time)} · ${duration(job.print_duration || job.total_duration)}</small><span class="job-state">${esc(jobLabel(job.status))}</span></div><span class="row-arrow">›</span></article>`,
          )
          .join("")
      : `<p>${t("loaded")}</p>`;
    document.querySelectorAll<HTMLElement>(".history-row").forEach((row) => (row.onclick = () => showJob(Number(row.dataset.index))));
    jobs.forEach(async (job, i) => {
      try {
        const src = await invoke<string | null>("thumbnail", { filename: job.filename });
        if (src && document.getElementById(`thumb-${i}`)) ($("#thumb-" + i) as HTMLImageElement).src = src;
      } catch {}
    });
  } catch (e) {
    $("#history-list").textContent = String(e);
  }
  $("#prev").onclick = () => {
    start = Math.max(0, start - 20);
    renderHistory();
  };
  $("#next").onclick = () => {
    if (jobs.length === 20) {
      start += 20;
      renderHistory();
    }
  };
}
function showJob(index: number) {
  const j = jobs[index];
  if (!j) return;
  const src = ($("#thumb-" + index) as HTMLImageElement).src;
  const overlay = document.createElement("div");
  overlay.className = "job-overlay";
  overlay.innerHTML = `<div class="job-detail"><button class="detail-close">✕</button><div class="detail-image">${src ? `<img src="${src}" alt="">` : ""}</div><h2>${esc(j.filename)}</h2><div class="detail-grid"><span>${t("started")}</span><b>${formatDate(j.start_time)}</b><span>${t("duration")}</span><b>${duration(j.print_duration || j.total_duration)}</b><span>${t("result")}</span><b>${esc(jobLabel(j.status))}</b><span>${t("estimate")}</span><b>${duration(j.metadata?.estimated_time)}</b></div><div class="detail-actions"><button data-action="reprint">${t("reprint")}</button><button data-action="delete">${t("remove")}</button></div></div>`;
  document.body.append(overlay);
  overlay.querySelector(".detail-close")!.addEventListener("click", () => overlay.remove());
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) overlay.remove();
  });
  overlay.querySelectorAll<HTMLButtonElement>("[data-action]").forEach(
    (b) =>
      (b.onclick = async () => {
        const action = b.dataset.action!,
          question = action === "delete" ? t("yesDelete") : t("yesPrint");
        if (!(await confirmDialog(question))) return;
        try {
          await invoke("history_action", { action, value: action === "delete" ? j.job_id : j.filename });
          overlay.remove();
          renderHistory();
        } catch (e) {
          toastMessage(String(e));
        }
      }),
  );
}
async function renderStatistics() {
  content.innerHTML = `<div class="data-heading"><div><small>${t("jobs")}</small><h2>${t("statistics")}</h2></div></div><div id="stat-content">…</div>`;
  try {
    const data: any = await timed(invoke("history_totals"));
    const j = data?.result?.job_totals || {};
    $("#stat-content").innerHTML =
      `<div class="stat-grid"><article><small>${t("total")}</small><strong>${Math.round(j.total_jobs || 0).toLocaleString()}</strong></article><article><small>${t("time")}</small><strong>${Math.round((j.total_print_time || 0) / 3600).toLocaleString()} h</strong></article><article><small>${t("filament")}</small><strong>${((j.total_filament_used || 0) / 1000).toFixed(0)} m</strong></article><article><small>${t("longest")}</small><strong>${duration(j.longest_print)}</strong></article></div>`;
  } catch (e) {
    $("#stat-content").textContent = String(e);
  }
}
import "./menu";
import "./shots";
import "./extras";
