// In-memory + JSON-snapshot incident, runbook, and call telemetry store for SiteBridge.
// Shared between Twilio Conversation Relay tool calls, REST API, and live Ops Board WebSocket stream.
import crypto from "node:crypto";

export const RUNBOOKS = [
  {
    id: "RB-PWR-01",
    category: "power",
    title: "Substation Transfer Switch Failover",
    keywords: ["power", "substation", "breaker", "generator", "outage", "voltage", "ats", "transfer switch"],
    steps: [
      "Verify primary feeder lock-out tag-out before manual bypass.",
      "Confirm auxiliary diesel generator frequency holds between 59.8 and 60.2 Hertz.",
      "Engage Manual Transfer Switch Position B and monitor bus voltage for 60 seconds.",
      "Page Regional Grid Operations if transformer core temperature exceeds 85 degrees Celsius."
    ],
    escalationContact: "Grid Ops Lead (Dana Park, +1-555-0142)",
    safetyWarning: "Arc-flash PPE category 2 mandatory within 3 meters of switchgear."
  },
  {
    id: "RB-NET-02",
    category: "network",
    title: "Edge Optical Backhaul Flap & BGP Failover",
    keywords: ["fiber", "bgp", "router", "packet", "latency", "backhaul", "uplink", "switch", "network", "cut"],
    steps: [
      "Check optical RX power on primary SFP+ port; values below minus 18 dBm indicate physical fiber attenuation.",
      "Shift customer ingress traffic to secondary microwave or LTE backup link via BGP local-pref 80.",
      "Run OTDR distance-to-fault check to isolate splice vault location.",
      "Dispatch fiber splicing crew with estimated fault meter reading."
    ],
    escalationContact: "NOC Tier-3 Engineer (Samira Haddad, +1-555-0189)",
    safetyWarning: "Never inspect active fiber patch cords directly; invisible Class 1M laser emission."
  },
  {
    id: "RB-HVAC-03",
    category: "cooling",
    title: "Data Hall Chiller Loop Thermal Excursion",
    keywords: ["chiller", "cooling", "temperature", "thermal", "hvac", "water", "leak", "crac", "hot aisle"],
    steps: [
      "Open backup chilled-water bypass valve to restore supply flow above 400 gallons per minute.",
      "Verify cold-aisle intake stays below 27 degrees Celsius across racks A1 through D12.",
      "Inspect floor moisture sensors for glycol loop rupture before restarting primary pump.",
      "Notify Facilities Duty Manager if rack intake crosses 30 degrees Celsius for more than 5 minutes."
    ],
    escalationContact: "Facilities Duty Manager (Carlos Mendez, +1-555-0167)",
    safetyWarning: "Slip hazard around chilled-water manifold; isolate electrical busbars if standing water appears."
  },
  {
    id: "RB-API-04",
    category: "software",
    title: "Production Payment Gateway Elevated 5xx Latency",
    keywords: ["500", "502", "503", "504", "api", "database", "latency", "checkout", "gateway", "timeout", "deploy"],
    steps: [
      "Check active connection pool saturation on primary PostgreSQL read-write cluster.",
      "Compare p99 error rate against the last release SHA deployed within 30 minutes.",
      "Trigger immediate canary rollback if error rate exceeds 2 percent across two consecutive minutes.",
      "Post customer status update on status page within 10 minutes of SEV-1 declaration."
    ],
    escalationContact: "Incident Commander (Elena Rostova, +1-555-0194)",
    safetyWarning: "Do not flush Redis idempotency keys during active payment retries."
  }
];

export const ON_CALL_ROSTER = [
  { id: "eng-grid", name: "Dana Park", role: "Grid Operations Lead", specialty: "power", status: "available" },
  { id: "eng-noc", name: "Samira Haddad", role: "NOC Tier-3 Engineer", specialty: "network", status: "available" },
  { id: "eng-fac", name: "Carlos Mendez", role: "Facilities Duty Manager", specialty: "cooling", status: "available" },
  { id: "eng-ic", name: "Elena Rostova", role: "Principal Incident Commander", specialty: "software", status: "available" }
];

function initialTelemetry() {
  return { lastTtftMs: null, lastBargeInAbortMs: null, totalTurns: 0, bargeInCount: 0, toolCallCount: 0, turnState: "IDLE" };
}

