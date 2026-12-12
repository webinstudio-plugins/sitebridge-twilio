import { Dispatcher, suspicious } from "./dispatcher.mjs";
import { parseInbound, validOutbound, sanitizeForVoice, reconcilePrefix } from "./protocol.mjs";

export { TOOL_DEFS } from "./dispatcher.mjs";
export { buildConversationRelayTwiml, sanitizeForVoice } from "./protocol.mjs";

function pause(ms, signal) {
  if (ms <= 0) return;
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}

export class ConversationRelaySession {
  constructor({ ws, store, llmProvider = null, mode = "twilio", legacy = false,
    tokenDelay = 12, clock = () => performance.now(), accountSid = null }) {
    Object.assign(this, { ws, store, llmProvider, mode, legacy, tokenDelay, clock, accountSid });
    this.callSid = null;
    this.turn = null;
    this.history = [];
    this.closed = false;
    this.invalid = 0;
    this.lastInstruction = "";
  }

  sendJson(frame) {
    if (this.closed || this.ws.readyState !== 1 || !validOutbound(frame)) return false;
    this.ws.send(JSON.stringify(frame));
    this.store.wire(this.callSid, "out", frame);
    return true;
  }

  reject(reason) {
    this.store.emit("FRAME_REJECTED", { callSid: this.callSid, reason });
    if (++this.invalid >= 3) {
      this.ws.close(1008, "Invalid relay protocol");
      this.close();
    }
  }

  sendToken(turn, token, last) {
    if (turn.controller.signal.aborted || this.turn !== turn) return;
    if (!this.sendJson({ type: "text", token, last })) throw new Error("Relay unavailable");
    turn.sent += token;
    this.call.draft = turn.sent;
    if (turn.ttft === undefined) {
      turn.ttft = this.clock() - turn.start;
      this.store.measure(this.callSid, "SPEAKING", { lastTtftMs: turn.ttft });
    }
  }

  async streamSpeech(text, turn) {
    turn.planned = sanitizeForVoice(text).slice(0, 8192) || "Please repeat your update.";
    const tokens = turn.planned.match(/ ?\S+/g);
    for (let i = 0; i < tokens.length; i++) {
      if (turn.controller.signal.aborted || this.turn !== turn) return;
      const last = i === tokens.length - 1;
      this.sendToken(turn, tokens[i], last);
      if (!last) await pause(this.tokenDelay, turn.controller.signal);
    }
  }

  // A final text frame only means generation finished. Playback may still
  // be buffered at Twilio, so keep the most recent turn repairable.
  interrupt(msg, received, source = "interrupt", frameSeq = null) {
    const turn = this.turn;
    if (!turn) return;
    this.turn = null;
    turn.controller.abort();
    const { heard, buffered, exact } = reconcilePrefix(turn.sent, msg.utteranceUntilInterrupt);
    const unsent = turn.planned.slice(turn.sent.length);
    this.history.length = turn.historyStart;
    if (heard) this.history.push({ role: "assistant", content: heard });
    this.lastInstruction = heard || turn.previous;
    this.call.draft = "";
    const entry = turn.entry || { at: this.store.time(), role: "agent", latencyMs: turn.ttft ?? null };
    entry.text = heard;
    entry.interrupted = true;
    if (!turn.entry) this.call.transcript.push(entry);
    const cutMs = this.clock() - received;
    const repair = { at: this.store.time(), frameSeq, heard, buffered, unsent, discarded: buffered + unsent,
      exact, cutMs, durationUntilInterruptMs: msg.durationUntilInterruptMs ?? null, source,
      transcriptIndex: this.call.transcript.length - 1 };
    this.call.repairs.push(repair);
    this.call.bargeIns++;
    this.store.measure(this.callSid, "BARGE_IN_ABORTED", { increment: "bargeInCount", lastBargeInAbortMs: cutMs });
    this.store.emit("BARGE_IN", { callSid: this.callSid, utteranceUntilInterrupt: heard, ...repair });
  }

  setup(msg) {
    if (this.callSid || this.store.activeCalls.has(msg.callSid) ||
        (this.accountSid && msg.accountSid !== this.accountSid)) {
      this.ws.close(1008, "Unexpected setup");
      this.close();
      return;
    }
    this.callSid = msg.callSid;
    this.store.wire(this.callSid, "in", msg);
    this.call = this.store.registerCall({ callSid: msg.callSid, from: msg.from, to: msg.to, mode: this.mode });
    this.dispatch = new Dispatcher(this.store, this.call);
  }

