import { IncidentStore, RUNBOOKS } from "./incident-store.mjs";
import { ConversationRelaySession, buildConversationRelayTwiml } from "./conversation-relay.mjs";
import { buildHandoff } from "./handoff.mjs";

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[ch]);
const clockTime = value => new Date(value).toISOString().slice(11, 19);

const paths = {
  ledger: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  book: '<path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Zm0 0v14"/>',
  wave: '<path d="M2 12h3l2-6 3 13 3-16 3 18 2-9h4"/>',
  filter: '<path d="M3 6h18M6 12h12M9 18h6"/>',
  radio: '<circle cx="12" cy="12" r="1.5"/><path d="M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/>',
  phone: '<path d="M7 3H4a1 1 0 0 0-1 1c0 9 8 17 17 17a1 1 0 0 0 1-1v-3l-5-2-2 2a18 18 0 0 1-7-7l2-2Z"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11a7 7 0 0 0 14 0m-7 7v4m-4 0h8"/>',
  arrow: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  interrupt: '<path d="M7 5v14m5-14v14m4-8 4-4m0 8-4-4"/>',
  outbound: '<path d="M13 4h7v7m0-7-8 8M8 3H4a1 1 0 0 0-1 1c0 9 8 17 17 17v-4l-5-2-2 2-6-6 2-2Z"/>',
  code: '<path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-14-2 18"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  pin: '<path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 0 1 14 0Z"/><circle cx="12" cy="10" r="2"/>',
  power: '<path d="m14 2-10 12h7l-1 8 10-13h-7Z"/>',
  network: '<rect x="8" y="2" width="8" height="6" rx="1"/><path d="M12 8v4M5 16v-4h14v4"/><rect x="2" y="16" width="6" height="5" rx="1"/><rect x="16" y="16" width="6" height="5" rx="1"/>',
  cooling: '<path d="M12 2v20M3.5 7l17 10m-17 0 17-10M9 4l3 3 3-3m-6 16 3-3 3 3"/>',
  software: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 9h20m-15 5 2 2-2 2m5-1h4"/>',
  bell: '<path d="M4 17h16l-2-3v-4a6 6 0 0 0-12 0v4Zm6 3a2 2 0 0 0 4 0"/>',
  check: '<path d="m4 12 5 5L20 6"/>'
};
const icon = (name, cls = "") => '<svg class="icon ' + cls + '" aria-hidden="true" viewBox="0 0 24 24">' + (paths[name] || "") + '</svg>';
document.querySelectorAll("[data-icon]").forEach(el => el.outerHTML = icon(el.dataset.icon));

const presets = [
  ["power", "Substation breaker arc-flash · SEV-1", "SEV-1 breaker arc-flash at Harbor Substation 7, crew standing clear."],
  ["network", "Fiber vault cut · SEV-1", "SEV-1 fiber cut at North Tower Vault, primary uplink severed."],
  ["cooling", "Data center chiller failure · SEV-2", "SEV-2 chiller failure at East Data Center, cold aisle temperature rising."],
  ["software", "Checkout API cascade · SEV-1", "SEV-1 checkout API cascade at West Payments, customers seeing 503 errors."],
  ["power", "Log breaker outage", "Critical breaker outage at Harbor Substation 7, generator frequency dropping"],
  ["book", "Read runbook", "Read me the substation transfer switch runbook steps"],
  ["bell", "Page specialist", "Page the power specialist immediately for Harbor Substation 7"],
  ["check", "Mark mitigated", "Breaker bypass is stable, mark incident mitigated"]
];
presets.forEach(([symbol, label, phrase], i) => {
  const button = document.createElement("button");
  button.disabled = true;
  button.dataset.preset = i;
  button.title = phrase;
  button.innerHTML = icon(symbol) + esc(label);
  button.onclick = () => promptCall(phrase);
  $(i < 4 ? "presets" : "shortcuts").append(button);
});

const procedures = Object.fromEntries(
  RUNBOOKS.map(rb => [rb.id, { steps: rb.steps, safetyWarning: rb.safetyWarning }])
);

