// Twilio ConversationRelay sends setup, prompt, dtmf, interrupt and error.
// Text tokens and end flow in the opposite direction. Never send UI metadata.
const SID = /^[A-Za-z0-9_-]{1,96}$/;
const plain = v => v !== null && typeof v === "object" && !Array.isArray(v);
const string = (v, n) => typeof v === "string" && v.length <= n && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
const optional = (v, test) => v === undefined || test(v);
const only = (obj, names) => Object.keys(obj).every(k => names.includes(k));

export const WELCOME = "SiteBridge incident desk. For emergencies, contact local emergency services. Tell me the location and what happened.";
export const RELAY_PATH = "/ws/conversation-relay";
export const MAX_PROMPT = 1600;
export const MAX_FRAME = 32768;

export function validInbound(frame) {
  if (!plain(frame)) return false;
  switch (frame.type) {
    case "setup": {
      // Twilio may add setup metadata. Only these explicitly typed fields are consumed.
      const params = frame.customParameters;
      return typeof frame.callSid === "string" && SID.test(frame.callSid) &&
        ["sessionId", "accountSid", "parentCallSid"].every(k => frame[k] == null || frame[k] === "" ||
          (typeof frame[k] === "string" && SID.test(frame[k]))) &&
        ["to", "from", "callerName", "forwardedFrom", "callType", "direction", "callStatus"].every(k =>
          frame[k] == null || string(frame[k], 256)) &&
        (params == null || (plain(params) && Object.keys(params).length <= 64 &&
          Object.entries(params).every(([k,v]) => string(k, 128) && string(v, 1024))));
    }
    case "prompt":
      return only(frame, ["type", "voicePrompt", "last", "lang", "turnState"]) &&
        string(frame.voicePrompt, MAX_PROMPT) && !!frame.voicePrompt.trim() && typeof frame.last === "boolean" &&
        optional(frame.lang, lang => typeof lang === "string" && /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8}){0,3}$/.test(lang)) &&
        optional(frame.turnState, state => frame.last ? state === "end" : ["start", "interim"].includes(state));
    case "interrupt":
      return only(frame, ["type", "utteranceUntilInterrupt", "durationUntilInterruptMs"]) &&
        string(frame.utteranceUntilInterrupt, 8192) &&
        optional(frame.durationUntilInterruptMs, n => Number.isSafeInteger(n) && n >= 0);
    case "dtmf":
      return only(frame, ["type", "digit"]) && typeof frame.digit === "string" && /^[0-9#*]$/.test(frame.digit);
    case "error":
      return only(frame, ["type", "description"]) && string(frame.description, 4096) && !!frame.description.trim();
    default: return false;
  }
}

export function validOutbound(frame) {
  if (!plain(frame)) return false;
  if (frame.type === "text") {
    return only(frame, ["type", "token", "last", "interruptible", "preemptible"]) &&
      string(frame.token, 8192) && typeof frame.last === "boolean" &&
      ["interruptible", "preemptible"].every(k => optional(frame[k], b => typeof b === "boolean"));
  }
  return frame.type === "end" && only(frame, ["type", "handoffData"]) &&
    optional(frame.handoffData, v => string(v, 4096));
}

export function parseInbound(raw, legacy = false) {
  try {
    if (raw == null || raw.length > MAX_FRAME) return null;
    const frame = JSON.parse(raw.toString());
    // Old /ws simulators omitted the final marker. The v2 endpoint requires it.
    if (legacy && frame?.type === "prompt" && frame.last === undefined) frame.last = true;
    return validInbound(frame) ? frame : null;
  } catch { return null; }
}

export function buildConversationRelayTwiml({
  wsUrl, welcomeGreeting = WELCOME, voice = "en-US-Journey-O", language = "en-US", action
}) {
  const esc = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;");
  if (!/^wss?:\/\//i.test(wsUrl) || !new URL(wsUrl).hostname) throw new TypeError("Expected a WebSocket URL");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect${action ? ` action="${esc(action)}" method="POST"` : ""}>
    <ConversationRelay url="${esc(wsUrl)}" welcomeGreeting="${esc(welcomeGreeting)}" language="${esc(language)}" voice="${esc(voice)}" ttsProvider="Google" interruptible="true" dtmfDetection="true" reportInputDuringAgentSpeech="any" />
  </Connect>
</Response>`;
}

export function sanitizeForVoice(text) {
  return String(text || "")
    .replace(/<[^>]*>/g, "").replace(/[<>]/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\bSEV-1\b/gi, "severity one")
    .replace(/\bSEV-2\b/gi, "severity two")
    .replace(/\bSEV-3\b/gi, "severity three")
    .replace(/\bP([012])\b/gi, (_, n) => ["priority zero", "priority one", "priority two"][n])
    .replace(/\b13\s*kv\b/gi, "thirteen kilovolt")
    .replace(/\s+/g, " ").trim();
}

// Never introduce text that was not actually transmitted, even on a bad boundary.
export function reconcilePrefix(sent, reported) {
  let n = 0;
  while (n < sent.length && n < reported.length && sent[n] === reported[n]) n++;
  if (n && /[\uD800-\uDBFF]/.test(sent[n - 1])) n--;
  return { heard: sent.slice(0, n), buffered: sent.slice(n), exact: n === reported.length };
}
