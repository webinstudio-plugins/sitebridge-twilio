import { ZONES, routeFor, positionOnRoute } from "./incident-store.mjs";
import { $, esc, paths, specialtyIcon, duration, update } from "./ui.mjs";

const river = "M545 -110C540 -5 606 27 644 84S684 185 651 235Q589 318 608 432L613 530H717Q681 344 737 273C796 199 759 93 700 31Q629 -40 659 -110Z";
const waterfront = "M-250 420 83 409 110 390 155 390 180 403 243 395 283 361 368 361 398 397 520 397 535 370 683 369 979 389 1250 440V680H-250Z";
const avenues = [
  "M-100 30H433L518 78H637L795 51H1100",
  "M-100 108H324L359 150H466L534 188H721L788 104H1100",
  "M-100 255H84L187 200H362L415 238H550L636 263H1100",
  "M-80 312H165L271 282H386L427 309H612L731 315H1100",
  "M-80 362H233L278 343H389L413 361H572L606 345",
  "M87 -100V149L117 177V296L82 367V490",
  "M186 -110V201L165 257V470",
  "M280 -60V158L297 199V282L270 336V411",
  "M372 -60V122L387 149V281L376 310V370",
  "M466 -80V85L480 108V207L510 240V310L474 367V391",
  "M561 82V132L533 187V282L565 311V410",
  "M804 -150V53L789 105V236L763 263V444",
  "M915 -100V117L848 185V379"
];

