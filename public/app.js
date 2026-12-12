import { $, esc, icon, fillIcons, utc, update, latency, duration, specialtyIcon } from "./ui.mjs";
import { simulator } from "./simulator.mjs";
import { liveFeed } from "./live.mjs";
import { sectorMap } from "./sector.mjs";
import { inspector, interruptionAnalysis } from "./inspector.mjs";
import { reportView } from "./report.mjs";
import { buildHandoff } from "./handoff.mjs";

fillIcons();
const root = document.documentElement;
const nodeHost = root.dataset.target === "server";
const live = nodeHost && new URLSearchParams(location.search).get("mode") !== "simulator";
let sim, feed, selectedSid, data, call, incident, now, view, refreshId, noticeTimer;
const map = sectorMap();
const wire = inspector({
  modal, copy, data: () => ({ call, frames: (live ? feed.frames() : sim.store.frames).filter(r => !call || r.callSid === call.callSid) })
});
const audit = reportView({
  copy, notice, modal, onPacket: packet => {
    if (view === "report") renderOverview(packet.incidentId ? packet.incidents[0] : null, packet.telemetry, Date.parse(packet.generatedAt));
  }, hasSeal: () => live ? !!incident?.lastSeal : sim.store.seals.has(incident?.id),
  getPacket: sealed => live ? feed.getPacket(incident?.id,sealed) :
    sealed ? sim.store.seals.get(incident?.id) : buildHandoff(sim.store, { incidentId:incident?.id })
});

function modal(title, html) {
  $("modal").querySelector("h2").textContent = title;
  $("modal-content").innerHTML = html;
  $("modal").showModal();
}
function notice(text) {
  clearTimeout(noticeTimer);
  $("toast").textContent = text;
  $("toast").hidden = false;
  noticeTimer = setTimeout(() => { $("toast").hidden = true; },3000);
}
async function copy(value, message) {
  try { await navigator.clipboard.writeText(value); notice(message); }
  catch { modal("Copy manually", `<pre>${esc(value)}</pre>`); }
}
$("dismiss").onclick = () => $("modal").close();
$("help").onclick = $("mode").onclick = () => {
  modal(live ? "Live Twilio ConversationRelay Server" : "Browser Simulator Mode",`
    ${live ? `<p>The server receives signed Twilio calls and streams them to the board. When a call ends, an operator can close the incident and release its units. Crew routing and isolation requests are board records. This demo has no field-control integration.</p>
    <a class="button" href="?mode=simulator">Open browser simulator</a>` : `
    <p>Choose a scenario to start a simulated call. Turn on audio for speech playback or type a field update. The microphone uses your browser’s speech recognition service when available.</p>
    <ol><li>Press <b>B</b> to interrupt. An idle agent replays its last instruction before the cut.</li>
    <li>Review the corrected message and the pending isolation request. Press <b>#</b> or say “confirm shutoff” or “confirm lockout” in a separate turn.</li>
    <li>Press <b>1</b> to escalate and seal the handoff, then open <b>After-action</b> to verify the packet.</li></ol>
    <p>Press <b>2</b> to repeat, <b>3</b> for the next crew’s on-site check-in, or <b>0</b> to request a supervisor and end the call.</p>
    <p>Scenarios and positions are illustrative. No phone calls, real dispatches or equipment changes occur. Use local emergency services for real emergencies.</p>
    ${nodeHost?'<a href="./" class="button">View server calls</a>':""}`}
    <p class="small">SiteBridge 2.0 · Twilio ConversationRelay</p>`);
};

function allCalls() { return [...data.activeCalls].reverse().concat([...data.completedCalls].reverse()); }
function select(sid) {
  selectedSid = sid;
  wire.reset();
  changed();
}
$("choose").onclick = $("lines").onclick = () => {
  modal("Call directory", allCalls().map(c => {
    const item = data.incidents.find(i => i.id === c.incidentId);
    return `<button class="directory" data-line="${esc(c.callSid)}"><span><strong>${esc(item?.title || "Awaiting report")}</strong>
      <small>${utc(c.startedAt)} UTC · ${esc(item?.id || c.callSid)}</small></span>
      <span class="small">${c.status}</span></button>`;
  }).join("") || '<p>No calls received yet.</p>');
  document.querySelectorAll("[data-line]").forEach(btn => btn.onclick = () => {
    select(btn.dataset.line);
    $("modal").close();
    render();
    if (view === "report") audit.render();
  });
};