export class IncidentStore {
  constructor() {
    this.listeners = new Set();
    this.nextSeq = 104;
    this.incidents = [
      {
        id: "INC-101",
        title: "West Bay Substation Auxiliary Sensor Drift",
        site: "West Bay Substation 4",
        severity: "SEV-3",
        status: "MONITORING",
        summary: "Thermocouple channel 2 reporting +4C offset; redundant sensor nominal.",
        caller: "+15550100101",
        callSid: "CA_SEED_101",
        createdAt: new Date(Date.now() - 42 * 60_000).toISOString(),
        updatedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
        escalations: [],
        timeline: [
          { at: new Date(Date.now() - 42 * 60_000).toISOString(), kind: "CREATED", text: "Logged by night shift inspection." }
        ]
      },
      {
        id: "INC-102",
        title: "North Tower Fiber Uplink Attenuation",
        site: "North Tower Pop-2",
        severity: "SEV-2",
        status: "INVESTIGATING",
        summary: "Optical RX dropped to -19.4 dBm on primary trunk; backup LTE active.",
        caller: "+15550100102",
        callSid: "CA_SEED_102",
        createdAt: new Date(Date.now() - 19 * 60_000).toISOString(),
        updatedAt: new Date(Date.now() - 7 * 60_000).toISOString(),
        escalations: [{ to: "Samira Haddad", channel: "SMS", at: new Date(Date.now() - 15 * 60_000).toISOString() }],
        timeline: [
          { at: new Date(Date.now() - 19 * 60_000).toISOString(), kind: "CREATED", text: "Auto-triaged from field voice call." },
          { at: new Date(Date.now() - 15 * 60_000).toISOString(), kind: "ESCALATED", text: "Paged Samira Haddad (NOC Tier-3)." }
        ]
      }
    ];
    this.activeCalls = new Map();
    this.completedCalls = [];
    this.telemetry = initialTelemetry();
    this.eventLog = [];
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(type, payload) {
    const evt = {
      id: "EVT-" + crypto.randomBytes(4).toString("hex"),
      at: new Date().toISOString(),
      type,
      payload
    };
    this.eventLog.unshift(evt);
    if (this.eventLog.length > 120) this.eventLog.length = 120;
    for (const fn of this.listeners) {
      try { fn(evt); } catch {}
    }
    return evt;
  }

  snapshot() {
    return {
      incidents: this.incidents,
      activeCalls: [...this.activeCalls.values()],
      telemetry: { ...this.telemetry },
      runbooks: RUNBOOKS.map(({ id, category, title, escalationContact }) => ({ id, category, title, escalationContact })),
      roster: ON_CALL_ROSTER,
      recentEvents: this.eventLog.slice(0, 40)
    };
  }

  registerCall({ callSid, from, to, mode = "twilio" }) {
    const call = {
      callSid,
      from: from || "unknown",
      to: to || "SiteBridge Hotline",
      mode,
      startedAt: new Date().toISOString(),
      status: "LIVE",
      turns: 0,
      bargeIns: 0,
      lastLatencyMs: null,
      transcript: [],
      runbooksReferenced: [],
      telemetry: initialTelemetry()
    };
    this.activeCalls.set(callSid, call);
    this.emit("CALL_CONNECTED", call);
    this.measure(callSid, "LISTENING");
    return call;
  }

  measure(callSid, turnState, { increment, ...timings } = {}) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    for (const metrics of [call.telemetry, this.telemetry]) {
      if (increment) metrics[increment]++;
      Object.assign(metrics, timings, { turnState });
    }
    // An idle line should never hide a different line's active turn.
    if (["IDLE", "LISTENING"].includes(turnState)) {
      const busy = [...this.activeCalls.values()].find(c => !["IDLE", "LISTENING"].includes(c.telemetry.turnState));
      this.telemetry.turnState = busy?.telemetry.turnState || (this.activeCalls.size ? "LISTENING" : "IDLE");
    }
    this.emit("TELEMETRY", { callSid, ...call.telemetry });
  }

