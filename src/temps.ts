export function tempsHtml(status: any, tr: (key: string) => string): string {
  const config = status.print_task_config || {};
  const activeKey = String(status.toolhead?.extruder || "");
  const heaters = ["extruder", "extruder1", "extruder2", "extruder3", "heater_bed"];
  return heaters
    .map((key, i) => {
      const heater = status[key] || {};
      const current = Math.round(Number(heater.temperature || 0));
      const target = Math.round(Number(heater.target || 0));
      const loaded = i < 4 && config.filament_exist?.[i] === true && config.filament_type?.[i] !== "NONE";
      const material = loaded
        ? String(config.filament_type?.[i] || "")
            .replace(/[^\w.+-]/g, "")
            .slice(0, 12)
        : "";
      const rgba = loaded ? String(config.filament_color_rgba?.[i] || "") : "";
      const color = /^[\da-f]{6}(?:[\da-f]{2})?$/i.test(rgba) ? `#${rgba.slice(0, 6)}` : null;
      let style = "";
      if (color) {
        const rgb = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16) / 255);
        const luminance = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        const lightness = 0.2126 * luminance[0] + 0.7152 * luminance[1] + 0.0722 * luminance[2];
        style = ` style="--temp-color:${color};--temp-ink:${lightness > 0.3 ? "#17202c" : "#fff"}"`;
      }
      const name = i === 4 ? tr("bed") : `${tr("nozzle")} ${i + 1}`;
      return `<div class="temp-card${color ? " has-filament" : ""}${i < 4 && key === activeKey ? " active-nozzle" : ""}"${style}><span>${name}</span><div class="temp-reading"><b>${current}°</b>${target > 0 ? `<small>/${target}°</small>` : ""}</div>${material ? `<em>${material}</em>` : ""}</div>`;
    })
    .join("");
}
