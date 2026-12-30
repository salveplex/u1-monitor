import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeCamera } from "./camera";
import { tempsHtml } from "./temps";
import { confirmDialog } from "./dialog";
import { t as tr } from "./i18n";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";

if (new URLSearchParams(location.search).has("detached")) {
  if (new URLSearchParams(location.search).get("detached") === "status") import("./statuswin");
  else import("./detached");
} else {
  type Camera = "built" | "screen" | "usb";
  const win = getCurrentWindow();
  const $ = (id: string) => document.getElementById(id)!;
  const cameras: Camera[] = ["built", "screen", "usb"];
  const names: Record<Camera, string> = { built: "Built-in camera", screen: "Printer screen", usb: "USB camera" };
  const visible: Record<Camera, boolean> = { built: true, screen: true, usb: true };
  const last: Record<Camera, number> = { built: 0, screen: 0, usb: 0 };
  let ip = localStorage.getItem("u1-ip") || "10.0.0.16",
    state = "standby",
    pinned = false,
    fullscreen: Camera | null = null,
    screenBusy = false;
  const glyph = (x: string) => (({ built: "◎", screen: "▣", usb: "◉" }) as Record<string, string>)[x] || x;
  $("app").innerHTML =
    `<div class="shell"><header id="drag"><div class="brand"><span class="logo">U<span>1</span></span><div><b>U1 Monitor</b><small>v3.0.2</small></div></div><div class="window"><button id="theme" title="Theme">◐</button><button id="pin" title="Keep on top" aria-label="Keep on top" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3h8l-1.5 5 2.5 3v2H7v-2l2.5-3L8 3Zm4 10v8"/></svg></button><button id="min" title="Minimize">—</button><button id="close" title="Close">✕</button></div></header><main><div class="toolbar"><div class="selector"><i></i><span>SNAPMAKER U1</span><input id="ip" aria-label="Printer IP address" value="${ip}"><button id="connect" title="Connect">⌄</button></div><div class="switches">${cameras.map((id) => `<button data-toggle="${id}" class="selected" title="${names[id]}">${glyph(id)}</button>`).join("")}</div></div><div class="heading"><div><small>YOUR PRINT, AT A GLANCE</small><h1>Live workspace</h1></div><span id="connection" class="connection">● Connecting</span></div><div class="feeds">${cameras.map((id, index) => `<article id="card-${id}" class="feed ${index === 0 ? "primary" : ""}"><div class="imagebox"><img id="image-${id}" alt="${names[id]}"><span class="placeholder" id="placeholder-${id}">${glyph(id)}<br>Waiting for video</span><span class="live"><i></i>${id === "screen" ? "INTERACTIVE" : "LIVE"}</span><button class="expand" data-expand="${id}" title="Enlarge">⛶</button></div><div class="caption"><span>${names[id]}</span><span id="feed-${id}">Connecting</span></div></article>`).join("")}</div><section class="status"><div class="statushead"><div><div class="tagline"><small>CURRENT PRINT</small><span id="state">CONNECTING</span></div><h2 id="job">Waiting for printer</h2></div><strong id="percent">—</strong><button id="status-detach" class="status-detach" type="button" title="Detach print status">⇗</button></div><div class="track"><i id="progress"></i></div><div class="metrics"><div><small>TIME LEFT</small><b id="remaining">—</b></div><div><small>LAYER</small><b id="layer">—</b></div><div><small>EST. FINISH</small><b id="finish">—</b></div></div><div class="actions"><button id="pause" class="mainaction">Ⅱ&nbsp; Pause</button><button id="speed">◴&nbsp; Speed <span id="speed-value">100%</span></button><button id="stop" title="Stop print">■</button></div><div id="speed-panel" class="speedpanel"><label>Print speed <strong id="speed-readout">100%</strong></label><input id="speed-range" type="range" min="10" max="200" value="100"><button id="apply-speed">Apply speed</button></div><div id="temps" class="temperature-strip" aria-label="Temperatures"></div><div id="tl-row" class="timelapse-row" hidden><label class="tl-switch"><input type="checkbox" id="tl-toggle"><span id="tl-label">Timelapse</span></label><button id="tl-files" type="button">Videos</button></div><div id="tl-list" class="tl-list" hidden></div></section><div id="status-chip" class="detached-chips"></div><footer><span>LOCAL CONNECTION</span><span>U1 MONITOR v3.0.2</span></footer></main></div><div class="lightbox" id="lightbox"><button id="lightbox-close">✕</button><b id="lightbox-title"></b><img id="lightbox-image" alt="Enlarged video"></div><div class="toast" id="toast"></div>`;
  const detachedFeeds = new Set<Camera>();
  const scaleValues: Record<Camera, number> = { built: 1, screen: 1, usb: 1 };
  for (const id of cameras) {
    const viewport = $(`card-${id}`).querySelector(".imagebox")!;
    viewport.insertAdjacentHTML(
      "beforeend",
      `<div class="camera-tools"><button data-size="${id}" title="Video size">1×</button><button data-snap="${id}" class="snap" title="Save snapshot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg></button><button data-detach="${id}" title="Detach video">⇗</button></div><div class="size-popover" id="size-${id}"><div class="size-presets">${[0.5, 1, 1.5, 2].map((n) => `<button data-preset="${id}" data-value="${n}">${n}×</button>`).join("")}<button data-fullsize="${id}">Full</button></div><input type="range" min="0.5" max="2" step="0.05" value="1" data-slider="${id}"><span id="size-label-${id}">1×</span></div>`,
    );
  }
  const chips = document.createElement("div");
  chips.id = "detached-chips";
  chips.className = "detached-chips";
  document.querySelector(".feeds")!.after(chips);
  function applyScale(id: Camera, value: number) {
    scaleValues[id] = value;
    const card = $(`card-${id}`);
    card.style.setProperty("--feed-scale", String(value));
    card.classList.toggle("expanded-feed", value > 1.2 && id !== "built");
    $(`size-label-${id}`).textContent = `${Number(value.toFixed(2))}×`;
    document.querySelector<HTMLButtonElement>(`[data-size="${id}"]`)!.textContent = `${Number(value.toFixed(1))}×`;
  }
  function redrawChips() {
    chips.innerHTML = [...detachedFeeds].map((id) => `<button data-dock="${id}">${tr(id)} · ${tr("bringBack")} ↙</button>`).join("");
    chips
      .querySelectorAll<HTMLButtonElement>("[data-dock]")
      .forEach((button) => (button.onclick = () => invoke("dock_camera", { camera: button.dataset.dock }).catch((e) => toast(String(e)))));
  }
  document.querySelectorAll<HTMLButtonElement>("[data-size]").forEach(
    (button) =>
      (button.onclick = () => {
        const panel = $(`size-${button.dataset.size}`);
        document.querySelectorAll(".size-popover").forEach((p) => {
          if (p !== panel) p.classList.remove("open");
        });
        panel.classList.toggle("open");
      }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach(
    (button) =>
      (button.onclick = () => {
        const id = button.dataset.preset as Camera;
        const value = Number(button.dataset.value);
        applyScale(id, value);
        (document.querySelector(`[data-slider="${id}"]`) as HTMLInputElement).value = String(value);
      }),
  );
  document
    .querySelectorAll<HTMLInputElement>("[data-slider]")
    .forEach((slider) => (slider.oninput = () => applyScale(slider.dataset.slider as Camera, Number(slider.value))));
  document
    .querySelectorAll<HTMLButtonElement>("[data-fullsize]")
    .forEach((button) => (button.onclick = () => openFull(button.dataset.fullsize as Camera)));
  document.querySelectorAll<HTMLButtonElement>("[data-detach]").forEach(
    (button) =>
      (button.onclick = async () => {
        const id = button.dataset.detach as Camera;
        try {
          await invoke("detach_camera", { camera: id });
          detachedFeeds.add(id);
          $(`card-${id}`).classList.add("hidden-card");
          redrawChips();
        } catch (e) {
          toast(String(e));
        }
      }),
  );
  listen<Camera>("camera-docked", (e) => {
    const id = e.payload;
    if (!cameras.includes(id)) return;
    detachedFeeds.delete(id);
    $(`card-${id}`).classList.toggle("hidden-card", !visible[id]);
    redrawChips();
  });
  function openFull(id: Camera) {
    fullscreen = id;
    $("lightbox-title").textContent = names[id];
    ($("lightbox-image") as HTMLImageElement).src = ($(`image-${id}`) as HTMLImageElement).src;
    $("lightbox").classList.add("open");
  }
  function toast(message: string, onClick?: () => void) {
    const el = $("toast");
    el.textContent = message;
    el.onclick = onClick
      ? () => {
          onClick();
          el.classList.remove("show");
        }
      : null;
    el.classList.toggle("clickable", !!onClick);
    el.classList.add("show");
    setTimeout(() => el.classList.remove("show"), onClick ? 7000 : 3500);
  }
  function setImage(id: Camera, src: string) {
    last[id] = Date.now();
    ($(`image-${id}`) as HTMLImageElement).src = src;
    $(`placeholder-${id}`).classList.add("hidden");
    $(`feed-${id}`).textContent = tr("connected");
    if (fullscreen === id) ($("lightbox-image") as HTMLImageElement).src = src;
  }
  window.addEventListener("u1-toast", (e) => {
    const d = (e as CustomEvent).detail;
    if (typeof d === "string") toast(d);
    else toast(String(d.message), d.onClick);
  });
  document
    .querySelector(".window")!
    .insertAdjacentHTML("afterbegin", '<button id="miniview" type="button" title="Show only the three cameras">Minivisning</button>');
  $("miniview").onclick = async () => {
    try {
      for (const camera of detachedFeeds) await invoke("dock_camera", { camera });
      const top = Math.max(12, Math.min(48, (window.screen.availHeight - 680) / 2));
      for (const [index, camera] of cameras.entries()) {
        await invoke("open_mini_camera", { camera, index, right: window.screen.availWidth, top, bottom: window.screen.availHeight });
      }
      await win.hide();
    } catch (e) {
      toast(String(e));
    }
  };
  // Grow the window (never shrink it) until the Monitor view fits without scrolling.
  let keepSavedSize = false;
  async function fitHeight() {
    if (keepSavedSize) return;
    const area = document.querySelector("main");
    if (!area || document.querySelector(".feeds")?.classList.contains("view-hidden")) return;
    const extra = area.scrollHeight - area.clientHeight;
    if (extra <= 2) return;
    const scale = window.devicePixelRatio;
    const size = await win.innerSize();
    const current = size.height / scale;
    const target = Math.min(window.screen.availHeight - 20, current + extra + 2);
    if (target > current + 1) await win.setSize(new LogicalSize(size.width / scale, target));
  }
  window.addEventListener(
    "u1-layout-ready",
    async () => {
      // A window that was put back where and how the user left it keeps that size.
      keepSavedSize = await invoke<boolean>("window_restored", { label: "main" }).catch(() => false);
      if (keepSavedSize) return;
      const target = Math.max(540, Math.min(880, window.screen.availHeight - 20));
      const size = await win.innerSize();
      await win.setSize(new LogicalSize(size.width / window.devicePixelRatio, target));
      setTimeout(fitHeight, 400);
    },
    { once: true },
  );
  window.addEventListener("u1-refit", () => setTimeout(fitHeight, 150));
  function dur(seconds: number) {
    if (!seconds || !Number.isFinite(seconds)) return "—";
    const h = Math.floor(seconds / 3600),
      m = Math.floor((seconds % 3600) / 60);
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
  }
  let estimateKey = "",
    estimateSeconds = 0,
    estimateAttempt = 0;
  async function refreshEstimate(filename: string) {
    if (!filename) {
      estimateKey = "";
      estimateSeconds = 0;
      return;
    }
    const key = `${ip}/${filename}`;
    if (key === estimateKey && (estimateSeconds > 0 || Date.now() - estimateAttempt < 30000)) return;
    estimateKey = key;
    estimateSeconds = 0;
    estimateAttempt = Date.now();
    try {
      const seconds = await invoke<number | null>("job_estimate", { filename });
      if (estimateKey === key) {
        estimateSeconds = Number(seconds) || 0;
        poll();
      }
    } catch {
      /* Display no estimate when file metadata is unavailable. */
    }
  }
  function update(data: any) {
    const s = data?.result?.status;
    if (!s) return;
    const p = s.print_stats || {};
    state = p.state || "standby";
    const active = state === "printing" || state === "paused";
    const pct = active ? Math.round(Math.max(0, Math.min(1, s.display_status?.progress || 0)) * 100) : 0;
    $("connection").textContent = "● " + tr("connected");
    $("connection").classList.add("connected");
    $("state").textContent = tr(active ? state : state === "complete" ? "complete" : "ready");
    $("job").textContent = p.filename || tr("noPrint");
    $("percent").textContent = active ? `${pct}%` : "—";
    $("progress").style.width = `${pct}%`;
    void refreshEstimate(active ? String(p.filename || "") : "");
    const elapsed = Number(p.print_duration || 0);
    const remain = active && estimateSeconds > elapsed ? estimateSeconds - elapsed : 0;
    $("remaining").textContent = active ? dur(remain) : "—";
    $("layer").textContent = active ? `${p.info?.current_layer ?? "—"} / ${p.info?.total_layer ?? "—"}` : "—";
    $("finish").textContent =
      active && remain ? new Date(Date.now() + remain * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
    $("pause").textContent = state === "paused" ? "▶  " + tr("resume") : "Ⅱ  " + tr("pause");
    for (const id of ["pause", "speed", "stop"]) ($(`${id}`) as HTMLButtonElement).disabled = !active;
    const speed = Math.round(Number(s.gcode_move?.speed_factor || 1) * 100);
    $("speed-value").textContent = `${speed}%`;
    ($("speed-range") as HTMLInputElement).value = String(speed);
    $("speed-readout").textContent = `${speed}%`;
    renderTemps(s);
  }
  function renderTemps(status: any) {
    $("temps").innerHTML = tempsHtml(status, tr);
  }
  async function poll() {
    try {
      update(await invoke("status"));
    } catch {
      $("connection").textContent = "● " + tr("reconnecting");
      $("connection").classList.remove("connected");
    }
  }
  async function pollScreen() {
    if (screenBusy || !visible.screen) return;
    screenBusy = true;
    try {
      setImage("screen", await invoke<string>("snapshot"));
    } catch {
      $("feed-screen").textContent = tr("reconnecting");
    } finally {
      screenBusy = false;
    }
  }
  for (const id of ["built", "usb"] as const) {
    subscribeCamera(id, (url) => {
      if (visible[id]) setImage(id, url);
    }).catch((e) => toast(String(e)));
  }
  invoke("set_printer", { ip })
    .then(() => {
      poll();
      pollScreen();
    })
    .catch((e) => toast(String(e)));
  setInterval(poll, 2000);
  setInterval(pollScreen, 700);
  setInterval(() => {
    for (const id of ["built", "usb"] as Camera[])
      if (last[id] && Date.now() - last[id] > 7000) $(`feed-${id}`).textContent = tr("reconnecting");
  }, 1000);
  $("drag").addEventListener("pointerdown", (e) => {
    if (!(e.target as HTMLElement).closest("button")) win.startDragging();
  });
  $("min").onclick = () => win.minimize();
  $("close").onclick = () => win.close();
  $("pin").onclick = async () => {
    pinned = !pinned;
    await win.setAlwaysOnTop(pinned);
    $("pin").classList.toggle("selected", pinned);
    $("pin").setAttribute("aria-pressed", String(pinned));
    $("pin").title = pinned ? "Unpin" : "Keep on top";
  };
  const system = window.matchMedia("(prefers-color-scheme: light)");
  let theme = localStorage.getItem("u1-theme") || "system";
  function applyTheme() {
    document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "light" : "dark") : theme;
    $("theme").title = `Theme: ${theme}`;
  }
  applyTheme();
  system.addEventListener("change", applyTheme);
  $("theme").onclick = () => {
    theme = theme === "system" ? "dark" : theme === "dark" ? "light" : "system";
    localStorage.setItem("u1-theme", theme);
    applyTheme();
    toast(`Theme: ${theme}`);
  };
  async function connect() {
    try {
      const next = ($("ip") as HTMLInputElement).value.trim();
      await invoke("set_printer", { ip: next });
      ip = next;
      localStorage.setItem("u1-ip", ip);
      await poll();
      toast(`Connected to ${ip}`);
      window.dispatchEvent(new CustomEvent("u1-connected", { detail: ip }));
    } catch (e) {
      toast(String(e));
    }
  }
  $("connect").onclick = () => window.dispatchEvent(new Event("u1-printer-menu"));
  window.addEventListener("u1-connect-ip", (e) => {
    ($("ip") as HTMLInputElement).value = String((e as CustomEvent).detail);
    void connect();
  });
  ($("ip") as HTMLInputElement).onkeydown = (e) => {
    if (e.key === "Enter") connect();
  };
  document.querySelectorAll<HTMLButtonElement>("[data-toggle]").forEach(
    (b) =>
      (b.onclick = () => {
        const id = b.dataset.toggle as Camera;
        visible[id] = !visible[id];
        b.classList.toggle("selected", visible[id]);
        $(`card-${id}`).classList.toggle("hidden-card", !visible[id]);
      }),
  );
  document.querySelectorAll<HTMLButtonElement>("[data-expand]").forEach(
    (b) =>
      (b.onclick = () => {
        fullscreen = b.dataset.expand as Camera;
        $("lightbox-title").textContent = names[fullscreen];
        ($("lightbox-image") as HTMLImageElement).src = ($(`image-${fullscreen}`) as HTMLImageElement).src;
        $("lightbox").classList.add("open");
      }),
  );
  function closeFull() {
    fullscreen = null;
    $("lightbox").classList.remove("open");
  }
  $("lightbox-close").onclick = closeFull;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeFull();
  });
  async function command(action: string, speed?: number) {
    try {
      await invoke("control", { action, speed });
      await poll();
      toast(action === "speed" ? `Speed set to ${speed}%` : `Command sent: ${action}`);
    } catch (e) {
      toast(String(e));
    }
  }
  $("pause").onclick = () => command(state === "paused" ? "resume" : "pause");
  $("stop").onclick = async () => {
    if (await confirmDialog(tr("stopPrint"))) command("stop");
  };
  $("speed").onclick = () => $("speed-panel").classList.toggle("open");
  ($("speed-range") as HTMLInputElement).oninput = () => {
    $("speed-readout").textContent = ($("speed-range") as HTMLInputElement).value + "%";
  };
  $("apply-speed").onclick = () => {
    command("speed", Number(($("speed-range") as HTMLInputElement).value));
    $("speed-panel").classList.remove("open");
  };
  $("image-screen").addEventListener("pointerdown", (e) => {
    const img = $("image-screen") as HTMLImageElement,
      r = img.getBoundingClientRect();
    if (!img.naturalWidth) return;
    const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    const x = Math.floor((e.clientX - r.left - (r.width - img.naturalWidth * scale) / 2) / scale),
      y = Math.floor((e.clientY - r.top - (r.height - img.naturalHeight * scale) / 2) / scale);
    if (x >= 0 && y >= 0 && x < img.naturalWidth && y < img.naturalHeight) {
      invoke("screen_touch", { x, y, action: "down" }).catch(() => {});
      invoke("screen_touch", { x, y, action: "up" }).catch(() => {});
    }
  });
  import("./features");
}