function renderOverview(incident, metric = call?.telemetry || data.telemetry, at = now) {
  const priority = incident?.severity;
  $("priority").className = "priority " + (priority || "");
  update($("priority"),priority ? icon("warning")+priority+" "+({P0:"Critical",P1:"Urgent",P2:"Routine"})[priority] : "Standby");
  $("headline").textContent = incident?.title || (call ? "Awaiting field report" : "Incident command");
  $("incident-id").textContent = incident?.id || "";
  update($("location"),incident ? icon("pin")+esc(incident.site) : "");
  $("choose").hidden = allCalls().length < 2;
  $("ttft").textContent = latency(metric.lastTtftMs);
  $("cut-ms").textContent = latency(metric.lastBargeInAbortMs);
  $("tool-count").textContent = String(metric.toolCallCount).padStart(2,"0");
  $("sla").className = priority || "";
  const stopped = ["ARCHIVED","RESOLVED"].includes(incident?.status);
  const ms = incident && incident.deadline - (incident.arrivedAt ? Date.parse(incident.arrivedAt) :
    stopped ? Date.parse(incident.updatedAt) : at);
  $("sla").textContent = incident ? (ms < 0 ? "+" : "") + duration(ms) : "—";
  $("sla").previousElementSibling.lastChild.textContent = !incident ? "SLA target" : ms<0 ? "SLA overdue" :
    incident.arrivedAt ? "SLA met" : stopped ? "SLA at close" : "SLA remaining";
  if (incident?.arrivedAt && ms >= 0) $("sla").className = "good";
  $("sector").textContent = incident ? "Sector " + incident.zone : "Port Mason";
}

function renderCrews() {
  const rows = data.roster.map(c => {
    const a = c.assignment;
    const status = !a ? "Available" : a.status === "ON SITE" ? "On site" : "En route";
    const assigned = a && data.incidents.find(i => i.id === a.incidentId);
    const late = assigned && !assigned.arrivedAt && a.status === "EN ROUTE" && Math.max(now,a.etaAt) > assigned.deadline;
    const eta = !a || a.status === "ON SITE" ? "—" : now >= a.etaAt ? "Due" : duration(a.etaAt-now);
    return `<tr data-unit="${c.id}">
      <td><button data-key="${c.id}" title="Locate ${c.id} on map">${icon(specialtyIcon[c.skill], c.skill)}${c.id}</button></td>
      <td>${c.skill}</td>
      <td><span class="status ${a?(a.status==="ON SITE"?"arrived":"moving"):""}"><i class="dot"></i>${status}</span></td>
      <td class="${late?"amber":a?"eta":""}" title="${late?"Estimated arrival exceeds the SLA target":"Estimated time to arrival"}">${late?icon("warning"):""}${eta}</td>
    </tr>`;
  });
  update($("crews"), rows.join(""));
  $("available").textContent = data.roster.filter(c => !c.assignment).length+" / "+data.roster.length+" available";
  if (!$("event-log").hidden) {
    const events = (incident?.timeline || []).map(e=>({ at:e.at, html:esc(e.text) }));
    for (const t of call?.tools || []) events.push({at:t.at, html:`<code>${esc(t.name)}</code> · ${t.result ? t.result.ok ? "OK" : "Declined" : "Running"}`});
    update($("event-log"), events.sort((a,b)=>b.at.localeCompare(a.at)).map(e =>
      `<p><time>${utc(e.at)}</time><span>${e.html}</span></p>`).join("") || '<p class="empty">Waiting for a field report.</p>');
  }
}
$("crews").onclick = e => { const id = e.target.closest("tr")?.dataset.unit; if (id) map.pick(id); };
for (const id of ["log","crews"]) $(id+"-tab").onclick = () => {
  $("log-tab").setAttribute("aria-pressed", String(id==="log"));
  $("crews-tab").setAttribute("aria-pressed",String(id==="crews"));
  $("event-log").hidden = id!=="log";
  $("crew-view").hidden = id!=="crews";
  renderCrews();
};