const store = new IncidentStore();
let snapshot;
let referenceView = "books";
let recentBook, recentPerson;
const eventIds = new Set();
const traces = [];
let traceView = "trace", traceFrame = 0;
let traceSequence = 0, lastRenderedTrace = 0;

function renderTrace() {
  traceFrame = 0;
  if (!$("protocol").open || traceView !== "trace") return;
  const pane = $("trace");
  const follow = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 16;
  if (!traces.length) { pane.textContent = "Awaiting protocol frames."; return; }
  const fragment = document.createDocumentFragment();
  if (!lastRenderedTrace) pane.replaceChildren();
  for (const row of traces) {
    if (row.seq <= lastRenderedTrace) continue;
    const entry = document.createElement("div");
    entry.className = "trace-entry";
    const meta = document.createElement("span");
    meta.textContent = clockTime(row.at) + " UTC · " + row.direction;
    entry.append(meta, " " + row.raw);
    fragment.append(entry);
    lastRenderedTrace = row.seq;
  }
  pane.append(fragment);
  while (pane.childElementCount > traces.length) pane.firstElementChild.remove();
  if (follow) pane.scrollTop = pane.scrollHeight;
}
function trace(direction, raw, at = Date.now()) {
  traces.push({ seq: ++traceSequence, direction, raw, at });
  if (traces.length > 600) traces.shift();
  if ($("protocol").open && traceView === "trace" && !traceFrame) traceFrame = requestAnimationFrame(renderTrace);
}
function observe(event) {
  if (!event || eventIds.has(event.id)) return;
  eventIds.add(event.id);
  if (eventIds.size > 120) eventIds.delete(eventIds.values().next().value);
  const p = event.payload;
  if (event.type === "RUNBOOK_LOOKUP") recentBook = p.runbookId;
  if (event.type === "ESCALATION_DISPATCHED") recentPerson = p.to;
  if (event.type === "TOOL_RESULT" && p.result?.runbook) procedures[p.result.runbook.id] = p.result.runbook;
  trace("/ws/ops · event", JSON.stringify(event), event.at);
}

const renderKeys = new Map();
function setList(id, html) {
  if (renderKeys.get(id) === html) return;
  const el = $(id);
  const open = new Set([...el.querySelectorAll("details[open]")].map(d => d.dataset.key));
  const focused = document.activeElement?.closest?.("summary")?.parentElement;
  const focusKey = focused && el.contains(focused) && focused.dataset.key;
  el.innerHTML = html;
  renderKeys.set(id, html);
  for (const details of el.querySelectorAll("details")) {
    details.open = open.has(details.dataset.key);
    if (focusKey === details.dataset.key) details.firstElementChild.focus({ preventScroll: true });
  }
}

function renderLedger() {
  const incidents = snapshot.incidents.filter(i => !$("severity").value || i.severity === $("severity").value)
    .sort((a, b) => a.severity.localeCompare(b.severity) || b.updatedAt.localeCompare(a.updatedAt));
  setList("incidents", incidents.map(i => {
    const pages = i.escalations.map(e => '<span class="dispatch">' + icon("bell") + 'Paged ' + esc(e.to) + '</span>').join(" ");
    const timeline = i.timeline.map(e => {
      const date = e.at.slice(0, 10);
      return `<li><time datetime="${esc(e.at)}">${esc(date)} ${clockTime(e.at)} UTC</time> · ${esc(e.kind)}<br>${esc(e.text)}</li>`;
    }).join("");
    const statusClass = ["MITIGATED", "RESOLVED"].includes(i.status) ? "good" : "";
    return `<details class="incident" data-key="${esc(i.id)}">
      <summary>
        <span class="incident-meta">
          <span class="id">${esc(i.id)}</span>
          <span class="sev sev-${esc(i.severity.slice(-1))}">${esc(i.severity)}</span>
          <span class="status ${statusClass}"><i class="dot"></i>${esc(i.status)}</span>
        </span>
        <h3>${esc(i.title)}</h3>
        <span class="site">${icon("pin")}${esc(i.site)}</span>
        <p class="summary">${esc(i.summary)}</p>
        <span class="row-bottom">${pages}<span class="timeline-link">Timeline ${icon("chevron")}</span></span>
      </summary>
      <div class="expanded">
        <p class="mono">${esc(i.callSid)} · ${esc(i.caller)}</p>
        <p class="eyebrow">Incident timeline</p><ol>${timeline}</ol>
      </div>
    </details>`;
  }).join("") || '<p class="empty">No incidents match this severity.</p>');
  $("ledger-count").textContent = incidents.length + " of " + snapshot.incidents.length + " incidents";
}