  appendTranscript(callSid, role, text, meta = {}) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    const entry = { at: new Date().toISOString(), role, text, ...meta };
    call.transcript.push(entry);
    if (role === "caller") call.turns += 1;
    if (meta.latencyMs != null) call.lastLatencyMs = meta.latencyMs;
    this.emit("TRANSCRIPT", { callSid, entry });
    return entry;
  }

  recordBargeIn(callSid, utteranceUntilInterrupt) {
    const call = this.activeCalls.get(callSid);
    if (call) call.bargeIns += 1;
    this.emit("BARGE_IN", { callSid, utteranceUntilInterrupt });
  }

  endCall(callSid) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    call.status = "ENDED";
    call.endedAt = new Date().toISOString();
    this.completedCalls.push(call);
    if (this.completedCalls.length > 100) this.completedCalls.shift();
    this.activeCalls.delete(callSid);
    call.telemetry.turnState = "IDLE";
    const live = [...this.activeCalls.values()];
    this.telemetry.turnState = live.find(c => c.telemetry.turnState !== "LISTENING")?.telemetry.turnState ||
      (live.length ? "LISTENING" : "IDLE");
    this.emit("CALL_ENDED", { callSid, turns: call.turns, bargeIns: call.bargeIns });
  }

  logIncident({ title, site, severity = "SEV-2", summary, caller = "field-caller", callSid = "" }) {
    const normSev = ["SEV-1", "SEV-2", "SEV-3"].includes(String(severity).toUpperCase())
      ? String(severity).toUpperCase()
      : "SEV-2";
    const id = `INC-${this.nextSeq++}`;
    const now = new Date().toISOString();
    const inc = {
      id,
      title: String(title || "Field Incident").slice(0, 120),
      site: String(site || "Unspecified Site").slice(0, 80),
      severity: normSev,
      status: "OPEN",
      summary: String(summary || title || "").slice(0, 500),
      caller,
      callSid,
      createdAt: now,
      updatedAt: now,
      escalations: [],
      timeline: [{ at: now, kind: "CREATED", text: `Opened via live voice call (${normSev}).` }]
    };
    this.incidents.unshift(inc);
    this.emit("INCIDENT_CREATED", inc);
    return inc;
  }

  updateIncident({ incidentId, severity, status, note }) {
    const inc = this.incidents.find(i => i.id.toLowerCase() === String(incidentId || "").toLowerCase()) || this.incidents[0];
    if (!inc) return { ok: false, reason: `Incident ${incidentId} not found.` };
    const now = new Date().toISOString();
    const changes = [];
    if (severity && ["SEV-1", "SEV-2", "SEV-3"].includes(severity.toUpperCase())) {
      inc.severity = severity.toUpperCase();
      changes.push(`severity set to ${inc.severity}`);
    }
    if (status && ["OPEN", "INVESTIGATING", "MITIGATED", "RESOLVED"].includes(status.toUpperCase())) {
      inc.status = status.toUpperCase();
      changes.push(`status set to ${inc.status}`);
    }
    if (note) changes.push(String(note).slice(0, 240));
    inc.updatedAt = now;
    inc.timeline.push({ at: now, kind: "UPDATED", text: changes.join("; ") || "Updated via voice." });
    this.emit("INCIDENT_UPDATED", inc);
    return { ok: true, incident: inc };
  }

  verifySafetyHold(incident, callSid) {
    if (!incident || ["RESOLVED", "MITIGATED"].includes(incident.status)) return { ok: false };
    if (!incident.safetyHoldVerified) {
      incident.safetyHoldVerified = true;
      incident.updatedAt = new Date().toISOString();
      incident.timeline.push({ at: incident.updatedAt, kind: "SAFETY_HOLD_VERIFIED", text: "Caller confirmed the safety hold via keypad 9." });
      this.emit("SAFETY_HOLD_VERIFIED", { callSid, incidentId: incident.id });
    }
    return { ok: true, incidentId: incident.id };
  }

  lookupRunbook({ query }, callSid) {
    const q = String(query || "").toLowerCase();
    let best = null;
    let bestScore = 0;
    for (const rb of RUNBOOKS) {
      let score = 0;
      for (const kw of rb.keywords) {
        if (q.includes(kw)) score += 2;
      }
      if (q.includes(rb.category)) score += 2;
      if (q.includes(rb.id.toLowerCase())) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = rb;
      }
    }
    if (!best) return { ok: false, reason: "No matching field runbook found for that symptom.", availableCategories: RUNBOOKS.map(r => r.category) };
    const call = this.activeCalls.get(callSid);
    if (call && !call.runbooksReferenced.includes(best.id)) call.runbooksReferenced.push(best.id);
    this.emit("RUNBOOK_LOOKUP", { callSid, query, runbookId: best.id, title: best.title });
    return { ok: true, runbook: best };
  }

  dispatchEscalation({ incidentId, specialty, message }) {
    const inc = this.incidents.find(i => i.id.toLowerCase() === String(incidentId || "").toLowerCase()) || this.incidents[0];
    const spec = String(specialty || "software").toLowerCase();
    const person = ON_CALL_ROSTER.find(p => p.specialty === spec || p.name.toLowerCase().includes(spec)) || ON_CALL_ROSTER[3];
    const now = new Date().toISOString();
    const dispatch = {
      dispatchId: "DSP-" + crypto.randomBytes(3).toString("hex").toUpperCase(),
      incidentId: inc ? inc.id : "UNASSIGNED",
      to: person.name,
      role: person.role,
      channel: "SMS + Priority Voice Page",
      message: String(message || (inc ? `${inc.severity} at ${inc.site}: ${inc.title}` : "Urgent field assistance requested")).slice(0, 240),
      at: now
    };
    if (inc) {
      inc.escalations.push(dispatch);
      inc.updatedAt = now;
      inc.timeline.push({ at: now, kind: "ESCALATED", text: `Paged ${person.name} (${person.role}).` });
    }
    this.emit("ESCALATION_DISPATCHED", dispatch);
    return { ok: true, dispatch };
  }

  getActiveIncidents() {
    return this.incidents.filter(i => !["MITIGATED", "RESOLVED"].includes(i.status))
      .map(({ id, title, site, severity, status }) => ({ id, title, site, severity, status }));
  }
}
