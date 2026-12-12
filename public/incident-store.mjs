// Coordinates are on the fictional Port Mason sector diagram, in SVG units.
export const ZONES = {
  B4: { name: "Harbor Substation 7", point: [534, 188] },
  C2: { name: "Westport School", point: [297, 262] },
  B6: { name: "East Channel Bridge", point: [708, 194] },
  D3: { name: "South Works", point: [403, 335] }
};

export const SLA_MINUTES = { P0: 8, P1: 15, P2: 30 };
export const CREWS = [
  { id: "E-04", skill: "Electrical", base: [186, 108], ready: 45, speed: 43 },
  { id: "H-02", skill: "Hazmat", base: [788, 104], ready: 95, speed: 39 },
  { id: "S-07", skill: "Structural", base: [768, 315], ready: 65, speed: 37 },
  { id: "M-01", skill: "Medical", base: [165, 312], ready: 30, speed: 48 }
];

export const RUNBOOKS = [
  { id: "RB-PWR-01", category: "power", title: "Substation incident reporting", contact: "Grid operations lead", test: /power|substation|breaker|voltage|electri|arc flash/i },
  { id: "RB-NET-02", category: "network", title: "Optical backhaul outage", contact: "Network operations lead", test: /network|fiber|optical|router|uplink|bgp/i },
  { id: "RB-HVAC-03", category: "cooling", title: "Cooling system alarm", contact: "Facilities duty manager", test: /chiller|hvac|cooling|temperature/i },
  { id: "RB-API-04", category: "software", title: "Service disruption", contact: "Service incident commander", test: /api|checkout|payment|software|database/i }
];

// Turn points follow the service roads and two river crossings in sector.mjs.
// Map travel and ETA share this geometry.
const roads = {
  "E-04": {
    B4: [[324,108],[359,150],[466,150]],
    C2: [[280,108],[280,158],[297,199]],
    B6: [[324,108],[359,150],[466,150],[534,188]],
    D3: [[324,108],[359,150],[387,150],[387,281],[376,310]]
  },
  "H-02": {
    B4: [[721,188]], C2: [[721,188],[297,188]], B6: [[721,188]],
    D3: [[721,188],[533,188],[533,282],[565,311],[427,309]]
  },
  "S-07": {
    B4: [[763,263],[789,236],[789,188]],
    C2: [[731,315],[612,309],[427,309],[386,282],[297,282]],
    B6: [[763,263],[789,236],[789,188]], D3: [[731,315],[612,309],[427,309]]
  },
  "M-01": {
    B4: [[271,282],[386,282],[387,188]], C2: [[271,282],[297,282]],
    B6: [[271,282],[386,282],[387,188]], D3: [[271,282],[386,282],[427,309]]
  }
};

export function routeFor(crew, zone) {
  return [crew.base, ...roads[crew.id][zone], ZONES[zone].point];
}

export function positionOnRoute(route, fraction) {
  const lengths = route.slice(1).map(([x,y], i) => Math.hypot(x - route[i][0], y - route[i][1]));
  let left = Math.max(0, fraction) * lengths.reduce((a,b) => a + b, 0);
  for (const [i, length] of lengths.entries()) {
    if (length && left <= length) return route[i].map((x,j) => x + (route[i+1][j] - x) * left / length);
    left -= length;
  }
  return route.at(-1);
}

export function estimate(crew, zone) {
  const route = routeFor(crew, zone);
  const distance = route.slice(1).reduce((s,[x,y],i) => s + Math.hypot(x - route[i][0], y - route[i][1]), 0);
  // Diagram scale is 11 m per unit. Include roll-out time and a crossing delay.
  const km = distance * .011;
  const crossing = (crew.base[0] > 670) !== (ZONES[zone].point[0] > 670);
  return { distanceKm: Math.round(km * 10) / 10, etaSec: Math.ceil(crew.ready + km / crew.speed * 3600 + (crossing ? 45 : 0)) };
}

function metrics() {
  return { lastTtftMs: null, lastBargeInAbortMs: null, totalTurns: 0, bargeInCount: 0, toolCallCount: 0, turnState: "IDLE" };
}

