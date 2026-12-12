import { ConversationRelaySession } from "./conversation-relay.mjs";
import { IncidentStore } from "./incident-store.mjs";
import { $, icon, scenarios } from "./ui.mjs";

export function simulator({ changed, selected, notice }) {
  const store = new IncidentStore();
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synth = window.speechSynthesis;
  let session, scenario = 0, audio = false, speech, mic, autoCut, playingReplay = false;
  store.subscribe(changed);
  store.onWire(changed);

  function note(text) { $("voice-note").textContent = text; }
  function cancelSpeech() {
    speech = null;
    if (synth?.speaking || synth?.pending) synth.cancel();
  }
  function setAudio(enabled) {
    audio = enabled && !!synth;
    $("readout").setAttribute("aria-pressed", String(audio));
    $("readout").innerHTML = icon(audio ? "volume" : "mute") + (audio ? "Audio on" : "Audio off");
    if (!audio) cancelSpeech();
    note("");
  }

  function onSpeechToken(frame) {
    if (frame.type !== "text") return;
    const turn = session.turn;
    if (speech?.turn !== turn) {
      speech = { turn, start: performance.now(), heard: 0, queued: 0, pending: 0, full: "" };
    }
    const current = speech;
    current.full += frame.token;
    if (!audio) { current.queued = current.full.length; return; }
    const start = current.queued;
    const chunk = current.full.slice(start);
    if (!chunk.trim() || (!frame.last && !/[.!?]$/.test(chunk) && chunk.trim().split(/\s+/).length < 8)) return;
    current.queued = current.full.length;
    const unavailable = () => {
      if (speech !== current) return;
      setAudio(false);
      note("Voice playback unavailable. The transcript is still active.");
    };
    try {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.lang = "en-US";
      current.pending++;
      utterance.onboundary = e => {
        if (speech === current && e.name === "word") current.heard = start + e.charIndex;
      };
      utterance.onend = () => {
        if (speech !== current) return;
        current.heard = start + chunk.length;
        current.pending--;
        changed();
      };
      utterance.onerror = unavailable;
      synth.speak(utterance);
    } catch { unavailable(); }
  }

  function stopMic() {
    const prev = mic;
    mic = null;
    prev?.abort();
    $("mic").setAttribute("aria-label", "Start microphone");
    $("mic").classList.remove("listening");
  }

  function send(frame) {
    if (!session || session.closed) return;
    return session.handleMessage(JSON.stringify(frame)).catch(() => notice("Relay stopped. Start a new call."));
  }
  function busy() { return !!(session?.turn && (!session.turn.entry || speech?.pending)); }
  function cancelReplay() {
    clearTimeout(autoCut);
    playingReplay = false;
  }
  function interrupt() {
    cancelReplay();
    if (!busy()) return;
    const sent = session.turn.sent;
    // When muted, the visual playhead trails transmission by two words.
    // With audio, use the last available SpeechSynthesis boundary instead.
    const heard = audio && speech?.pending ? sent.slice(0, speech.heard)
      : sent.split(" ").slice(0, Math.max(1, sent.split(" ").length - 2)).join(" ");
    const durationUntilInterruptMs = Math.max(0,Math.round(performance.now() - (speech?.start || session.turn.start)));
    cancelSpeech();
    send({ type: "interrupt", utteranceUntilInterrupt: heard, durationUntilInterruptMs });
  }
  function request(frame) {
    if (session?.closed) return;
    stopMic();
    interrupt();
    cancelSpeech();
    note("");
    selected(session.callSid);
    send(frame);
  }
  function prompt(text) {
    if (text?.trim()) request({ type: "prompt", voicePrompt: text.trim(), lang: "en-US", last: true });
  }
  function digit(key) { request({ type: "dtmf", digit: key }); }

  function barge() {
    if (session?.closed || playingReplay) return;
    const override = () => {
      playingReplay = false;
      prompt(scenarios[scenario].override);
    };
    if (busy() && session.turn.sent) return override();
    const previous = session.lastInstruction;
    if (!busy()) digit("2");
    playingReplay = true;
    changed();
    // Short repeats can finish in under a second. Cut while tokens remain.
    const words = previous ? previous.trim().split(/\s+/).length : 8;
    autoCut = setTimeout(override, Math.min(1200, Math.max(60, (words - 1) * session.tokenDelay / 2)));
  }

  function end() {
    cancelReplay();
    stopMic();
    cancelSpeech();
    session?.end();
    note("");
    changed();
  }

  function start(index = scenario, run = true) {
    const previous = session?.dispatch?.incident;
    if (session && !session.closed) end();
    if (previous) {
      store.release(previous);
      previous.status = "ARCHIVED";
      store.note(previous, "ARCHIVED", "Simulator scenario archived.");
    }
    scenario = index;
    const callSid = "SIM-" + crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,"0").toUpperCase();
    session = new ConversationRelaySession({ store, tokenDelay: 175, mode: "browser-simulator",
      ws: { readyState: 1, send: raw => onSpeechToken(JSON.parse(raw)), close: () => end() } });
    $("utterance").value = "";
    selected(callSid);
    send({ type: "setup", sessionId: "VX-" + callSid, callSid, from: "Field caller", to: "SiteBridge",
      callType: "PSTN", direction: "inbound", callStatus: "IN_PROGRESS", customParameters: { mode: "browser-simulator" } });
    if (run) prompt(scenarios[index].prompt);
    changed();
  }

  $("scenarios").innerHTML = scenarios.map((s,i) =>
    `<button data-scenario="${i}" aria-label="${s.name}" title="${s.name}">${icon(s.symbol)}${s.short}</button>`).join("");
  document.querySelectorAll("[data-scenario]").forEach(b => b.onclick = () => start(Number(b.dataset.scenario)));
  $("call").onclick = () => session.closed ? start(scenario, false) : end();
  $("interrupt").onclick = barge;
  $("readout").disabled = !synth || !window.SpeechSynthesisUtterance;
  $("readout").onclick = () => {
    setAudio(!audio);
    if (audio && !busy() && session.lastInstruction && !session.closed) digit("2");
  };
  $("utterance-form").onsubmit = e => {
    e.preventDefault();
    prompt($("utterance").value);
    $("utterance").value = "";
  };
  // Stop on the first keystroke or speech onset, even if transcription or
  // typing takes longer than the remaining reply. Submit only a final prompt.
  $("utterance").oninput = () => { if ($("utterance").value.trim()) interrupt(); };
  document.querySelectorAll("[data-digit]").forEach(b => b.onclick = () => digit(b.dataset.digit));

  $("mic").onclick = () => {
    if (mic) { mic.stop(); return; }
    if (!Recognition) { note("Speech recognition unavailable. Type a field update."); return; }
    try {
      const recognition = mic = new Recognition();
      recognition.lang = "en-US";
      recognition.interimResults = true;
      recognition.onstart = () => {
        if (recognition !== mic) return;
        note("Listening…");
        $("mic").classList.add("listening");
        $("mic").setAttribute("aria-label", "Stop microphone");
      };
      recognition.onspeechstart = () => { if (mic === recognition) interrupt(); };
      recognition.onresult = e => {
        if (mic !== recognition) return;
        interrupt();
        const item = e.results[e.resultIndex];
        $("utterance").value = item[0].transcript;
        if (item.isFinal) { prompt(item[0].transcript); $("utterance").value = ""; }
      };
      recognition.onerror = e => {
        if (mic === recognition && e.error !== "aborted") note("Microphone unavailable. Type your update or select a scenario.");
      };
      recognition.onend = () => {
        if (mic !== recognition) return;
        mic = null;
        stopMic();
        if ($("voice-note").textContent === "Listening…") note("");
      };
      recognition.start();
    } catch { stopMic(); note("Microphone unavailable. Type your update instead."); }
  };

  function controls(own) {
    const ended = session.closed;
    const enabled = !ended && own;
    document.querySelectorAll("[data-scenario]").forEach(b => b.setAttribute("aria-pressed", String(own && Number(b.dataset.scenario) === scenario)));
    const call = $("call");
    if (call.dataset.ended !== String(ended)) {
      call.dataset.ended = ended;
      call.innerHTML = ended ? icon("phone")+"New call" : icon("hang")+"End call";
      call.className = ended ? "button" : "danger";
    }
    call.disabled = !own && !ended;
    for (const b of document.querySelectorAll("#simulation button, #utterance")) b.disabled = !enabled;
    $("readout").disabled = !enabled || !synth || !window.SpeechSynthesisUtterance;
    $("mic").disabled = !enabled || !Recognition;
    if (!Recognition) $("mic").title = "Speech recognition unavailable in this browser";
    $("interrupt").disabled = !enabled || playingReplay;
    $("interrupt").title = busy() ? "Cut the current response and send an urgent update" : "Replay the last instruction and interrupt mid-sentence";
    $("interrupt").querySelector("span").textContent = playingReplay ? "Replaying to interrupt…" : "Trigger mid-sentence barge-in";
  }

  window.addEventListener("pagehide", end);
  return { start, end, store, busy, controls, own: sid => session?.callSid === sid, current: () => session?.callSid };
}
