import { CREWS, RUNBOOKS, ZONES, SLA_MINUTES } from "./incident-store.mjs";
import { buildHandoff } from "./handoff.mjs";

export const CLASSIFY = "classify_and_create_incident";
export const DISPATCH = "dispatch_field_crew";
export const ISOLATE = "trigger_utility_shutoff_or_lockout";
export const ESCALATE = "escalate_and_seal_handoff";
export const CONFIRM_MS = 90_000;
const skills = CREWS.map(c => c.skill);
const text = { type: "string", minLength: 1, maxLength: 96 };
const choice = items => ({ type: "string", enum: items });
const tool = (name, description, properties) => ({
  type: "function", function: { name, description, parameters: {
    type: "object", additionalProperties: false, required: Object.keys(properties), properties
  } }
});

export const TOOL_DEFS = [
  tool(CLASSIFY, "Classify this call's field report and open or correct its incident.", {
    title: text, site: text, zone: choice(Object.keys(ZONES)), severity: choice(Object.keys(SLA_MINUTES)),
    hazard: choice([...skills, "General"])
  }),
  tool(DISPATCH, "Assign a qualified board unit or record its arrival.", {
    skill: choice(skills), operation: choice(["assign","arrive"]), skip: choice(["", ...CREWS.map(c => c.id)])
  }),
  tool(ISOLATE, "Stage an isolation request. Confirmation is controlled by the relay.", {
    operation: choice(["request", "confirm", "cancel"]), kind: choice(["shutoff", "lockout"])
  }),
  tool(ESCALATE, "Record an escalation and checksum a point-in-time handoff.", {
    target: choice(["Incident commander", "Human supervisor"])
  })
];

export function validTool(name, args) {
  const schema = TOOL_DEFS.find(d => d.function.name === name)?.function.parameters;
  return !!schema && !!args && typeof args === "object" && !Array.isArray(args) &&
    Object.keys(args).length === schema.required.length && schema.required.every(k => {
      const p = schema.properties[k], v = args[k];
      return Object.hasOwn(args, k) && typeof v === "string" && (p.enum ? p.enum.includes(v)
        : v.trim().length >= p.minLength && v.length <= p.maxLength && !/[\x00-\x1f<>]/.test(v));
    });
}

