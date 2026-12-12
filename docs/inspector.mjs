import { $, icon, esc, update, timecode, latency } from "./ui.mjs";
import { buildConversationRelayTwiml, RELAY_PATH } from "./protocol.mjs";

function syntax(frame) {
  return JSON.stringify(frame,null,2).split(/("(?:[^"\\]|\\.)*"(?=\s*:)|"(?:[^"\\]|\\.)*"|true|false|null|\b\d+(?:\.\d+)?\b)/g)
    .map((part,i,parts) => {
      if (i%2===0) return esc(part);
      const type = parts[i+1].startsWith(":") ? "prop" : part.startsWith('"') ? "val" : "num";
      return `<span class="${type}">${esc(part)}</span>`;
    }).join("");
}

export function repairDetail(repair) {
  if (!repair) return "";
  return `<div class="repair-title">${icon("interrupt")}Interruption repair <b>${latency(repair.cutMs)} ms</b></div>
    <div class="small">Retained prefix</div><p class="kept">${esc(repair.heard) || "(no audio committed)"}</p>
    <div class="small">Discarded · ${repair.discarded.length} characters</div><p class="lost"><del>${esc(repair.discarded) || "(none)"}</del></p>
    <div class="breakdown"><span>Buffered <b>${repair.buffered.length}</b></span><span>Unsent <b>${repair.unsent.length}</b></span>
    <span>Playback <b>${repair.durationUntilInterruptMs ?? "—"} ms</b></span></div>
    <p class="muted">${repair.exact ? "Exact prefix match" : "Boundary mismatch · common prefix retained"} · Cut latency measures local cancellation and history repair.</p>`;
}

export function inspector({ data, modal, copy }) {
  let frozen, filter = "all", focused, selectedId, source, auto = true;
  function show(item, call) {
    source = item?.frame;
    $("frame-title").textContent = item ? `Frame ${String(item.seq).padStart(4,"0")}` : "Frame detail";
    $("json").innerHTML = source ? syntax(source) : "No matching frames.";
    $("copy-frame").disabled = !source;
    const cuts = call?.repairs || [];
    const repair = item && cuts.findLast(r => r.frameSeq === item.seq) || cuts.at(-1);
    const latest = call?.tools.at(-1);
    const info = repair ? repairDetail(repair) : latest ? `<div class="repair-title">${icon("tools")}Latest function call</div>
      <code>${esc(latest.name)}</code><pre>${syntax({arguments:latest.args, result:latest.result})}</pre>` : "";
    update($("wire-repair"), info);
    $("wire-repair").hidden = !info;
  }
  function render() {
    if ($("protocol").hidden) return;
    const { frames, call } = frozen || data();
    const q = $("search").value.trim().toLowerCase();
    const matches = frames.filter(r => (filter === "all" || filter === r.direction || filter === r.frame.type) &&
      (!q || JSON.stringify(r.frame).toLowerCase().includes(q)));
    const list = $("frames");
    if (selectedId !== call?.callSid) {
      selectedId = call?.callSid;
      auto = true; focused = null;
    }
    const chosen = !auto && matches.find(r => r.seq === focused) ||
      matches.findLast(r => r.frame.type === "interrupt") || matches.findLast(r => r.direction === "in") || matches.at(-1);
    const follow = auto && list.scrollTop < 5;
    const prev = list.scrollHeight;
    const oldTop = list.scrollTop;
    const rows = matches.slice().reverse().map(({ at, seq, direction, frame }) => {
      const val = frame.voicePrompt || frame.token || frame.digit || frame.utteranceUntilInterrupt || frame.description || frame.callSid || frame.handoffData || "";
      return `<button class="wire-cols ${direction}" data-key="${seq}" aria-pressed="${seq===chosen?.seq}">
        <time>${timecode(at)}</time><span class="flow">${direction==="in"?"↙ IN":"↗ OUT"}</span>
        <span class="type ${frame.type}">${frame.type}</span>
        <span class="payload">${esc(frame.type==="text"?JSON.stringify(val):val)}${frame.last ? '<b>last</b>':""}</span></button>`;
    }).join("");
    if (update(list,rows || '<p class="empty">No matching frames on this call.</p>')) {
      if (follow) list.scrollTop = 0;
      else if (prev && prev < list.scrollHeight) list.scrollTop = oldTop + list.scrollHeight - prev;
    }
    show(chosen,call);
    $("wire-count").innerHTML = `<span class="${frozen?"amber":"online"}"><i class="dot"></i>${frozen?"Paused":"Following"}</span>
      ${matches.length} of ${frames.length} frames <span>${frames.filter(r=>r.frame.type==="text").length} text tokens</span>`;
    document.querySelectorAll("[data-filter]").forEach(b => b.setAttribute("aria-pressed", String(filter===b.dataset.filter)));
  }
  $("frames").onclick = e => {
    const target = e.target.closest("button");
    if (target) { focused = Number(target.dataset.key); auto = false; render(); }
  };
  $("filters").onclick = e => {
    if (!e.target.dataset.filter) return;
    filter = e.target.dataset.filter;
    $("frames").scrollTop = 0;
    auto = true; render();
  };
  $("search").oninput = () => { auto = true; $("frames").scrollTop = 0; render(); };
  $("copy-frame").onclick = () => copy(JSON.stringify(source,null,2), "Frame copied");
  $("pause").onclick = () => {
    frozen = frozen ? null : structuredClone(data());
    $("pause").setAttribute("aria-pressed", String(!!frozen));
    $("pause").innerHTML = frozen ? icon("play")+"Resume" : icon("pause")+"Pause";
    if (!frozen) { auto = true; $("frames").scrollTop = 0; }
    render();
  };
  $("xml-btn").onclick = () => {
    const twiml = buildConversationRelayTwiml({ wsUrl: "wss://voice.example.com"+RELAY_PATH });
    modal("TwiML example", `<p>Example response from <code>POST /twiml</code>. The live server uses the configured public domain and verifies Twilio’s request.</p><pre>${esc(twiml)}</pre>`);
  };
  return { render, reset() {
    if (frozen) $("pause").click();
    auto = true; focused = null; filter = "all"; $("search").value = ""; $("frames").scrollTop = 0;
  } };
}