function renderReferences() {
  $("books-count").textContent = snapshot.runbooks.length;
  $("roster-count").textContent = snapshot.roster.length;
  const books = referenceView === "books";
  $("books-tab").setAttribute("aria-pressed", books);
  $("roster-tab").setAttribute("aria-pressed", !books);
  if (books) setList("references", snapshot.runbooks.map(rb => {
    const data = procedures[rb.id];
    const hit = rb.id === recentBook;
    const steps = data?.steps.map(step => '<li>' + esc(step) + '</li>').join("") || "";
    const procedure = data ? `<p><strong>Safety check</strong> · ${esc(data.safetyWarning)}</p>
      <p class="eyebrow">Procedure</p><ol>${steps}</ol>` : "";
    return `<details class="ref ${hit ? "triggered" : ""}" data-key="${esc(rb.id)}">
      <summary class="reference-line">
        <span class="ref-symbol">${icon(rb.category)}</span>
        <span><span class="ref-id">${esc(rb.id)}</span><span class="ref-name">${esc(rb.title)}</span></span>
        ${hit ? '<span class="hit">Last lookup</span>' : ""}${icon("chevron", "chev")}
      </summary>
      <div class="expanded">${procedure}
        <p class="eyebrow">Escalation contact</p><p class="mono">${esc(rb.escalationContact)}</p>
      </div>
    </details>`;
  }).join(""));
  else setList("references", snapshot.roster.map(person => {
    const hit = person.name === recentPerson;
    return `<div class="person ${hit ? "triggered" : ""}">
      <span class="ref-symbol">${icon(person.specialty)}</span>
      <span><strong class="ref-name">${esc(person.name)}</strong><span class="ref-id">${esc(person.role)}</span></span>
      <span class="availability">${hit ? "Last paged · " : ""}${esc(person.status)}</span>
    </div>`;
  }).join(""));
}

function showSnapshot(data) {
  snapshot = data;
  [...data.recentEvents].reverse().forEach(observe);
  const live = data.activeCalls.filter(c => c.status === "LIVE");
  $("active-count").textContent = live.length;
  $("urgent-count").textContent = data.incidents.filter(i => ["SEV-1", "SEV-2"].includes(i.severity) && !["RESOLVED", "MITIGATED"].includes(i.status)).length;
  $("page-count").textContent = data.incidents.reduce((total, i) => total + i.escalations.length, 0);
  const metrics = data.telemetry;
  const displayMs = value => value == null ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  $("ttft").textContent = displayMs(metrics.lastTtftMs);
  $("abort-ms").textContent = displayMs(metrics.lastBargeInAbortMs);
  $("barge-count").textContent = metrics.bargeInCount;
  $("tool-count").textContent = metrics.toolCallCount;
  $("turn-state").textContent = metrics.turnState.replaceAll("_", " ");
  $("turn-state").dataset.state = metrics.turnState;
  renderLedger();
  renderReferences();
  const remote = live.filter(c => c.callSid !== sessionId);
  $("live-lines").hidden = !remote.length;
  setList("lines", remote.map(c => '<details data-key="' + esc(c.callSid) + '"><summary class="line-info"><b>' + esc(c.from) + '</b> · ' + esc(c.mode) + ' · ' + c.turns + ' turns ' + icon("chevron") + '</summary><div class="expanded"><p class="mono">' + esc(c.callSid) + '</p>' + c.transcript.map(t => '<p><time>' + clockTime(t.at) + '</time> ' + esc(t.role) + ' · ' + esc(t.text) + '</p>').join("") + '</div></details>').join(""));
  const own = live.find(c => c.callSid === sessionId);
  if (own) $("session-meta").textContent = own.callSid + (own.lastLatencyMs == null ? "" : " · " + own.lastLatencyMs + " ms");
}