export class IncidentStore {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.listeners = new Set();
    this.wireListeners = new Set();
    this.nextSeq = 104;
    this.sequence = 0;
    this.incidents = [];
    this.roster = CREWS.map(c => ({ ...c, assignment: null }));
    this.activeCalls = new Map();
    this.completedCalls = [];
    this.telemetry = metrics();
    this.eventLog = [];
    this.frames = [];
    this.seals = new Map();
  }

  time() { return new Date(this.now()).toISOString(); }
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  onWire(fn) { this.wireListeners.add(fn); return () => this.wireListeners.delete(fn); }

  wire(callSid, direction, frame) {
    const record = { seq: ++this.sequence, at: this.time(), callSid, direction, frame };
    this.frames.push(record);
    if (this.frames.length > 1200) this.frames.shift();
    for (const fn of this.wireListeners) fn(record);
    return record.seq;
  }

  emit(type, payload = {}) {
    const event = { id: ++this.sequence, at: this.time(), type, payload: structuredClone(payload) };
    this.eventLog.unshift(event);
    if (this.eventLog.length > 160) this.eventLog.pop();
    for (const fn of this.listeners) fn(event);
    return event;
  }

  expirePending() {
    for (const inc of this.incidents) {
      const gate = inc.isolation;
      if (gate.status !== "PENDING" || gate.expiresAt > this.now()) continue;
      inc.isolation = { status: "CANCELLED", reason: "expired", kind: gate.kind };
      this.note(inc, "ISOLATION_EXPIRED", "Confirmation window expired. Request withdrawn.");
    }
  }

  snapshot() {
    // Keep an ended line selectable while it still owns a unit. Otherwise
    // its assignment could outlive the ten recent calls shown on the board.
    const assigned = new Set(this.roster.map(c => c.assignment?.incidentId).filter(Boolean));
    const completedCalls = this.completedCalls.filter((call, index) =>
      index >= this.completedCalls.length - 10 || assigned.has(call.incidentId));
    return {
      incidents: this.incidents, roster: this.roster, activeCalls: [...this.activeCalls.values()],
      completedCalls, telemetry: { ...this.telemetry },
      runbooks: RUNBOOKS.map(({ id, category, title, contact }) => ({ id, category, title, contact })),
      recentEvents: this.eventLog.slice(0, 40), serverTime: this.now()
    };
  }

  registerCall({ callSid, from, to, mode }) {
    const call = {
      callSid, from: from || "unknown", to: to || "SiteBridge", mode, startedAt: this.time(),
      status: "LIVE", turns: 0, bargeIns: 0, transcript: [], repairs: [], tools: [],
      runbooksReferenced: [], telemetry: metrics(), incidentId: null
    };
    this.activeCalls.set(callSid, call);
    this.emit("CALL_CONNECTED", { callSid, mode });
    this.measure(callSid, "LISTENING");
    return call;
  }

  measure(callSid, turnState, { increment, ...timings } = {}) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    for (const m of [call.telemetry, this.telemetry]) {
      if (increment) m[increment]++;
      Object.assign(m, timings, { turnState });
    }
    if (turnState === "LISTENING") this.refreshState();
    this.emit("TELEMETRY", { callSid, ...call.telemetry });
  }

  refreshState() {
    const busy = [...this.activeCalls.values()].find(c => ["THINKING","TOOL_RUNNING","SPEAKING"].includes(c.telemetry.turnState));
    this.telemetry.turnState = busy?.telemetry.turnState || (this.activeCalls.size ? "LISTENING" : "IDLE");
  }

  appendTranscript(callSid, role, text, meta = {}) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    const entry = { at: this.time(), role, text, ...meta };
    call.transcript.push(entry);
    if (role === "caller") call.turns++;
    this.emit("TRANSCRIPT", { callSid, entry });
    return entry;
  }

  endCall(callSid) {
    const call = this.activeCalls.get(callSid);
    if (!call) return;
    const incident = this.incidents.find(i => i.id === call.incidentId);
    if (incident?.isolation.status === "PENDING") {
      incident.isolation = { status: "CANCELLED" };
      this.note(incident, "CANCELLED", "Unconfirmed isolation cancelled on disconnect.");
    }
    call.status = "ENDED";
    call.endedAt = this.time();
    call.telemetry.turnState = "IDLE";
    this.completedCalls.push(call);
    if (this.completedCalls.length > 100) {
      const index = this.completedCalls.findIndex(line => !this.roster.some(c =>
        c.assignment && c.assignment.incidentId === line.incidentId));
      if (index >= 0) this.completedCalls.splice(index, 1);
    }
    this.activeCalls.delete(callSid);
    this.refreshState();
    this.emit("CALL_ENDED", { callSid, turns: call.turns, bargeIns: call.bargeIns });
  }

  note(incident, kind, text) {
    incident.updatedAt = this.time();
    incident.timeline.push({ at: incident.updatedAt, kind, text });
    this.emit(kind, { callSid: incident.callSid, incidentId: incident.id, text });
  }

  classify(call, { title, site, zone, severity, hazard }) {
    let inc = this.incidents.find(i => i.id === call.incidentId);
    if (inc && inc.status !== "RESOLVED") {
      // An urgent correction updates this line only. Never downgrade on a follow-up.
      if (severity < inc.severity) this.raise(inc, severity);
      if (hazard !== inc.hazard || zone !== inc.zone || site !== inc.site) {
        if (inc.isolation.status === "PENDING") {
          inc.isolation = { status: "CANCELLED" };
          this.note(inc, "ISOLATION_CANCELLED", "Incident scope changed. Request withdrawn.");
        }
        if (inc.isolation.status === "CONFIRMED") inc.isolation = { status: "NONE" };
        this.release(inc);
        inc.arrivedAt = null;
        Object.assign(inc, { title, site, zone, hazard, status: "OPEN" });
        this.note(inc, "RECLASSIFIED", `${hazard} · ${site} · Sector ${zone}`);
      }
      return inc;
    }
    const now = this.time();
    inc = {
      id: `INC-${this.nextSeq++}`, callSid: call.callSid, title, site, zone, severity, hazard,
      status: "OPEN", isolation: { status: "NONE" }, createdAt: now, updatedAt: now,
      deadline: Date.parse(now) + SLA_MINUTES[severity] * 60_000, timeline: [], assignments: [], escalations: []
    };
    call.incidentId = inc.id;
    this.incidents.unshift(inc);
    this.note(inc, "INCIDENT_CREATED", `${severity} · ${title} · ${site}`);
    return inc;
  }

  raise(inc, severity = "P0") {
    if (severity >= inc.severity) return;
    inc.severity = severity;
    inc.deadline = Math.min(inc.deadline, Date.parse(inc.createdAt) + SLA_MINUTES[severity] * 60_000);
    this.note(inc, "PRIORITY_RAISED", `Escalated to ${severity}.`);
  }

  release(inc, id) {
    for (const unit of this.roster) {
      if (unit.assignment?.incidentId !== inc.id || (id && unit.id !== id)) continue;
      unit.assignment.releasedAt = this.time();
      unit.assignment = null;
      if (!this.roster.some(c=>c.assignment?.incidentId === inc.id)) inc.status = "OPEN";
      this.note(inc, "UNIT_RELEASED", `${unit.id} released from assignment.`);
    }
  }

  dispatch(inc, skill, skip) {
    if (skip) this.release(inc, skip);
    const candidates = this.roster.filter(c => c.skill === skill && c.id !== skip);
    const assigned = candidates.find(c => c.assignment?.incidentId === inc.id);
    if (assigned) return { ok: true, unit: assigned.id, existing: true, etaSec: this.remaining(assigned) };
    const crew = candidates.filter(c => !c.assignment)
      .sort((a,b) => estimate(a, inc.zone).etaSec - estimate(b, inc.zone).etaSec)[0];
    if (!crew) {
      this.note(inc, "NO_CREW", `No available ${skill} unit. Commander review required.`);
      return { ok: false, reason: "No qualified unit available" };
    }
    const { etaSec, distanceKm } = estimate(crew, inc.zone);
    const at = this.now();
    crew.assignment = { incidentId: inc.id, unit: crew.id, skill, zone: inc.zone, at,
      etaSec, etaAt: at + etaSec * 1000, distanceKm, status: "EN ROUTE" };
    inc.assignments.push(crew.assignment);
    if (!inc.arrivedAt) inc.status = "DISPATCHED";
    this.note(inc, "CREW_ASSIGNED", `${skill} · ${crew.id} assigned · ETA ${Math.ceil(etaSec/60)} min`);
    return { ok: true, unit: crew.id, etaSec, distanceKm };
  }

  remaining(crew) {
    const a = crew.assignment;
    return a?.status === "EN ROUTE" ? Math.max(0, Math.ceil((a.etaAt - this.now()) / 1000)) : 0;
  }

  nextCrew(inc) {
    return this.roster.filter(c => c.assignment?.incidentId === inc.id && c.assignment.status === "EN ROUTE")
      .sort((a, b) => a.assignment.etaAt - b.assignment.etaAt)[0];
  }

  arrive(inc) {
    const crew = this.nextCrew(inc);
    if (!crew) return { ok: false, reason: "No inbound crew on this incident" };
    crew.assignment.status = "ON SITE";
    crew.assignment.arrivedAt = this.time();
    inc.arrivedAt ||= crew.assignment.arrivedAt;
    inc.status = "ON SITE";
    this.note(inc, "ON_SITE", `${crew.id} checked in on site.`);
    return { ok: true, unit: crew.id };
  }

  resolve(inc, source = "caller") {
    this.release(inc);
    if (inc.isolation.status === "PENDING") inc.isolation = { status: "CANCELLED" };
    inc.status = "RESOLVED";
    this.note(inc, "RESOLVED", source === "operator" ? "Closed by operator after call ended." : "Closed on caller report.");
  }
}
