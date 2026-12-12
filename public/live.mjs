import { $, esc, icon } from "./ui.mjs";
import { IncidentStore } from "./incident-store.mjs";

export function liveFeed({ changed, modal, notice, updateAccess }) {
  let snapshot = new IncidentStore().snapshot(), frames = [], online = false, offset = 0;
  let settings, socket, backoff = 500, closed = false;
  function open() {
    if (closed) return;
    const ws = socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws/ops");
    ws.onmessage = e => {
      if (socket !== ws) return;
      const frame = JSON.parse(e.data);
      if (frame.type === "WIRE") {
        frames.push(frame.record);
        if (frames.length > 1200) frames.shift();
        const { direction, callSid, frame: token } = frame.record;
        const current = snapshot.activeCalls.find(c => c.callSid === callSid);
        if (current && direction === "out" && token.type === "text") current.draft = (current.draft || "") + token.token;
      } else if (frame.snapshot) {
        snapshot = frame.snapshot;
        offset = snapshot.serverTime - Date.now();
        if (frame.type === "SNAPSHOT") {
          online = true; backoff = 500;
          frames = frame.frames;
          settings = frame;
          $("outbound").disabled = !settings.outboundConfigured;
          $("outbound").title = settings.outboundConfigured ? "Call a verified destination" : "Twilio outbound calling is not configured";
          $("disclaimer").textContent = (frame.twilioConfigured ? "Twilio configured" : "Twilio credentials incomplete") + " · Board records only";
        }
      }
      changed();
    };
    ws.onclose = async () => {
      if (closed || socket !== ws) return;
      online = false;
      $("disclaimer").textContent = "Ops feed disconnected · Retrying";
      changed();
      try {
        const res = await fetch("/api/state", { cache:"no-store" });
        if (res.status === 403) { updateAccess("locked"); return; }
      } catch { /* Retry after backoff. */ }
      setTimeout(open, backoff);
      backoff = Math.min(backoff*2,15000);
    };
  }
  $("outbound").onclick = () => {
    if (!settings?.outboundConfigured) return;
    modal("Place a Twilio call", `<p>Calls use your Twilio account and may incur charges. Use a destination you have permission to call.</p>
      <form id="dial-form">
        <label>Destination number<input id="number" type="tel" autocomplete="off" required pattern="\\+[1-9][0-9]{6,14}" placeholder="+14155550199"></label>
        ${settings.outboundPasscode?'<label>Outbound passcode<input id="dial-secret" type="password" required autocomplete="off"></label>':""}
        <button class="primary">${icon("phone")}Place call</button><p role="status" id="dial-result"></p>
      </form>`);
    const form = $("dial-form");
    form.onsubmit = async e => {
      e.preventDefault();
      const button = form.querySelector("button"), result = $("dial-result");
      if (button.disabled) return;
      button.disabled = true;
      try {
        const headers = { "Content-Type":"application/json" };
        if ($("dial-secret")) headers["X-SiteBridge-Secret"] = $("dial-secret").value;
        const response = await fetch("/api/call", { method:"POST", headers, body:JSON.stringify({ to:$("number").value }) });
        const data = await response.json();
        result.textContent = data.ok ? "Twilio call requested." : data.error;
      } catch { result.textContent = "Call status unavailable. Check Twilio before retrying."; }
      finally { button.disabled = false; }
    };
  };
  $("access-form").onsubmit = async e => {
    e.preventDefault();
    try {
      const r = await fetch("/api/ops/login", { method:"POST", headers:{"Content-Type":"application/json"},
        body: JSON.stringify({ passcode:$("passcode").value }) });
      $("passcode").value = "";
      if (!r.ok) throw new Error();
      updateAccess("open");
    } catch { $("access-note").textContent = "Could not unlock the board. Check the passcode and server settings."; }
  };
  window.addEventListener("pagehide", () => { closed = true; socket?.close(); });
  return {
    open, snapshot: () => snapshot, online: () => online, frames: () => frames, now: () => Date.now()+offset,
    confirmClosure(incident) {
      if (!incident || !online) return;
      const { id, callSid, updatedAt } = incident;
      modal("Close " + id + "?", `<p>${esc(incident.title)} · ${esc(incident.site)}</p>
        <p>Close this board record and release its assigned units. Verify the field status independently before closing.</p>
        <button class="primary" id="confirm-closure">Close incident and release units</button><p role="status" id="closure-status"></p>`);
      const button = $("confirm-closure"), status = $("closure-status");
      button.onclick = async () => {
        button.disabled = true;
        try {
          const response = await fetch("/api/incidents/" + encodeURIComponent(id) + "/resolve", {
            method: "POST", headers: { "Content-Type":"application/json" }, body: JSON.stringify({ callSid, updatedAt })
          });
          const result = await response.json();
          if (!response.ok) { status.textContent = result.error; return; }
          if (button.isConnected) $("modal").close();
          notice(id + " closed on the board");
        } catch {
          status.textContent = "Status unavailable. Check the board before retrying.";
        }
      };
    },
    async getPacket(incidentId, sealed) {
      const url = new URL("/api/handoff",location.origin);
      if (incidentId) url.searchParams.set("incidentId",incidentId);
      if (sealed) url.searchParams.set("sealed","1");
      const response = await fetch(url, { cache:"no-store" });
      if (!response.ok) throw new Error("Handoff unavailable");
      return response.json();
    }
  };
}
