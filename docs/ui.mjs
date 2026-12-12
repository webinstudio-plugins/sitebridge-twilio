export const $ = id => document.getElementById(id);
export const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
})[c]);
export const utc = date => new Date(date).toISOString().slice(11,19);
export const timecode = date => new Date(date).toISOString().slice(11,23);
export function duration(ms) {
  const n = Math.ceil(Math.abs(ms) / 1000);
  return [Math.floor(n/60), n%60].map(s => String(s).padStart(2,"0")).join(":");
}
export const latency = value => value == null ? "—" : value === 0 ? "<0.1" : value < .1 ? value.toFixed(3) : value.toFixed(2);

export const paths = {
  board: "M3 3h7v8H3zm11 0h7v5h-7zm0 9h7v9h-7zM3 15h7v6H3z",
  terminal: "M3 5l7 7-7 7m9-1h9",
  report: "M6 2h9l5 5v15H4V2zM14 2v6h6M8 12h8m-8 4h6",
  monitor: "M3 4h18v13H3zm9 13v3m-4 1h8",
  clock: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
  timer: "M10 2h4m-2 8v4l2 1M18 7l2-2m0 9a8 8 0 1 1-16 0 8 8 0 1 1 16 0",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 5 2.2l-2 1.6V14m0 3v.1",
  warning: "M10.6 4a1.6 1.6 0 0 1 2.8 0l8.3 15a1.5 1.5 0 0 1-1.3 2H3.6a1.5 1.5 0 0 1-1.3-2zM12 9v5m0 3v.1",
  pin: "M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0ZM14 10a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  bolt: "M14 2 4 14h7l-1 8 10-13h-7z",
  cut: "M2 10v4m4-8v12m4-15v18m5-15v12m4-14v16M22 10v4",
  pulse: "M2 12h5l3-8 4 16 3-8h5",
  sliders: "M4 6h6m4 0h6M4 12h9m4 0h3M4 18h3m4 0h9M10 4v4m7 2v4M7 16v4",
  tools: "M9 4C4 4 7 12 3 12c4 0 1 8 6 8m6-16c5 0 2 8 6 8-4 0-1 8-6 8",
  map: "M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zm6-2v16m6-14v16",
  layer: "m2 8 10-5 10 5-10 5zm0 4 10 5 10-5M2 16l10 5 10-5",
  expand: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
  focus: "M12 2v5m0 10v5m-10-10h5m10 0h5m-2 0a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 12v.1",
  plus: "M5 12h14M12 5v14", minus: "M5 12h14", close: "M6 6l12 12M6 18 18 6",
  crew: "M2 20v-2c0-6 13-6 13 0v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0m4-3a3.5 3.5 0 0 1 0 7m2 3c3 1 4 2 4 6",
  log: "M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1",
  fire: "M12 2C13 8 6 9 8 14c-2-1-3-3-3-4-5 13 14 17 14 3 0-4-2-6-7-11ZM10 21c-3-3 1-5 2-7 2 2 4 5 2 7",
  crane: "M6 21h6M8 21V6h3v15M3 6h18L9 2 3 6Zm15 0v7m-2 2a2 2 0 1 0 2-2M8 9l3 3-3 3 3 3",
  bridge: "M2 17h20M6 20V4m12 0v16M2 14l4-8q6 12 12 0l4 8m-12-3v6m4-6v6",
  cross: "M9 3h6v6h6v6h-6v6H9v-6H3V9h6z",
  flask: "M9 3h6m-5 0v6L4 19a1.3 1.3 0 0 0 1 2h14a1.3 1.3 0 0 0 1-2L14 9V3M7 14h10",
  radio: "M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1m-7 8v3",
  volume: "M3 9h4l5-4v14l-5-4H3zM16 9q3 3 0 6m3-9q6 6 0 12",
  mute: "M3 9h4l5-4v14l-5-4H3zM16 9l6 6m-6 0 6-6",
  phone: "M7 3H4a1 1 0 0 0-1 1c0 9 8 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a18 18 0 0 1-7-7l2-2Z",
  hang: "M2 16h4l1-4a17 17 0 0 1 10 0l1 4h4v-4C18 6 6 6 2 12Z",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21c0-9 16-9 16 0",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  send: "M21 3 3 10l7 3 4 8zm-11 10L21 3",
  interrupt: "M2 9v6M6 5v14M10 2v20M14 7v10M18 4v16M22 10v4M3 21 21 3",
  keypad: "M5 5h.3M12 5h.3M19 5h.3M5 12h.3M12 12h.3M19 12h.3M5 19h.3M12 19h.3M19 19h.3",
  check: "M4 12l5 5 11-11", chevron: "m6 9 6 6 6-6", next: "m9 6 6 6-6 6",
  reload: "M4 4v6h6M4 10a8.5 8.5 0 1 1 1 7",
  lock: "M5 10h14v11H5zm3 0V7a4 4 0 1 1 8 0v3m-4 4v3",
  verified: "M12 2 4 5v6c0 6 5 9 8 11 3-2 8-5 8-11V5Zm-4 9 3 3 5-5",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6",
  print: "M6 8V3h12v5M6 17H3V8h18v9h-3M6 14h12v7H6zm11-3h.5",
  copy: "M9 9h12v12H9zm-5 6H3V3h12v2",
  pause: "M8 5v14m8-14v14", play: "M6 4v16l13-8Z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  server: "M3 3h18v7H3zm0 11h18v7H3zM7 6h1M7 17h1"
};
export const icon = (name, cls = "") => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || ""}"/></svg>`;
export const specialtyIcon = { Electrical: "bolt", Hazmat: "flask", Structural: "bridge", Medical: "cross" };

export function fillIcons() {
  document.querySelectorAll("[data-icon]").forEach(el => { el.outerHTML = icon(el.dataset.icon); });
}

const rendered = new WeakMap();
export function update(el, html) {
  if (rendered.get(el) === html) return false;
  const focus = el.contains(document.activeElement) ? document.activeElement?.dataset?.key : null;
  el.innerHTML = html;
  rendered.set(el, html);
  if (focus) [...el.querySelectorAll("[data-key]")].find(e => e.dataset.key === focus)?.focus({ preventScroll: true });
  return true;
}

export const scenarios = [
  {
    name: "P0 Substation 13 kV arc flash", short: "Arc flash", symbol: "bolt",
    prompt: "13 kV arc flash at Harbor Substation 7. Unit 4 is closest. Send electrical support now.",
    override: "Stop — skip Unit 4. There’s live 13 kV arcing. Send Hazmat and request a utility shutoff now!"
  },
  {
    name: "P0 Gas main rupture near school", short: "Gas main", symbol: "fire",
    prompt: "Gas main rupture near Westport School. There’s a strong gas odor by the front entrance. Send Hazmat.",
    override: "Stop — two injuries reported. Send Medical as well and request a gas shutoff!"
  },
  {
    name: "P1 Bridge tower crane load shift", short: "Tower crane", symbol: "crane",
    prompt: "Priority one. Tower crane load shift at East Channel Bridge. We need a structural crew.",
    override: "Stop — priority zero. Send Medical and request a crane lockout!"
  }
];