// Lengths are reconciled characters, not synthetic waveform or network timings.
export function interruptionAnalysis(call, incident) {
  const cut = call.repairs.at(-1);
  const next = call.transcript[cut.transcriptIndex + 1];
  const segments = [["Retained",cut.heard],["Buffered",cut.buffered],["Unsent",cut.unsent]];
  const units = incident?.assignments.filter(a => !a.releasedAt).map(a => a.skill+" "+a.unit) || [];
  const status = incident?.isolation;
  const text = next ? (next.role==="keypad" ? "DTMF " : "")+next.text : "";
  return `<div class="analysis">
    <div class="analysis-top">
      <div><span class="small">Cut latency</span><strong>${latency(cut.cutMs)} <small>ms</small></strong></div>
      <div><span class="small">Playback</span><strong>${cut.durationUntilInterruptMs ?? "—"} <small>ms</small></strong></div>
      <div><span class="small">Discarded</span><strong>${cut.discarded.length} <small>chars</small></strong></div>
    </div>
    <div class="lengths" aria-hidden="true">${segments.map(([,s])=>`<i style="flex:${s.length}"></i>`).join("")}</div>
    <div class="measure-key">${segments.map(([name,s])=>`<span><i class="dot"></i>${name} <b>${s.length}</b></span>`).join("")}</div>
    <section class="cut-text">
      <h3>${icon("check")}Retained prefix</h3>
      <p class="kept">${esc(cut.heard) || "No speech committed"}</p>
      <h3>${icon("close")}Discarded continuation</h3>
      <p class="lost"><del>${esc(cut.discarded) || "None"}</del></p>
    </section>
    ${next ? `<section class="override">
      <h3>${icon(next.role==="keypad"?"keypad":"person")}${next.role==="keypad"?"Keypad interruption":"Caller override"}</h3>
      <p>${esc(text)}</p>
      <div class="result-tags">
        ${units.map(unit=>`<span>${icon("crew")}${esc(unit)}</span>`).join("")}
        ${status?.kind ? `<span>${icon("lock")}${esc(status.kind)} · ${esc(status.status.toLowerCase())}</span>` : ""}
      </div></section>`:""}
    <div class="analysis-footer"><span class="${cut.exact?"good":"amber"}">${icon(cut.exact?"check":"warning")}${cut.exact?"Exact prefix match":"Common prefix retained"}</span>
      <button class="button" id="inspect-cut">Open wire inspector ${icon("next")}</button></div>
  </div>`;
}
