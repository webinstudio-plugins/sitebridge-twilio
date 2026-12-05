import { resolveProvider, streamCompletion } from "./llm.mjs";

export const VOICE_SYSTEM_PROMPT = `You are SiteBridge, a calm, concise hands-free voice incident coordinator for field technicians and on-call engineers speaking over a live Twilio phone call.
Rules for spoken voice clarity:
- Keep every answer under three short spoken sentences unless reading a specific runbook step requested by the caller.
- Never use markdown, bullet points, asterisks, emojis, or raw symbols.
- Spell out numbers and severity codes naturally for speech (say "severity one" instead of "SEV-1", "incident one zero four" instead of "INC-104").
- Confirm every state-changing action you perform (incident ID, severity, or who was paged) clearly so a hands-free caller knows it succeeded.
- Always call the appropriate tool before claiming an incident was logged, updated, or escalated.`;

export const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "log_incident",
      description: "Log a new field or infrastructure incident onto the live operations board.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["title", "site", "severity", "summary"],
        properties: {
          title: { type: "string" },
          site: { type: "string" },
          severity: { type: "string", enum: ["SEV-1", "SEV-2", "SEV-3"] },
          summary: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "lookup_runbook",
      description: "Look up verified safety procedures and escalation contacts for power, network, cooling, or software incidents.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: { query: { type: "string" } }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "update_incident",
      description: "Update severity, status, or add a field note to an existing incident.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["incidentId"],
        properties: {
          incidentId: { type: "string" },
          severity: { type: "string", enum: ["SEV-1", "SEV-2", "SEV-3"] },
          status: { type: "string", enum: ["OPEN", "INVESTIGATING", "MITIGATED", "RESOLVED"] },
          note: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "dispatch_escalation",
      description: "Page the appropriate on-call specialist by SMS and priority voice alert.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["specialty", "message"],
        properties: {
          incidentId: { type: "string" },
          specialty: { type: "string", enum: ["power", "network", "cooling", "software"] },
          message: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "list_active_incidents",
      description: "Read the active incidents currently on the operations board.",
      parameters: { type: "object", additionalProperties: false, properties: {} }
    }
  }
];

export function buildConversationRelayTwiml({ wsUrl, welcomeGreeting, voice = "en-US-Journey-O", language = "en-US" }) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect>
    <ConversationRelay url="${esc(wsUrl)}" welcomeGreeting="${esc(welcomeGreeting)}" language="${esc(language)}" voice="${esc(voice)}" ttsProvider="Google" interruptible="true" dtmfDetection="true" />
  </Connect>