const wave = $("waveform");
// A decorative activity envelope from the token stream, not a recording.
let phase = 0, speaking = false;
function drawWave() {
  const path = [];
  for (let i=0;i<138;i++) {
    const p = i + phase;
    const envelope = Math.abs(Math.sin(p*.113) * Math.cos(p*.079))*.57 + Math.abs(Math.sin(p*.23))*.43;
    const bar = (.27+.73*Math.abs(Math.sin(p*34.21))) * envelope;
    const h = (call ? 1.2 + bar*(speaking?26:18) : 1).toFixed(1);
    path.push(`M${2+4*i} ${26-h}v${2*h}`);
  }
  wave.innerHTML = `<path d="${path.join("")}" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>`;
}
function renderTranscript() {
  const pane = $("transcript"), rows = (call?.transcript || []).slice();
  if (call?.draft) rows.push({ role:"agent", text:call.draft, at:rows.at(-1)?.at || call.startedAt, draft:true });
  const transcript = rows.map(t => {
    if (t.role === "keypad") return `<p class="dtmf">${icon("keypad")} DTMF ${esc(t.text)} <time>${utc(t.at)}</time></p>`;
    const agent = t.role === "agent";
    return `<article class="turn ${t.role}">
      <span class="avatar">${icon(agent?"cut":"person")}</span><div>
      <h3>${agent?"SiteBridge":"Field caller"}<time>${utc(t.at)}</time>${t.interrupted?'<span class="cut-tag">Interrupted</span>':""}</h3>
      <p>${esc(t.text)}${t.draft?'<i class="cursor"></i>':""}</p></div></article>`;
  }).join("");
  const follow = pane.scrollHeight-pane.clientHeight-pane.scrollTop < 42 || pane.dataset.sid !== call?.callSid;
  update(pane,transcript || `<div class="empty">${live ? "Waiting for a signed Twilio call. Open the simulator to try a scenario." :
      "Line open. Type or speak a field report, or choose a scenario."}</div>`);
  pane.dataset.sid = call?.callSid || "";

  const repair = call?.repairs.at(-1);
  $("voice").classList.toggle("has-repair",!!repair);
  $("repair").hidden = !repair;
  if (repair) update($("repair"),`<button id="inspect-repair" title="View the full interruption repair">
    <span class="repair-title">${icon("interrupt")}Interruption repaired <b>${latency(repair.cutMs)} ms</b> ${icon("next")}</span>
    <span class="boundary"><mark>${esc(repair.heard || "∅")}</mark><span class="boundary-cut">┃</span><del>${esc(repair.discarded || "∅")}</del></span>
  </button>`);
  const isolation = incident?.isolation;
  const pending = isolation?.status === "PENDING", confirmed = isolation?.status === "CONFIRMED";
  const expired = isolation?.reason === "expired" || pending && now >= isolation.expiresAt;
  $("isolation").hidden = !(confirmed || pending || expired);
  $("isolation").className = confirmed ? "confirmed" : "";
  if (confirmed || pending || expired) update($("isolation"), icon(confirmed?"verified":"lock")+
    (confirmed ? `${isolation.kind === "shutoff"?"Shutoff":"Lockout"} request confirmed · ${esc(isolation.method)}` :
      expired ? "Confirmation expired · Request isolation again" :
      `${isolation.kind === "shutoff"?"Utility shutoff":"Lockout"} pending · ${live?"Awaiting caller":"Press # to confirm"}`));
  if (follow) pane.scrollTop = pane.scrollHeight;
  pane.classList.toggle("scrolled",pane.scrollTop>4);
  document.querySelector('[data-digit="#"]').classList.toggle("pending", pending && !expired);
}
$("repair").onclick = () => modal("Barge-in interruption repair", interruptionAnalysis(call,incident));
$("modal-content").addEventListener("click", e => {
  if (e.target.closest("#inspect-cut")) { $("modal").close(); wire.reset(); location.hash = "protocol"; }
});

