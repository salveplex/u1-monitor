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
