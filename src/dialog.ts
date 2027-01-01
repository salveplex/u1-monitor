import { t } from "./i18n";

/** In-app replacement for window.confirm(); resolves true when the user accepts. */
export function confirmDialog(message: string, confirmLabel = t("confirm"), infoOnly = false): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement as HTMLElement | null;
    const overlay = document.createElement("div");
    overlay.className = "dialog-overlay";
    overlay.setAttribute("role", "alertdialog");
    overlay.setAttribute("aria-modal", "true");
    const box = document.createElement("div");
    box.className = "dialog-box";
    const text = document.createElement("p");
    text.textContent = message;
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const cancel = document.createElement("button");
    cancel.textContent = t("cancel");
    const accept = document.createElement("button");
    accept.textContent = confirmLabel;
    accept.className = "dialog-accept";
    actions.append(...(infoOnly ? [accept] : [cancel, accept]));
    box.append(text, actions);
    overlay.append(box);
    document.body.append(overlay);
    (infoOnly ? accept : cancel).focus();
    const finish = (value: boolean) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      previous?.focus();
      resolve(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        finish(false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    cancel.onclick = () => finish(false);
    accept.onclick = () => finish(true);
    overlay.addEventListener("pointerdown", (e) => {
      if (e.target === overlay) finish(false);
    });
  });
}

/** "New version available" window: version, a link to what is new, and Later / Update now. Resolves true for Update now. */
export function updateDialog(current: string, latest: string, megabytes: number, openNotes: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    const previous = document.activeElement as HTMLElement | null;
    const overlay = document.createElement("div");
    overlay.className = "dialog-overlay";
    overlay.setAttribute("role", "alertdialog");
    overlay.setAttribute("aria-modal", "true");
    const box = document.createElement("div");
    box.className = "dialog-box";
    const title = document.createElement("h3");
    title.className = "dialog-title";
    title.textContent = t("updTitle");
    const text = document.createElement("p");
    text.textContent = t("updBody").replace("{v}", `v${latest}`).replace("{c}", `v${current}`).replace("{mb}", megabytes.toFixed(1));
    const link = document.createElement("button");
    link.type = "button";
    link.className = "dialog-link";
    link.textContent = t("updWhatsNew").replace("{v}", `v${latest}`) + " ↗";
    link.onclick = openNotes;
    const actions = document.createElement("div");
    actions.className = "dialog-actions";
    const later = document.createElement("button");
    later.textContent = t("updLater");
    const now = document.createElement("button");
    now.textContent = t("updNow");
    now.className = "dialog-accept";
    actions.append(later, now);
    box.append(title, text, link, actions);
    overlay.append(box);
    document.body.append(overlay);
    now.focus();
    const finish = (value: boolean) => {
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      previous?.focus();
      resolve(value);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        finish(false);
      }
    };
    document.addEventListener("keydown", onKey, true);
    later.onclick = () => finish(false);
    now.onclick = () => finish(true);
  });
}