function renderVoice() {
  const own = !live && sim.own(call?.callSid);
  const connected = call?.status === "LIVE";
  const text = live && !feed.online() ? "Offline" : connected ? "Connected" : call ? "Ended" : "Standby";
  $("connection").classList.toggle("online", text === "Connected");
  update($("connection"), '<i class="dot"></i>'+text);
  speaking = connected && (call.telemetry.turnState === "SPEAKING" || (own && sim.busy()));
  $("voice").classList.toggle("speaking",!!speaking);
  const state = !connected ? call ? "Call ended" : "Line idle" : speaking ? "Agent speaking" :
    call.telemetry.turnState === "THINKING" ? "Processing" : "Listening";
  update($("turn-state"), icon("radio") + state);
  $("elapsed").textContent = !call ? "00:00" : duration(Math.max(0,(call.endedAt ? Date.parse(call.endedAt) : now)-Date.parse(call.startedAt)));
  renderTranscript();
  if (!live) sim.controls(own);
  else $("close-incident").hidden = !feed.online() || call?.status !== "ENDED" || !incident || incident.status === "RESOLVED";
  if (!speaking || !wave.firstChild) drawWave();
}

function render() {
  refreshId = 0;
  if ($("workspace").hidden) return;
  data = live ? feed.snapshot() : sim.store.snapshot();
  now = live ? feed.now() : Date.now();
  call = allCalls().find(c=>c.callSid === selectedSid) || allCalls()[0];
  incident = data.incidents.find(i=>i.id === call?.incidentId);
  if (view !== "report") renderOverview(incident);
  if (view === "board") {
    renderVoice();
    renderCrews();
    map.render(data,incident?.id,now);
  }
  if (view === "protocol") wire.render();
}
function changed() { if (!refreshId) refreshId = requestAnimationFrame(render); }
function navigate() {
  const path = location.hash.slice(1);
  view = ["protocol","report"].includes(path) ? path : "board";
  for (const node of document.querySelectorAll(".view")) node.hidden = node.id !== view;
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === "#"+view) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  $("wire-link").innerHTML = view === "board" ? "Wire inspector"+icon("next") : "Command board"+icon("next");
  root.dataset.view = view;
  render();
  if (view === "report" && !$("workspace").hidden) { renderOverview(incident); audit.render(); }
  window.scrollTo(0,0);
}
function updateAccess(access) {
  $("workspace").hidden = access !== "open";
  $("access").hidden = access === "open";
  $("access-form").hidden = access === "disabled";
  if (access === "disabled") $("access-info").textContent = "Set OPS_ACCESS_TOKEN and the public HTTPS domain on the server to enable remote operations.";
  if (access === "open") feed.open();
}

if (live) {
  $("mode").innerHTML = icon("server")+"Live Twilio ConversationRelay Server";
  for (const id of ["readout","simulation","call","scenarios"]) $(id).hidden = true;
  $("outbound").hidden = $("live-controls").hidden = false;
  $("outbound").disabled = true;
  $("disclaimer").textContent = "Server board · Waiting for ops feed";
  feed = liveFeed({ changed, modal, notice, updateAccess });
  $("close-incident").onclick = () => feed.confirmClosure(incident);
  updateAccess(root.dataset.access);
} else {
  sim = simulator({ selected:select, changed, notice });
  sim.start();
}
function tick() {
  sim?.store.expirePending();
  $("clock").textContent = utc(Date.now())+" UTC";
  if (view === "board" || view === "protocol") changed();
}
tick();
navigate();
setInterval(tick,1000);
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
setInterval(() => {
  if (speaking && view === "board" && !document.hidden && !reducedMotion.matches) { phase+=.65; drawWave(); }
},100);
$("wire-link").onclick = () => { location.hash = view === "board" ? "protocol" : "board"; };
window.addEventListener("hashchange",navigate);
window.addEventListener("keydown",e=>{
  if (live || view !== "board" || e.repeat || e.ctrlKey || e.altKey || e.metaKey ||
    document.querySelector("dialog[open]") || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.key.toLowerCase() === "b") $("interrupt").click();
  if (["1","2","3","#","0"].includes(e.key)) document.querySelector(`[data-digit="${e.key}"]`).click();
});