function basemap() {
  // Seeded lots and service roads keep every capture and every call on one
  // stable diagram. All street names, unit bases and sites are illustrative.
  let seed = 7741;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const blocks = [];
  for (const [x,y,cols,rows,angle,dense] of [
    [-240,-190,10,10,0,true], [196,-155,9,7,0,false], [319,155,7,6,0,false],
    [739,-148,12,10,0,true], [-80,287,11,5,-15,true], [15,166,5,4,-28,false],
    [425,-68,5,2,31,true], [963,122,6,6,-42,false]
  ]) {
    const lots = [];
    for (let i=0; i<cols; i++) for (let j=0; j<rows; j++) {
      const dx = i*62, dy = j*46;
      lots.push(`<rect x="${dx}" y="${dy}" width="58" height="42" rx="2" fill="#171f27" stroke="#2b3540" stroke-width=".8"/>`);
      const size = dense ? 3 : 2;
      for (let k=0; k<size; k++) for (let m=0; m<2; m++) {
        if (rand() < .16) continue;
        const wide = 51 / size;
        const w = (wide - 2 - rand()*5).toFixed(1), h = (16 - rand()*8).toFixed(1);
        lots.push(`<rect x="${dx+4+wide*k}" y="${dy+4+m*18}" width="${w}" height="${h}" rx=".7" fill="${rand() < .4 ? "#28333d" : "#222c35"}" stroke="#303c48" stroke-width=".6"/>`);
      }
    }
    blocks.push(`<g transform="translate(${x} ${y}) rotate(${angle})">${lots.join("")}</g>`);
  }
  function tanks(x,y,angle=0) {
    return `<g transform="translate(${x} ${y}) rotate(${angle})" stroke="#465362" stroke-width="1" fill="#26303b"><rect width="81" height="50" x="-14" y="-14" rx="3" fill="#1b222a"/>${Array.from({length:6},(_,i)=>`<circle r="9.2" cx="${i%3*26}" cy="${Math.floor(i/3)*22}"/><circle r="6.5" cx="${i%3*26}" cy="${Math.floor(i/3)*22}" fill="#313d47"/>`).join("")}</g>`;
  }
  function road(d,w,bright=false) {
    return `<path d="${d}" stroke="#12191f" stroke-width="${w+3}"/><path d="${d}" stroke="${bright?"#53606b":"#414e5a"}" stroke-width="${w}"/><path d="${d}" stroke="${bright?"#35414d":"#2c3741"}" stroke-width="${w-2}"/>${bright?`<path d="${d}" stroke="#687480" stroke-width=".85" stroke-dasharray="6 5"/>`:""}`;
  }
  const bypass = "M-130 192H4C87 192 116 73 226 73H329C418 73 419 16 500 16H712C776 16 844 143 979 138H1190";
  const shore = "M499 -115V-9C499 63 625 54 625 152Q625 215 591 255T575 341L561 426";
  const rail = "M-200 380L80 300 165 288 283 248H406Q441 248 441 211L441 123Q441 92 465 92H578L624 125";
  const water = river+waterfront;
  return `<defs>
    <pattern id="grid" x="0" y="0" width="92" height="84" patternUnits="userSpaceOnUse"><path d="M0 84V0H92" stroke="#a6bbd4" opacity=".18" fill="none"/><path d="M0 4V0H4M88 0h4v4M0 80v4h4M88 84h4v-4" fill="none" stroke="#91a3b8" stroke-width="1.3" opacity=".5"/></pattern>
    <pattern id="waves" width="42" height="17" patternUnits="userSpaceOnUse"><path d="M4 1h8m9 9h15" stroke="#2c596e" stroke-width=".9" opacity=".46"/></pattern>
    <pattern id="yard" width="17" height="25" patternUnits="userSpaceOnUse"><rect width="11" height="20" fill="#303942" stroke="#49535d"/><path d="M0 4h11M0 15h11" stroke="#55606a" stroke-width=".7"/></pattern>
    <radialGradient id="vignette"><stop offset="55%" stop-color="#030b13" stop-opacity="0"/><stop offset="100%" stop-color="#050a0e" stop-opacity=".30"/></radialGradient>
  </defs>
  <rect x="-240" y="-195" width="1490" height="865" fill="#19232b"/>
  ${blocks.join("")}
  <g stroke="#2f4740" fill="#1b302e">
    <path d="M86 212 175 176 166 264 106 283Z"/><path d="M328 12 351 -53H458L438 -12 402 36Z"/>
    <path d="M795 278H837V350H786Z"/><path d="M301 205H363L393 237H301Z"/>
  </g>
  ${tanks(214,125)}${tanks(831,213,-10)}${tanks(402,318)}${tanks(93,19)}
  <g fill="#112f40" stroke="#395767" stroke-width="3"><path d="${river}"/><path d="${waterfront}"/></g>
  <path d="${water}" fill="url(#waves)"/>
  <g stroke="#46505a" fill="#29333e"><path d="M280 351h16v51h-16zm25 0h14v44h-14zm25 0h14v51h-14zm25 0h14v44h-14zM530 386h78v12h-78zm25-28h48v12h-48z"/></g>
  <rect x="486" y="115" width="108" height="105" rx="3" fill="url(#yard)" stroke="#61717b"/>
  <g fill="none" stroke-linejoin="round">
    ${avenues.map(d=>road(d,5)).join("")}
    <path d="${rail}" stroke="#62717c" stroke-width="6" stroke-dasharray="1 3"/>
    <path d="${rail}" stroke="#111820" stroke-width="3"/>
    ${road(bypass,11,true)}${road(shore,9,true)}
    ${road("M-200 129L-35 251Q74 332 169 240L216 206Q237 188 276 188H910L1015 226",11,true)}
    <path d="M641 179H780M641 197H780" stroke="#84909a" stroke-width="1.4"/>
    <path d="M649 177v22m12-22v22m93-22v22m12-22v22" stroke="#54636c" stroke-width="3"/>
  </g>
  <rect x="-240" y="-195" width="1490" height="865" fill="url(#grid)"/>
  <g class="cartography" fill="#8a98a4" font-size="11" letter-spacing="2.6" text-anchor="middle">
    <text x="212" y="50">NORTH YARD</text>
    <text x="86" y="216" transform="rotate(-26 86 216)">WESTPORT</text>
    <text x="434" y="282">SOUTH WORKS</text>
    <text x="847" y="166">EAST BANK</text>
    <text x="696" y="325" fill="#6894a8" transform="rotate(-68 696 325)">EAST CHANNEL</text>
    <text x="486" y="384">PORT MASON</text>
    <text x="342" y="181" font-size="9" letter-spacing="1.4">HARBOR RD</text>
    <text x="370" y="61" font-size="9" letter-spacing="1.4" transform="rotate(-15 370 61)">NORTH LOOP</text>
  </g>
  <g font-size="10" fill="#adb8c6" class="cartography" text-anchor="middle">
    <rect x="49" y="166" width="24" height="16" rx="3" stroke="#667482" fill="#2a3643"/><text x="61" y="178">17</text>
    <rect x="580" y="244" width="24" height="16" rx="3" stroke="#667482" fill="#2a3643"/><text x="592" y="256">04</text>
    <rect x="802" y="181" width="24" height="16" rx="3" stroke="#667482" fill="#2a3643"/><text x="814" y="193">12</text>
  </g>
  <rect x="-100" y="-60" width="1120" height="550" fill="url(#vignette)" pointer-events="none"/>`;
}