$("severity").onchange = () => snapshot && renderLedger();
function chooseReference(view) { referenceView = view; if (snapshot) renderReferences(); }
$("books-tab").onclick = () => chooseReference("books");
$("roster-tab").onclick = () => chooseReference("roster");

function feedStatus(feed, label, online = false) {
  $("feed-status").textContent = feed;
  $("relay-status").textContent = label;
  $("feed-status").parentElement.classList.toggle("connected", online);
  $("relay-status").parentElement.classList.toggle("connected", online);
}

function connectLocalBus() {
  feedStatus("Browser relay", "Browser Relay", true);
  showSnapshot(store.snapshot());
  store.subscribe((evt) => {
    observe(evt);
    showSnapshot(store.snapshot());
  });
}

$("dial-form").onsubmit = event => {
  event.preventDefault();
  $("outbound-note").textContent = "Outbound PSTN requires Twilio API credentials on the backend server. Dial +1 737-250-8034 or use the in-browser Voice Console above.";
};

const recognitionType = window.SpeechRecognition || window.webkitSpeechRecognition;
const synth = window.speechSynthesis;
let localChannel = null, sessionId = null, reply = null, listening = null, waiting = false, ignoreTokens = false;

function isLive() { return localChannel?.readyState === 1; }
function controls() {
  const live = isLive(), busy = waiting || Boolean(reply?.streaming);
  $("call").querySelector("span").textContent = localChannel ? (live ? "End call" : "Cancel connection") : "Start Simulated Call";
  $("call").classList.toggle("end", Boolean(localChannel));
  $("call-state").textContent = localChannel ? (live ? "Live" : "Connecting") : "Standby";
  $("call-state").classList.toggle("live", live);
  $("utterance").disabled = !live || busy;
  $("send").disabled = !live || busy;
  $("mic").disabled = !live || busy || !recognitionType;
  $("interrupt").disabled = !live || !(waiting || reply?.streaming || reply?.audioPending);
  document.querySelectorAll("[data-preset],[data-digit]").forEach(btn => btn.disabled = !live || busy);
}

function sendFrame(frame) {
  if (!isLive()) return false;
  const raw = JSON.stringify(frame);
  trace("/ws →", raw);
  localChannel.send(raw);
  return true;
}

function addTurn(role, content = "") {
  const container = $("transcript");
  const row = document.createElement("div");
  row.className = "turn";
  const label = document.createElement("span");
  label.className = "turn-label";
  label.textContent = role + " · " + clockTime(Date.now()) + " UTC";
  const body = document.createElement("span");
  body.textContent = content;
  row.append(label, body);
  container.append(row);
  container.scrollTop = container.scrollHeight;
  return body;
}

function cancelAudio() {
  if (reply) reply.audioPending = 0;
  synth?.cancel();
}

function enqueueSpeech(turn, final) {
  if (!$("readout").checked || !synth) { turn.queued = turn.text.length; return; }
  const words = turn.text.slice(turn.queued);
  if (!words.trim() || (!final && !/[.!?]$/.test(words) && words.trim().split(/\s+/).length < 9)) return;
  const start = turn.queued;
  turn.queued = turn.text.length;
  const speech = new SpeechSynthesisUtterance(words);
  speech.lang = "en-US";
  turn.audioPending++;
  speech.onboundary = e => {
    if (e.name === "word" && reply === turn && turn.audioPending) turn.heard = start + e.charIndex + (e.charLength || 0);
  };
  speech.onend = () => {
    if (reply !== turn || !turn.audioPending) return;
    turn.heard = start + words.length;
    turn.audioPending--;
    controls();
  };
  speech.onerror = e => {
    if (reply !== turn || !turn.audioPending) return;
    turn.audioPending--;
    if (e.error !== "interrupted" && e.error !== "canceled") $("voice-note").textContent = "Voice playback unavailable. The live transcript is still active.";
    controls();
  };
  synth.speak(speech);
}