  async handleMessage(raw) {
    if (this.closed) return;
    const received = this.clock();
    const msg = parseInbound(raw, this.legacy);
    if (!msg) return this.reject("Invalid frame");
    if (msg.type === "setup") return this.setup(msg);
    if (!this.callSid) return this.reject("Expected setup");
    const seq = this.store.wire(this.callSid, "in", msg);
    if (msg.type === "interrupt") return this.interrupt(msg, received, "interrupt", seq);
    if (msg.type === "error") {
      // A protocol advisory is not a playback boundary. A real disconnect
      // will cancel the turn through close() without fabricating a caller cut.
      this.store.emit("RELAY_ERROR", { callSid: this.callSid, description: msg.description });
      return;
    }
    if (msg.type === "prompt" && !msg.last) return;
    if (msg.type === "dtmf" && !"0123#9".includes(msg.digit)) {
      this.store.emit("UNMAPPED_DTMF", { callSid: this.callSid, digit: msg.digit });
      return;
    }
    if (this.turn && !this.turn.entry) {
      // If a peer preempts without a boundary, assume nothing was heard.
      this.interrupt({ utteranceUntilInterrupt: "" }, received, "preempted");
    }
    if (msg.type === "dtmf") {
      this.store.emit("DTMF", { callSid: this.callSid, digit: msg.digit });
      this.store.appendTranscript(this.callSid, "keypad", msg.digit);
    } else {
      const text = msg.voicePrompt.trim();
      this.store.appendTranscript(this.callSid, "caller", text);
      if (!suspicious(text)) this.history.push({ role: "user", content: text });
    }
    const turn = {
      start: received, controller: new AbortController(), sent: "", planned: "",
      historyStart: this.history.length, previous: this.lastInstruction
    };
    this.turn = turn;
    const { signal } = turn.controller;
    this.store.measure(this.callSid, "THINKING", { increment: "totalTurns" });
    try {
      const response = msg.type === "dtmf" ? await this.dispatch.keypad(msg.digit, turn.previous)
        : await this.dispatch.prompt(msg.voicePrompt.trim(), signal, turn.previous);
      if (signal.aborted) return;
      if (response.consult && this.llmProvider) {
        await this.consult(turn, response.text);
      } else {
        await this.streamSpeech(response.text, turn);
      }
      if (signal.aborted) return;
      this.commit(turn);
      if (response.end) this.end("human-supervisor");
    } catch {
      if (signal.aborted || this.closed) return;
      this.store.emit("TURN_ERROR", { callSid: this.callSid });
      if (this.ws.readyState !== 1) return this.close();
      if (turn.sent) this.sendToken(turn, "", true);
      else await this.streamSpeech("I could not complete that update. Please repeat or press zero for a supervisor.", turn);
      if (!signal.aborted) this.commit(turn);
    }
  }

  async consult(turn, fallback) {
    // The optional remote assistant is read-only. It receives no dispatcher,
    // store, confirmation capability, incident identifier or raw wire data.
    const signal = turn.controller.signal;
    let pending = "";
    const result = await this.llmProvider({
      history: this.history.slice(-14).map(m => ({ ...m })), signal,
      onText: delta => {
        if (signal.aborted || typeof delta !== "string") return;
        pending += delta;
        if (pending.length + turn.sent.length > 4096) throw new Error("Reply too large");
        const tail = pending.match(/\S*$/)[0];
        const ready = sanitizeForVoice(pending.slice(0, pending.length - tail.length));
        pending = tail;
        if (ready) this.sendToken(turn, (turn.sent ? " " : "") + ready, false);
      }
    });
    if (signal.aborted) return;
    if (turn.sent) {
      const tail = sanitizeForVoice(pending);
      this.sendToken(turn, tail ? " " + tail : "", true);
    } else await this.streamSpeech(result || pending || fallback, turn);
  }

  commit(turn) {
    this.lastInstruction = turn.sent;
    this.call.draft = "";
    this.history.push({ role: "assistant", content: turn.sent });
    turn.entry = this.store.appendTranscript(this.callSid, "agent", turn.sent, { latencyMs: turn.ttft });
    this.store.measure(this.callSid, "LISTENING");
  }

  end(reason = "session-ended") {
    if (this.closed || !this.callSid) return;
    this.sendJson({ type: "end", handoffData: JSON.stringify({ reason, incidentId: this.call.incidentId }) });
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.turn?.controller.abort();
    this.turn = null;
    if (this.call) this.call.draft = "";
    if (this.callSid) this.store.endCall(this.callSid);
  }
}