export function sectorMap() {
  const svg = $("diagram");
  svg.innerHTML = basemap() + '<g id="routes"></g><g id="beacons"></g><g id="units"></g>';
  let level = 0, center = [460,210], layers = true, selected = null, state, focusId, now;
  let drag;
  function viewport() {
    const ratio = svg.clientWidth / svg.clientHeight || 2.19;
    const scale = Math.pow(1.42, level);
    const w = Math.max(920, 400*ratio) / scale, h = w / ratio;
    const x = w >= 1080 ? 460 : Math.min(1000 - w/2, Math.max(-80 + w/2,center[0]));
    const y = h >= 590 ? 210 : Math.min(505 - h/2, Math.max(-85 + h/2,center[1]));
    svg.setAttribute("viewBox", `${x - w/2} ${y - h/2} ${w} ${h}`);
    $("zoom-out").disabled = level <= 0;
    $("zoom-in").disabled = level >= 3;
    svg.style.touchAction = level ? "none" : "pan-y";
    paint();
  }
  new ResizeObserver(viewport).observe(svg);
  function pick(id) {
    selected = selected === id ? null : id;
    if (level && selected) center = position(selected);
    viewport();
    paint();
  }
  function position(id) {
    const crew = state.roster.find(c => c.id === id);
    if (!crew) return ZONES[state.incidents.find(i => i.id === id)?.zone]?.point || [460,210];
    const a = crew.assignment;
    if (!a) return crew.base;
    if (a.status === "ON SITE") {
      const [x,y] = ZONES[a.zone].point;
      const i = state.roster.indexOf(crew);
      return [x + (i%2 ? 62 : -62), y + (i<2 ? 37 : 74)];
    }
    // Hold short of the beacon until a field check-in. ETA is not arrival.
    return positionOnRoute(routeFor(crew,a.zone), Math.min(.77, (now - a.at) / (a.etaAt - a.at)));
  }
  function paint() {
    if (!state) return;
    const inc = state.incidents.find(i => i.id === focusId);
    const color = inc?.severity === "P0" ? "#ef4444" : "#f59e0b";
    const route = state.roster.map(c => {
      const a = c.assignment;
      if (!layers || a?.status !== "EN ROUTE") return "";
      const d = routeFor(c,a.zone).map(([x,y],i) => `${i?"L":"M"}${x} ${y}`).join("");
      return `<path d="${d}" stroke="#04191f" stroke-width="5"/><path class="route" d="${d}" stroke="#36d5eb" stroke-width="2.75" stroke-dasharray="8 6"/>`;
    }).join("");
    update($("routes"), `<g fill="none" stroke-linejoin="round">${route}</g>`);
    const others = state.incidents.filter(i => !["ARCHIVED","RESOLVED"].includes(i.status) && i.zone !== inc?.zone);
    const box = svg.viewBox.baseVal;
    const size = Math.max(1, Math.min(2.3, .76*box.width / Math.max(1,svg.clientWidth)));
    const occupied = [];
    const beacons = [...new Map(others.map(i=>[i.zone,i])).values()].map(i =>
      `<circle cx="${ZONES[i.zone].point[0]}" cy="${ZONES[i.zone].point[1]}" r="9" fill="#ef4444" stroke="white" data-key="${i.id}" tabindex="0" role="button" aria-label="Inspect ${i.id}"/>`);
    if (inc) {
      const [x,y] = ZONES[inc.zone].point;
      const title = inc.site.length > 26 ? inc.site.slice(0,24)+"…" : inc.site;
      const width = Math.max(123,title.length*7.8+34);
      const offset = inc.zone === "B6" ? 40 : 47;
      const labelScale = Math.min(size, 388/width);
      const lx = Math.max(12+width*labelScale/2, Math.min(908-width*labelScale/2,x));
      occupied.push([lx-width*labelScale/2,y-offset-31*labelScale,lx+width*labelScale/2,y-offset],
        [x-22,y-22,x+22,y+22]);
      beacons.push(`<g transform="translate(${x} ${y})" class="beacon" color="${color}" tabindex="0" data-key="${inc.id}" aria-label="${inc.id} ${esc(inc.site)}" role="button">
        ${layers?`<circle r="89" fill="currentColor" fill-opacity=".07" stroke="currentColor" stroke-width="1.5" stroke-dasharray="6 5" opacity=".86"/>
        <circle r="62" fill="currentColor" fill-opacity=".14" stroke="currentColor" stroke-opacity=".55" stroke-width="1.5"/>
        <circle r="36" fill="currentColor" fill-opacity=".24" stroke="currentColor" stroke-width="1.5"/>`:""}
        <circle class="ping" r="22" fill="currentColor" opacity=".4"/>
        <circle r="17" fill="currentColor" stroke="#ffe7dd" stroke-width="1.5"/>
        <path d="${paths.warning}" transform="translate(-10 -11) scale(.85)" stroke="#fff" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M0 -18L${lx-x} ${-offset}" stroke="currentColor" stroke-width="1.4"/>
        <g class="site-label" transform="translate(${lx-x} ${-offset}) scale(${labelScale})">
        <rect x="${-width/2}" y="-31" rx="5" width="${width}" height="31" fill="#22181d" stroke="currentColor" stroke-width="1.3"/>
        <text y="-10.5" text-anchor="middle" fill="#fff3ee" font-size="14" font-weight="650">${esc(title)}</text></g>
      </g>`);
    }
    update($("beacons"),beacons.join(""));
    update($("units"),state.roster.map(c => {
      const [x,y] = position(c.id).map(n => Math.round(n));
      const active = !!c.assignment;
      const color = c.assignment?.status === "ON SITE" ? "#ffbe55" : active ? "#37d9ee" : "#45d8a7";
      // Shift labels away from the site and other units, retaining a leader
      // at the measured diagram position when a label has to move.
      let dx = 0, dy = 0;
      const shifts = x > 680 ? [-74, -44, 0] : [0, -44, -74];
      place: for (const shiftY of [0,-38,38,-74,74,-110,110]) for (const shiftX of shifts) {
        const rect = [x+(shiftX-13)*size,y+(shiftY-14)*size,x+(shiftX+75)*size,y+(shiftY+14)*size];
        if (rect[0]<10 || rect[2]>900 || rect[1] < -55 || rect[3]>470) continue;
        if (occupied.some(([a,b,c,d])=>rect[0]<c+6 && rect[2]>a-6 && rect[1]<d+6 && rect[3]>b-6)) continue;
        occupied.push(rect);
        dx = shiftX; dy = shiftY; break place;
      }
      return `<g data-key="${c.id}" class="unit" tabindex="0" role="button" aria-label="${c.skill} ${c.id}" color="${color}" transform="translate(${x} ${y}) scale(${size})">
        ${dy ? `<path d="M0 0V${dy}" stroke="currentColor" stroke-width="1.2"/><circle r="3" fill="currentColor"/>` : ""}
        <g transform="translate(0 ${dy})" class="unit-label">
        <rect x="${dx-13}" y="-14" width="88" height="28" rx="5" fill="#0f1d23" stroke="${selected===c.id?"white":color}" stroke-width="1.35"/>
        <rect x="${dx-12}" y="-13" width="26" height="26" rx="4" fill="currentColor" fill-opacity="${active?1:.16}"/>
        <path d="${paths[specialtyIcon[c.skill]]}" transform="translate(${dx-8} -9) scale(.75)" fill="none" stroke="${active?"#052b35":color}" stroke-width="2.2" stroke-linejoin="round"/>
        <text x="${dx+44}" y="5" text-anchor="middle" class="cartography" font-size="15" fill="currentColor">${c.id}</text></g>
      </g>`;
    }).join(""));
    const detail = $("map-detail");
    const unit = state.roster.find(c => c.id === selected);
    const incident = state.incidents.find(i => i.id === selected);
    detail.hidden = !(unit || incident);
    if (unit) {
      const a = unit.assignment;
      detail.firstElementChild.textContent = `${unit.id} · ${unit.skill} · ${a ? a.incidentId+" · "+(a.status==="ON SITE" ? "On site" : "ETA "+duration(Math.max(0,a.etaAt-now))) : "Available"}`;
    } else if (incident) detail.firstElementChild.textContent = `${incident.id} · ${incident.severity} · ${incident.site} · ${incident.status}`;
  }
  $("layers").onclick = () => {
    layers = !layers;
    $("layers").setAttribute("aria-pressed", String(layers));
    paint();
  };
  $("zoom-in").onclick = () => { if (!level) center = position(selected||focusId); level = Math.min(3,level+1); viewport(); };
  $("zoom-out").onclick = () => { level = Math.max(0,level-1); if (!level) center = [460,210]; viewport(); };
  $("center").onclick = () => { level = 0; center = [460,210]; selected = null; viewport(); paint(); };
  $("map-detail").lastElementChild.onclick = () => { selected = null; paint(); };
  svg.addEventListener("pointerdown",e=>{
    if (!level || e.target.closest("[data-key]")) return;
    svg.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY, ...center];
  });
  svg.onpointermove = e=>{
    if (!drag) return;
    const scale = svg.viewBox.baseVal.width / svg.clientWidth;
    center = [drag[2] + (drag[0] - e.clientX)*scale, drag[3] + (drag[1] - e.clientY)*scale];
    viewport();
  };
  svg.onlostpointercapture = () => { drag = null; };
  svg.onclick = e => { const id = e.target.closest("[data-key]")?.dataset.key; if (id) pick(id); };
  svg.onkeydown = e => { if (["Enter"," "].includes(e.key) && e.target.dataset.key) { e.preventDefault(); pick(e.target.dataset.key); } };
  $("expand-map").onclick = () => { $("map-modal").append($("map")); $("map-modal").showModal(); };
  $("exit-map").onclick = () => $("map-modal").close();
  $("map-modal").onclose = () => { $("map-panel").append($("map")); $("expand-map").focus(); };
  return { pick, render(data, id, t) {
    if (id !== focusId) { selected = null; level = 0; center = [460,210]; viewport(); }
    state = data; focusId = id; now = t;
    paint();
  } };
}