function interrupt() {
  if (!isLive() || !(waiting || reply?.streaming || reply?.audioPending)) return;
  const heard = reply?.audioPending ? reply.text.slice(0, reply.heard) : reply?.text || "";
  cancelAudio();
  sendFrame({ type: "interrupt", utteranceUntilInterrupt: heard });
  const body = reply?.body || addTurn("SiteBridge");
  body.textContent = heard;
  const mark = document.createElement("span");
  mark.className = "cut-marker";
  mark.textContent = "┃ Interrupted here";
  body.append(mark);
  reply = null;
  waiting = false;
  ignoreTokens = true;
  controls();
}

function stopMic() {
  if (listening) { listening.abort(); listening = null; }
}

function requestTurn(frame, spoken) {
  if (!isLive() || waiting || reply?.streaming) return;
  if (reply?.audioPending) interrupt();
  stopMic();
  reply = null;
  waiting = true;
  ignoreTokens = false;
  addTurn(frame.type === "prompt" ? "Field caller" : "Keypad", spoken);
  sendFrame(frame);
  controls();
}

function promptCall(phrase) {
  if (phrase?.trim()) requestTurn({ type: "prompt", voicePrompt: phrase.trim(), last: true }, phrase.trim());
}

function handleToken(frame) {
  if (frame.type !== "text" || ignoreTokens) return;
  if (!reply && (!waiting || !frame.token || /^\s/.test(frame.token))) return;
  if (!reply) {
    reply = { body: addTurn("SiteBridge"), text: "", streaming: true, queued: 0, heard: 0, audioPending: 0 };
    waiting = false;
  }
  reply.text += frame.token;
  reply.body.textContent = reply.text;
  reply.streaming = !frame.last;
  enqueueSpeech(reply, frame.last);
  controls();
  $("transcript").scrollTop = $("transcript").scrollHeight;
}

function createLocalRelayChannel(onRelayMessage) {
  let relaySession = null;
  const serverPort = {
    readyState: 1,
    send(raw) {
      if (channel.readyState !== 1) return;
      queueMicrotask(() => onRelayMessage(raw));
    },
    close() {
      channel.close();
    }
  };
  relaySession = new ConversationRelaySession({ ws: serverPort, store });
  const channel = {
    readyState: 1,
    send(raw) {
      if (channel.readyState !== 1) return;
      relaySession.handleMessage(raw);
    },
    close() {
      if (channel.readyState === 3) return;
      channel.readyState = 3;
      serverPort.readyState = 3;
      relaySession.close();
    }
  };
  return channel;
}

function startCall() {
  sessionId = "CA_SIM_" + Date.now().toString(36) + "_" + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  reply = null;
  waiting = ignoreTokens = false;
  $("transcript").replaceChildren();
  $("voice-note").textContent = recognitionType ? "" : "Microphone recognition is unavailable in this browser. Type a field update or use a preset.";

  localChannel = createLocalRelayChannel((raw) => {
    trace("/ws ←", raw);
    handleToken(JSON.parse(raw));
  });

  sendFrame({ type: "setup", callSid: sessionId, from: "+14155550199", to: "SiteBridge Hotline", customParameters: { mode: "browser-relay" } });
  $("session-meta").hidden = false;
  $("session-meta").textContent = sessionId;
  addTurn("Connection", "Field line open (Browser Relay). Ready for your update.");
  controls();
}

function endCall() {
  if (!localChannel) return;
  stopMic();
  cancelAudio();
  localChannel.close();
  addTurn("Connection", "Field line closed.");
  localChannel = reply = sessionId = null;
  waiting = false;
  $("session-meta").hidden = true;
  controls();
}

$("call").onclick = () => {
  if (!localChannel) startCall();
  else endCall();
};
$("interrupt").onclick = interrupt;
document.querySelectorAll("[data-digit]").forEach(b => b.onclick = () =>
  requestTurn({ type: "dtmf", digit: b.dataset.digit }, b.textContent.trim()));
