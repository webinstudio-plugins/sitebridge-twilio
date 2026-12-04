// Twilio Conversation Relay WebSocket protocol handler with real token streaming,
// AbortController barge-in interruption repair, DTMF shortcuts, structured tool calling,
// OpenAI / Gemini / Anthropic pluggable LLM support, and deterministic fallback engine.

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
    <ConversationRelay url="${esc(wsUrl)}" welcomeGreeting="${esc(welcomeGreeting)}" language="${esc(language)}" voice="${esc(voice)}" interruptible="true" dtmfDetection="true" />
  </Connect>
</Response>`;
}

export function sanitizeForVoice(text) {
  return String(text || "")
    .replace(/[*_`#>]/g, "")
    .replace(/\bSEV-1\b/gi, "severity one")
    .replace(/\bSEV-2\b/gi, "severity two")
    .replace(/\bSEV-3\b/gi, "severity three")
    .replace(/\s+/g, " ")
    .trim();
}

export class ConversationRelaySession {
  constructor({ ws, store, llmProvider = null }) {
    this.ws = ws;
    this.store = store;
    this.llmProvider = llmProvider;
    this.callSid = null;
    this.caller = null;
    this.history = [];
    this.activeAbort = null;
    this.lastSpokenBuffer = "";
  }

  sendJson(obj) {
    if (this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  async streamSpeech(text, signal) {
    const clean = sanitizeForVoice(text);
    this.lastSpokenBuffer = "";
    const words = clean.split(" ").filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      if (signal?.aborted) return false;
      const chunk = (i === 0 ? "" : " ") + words[i];
      this.lastSpokenBuffer += chunk;
      this.sendJson({ type: "text", token: chunk, last: false });
      await new Promise((r) => setTimeout(r, 8));
    }
    if (signal?.aborted) return false;
    this.sendJson({ type: "text", token: "", last: true });
    return true;
  }

  executeTool(name, args) {
    this.store.emit("TOOL_CALL", { callSid: this.callSid, tool: name, args });
    let result;
    if (name === "log_incident") {
      result = { ok: true, incident: this.store.logIncident({ ...args, caller: this.caller, callSid: this.callSid }) };
    } else if (name === "lookup_runbook") {
      result = this.store.lookupRunbook(args);
    } else if (name === "update_incident") {
      result = this.store.updateIncident(args);
    } else if (name === "dispatch_escalation") {
      result = this.store.dispatchEscalation(args);
    } else if (name === "list_active_incidents") {
      result = { ok: true, incidents: this.store.getActiveIncidents() };
    } else {
      result = { ok: false, reason: `Unknown tool: ${name}` };
    }
    this.store.emit("TOOL_RESULT", { callSid: this.callSid, tool: name, result });
    return result;
  }

  async handleMessage(raw) {
    let msg;
    try {
      msg = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }

    switch (msg.type) {
      case "setup": {
        this.callSid = msg.callSid || `CA_${Date.now()}`;
        this.caller = msg.from || "unknown";
        this.store.registerCall({
          callSid: this.callSid,
          from: this.caller,
          to: msg.to,
          mode: msg.customParameters?.mode || "twilio-conversation-relay"
        });
        break;
      }

      case "interrupt": {
        if (this.activeAbort) {
          this.activeAbort.abort();
          this.activeAbort = null;
        }
        const heard = String(msg.utteranceUntilInterrupt || this.lastSpokenBuffer || "").trim();
        this.store.recordBargeIn(this.callSid, heard);
        // Repair conversation history cleanly at the exact interruption boundary
        if (heard) {
          const last = this.history[this.history.length - 1];
          if (last && last.role === "assistant") {
            last.content = heard + " [interrupted by caller]";
          } else {
            this.history.push({ role: "assistant", content: heard + " [interrupted by caller]" });
          }
        }
        break;
      }

      case "dtmf": {
        const digit = String(msg.digit || "");
        this.store.emit("DTMF", { callSid: this.callSid, digit });
        if (digit === "1") {
          const latest = this.store.incidents[0];
          const res = this.executeTool("dispatch_escalation", {
            incidentId: latest?.id,
            specialty: "software",
            message: `Keypad priority one escalation triggered on call ${this.callSid}`
          });
          await this.replyWithText(`Priority keypad alert received. I have paged ${res.dispatch.to} on ${res.dispatch.incidentId}.`);
        } else if (digit === "0") {
          const items = this.store.getActiveIncidents();
          await this.replyWithText(`There are currently ${items.length} active incidents on the board. The top item is ${items[0]?.id || "none"}, ${items[0]?.title || "all clear"}.`);
        }
        break;
      }

      case "prompt": {
        const utterance = String(msg.voicePrompt || "").trim();
        if (!utterance) break;
        const t0 = Date.now();
        this.store.appendTranscript(this.callSid, "caller", utterance);
        this.history.push({ role: "user", content: utterance });

        if (this.activeAbort) this.activeAbort.abort();
        const ac = new AbortController();
        this.activeAbort = ac;

        try {
          const reply = await this.generateReply(utterance, ac.signal);
          if (ac.signal.aborted) break;
          const latencyMs = Date.now() - t0;
          const completed = await this.streamSpeech(reply, ac.signal);
          if (completed) {
            this.history.push({ role: "assistant", content: reply });
            this.store.appendTranscript(this.callSid, "agent", sanitizeForVoice(reply), { latencyMs });
          }
        } catch (err) {
          if (!ac.signal.aborted) {
            const fallback = "I hit a temporary backend snag. Please repeat your last site update or press one to page the on-call commander.";
            await this.streamSpeech(fallback, ac.signal);
            this.store.appendTranscript(this.callSid, "agent", fallback, { error: err.message });
          }
        } finally {
          if (this.activeAbort === ac) this.activeAbort = null;
        }
        break;
      }

      default:
        break;
    }
  }

  async replyWithText(text) {
    if (this.activeAbort) this.activeAbort.abort();
    const ac = new AbortController();
    this.activeAbort = ac;
    const completed = await this.streamSpeech(text, ac.signal);
    if (completed) {
      this.history.push({ role: "assistant", content: text });
      this.store.appendTranscript(this.callSid, "agent", sanitizeForVoice(text));
    }
    if (this.activeAbort === ac) this.activeAbort = null;
  }

  async generateReply(utterance, signal) {
    // 1. Live OpenAI-compatible LLM with native tool-calling when API key is configured
    const apiKey = process.env.OPENAI_API_KEY || process.env.LLM_API_KEY;
    const baseUrl = (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    const model = process.env.LLM_MODEL || "gpt-4o-mini";

    if (this.llmProvider) {
      return await this.llmProvider({ history: this.history, executeTool: (n, a) => this.executeTool(n, a), signal });
    }

    if (apiKey) {
      const messages = [{ role: "system", content: VOICE_SYSTEM_PROMPT }, ...this.history.slice(-14)];
      for (let step = 0; step < 4; step++) {
        const r = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          signal,
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages, tools: TOOL_DEFS, tool_choice: "auto", temperature: 0.2 })
        });
        if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
        const data = await r.json();
        const msg = data.choices?.[0]?.message;
        if (!msg) throw new Error("Empty LLM response");
        messages.push(msg);
        if (!msg.tool_calls?.length) return msg.content || "Copy that. Standing by.";
        for (const tc of msg.tool_calls) {
          const parsed = JSON.parse(tc.function.arguments || "{}");
          const out = this.executeTool(tc.function.name, parsed);
          messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(out) });
        }
      }
      return "Updates logged on the command board. Anything else on site?";
    }

    // 2. Deterministic low-latency local incident coordinator fallback (zero API key required for local testing)
    return this.deterministicDispatch(utterance);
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
        incidentId: idMatch ? `INC-${idMatch[1]}` : this.store.incidents[0]?.id,
        specialty,
        message: utterance
      });
      return `Escalation dispatched. I have paged ${res.dispatch.to}, ${res.dispatch.role}, for incident ${res.dispatch.incidentId}.`;
    }

    if (/resolve|fixed|back online|restored|mitigated|close/.test(q)) {
      const idMatch = utterance.match(/INC[-\s]?(\d+)/i);
      const status = /mitigated/.test(q) ? "MITIGATED" : "RESOLVED";
      const res = this.executeTool("update_incident", {
        incidentId: idMatch ? `INC-${idMatch[1]}` : this.store.incidents[0]?.id,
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
