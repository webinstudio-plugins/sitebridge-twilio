// Canonical JSON for plain JSON values. Sort object keys by UTF-16 code units,
// preserve array order, use ECMAScript's JSON number and string serialization.
export function canonicalJSON(value) {
  if (value === null || ["string", "boolean"].includes(typeof value) || Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + Array.from(value, canonicalJSON).join(",") + "]";
  }
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonicalJSON(value[k])).join(",") + "}";
  }
  throw new TypeError("Audit packets require finite, plain JSON data");
}

export async function checksum(value) {
  const bytes = new TextEncoder().encode(canonicalJSON(value));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export async function verifyHandoff(packet) {
  try {
    const { integrity, ...payload } = packet;
    return payload.schema === "sitebridge/2.0" && integrity?.algorithm === "SHA-256" &&
      integrity.label === "Integrity checksum" && Object.keys(integrity).length === 3 &&
      /^[0-9a-f]{64}$/.test(integrity.checksum) && await checksum(payload) === integrity.checksum;
  } catch { return false; }
}

export function clean(value) {
  return String(value ?? "").replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email redacted]")
    .replace(/\+\d(?:[ ().-]*\d){6,14}\b/g, "[phone redacted]")
    .replace(/\b(?:AC|SK)[a-f\d]{32}\b/gi, "[identifier redacted]");
}

const md = value => clean(value).replace(/[\\`*_{}\[\]()<>#+!|~]/g, "\\$&");
const section = (name, rows) => "## " + name + "\n\n" + (rows.length ? rows.map(s => "- " + s).join("\n") : "None recorded.");
const millis = value => value == null ? "unmeasured" : value.toFixed(2) + " ms";

function markdown(report) {
  const { generatedAt, incidents, runbooksReferenced, escalations, telemetry, transcript } = report;
  return [
    "# SiteBridge incident handoff", "Generated " + generatedAt,
    "Board records only. Confirm field actions independently.",
    section("Incidents", incidents.map(i => `${i.id} · ${i.severity} · ${i.status} · ${md(i.site)} — ${md(i.title)}. Isolation request ${i.isolation.status}.`)),
    section("Timeline", incidents.flatMap(i => i.timeline.map(t => `${t.at} · ${i.id} · ${md(t.text)}`))),
    section("Runbooks referenced", runbooksReferenced.map(r => `${r.id} · ${md(r.callSid)}`)),
    section("Escalations dispatched", escalations.map(e => `${e.at} · ${e.incidentId} · ${md(e.to)} · ${md(e.channel)}`)),
    section("Barge-in telemetry", [
      `${telemetry.totalTurns} turn${telemetry.totalTurns===1?'':'s'} · ${telemetry.bargeInCount} barge-in${telemetry.bargeInCount===1?'':'s'} · ${telemetry.toolCallCount} tool call${telemetry.toolCallCount===1?'':'s'}`,
      `Latest TTFT ${millis(telemetry.lastTtftMs)} · latest abort and history repair ${millis(telemetry.lastBargeInAbortMs)}`
    ]),
    section("Transcript", transcript.map(t => `${t.at} · ${md(t.callSid)} · ${t.role} · ${md(t.text)}${t.interrupted ? " (interrupted)" : ""}`))
  ].join("\n\n") + "\n";
}

export async function buildHandoff(store, { incidentId = null, reason = "After-action report" } = {}) {
  const incidents = store.incidents.filter(i => !incidentId || i.id === incidentId);
  if (incidentId && !incidents.length) throw new RangeError("Unknown incident");
  const calls = [...store.completedCalls, ...store.activeCalls.values()].filter(c =>
    !incidentId || incidents.some(i => i.callSid === c.callSid));
  const telemetry = incidentId && calls[0] ? calls[0].telemetry : store.telemetry;
  // Snapshot before the first await. Omit discarded speech, setup data, phone
  // endpoints and raw wire payloads. A seal is a separate, point-in-time copy.
  const report = {
    schema: "sitebridge/2.0", generatedAt: store.time(), reason, incidentId, incidents,
    runbooksReferenced: calls.flatMap(c => c.runbooksReferenced.map(id => ({ id, callSid: c.callSid }))),
    escalations: incidents.flatMap(i => i.escalations), telemetry,
    calls: calls.map(c => ({
      callSid: c.callSid, mode: c.mode, startedAt: c.startedAt, endedAt: c.endedAt || null,
      status: c.status, telemetry: c.telemetry, tools: c.tools,
      repairs: c.repairs.map(({ at, heard, exact, cutMs, durationUntilInterruptMs, discarded }) =>
        ({ at, heard, exact, cutMs, durationUntilInterruptMs, droppedCharacters: discarded.length }))
    })),
    transcript: calls.flatMap(c => c.transcript.map(({ at, role, text, interrupted }) =>
      ({ callSid: c.callSid, at, role, text, interrupted: !!interrupted }))).sort((a,b) => a.at.localeCompare(b.at))
  };
  const payload = JSON.parse(JSON.stringify(report, (_key, value) => typeof value === "string" ? clean(value) : value));
  payload.markdown = markdown(payload);
  const digest = await checksum(payload);
  return { ...payload, integrity: { algorithm: "SHA-256", label: "Integrity checksum", checksum: digest } };
}