$("utterance-form").onsubmit = e => {
  e.preventDefault();
  if (!isLive() || waiting || reply?.streaming) return;
  promptCall($("utterance").value);
  $("utterance").value = "";
};
$("readout").disabled = !synth;
if (!synth) $("readout").parentElement.title = "Voice synthesis is unavailable in this browser";
$("readout").onchange = () => { if (!$("readout").checked) cancelAudio(); controls(); };

$("mic").onclick = () => {
  if (listening) { listening.stop(); return; }
  if (!isLive() || !recognitionType) return;
  const recognition = new recognitionType();
  listening = recognition;
  recognition.lang = "en-US";
  recognition.interimResults = true;
  recognition.onstart = () => {
    $("voice-note").textContent = "Listening… Speak your field update.";
    $("mic").setAttribute("aria-label", "Stop microphone");
    $("mic").classList.add("connected");
  };
  recognition.onresult = e => {
    if (listening !== recognition) return;
    const item = e.results[e.resultIndex];
    $("utterance").value = item[0].transcript;
    if (item.isFinal) { promptCall(item[0].transcript); $("utterance").value = ""; }
  };
  recognition.onerror = e => {
    if (e.error !== "aborted") $("voice-note").textContent = "Microphone " + e.error + ". Type your update or choose a preset.";
  };
  recognition.onend = () => {
    if (listening === recognition) listening = null;
    if (listening) return;
    $("mic").setAttribute("aria-label", "Start microphone");
    $("mic").classList.remove("connected");
    if ($("voice-note").textContent.startsWith("Listening")) $("voice-note").textContent = "";
  };
  try { recognition.start(); }
  catch { listening = null; $("voice-note").textContent = "Microphone unavailable. Type your update or choose a preset."; }
};

function loadXml() {
  $("xml").textContent = buildConversationRelayTwiml({
    wsUrl: "wss://sitebridge-twilio.example/ws",
    welcomeGreeting: "SiteBridge incident command online. Tell me the site and what happened, or ask for a field runbook. You can interrupt me anytime."
  });
}

async function exportHandoff(copy) {
  const note = $("export-note");
  try {
    const report = buildHandoff(store);
    if (copy) {
      await navigator.clipboard.writeText(report.markdown);
      note.textContent = "Markdown copied.";
    } else {
      const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "sitebridge-handoff-" + report.generatedAt.replaceAll(":", "-") + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      note.textContent = "JSON download started.";
    }
  } catch {
    note.textContent = copy ? "Copy failed. Retry or download the JSON, which includes the Markdown." : "Download failed. Please retry.";
  }
}
$("copy-handoff").onclick = () => exportHandoff(true);
$("download-handoff").onclick = () => exportHandoff(false);

function selectTrace(view) {
  traceView = view;
  const xml = view === "xml";
  $("trace-tab").setAttribute("aria-pressed", !xml);
  $("xml-tab").setAttribute("aria-pressed", xml);
  $("xml-panel").hidden = !xml;
  $("trace").hidden = xml;
  if (xml) loadXml(); else renderTrace();
}
$("trace-tab").onclick = () => selectTrace("trace");
$("xml-tab").onclick = () => selectTrace("xml");
$("protocol").ontoggle = () => { if ($("protocol").open) selectTrace(traceView); };
$("refresh-xml").onclick = loadXml;

function navUpdate() {
  const section = location.hash || "#board";
  document.querySelectorAll("nav a").forEach(a => {
    if (a.hash === section) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  });
  if (section === "#protocol") $("protocol").open = true;
}
document.querySelector('nav a[href="#protocol"]').onclick = () => $("protocol").open = true;
function tick() { $("clock").textContent = clockTime(Date.now()) + " UTC"; }
window.addEventListener("hashchange", navUpdate);
window.addEventListener("pagehide", () => { stopMic(); cancelAudio(); endCall(); });
tick();
setInterval(tick, 1000);
navUpdate();
controls();
connectLocalBus();
