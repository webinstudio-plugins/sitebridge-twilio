import { RUNBOOKS } from "./incident-store.mjs";
import { sanitizeForVoice } from "./conversation-relay.mjs";

function clean(value) {
  return String(value ?? "").replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email redacted]")
    .replace(/\+\d(?:[ ().-]*\d){6,14}\b/g, "[phone redacted]")
    .replace(/\s+/g, " ").trim();
}

// Keep caller-controlled text on a single line and quote Markdown punctuation.
const md = value => clean(value).replace(/[\\`*_{}\[\]()<>#+!|~]/g, "\\$&");
const section = (name, rows) => "## " + name + "\n\n" + (rows.length ? rows.map(s => "- " + s).join("\n") : "None recorded.");
const millis = value => value == null ? "unmeasured" : value.toFixed(2) + " ms";

export function buildHandoff(store) {
  const calls = [...store.completedCalls, ...store.activeCalls.values()];
  const incidents = store.incidents.map(i => ({
    id: i.id, title: clean(i.title), site: clean(i.site), summary: clean(i.summary), severity: i.severity,
    status: i.status, safetyHoldVerified: Boolean(i.safetyHoldVerified), updatedAt: i.updatedAt
  }));
  const runbooksReferenced = calls.flatMap(call => call.runbooksReferenced.map(id => ({
    callSid: clean(call.callSid), id, title: RUNBOOKS.find(r => r.id === id).title
  })));
  const escalations = store.incidents.flatMap(i => i.escalations.map(e => ({
    incidentId: i.id, at: e.at, to: clean(e.to), channel: e.channel, message: clean(e.message)
  })));
  const transcript = calls.flatMap(call => call.transcript.map(t => ({
    callSid: clean(call.callSid), at: t.at, role: t.role, text: sanitizeForVoice(clean(t.text)),
    interrupted: Boolean(t.interrupted)
  }))).sort((a, b) => a.at.localeCompare(b.at));
  const telemetry = { ...store.telemetry };
  const callSummaries = calls.map(c => ({ callSid: clean(c.callSid), startedAt: c.startedAt,
    endedAt: c.endedAt || null, status: c.status, telemetry: { ...c.telemetry } }));
  const generatedAt = new Date().toISOString();
  const markdown = [
    "# SiteBridge incident handoff", "Generated " + generatedAt,
    section("Incidents", incidents.map(i => `${i.id} · ${i.severity} · ${i.status} · ${md(i.site)} — ${md(i.title)}. ${md(i.summary)}${i.safetyHoldVerified ? " (safety hold verified)" : ""}`)),
    section("Runbooks referenced", runbooksReferenced.map(r => `${r.id} · ${md(r.title)} · ${md(r.callSid)}`)),
    section("Escalations dispatched", escalations.map(e => `${e.at} · ${e.incidentId} · ${md(e.to)} · ${md(e.channel)}`)),
    section("Barge-in telemetry", [
      `${telemetry.totalTurns} turns · ${telemetry.bargeInCount} barge-ins · ${telemetry.toolCallCount} tool calls`,
      `Latest TTFT: ${millis(telemetry.lastTtftMs)} · latest abort and history repair: ${millis(telemetry.lastBargeInAbortMs)}`
    ]),
    section("Transcript", transcript.map(t => `${t.at} · ${md(t.callSid)} · ${t.role}: ${md(t.text)}${t.interrupted ? " (interrupted)" : ""}`))
  ].join("\n\n") + "\n";
  return { generatedAt, incidents, runbooksReferenced, escalations, telemetry, calls: callSummaries, transcript, markdown };
}
