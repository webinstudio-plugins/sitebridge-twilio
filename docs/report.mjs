import { $, esc, icon, utc, latency } from "./ui.mjs";
import { verifyHandoff } from "./handoff.mjs";

const labels = { agent: "SiteBridge", caller: "Field caller", keypad: "DTMF" };

export function reportView({ getPacket, hasSeal, onPacket, copy, notice, modal }) {
  let report, sealed = false, generation = 0;
  const disable = value => {
    for (const id of ["copy-md", "export", "print"]) $(id).disabled = value;
  };
  async function render(useSeal = false) {
    const revision = ++generation;
    sealed = useSeal;
    disable(true);
    $("report-time").textContent = "Preparing audit packet…";
    $("toggle-seal").hidden = !hasSeal();
    $("toggle-seal").textContent = sealed ? "View current report" : "View sealed handoff";
    try {
      const packet = await getPacket(sealed);
      if (!await verifyHandoff(packet)) throw new Error("Checksum mismatch");
      if (revision !== generation) return;
      report = packet;
      onPacket(packet);
      const t = packet.telemetry;
      const timeline = packet.incidents.flatMap(i => i.timeline.map(e=>({ ...e, id:i.id })))
        .sort((a,b)=>a.at.localeCompare(b.at));
      $("report-time").textContent = (sealed ? "Sealed handoff" : "Current snapshot") + " · " +
        packet.generatedAt.slice(0,10) + " · " + utc(packet.generatedAt)+" UTC";
      const isolation = packet.incidents[0]?.isolation;
      $("report-body").innerHTML = `
        <section class="panel timeline">
          <div class="panel-head"><h2>${icon("log")}Incident timeline</h2><span class="section-code right">${timeline.length} event${timeline.length===1?'':'s'}</span></div>
          <div class="scroll" tabindex="0">
          <ol>${timeline.map(e=>`<li><time>${utc(e.at)}</time><div>
            <span class="small">${esc(e.kind.replaceAll("_"," "))}${packet.incidentId?"":" · "+esc(e.id)}</span>
            <p>${esc(e.text)}</p></div></li>`).join("") || '<p class="empty">No incidents recorded.</p>'}</ol>
          </div>
        </section>
        <div class="report-right">
          <section class="panel checksum">
            <div class="panel-head"><h2>${icon("verified")}SHA-256 integrity checksum</h2><span class="online right">${icon("check")}Verified</span></div>
            <div class="digest">
              <code>${packet.integrity.checksum}</code>
              <p>Checks the canonical JSON for changes. It does not verify who created the packet.</p>
              <button class="button" id="verify">${icon("verified")}Verify a JSON file</button>
            </div>
          </section>
          <section class="panel report-call">
            <div class="panel-head"><h2>${icon("radio")}Call record</h2><span class="right section-code">${packet.calls.some(c=>c.mode==="browser-simulator")?"Simulation":"Server"} · ${t.totalTurns} turn${t.totalTurns===1?'':'s'}</span></div>
            <div class="scroll" tabindex="0">
              <div class="call-facts">
                <span>${t.bargeInCount} barge-in${t.bargeInCount===1?'':'s'}</span><span>Last cut ${latency(t.lastBargeInAbortMs)} ms</span>
                ${isolation ? `<span>Isolation · ${esc(isolation.status.toLowerCase())}</span>` : ""}
              </div>
              ${packet.transcript.map(e => `<div class="line"><time>${utc(e.at)}</time><p><b>${labels[e.role]}</b> ${esc(e.text)}
                ${e.interrupted ? '<span class="cut-tag">Interrupted</span>' : ""}</p></div>`).join("")}
            </div>
          </section>
        </div>
        <p class="print-only">SiteBridge · ${esc(packet.reason)} · Board records only. Field actions require independent verification.</p>`;
      $("verify").onclick = () => $("verify-file").click();
      disable(false);
    } catch {
      if (revision !== generation) return;
      $("report-time").textContent = "Could not verify this packet. Refresh to retry.";
      $("report-body").replaceChildren();
    }
  }

  $("toggle-seal").onclick = () => render(!sealed);
  $("refresh").onclick = () => render(false);
  $("print").onclick = () => window.print();
  $("copy-md").onclick = () => copy(report.markdown, "Markdown copied");
  $("export").onclick = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(report,null,2)+"\n"], { type:"application/json" }));
    const link = document.createElement("a");
    link.download = `sitebridge-${report.incidentId || "board"}-${report.generatedAt.replaceAll(":","-")}.json`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),3000);
    notice("JSON export started");
  };
  $("verify-file").onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    let ok = false;
    try {
      if (file.size <= 8_000_000) ok = await verifyHandoff(JSON.parse(await file.text()));
    } catch { /* Invalid file. */ }
    modal(ok ? "Integrity checksum matched" : "Verification failed",
      `<p>${esc(file.name)}</p><p>${ok ? "The SHA-256 checksum matches the file’s canonical JSON. This does not establish authorship." :
        "The packet was changed, is invalid, or exceeds the 8 MB verification limit."}</p>`);
  };
  return { render };
}