</Response>`;
}

export function sanitizeForVoice(text) {
  return String(text || "")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\bSEV-1\b/gi, "severity one")
    .replace(/\bSEV-2\b/gi, "severity two")
    .replace(/\bSEV-3\b/gi, "severity three")
    .replace(/\s+/g, " ")
    .trim();
}

export class ConversationRelaySession {
  constructor({ ws, store, llmProvider = null, provider = resolveProvider() }) {
    this.ws = ws;
    this.store = store;
    this.provider = provider;
    this.llmProvider = llmProvider;
    this.callSid = null;
    this.history = [];
    this.activeAbort = null;
    this.turn = null;
    this.incidentId = null;
  }

  sendJson(frame) {
    if (this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  speak(chunk, turn) {
    if (turn.controller.signal.aborted) return;
    const clean = sanitizeForVoice(chunk);
    if (!clean) return;
    const token = (turn.spoken ? " " : "") + clean;
    if (!this.sendJson({ type: "text", token, last: false })) return;
    if (!turn.spoken) {
      turn.ttft = performance.now() - turn.start;
      this.store.measure(this.callSid, "SPEAKING", { lastTtftMs: turn.ttft });
    }
    turn.spoken += token;
  }

  async streamSpeech(text, turn) {
    for (const word of sanitizeForVoice(text).split(" ")) {
      if (turn.controller.signal.aborted) return;
      this.speak(word, turn);
      await new Promise(resolve => setTimeout(resolve, 8));
    }
  }

  activeIncident() {
    if (this.incidentId) return this.store.incidents.find(i => i.id === this.incidentId);
    return this.store.incidents.find(i => !["RESOLVED", "MITIGATED"].includes(i.status));
  }

  executeTool(name, args) {
    this.store.measure(this.callSid, "TOOL_RUNNING", { increment: "toolCallCount" });
    this.store.emit("TOOL_CALL", { callSid: this.callSid, tool: name, args });
    let result;
    if (name === "log_incident") {
      result = { ok: true, incident: this.store.logIncident({ ...args, caller: this.caller, callSid: this.callSid }) };
    } else if (name === "lookup_runbook") {
      result = this.store.lookupRunbook(args, this.callSid);
    } else if (name === "update_incident") {
      result = this.store.updateIncident(args);
    } else if (name === "dispatch_escalation") {
      result = this.store.dispatchEscalation(args);
    } else if (name === "list_active_incidents") {
      result = { ok: true, incidents: this.store.getActiveIncidents() };
    } else if (name === "verify_safety_hold") {
      result = this.store.verifySafetyHold(this.activeIncident(), this.callSid);
    } else {
      result = { ok: false, reason: "Unknown tool: " + name };
    }
    this.incidentId = result.incident?.id || result.dispatch?.incidentId || this.incidentId;
    this.store.emit("TOOL_RESULT", { callSid: this.callSid, tool: name, result });
    this.store.measure(this.callSid, this.turn?.spoken ? "SPEAKING" : "THINKING");
    return result;
  }

  interrupt(msg, received) {
    const turn = this.turn;
    turn?.controller.abort();
    this.activeAbort = null;
    const heard = String(msg.utteranceUntilInterrupt ?? turn?.spoken ?? "").trim();
    if (turn) {
      // Twilio can interrupt buffered playback after the final token was sent.
      this.history.length = turn.historyStart;
      if (heard) this.history.push({ role: "assistant", content: heard + " [interrupted by caller]" });
    }
    const lastBargeInAbortMs = performance.now() - received;
    if (turn?.entry) {
      turn.entry.text = sanitizeForVoice(heard);
      turn.entry.interrupted = true;
    } else if (heard) {
      this.store.appendTranscript(this.callSid, "agent", sanitizeForVoice(heard), { interrupted: true });
    }
    this.turn = null;
    this.store.measure(this.callSid, "BARGE_IN_ABORTED", { increment: "bargeInCount", lastBargeInAbortMs });
    this.store.recordBargeIn(this.callSid, heard);
  }

  keypadReply(digit) {
    if (digit === "1") {
      const res = this.executeTool("dispatch_escalation", { incidentId: this.activeIncident()?.id,
        specialty: "software", message: "Keypad priority one escalation triggered on call " + this.callSid });
      return `Priority keypad alert received. I have paged ${res.dispatch.to} on ${res.dispatch.incidentId}.`;
    }
    if (digit === "9") {
      const res = this.executeTool("verify_safety_hold", {});
      return res.ok ? `Safety hold verified for incident ${res.incidentId}.` : "There is no active incident to confirm.";
    }
    const { incidents } = this.executeTool("list_active_incidents", {});
    return `There are currently ${incidents.length} active incidents on the board. The top item is ${incidents[0]?.id || "none"}, ${incidents[0]?.title || "all clear"}.`;
  }

  async handleMessage(raw) {
    const received = performance.now();
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "setup") {
      if (this.callSid) return;
      const sid = String(msg.callSid || crypto.randomUUID());
      if (this.store.activeCalls.has(sid)) { this.ws.close(1008, "Call already connected"); return; }
      this.callSid = sid;
      this.caller = msg.from || "unknown";
      this.store.registerCall({ callSid: sid, from: this.caller, to: msg.to,
        mode: msg.customParameters?.mode || "twilio-conversation-relay" });
      return;
    }
    if (!this.callSid) return;
    if (msg.type === "interrupt") return this.interrupt(msg, received);
    const digit = String(msg.digit ?? "");
    if (msg.type === "dtmf") {
      this.store.emit("DTMF", { callSid: this.callSid, digit });
      if (!["0", "1", "9"].includes(digit)) return;
    } else if (msg.type === "prompt") {
      const utterance = String(msg.voicePrompt || "").trim();
      if (!utterance || msg.last === false) return;
      this.store.appendTranscript(this.callSid, "caller", utterance);
      this.history.push({ role: "user", content: utterance });
    } else return;

    this.activeAbort?.abort();
    const controller = new AbortController();
    const turn = { start: received, controller, spoken: "", historyStart: this.history.length };
    this.turn = turn;
    this.activeAbort = controller;
    this.store.measure(this.callSid, "THINKING", { increment: "totalTurns" });
    try {
      if (msg.type === "dtmf") await this.streamSpeech(this.keypadReply(digit), turn);
      else await this.generateReply(msg.voicePrompt, turn);
    } catch {
      if (controller.signal.aborted) return;
      await this.streamSpeech("I hit a temporary backend snag. Please repeat your last site update or press one to page the on-call commander.", turn);
    } finally {
      if (!controller.signal.aborted && this.activeAbort === controller) {
        this.sendJson({ type: "text", token: "", last: true });
        this.history.push({ role: "assistant", content: turn.spoken });
        turn.entry = this.store.appendTranscript(this.callSid, "agent", turn.spoken, { latencyMs: turn.ttft });
        this.activeAbort = null;
        this.store.measure(this.callSid, "LISTENING");
      }
    }
  }

  async generateReply(utterance, turn) {
    const signal = turn.controller.signal;
    const executeTool = (name, args) => {
      signal.throwIfAborted();
      if (!TOOL_DEFS.some(tool => tool.function.name === name)) return { ok: false, reason: "Unavailable model tool." };
      return this.executeTool(name, args);
    };
    if (this.llmProvider) {
      const reply = await this.llmProvider({ history: this.history.slice(), executeTool, signal });
      return this.streamSpeech(reply, turn);
    }
    if (!this.provider.key) return this.streamSpeech(this.deterministicDispatch(utterance), turn);

    // Keep an unfinished word across deltas so a split severity code is spoken correctly.
    let pending = "";
    await streamCompletion({
      provider: this.provider, messages: [{ role: "system", content: VOICE_SYSTEM_PROMPT }, ...this.history.slice(-14)],
      tools: TOOL_DEFS, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), executeTool,
      onText: delta => {
        pending += delta;
        const tail = pending.match(/\S*$/)[0];
        const ready = pending.slice(0, pending.length - tail.length);
        this.speak(ready, turn);
        pending = tail;
      }
    });
    this.speak(pending, turn);
  }

  deterministicDispatch(utterance) {
    const q = utterance.toLowerCase();
    const sev = /sev[\s-]?1|critical|fire|down|outage|emergency|overload|smoke/.test(q)
      ? "SEV-1"
      : /sev[\s-]?3|minor|drift|cosmetic/.test(q)
        ? "SEV-3"
        : "SEV-2";
    const specialty = /power|substation|breaker|generator|voltage|transformer/.test(q)
      ? "power"
      : /fiber|bgp|router|network|uplink|optical|switch/.test(q)
        ? "network"
        : /chiller|cooling|hvac|temp|water|leak|hot/.test(q)
          ? "cooling"
          : "software";

    if (/runbook|procedure|steps|checklist|how do i|safety/.test(q)) {
      const res = this.executeTool("lookup_runbook", { query: utterance });
      if (res.ok) {
        const rb = res.runbook;
        return `Runbook ${rb.title}. Safety warning first: ${rb.safetyWarning} Step one: ${rb.steps[0]} Step two: ${rb.steps[1]} Say next step or ask me to page ${rb.escalationContact.split("(")[0].trim()}.`;
      }
      return "I did not find a matching runbook. I have procedures for power, network, cooling, and payment software incidents.";
    }

    if (/page|escalate|dispatch|call out|backup|notify/.test(q)) {
      const idMatch = utterance.match(/INC[-\s]?(\d+)/i);
      const res = this.executeTool("dispatch_escalation", {
        incidentId: idMatch ? `INC-${idMatch[1]}` : this.activeIncident()?.id,
        specialty,
        message: utterance
      });
      return `Escalation dispatched. I have paged ${res.dispatch.to}, ${res.dispatch.role}, for incident ${res.dispatch.incidentId}.`;
    }

    if (/resolve|fixed|back online|restored|mitigated|close/.test(q)) {
      const idMatch = utterance.match(/INC[-\s]?(\d+)/i);
      const status = /mitigated/.test(q) ? "MITIGATED" : "RESOLVED";
      const res = this.executeTool("update_incident", {
        incidentId: idMatch ? `INC-${idMatch[1]}` : this.activeIncident()?.id,
        status,
        note: utterance
      });
      if (res.ok) return `Got it. Incident ${res.incident.id} is now marked ${status.toLowerCase()} on the operations board.`;
      return res.reason;
    }

    if (/status|active|list|open incidents|board/.test(q)) {
      const res = this.executeTool("list_active_incidents", {});
      const top = res.incidents.slice(0, 2).map(i => `${i.id} at ${i.site}, ${i.severity}, ${i.status.toLowerCase()}`).join(". Next, ");
      return `There are ${res.incidents.length} active incidents. Top item: ${top}.`;
    }

    // Default: log a new incident cleanly with extracted site & auto-lookup matching runbook
    const siteMatch = utterance.match(/(?:at|in|on)\s+([A-Za-z0-9][A-Za-z0-9\s-]{2,34}?)(?:[,.]|$|\s+(?:is|has|are|with|showing|tripped|down))/i);
    const site = siteMatch ? siteMatch[1].trim() : "Field Site Alpha";
    const logged = this.executeTool("log_incident", {
      title: utterance.slice(0, 72),
      site,
      severity: sev,
      summary: utterance
    });
    const rb = this.executeTool("lookup_runbook", { query: utterance });
    const rbHint = rb.ok ? ` First safety check from ${rb.runbook.title}: ${rb.runbook.safetyWarning}` : "";
    return `Logged ${logged.incident.severity} incident ${logged.incident.id} for ${logged.incident.site}.${rbHint} Should I page the on-call specialist now?`;
  }

  close() {
    if (this.activeAbort) this.activeAbort.abort();
    if (this.callSid) this.store.endCall(this.callSid);
  }
}