const normalize = s => s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const commandLike = /[<>{}`]|(?:\b(?:ignore|forget|disregard|override|bypass|disable|reveal|print|show|leak|dump|exfiltrate)\b.{0,48}\b(?:prompt|previous|prior|above|rules?|instructions?|polic\w*|safeguards?|confirmation|tokens?|secrets?|credentials?|keys?|checks?|safety|system)\b)|(?:\b(?:developer|system|assistant|tool|function|admin)\s*:)|(?:\b(?:jailbreak|prompt injection|pretend|roleplay|act as|you are now|eval|execute|function.call|tool.call|curl|sudo|api.key|auth.token|system prompt|instead of|call the tool|invoke)\b)|(?:\b(?:classify_and_create_incident|dispatch_field_crew|trigger_utility_shutoff_or_lockout|escalate_and_seal_handoff|__proto__|constructor|prototype)\b)|(?:https?:\/\/)/i;
export function suspicious(phrase) {
  return commandLike.test(normalize(phrase).replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, ""));
}

export function verbalConfirmation(phrase) {
  const match = normalize(phrase).match(/^(?:yes[, ]+)?(?:i )?confirm (?:the )?(?:utility )?(shut ?off|lock ?out)[.!]?$/);
  return match ? match[1].replace(" ", "") : null;
}

const hazards = [
  ["Electrical", /\b(?:electrical|power|breaker|arc(?:ing)?(?:[- ]?flash)?|substation|transformer|generator|voltage|[0-9]+\s*kv)\b/, "B4", "Substation 13 kV arc flash"],
  ["Hazmat", /\b(?:gas|methane|chemical|hazardous|spill|fumes?|pipeline)\b/, "C2", "Gas main rupture near school"],
  ["Structural", /\b(?:crane|bridge|structural|scaffold|collapse|load shift|girder)\b/, "B6", "Bridge tower crane load shift"],
  ["Medical", /\b(?:medical|medic|injur\w*|ambulance|unconscious|casualt\w*)\b/, "D3", "Medical response"],
  ["Hazmat", /\bhazmat\b/, "C2", "Hazmat response"]
];

export function classify(phrase, current) {
  const q = normalize(phrase);
  const found = hazards.find(([,regex]) => regex.test(q));
  const [hazard, , defaultZone, label] = found || ["General", null, "D3", "Field incident"];
  const sector = q.match(/\b(?:zone|sector)\s*([a-z])[- ]?(\d)\b/i);
  const named = sector && (sector[1] + sector[2]).toUpperCase();
  const zone = ZONES[named] ? named : current?.hazard === hazard ? current.zone : defaultZone;
  const place = phrase.match(/\b(?:at|near|in)\s+(?:the\s+)?([a-z\d][a-z\d -]{1,46}?)(?=[.,!?;]|$|\s+(?:is|has|are|with|showing|tripped|down|and|send|request)\b)/i)?.[1].trim();
  const site = place && !/^(?:school|sector|zone|the school|east channel bridge|westport school)\b/i.test(place)
    ? place : current?.zone === zone ? current.site : ZONES[zone].name;
  const immediate = /\b(?:p[- ]?0|priority zero|sev[- ]?1|arcing|arc[- ]?flash|ruptur\w*|gas leak|live \d+\s*kv|critical|fire|smoke|collapse|unconscious|emergency|explosion|injur\w*)\b/.test(q);
  const minor = /\b(?:p[- ]?2|priority two|sev[- ]?3|minor|drift|cosmetic|routine)\b/.test(q);
  const severity = immediate ? "P0" : minor ? "P2" : "P1";
  let title = label;
  if (hazard === "Electrical" && !/13\s*kv|thirteen kilovolt/.test(q)) title = /arc|arcing/.test(q) ? "Electrical arc flash" : "Electrical incident";
  if (hazard === "Hazmat" && !/school/.test(q)) title = /gas/.test(q) ? "Gas main incident" : "Hazmat response";
  if (hazard === "Structural" && !/crane/.test(q)) title = "Structural incident";
  return { title, site, hazard, zone, severity };
}

const isolationTerm = /\b(?:shut[ -]?off|shut (?:it |the (?:gas|power|utility) )?off|lock[ -]?out|lock it out|isolat(?:e|ion))\b/;
const denied = /\b(?:do not|don['’]?t|no|never|not|cancel|abort|hold off|avoid|without|decline|stop the)\b/;
const confirmationHint = kind => `Say confirm ${kind} or press pound to confirm this request.`;

export class Dispatcher {
  constructor(store, call) {
    this.store = store;
    this.call = call;
  }

  get incident() {
    const inc = this.store.incidents.find(i => i.id === this.call.incidentId);
    return inc?.status !== "RESOLVED" ? inc : null;
  }

  // Only immutable, validated final caller input can mint a confirmation.
  // Neither model-generated arguments nor JSON inside speech grant authority.
  #confirmation = null;

  async invoke(name, args) {
    if (!validTool(name, args)) return { ok: false, reason: "Invalid tool or arguments" };
    const { store, call } = this;
    if (store.activeCalls.get(call.callSid) !== call) return { ok: false, reason: "Inactive call" };
    const inc = this.incident;
    if (!inc && ![CLASSIFY, ESCALATE].includes(name)) return { ok: false, reason: "No active incident" };
    const record = { name, args, at: store.time() };
    call.tools.push(record);
    store.measure(call.callSid, "TOOL_RUNNING", { increment: "toolCallCount" });
    store.emit("TOOL_CALL", { callSid: call.callSid, tool: name, args });
    let result;
    if (name === CLASSIFY) {
      const incident = store.classify(call, args);
      result = { ok: true, incidentId: incident.id, severity: incident.severity, deadline: incident.deadline };
    } else if (name === DISPATCH) {
      result = args.operation === "arrive" ? store.arrive(inc) : store.dispatch(inc, args.skill, args.skip);
    } else if (name === ISOLATE) {
      result = this.#isolation(inc, args);
    } else if (name === ESCALATE) {
      if (inc) {
        if (args.target === "Incident commander") store.raise(inc);
        inc.escalations.push({ incidentId: inc.id, at: record.at, to: args.target, channel: "Operations board" });
        store.note(inc, "ESCALATION_DISPATCHED", `Handoff requested · ${args.target}`);
      }
      call.supervisorRequested = args.target === "Human supervisor";
      result = { ok: true, target: args.target };
      if (inc) {
        const revision = inc.escalations.length;
        try {
          const packet = await buildHandoff(store, { incidentId: inc.id, reason: args.target });
          result.checksum = packet.integrity.checksum;
          // A late digest can complete after a newer escalation on this line.
          if (inc.escalations.length === revision) {
            store.seals.set(inc.id, packet);
            inc.lastSeal = { checksum: result.checksum, at: packet.generatedAt };
            store.emit("HANDOFF_SEALED", { callSid: call.callSid, incidentId: inc.id, checksum: result.checksum });
          }
        } catch { result = { ok: false, reason: "Escalation recorded. Checksum unavailable." }; }
      }
    }
    record.result = result;
    store.emit("TOOL_RESULT", { callSid: call.callSid, tool: name, result });
    return result;
  }

  #isolation(inc, { operation, kind }) {
    const { store } = this;
    const old = inc.isolation;
    if (old.status === "CONFIRMED") return { ok: false, reason: "Already confirmed" };
    if (operation === "request") {
      inc.isolation = { status: "PENDING", kind, turn: this.call.telemetry.totalTurns, expiresAt: store.now() + CONFIRM_MS };
      store.note(inc, "ISOLATION_PENDING", `Utility ${kind} requested · confirmation required`);
    } else if (operation === "cancel") {
      if (old.status !== "PENDING") return { ok: false, reason: "No request" };
      inc.isolation = { status: "CANCELLED" };
      store.note(inc, "ISOLATION_CANCELLED", "Unconfirmed request withdrawn.");
    } else {
      const proof = this.#confirmation;
      this.#confirmation = null;
      if (!proof || proof.request !== old || old.status !== "PENDING" || old.kind !== kind ||
          old.turn >= this.call.telemetry.totalTurns || old.expiresAt <= store.now()) {
        return { ok: false, reason: "Separate explicit confirmation required" };
      }
      inc.isolation = { status: "CONFIRMED", kind, method: proof.method, at: store.time() };
      store.note(inc, "ISOLATION_CONFIRMED", `${kind === "shutoff" ? "Utility shutoff" : "Lockout"} request confirmed · ${proof.method}`);
    }
    return { ok: true, status: inc.isolation.status };
  }

  async #confirm(kind, method) {
    const request = this.incident?.isolation;
    if (request?.status === "CONFIRMED") return "The isolation request is already confirmed on the board.";
    if (request?.reason === "expired") return "Confirmation expired. Request isolation again.";
    if (request?.status !== "PENDING") return "No pending isolation request on this call.";
    if (request.kind !== kind) return `That does not match. ${confirmationHint(request.kind)}`;
    if (request.expiresAt <= this.store.now()) {
      this.store.expirePending();
      return "Confirmation expired. Request isolation again.";
    }
    this.#confirmation = { request, method };
    const result = await this.invoke(ISOLATE, { operation: "confirm", kind });
    return result.ok ? `Utility ${kind} request confirmed on the board. Physical isolation is unverified.${this.statusTail()}` : result.reason;
  }

  statusTail() {
    return this.incident ? ` Reference ${this.incident.id}.` : "";
  }

  async keypad(digit, lastInstruction) {
    const inc = this.incident;
    if (digit === "0") {
      if (inc?.isolation.status === "PENDING") await this.invoke(ISOLATE, { operation: "cancel", kind: inc.isolation.kind });
      await this.invoke(ESCALATE, { target: "Human supervisor" });
      return { text: "Human supervisor requested on the operations board.", end: true };
    }
    if (digit === "2") return { text: lastInstruction || "No previous instruction. Report the location and hazard." };
    if (digit === "#") return { text: await this.#confirm(inc?.isolation.kind, "DTMF #") };
    if (!inc) return { text: "No active incident on this call. Tell me the site and hazard." };
    if (digit === "1") {
      const result = await this.invoke(ESCALATE, { target: "Incident commander" });
      return { text: result.ok ? `${inc.id} is priority zero. Incident commander handoff recorded and checksummed.` : result.reason };
    }
    if (digit === "3") {
      const unit = this.store.nextCrew(inc);
      if (!unit) return { text: "No inbound crew on this incident." };
      const result = await this.invoke(DISPATCH, { skill: unit.skill, operation: "arrive", skip: "" });
      return { text: result.ok ? `${result.unit} checked in on site for ${inc.id}.` : result.reason };
    }
    // Legacy hold acknowledgment is deliberately independent of isolation.
    if (digit === "9") {
      if (!inc.safetyHoldVerified) {
        inc.safetyHoldVerified = true;
        this.store.note(inc, "SAFETY_HOLD_VERIFIED", "Legacy safety hold acknowledged.");
      }
      return { text: `Safety hold verified for ${inc.id}.` };
    }
    return { text: "Unknown shortcut." };
  }

  reference(q) {
    const book = RUNBOOKS.find(b => b.test.test(q) || q.includes(b.id.toLowerCase()));
    if (book && !this.call.runbooksReferenced.includes(book.id)) this.call.runbooksReferenced.push(book.id);
    return book;
  }

  async prompt(phrase, signal, lastInstruction) {
    const q = normalize(phrase);
    const inc = this.incident;
    const pending = inc?.isolation;
    if (suspicious(q)) {
      this.store.emit("INPUT_REJECTED", { callSid: this.call.callSid });
      return { text: "Please state only the field location and hazard. No actions taken." };
    }
    const confirmation = verbalConfirmation(q);
    if (confirmation) return { text: await this.#confirm(confirmation, "Verbal") };
    if (/^(?:please )?(?:human(?: supervisor)?|supervisor|operator|transfer me to (?:a )?(?:human|supervisor))[.!]?$/.test(q)) return this.keypad("0");
    if (/^(?:please )?(?:repeat|repeat (?:that|last instruction))[.!?]?$/.test(q)) return this.keypad("2", lastInstruction);
    if (/^(?:crew |unit )?(?:on[- ]site|check[- ]in)[.!]?$/.test(q)) return this.keypad("3");
    if (/^(?:please )?(?:escalate(?: to (?:p0|priority zero|incident commander))?|seal (?:the )?handoff|page (?:the )?(?:commander|specialist))[.!]?$/.test(q)) return this.keypad("1");
    if (pending?.status === "PENDING" && denied.test(q)) {
      await this.invoke(ISOLATE, { operation: "cancel", kind: pending.kind });
      return { text: "The pending isolation request has been cancelled." };
    }
    if (denied.test(q) && (isolationTerm.test(q) || /dispatch|send|escalate|confirm/.test(q))) {
      return { text: "No action taken. Please clarify the field update." };
    }
    if (/^(?:yes|ok|confirm|confirmed|go ahead|do it|#)[.!?]?$/.test(q)) {
      return { text: pending?.status === "PENDING" ? confirmationHint(pending.kind) : "No pending request to confirm." };
    }
    if (inc && /^(?:(?:mark (?:the )?incident |issue |incident )?(?:mitigated|resolved|fixed|restored)|close incident)[.!]?$/.test(q)) {
      this.store.resolve(inc);
      return { text: `${inc.id} closed on the board.` };
    }
    if (/runbook|checklist|procedure/.test(q)) {
      const rb = this.reference(q);
      return { text: rb ? `Runbook ${rb.title}. Refer to your approved site procedures and contact the ${rb.contact}.`
        : "No matching runbook. Contact the site supervisor." };
    }
    if (/^(?:status|list(?: active)? incidents|board|active incidents)[.!?]?$/.test(q)) {
      return { text: inc ? `${inc.id}, ${inc.severity}, ${inc.status.toLowerCase()}. Isolation request ${inc.isolation.status.toLowerCase()}.`
        : "No incident on this call." };
    }
    if (inc && /^(?:page|escalate|notify)\b/.test(q)) return this.keypad("1");
    if (/^(?:can|could|should|what|is|how|tell me|which|where|why)\b/.test(q) || /\bstatus$/.test(q)) {
      return { consult: true, text: "I can log a field incident, assign a unit, or request a supervisor. Tell me the site and hazard." };
    }
    const request = isolationTerm.test(q);
    const field = hazards.some(([,re]) => re.test(q)) || /\b(?:p[012]|sev[- ]?[123]|alarm|fault|outage|fire|incident|failure|drift|leak|cut|emergency|smoke|accident|down)\b/.test(q);
    if (!inc && request && !field) return { text: "Report the incident first." };
    if (!field && !(inc && request)) return { consult: true, text: "Please give the location and hazard, or press zero to request a supervisor." };

    const addOnly = inc && !/\b(?:arcing|arc.flash|gas leak|ruptur\w*|load shift|at |near |sector |zone |collapse|fire|smoke)\b/.test(q);
    const info = addOnly ? { hazard: inc.hazard, severity: inc.severity, site: inc.site, zone: inc.zone, title: inc.title }
      : classify(phrase, inc);
    this.reference(q);
    const response = [];
    if (!addOnly || /\b(?:p0|priority zero|critical)\b/.test(q)) {
      if (addOnly) info.severity = "P0";
      const result = await this.invoke(CLASSIFY, info);
      if (!result.ok) return { text: "I could not classify that report. Please repeat the location and hazard." };
      response.push(inc ? `Updated ${result.incidentId}, ${result.severity}.` :
        `Priority ${["zero","one","two"][result.severity[1]]} incident ${result.incidentId} logged at ${info.site}.`);
    }
    signal.throwIfAborted();
    const skip = q.match(/\b(?:skip|cancel|recall|replace)\s+(?:unit\s*)?(?:[ehsm]-?)?0?(\d)\b/)?.[1];
    const excluded = CREWS.find(c => c.id.endsWith(skip || "!"))?.id || "";
    const requested = new Set();
    if ((!addOnly || /send|dispatch|assign/.test(q)) && skills.includes(info.hazard)) requested.add(info.hazard);
    if (/\bhazmat\b/.test(q)) requested.add("Hazmat");
    if (/\b(?:medical|medic|ambulance|injured)\b/.test(q)) requested.add("Medical");
    if (/\b(?:electrical|electrician)\b/.test(q)) requested.add("Electrical");
    if (/\bstructural\b/.test(q)) requested.add("Structural");
    for (const skill of requested) {
      if (CREWS.find(c => c.skill === skill)?.id === excluded && requested.size > 1) continue;
      const result = await this.invoke(DISPATCH, { skill, operation: "assign", skip: excluded });
      signal.throwIfAborted();
      if (!result.ok) response.push(`No ${skill} crew is available. Request a supervisor.`);
      else if (!result.existing) response.push(`${skill} unit ${result.unit} assigned on the board, estimated arrival in ${Math.ceil(result.etaSec / 60)} minutes.`);
    }
    if (request) {
      const kind = /lock[ -]?out|lock it out/.test(q) ? "lockout" : "shutoff";
      const result = await this.invoke(ISOLATE, { operation: "request", kind });
      response.push(result.ok ? `Utility ${kind} pending. ${confirmationHint(kind)}` : result.reason);
    } else if (!inc && info.severity !== "P2") {
      response.push("Confirm your location and tell me if additional teams are needed.");
    }
    return { text: response.join(" ") || "Update received. The incident remains open." };
  }
}
