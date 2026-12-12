import { once } from "node:events";
import { createHmac } from "node:crypto";
import WebSocket from "ws";
import { createSiteBridgeServer } from "../server/index.mjs";
import { IncidentStore } from "../server/incident-store.mjs";
import { ConversationRelaySession } from "../server/conversation-relay.mjs";

export function local(options = {}) {
  const wire = [], store = options.store || new IncidentStore();
  const ws = {
    readyState: 1, send(raw) { wire.push(JSON.parse(raw)); },
    close(code, reason) { this.readyState = 3; this.code = code; this.reason = reason; }
  };
  const session = new ConversationRelaySession({ ws, store, tokenDelay: 0, ...options });
  const frame = data => session.handleMessage(JSON.stringify(data));
  const sid = options.sid || "TEST-LINE";
  const setup = () => frame({ type:"setup", callSid:sid });
  if (options.init !== false) setup();
  return {
    store, wire, session, ws, frame, setup, sid,
    prompt: (voicePrompt, last=true) => frame({type:"prompt",voicePrompt,last}),
    cut: (utteranceUntilInterrupt, durationUntilInterruptMs=352) => frame({type:"interrupt",utteranceUntilInterrupt,durationUntilInterruptMs}),
    key: digit => frame({type:"dtmf",digit}),
    get inc() { return session.dispatch?.incident; },
    get call() { return session.call; },
    get last() { return session.history.at(-1)?.content; }
  };
}

export async function serve(t, options = {}) {
  const result = createSiteBridgeServer({ env:{ SKIP_TWILIO_SIGNATURE:"true" }, tokenDelay:1, ...options });
  const { server, wssRelay, wssOps } = result;
  server.listen(0, "127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    for (const wss of [wssRelay,wssOps]) for (const ws of wss.clients) ws.terminate();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const base = "http://127.0.0.1:"+server.address().port;
  function socket(path = "/ws/conversation-relay", headers = {}) {
    const ws = new WebSocket(base.replace("http:","ws:")+path, {headers});
    ws.frames = [];
    ws.on("message",raw=>ws.frames.push(JSON.parse(raw)));
    ws.sendFrame = obj=>ws.send(JSON.stringify(obj));
    return ws;
  }
  return { ...result, base, socket };
}

export function sign(url, token = "test-only", form = "") {
  return createHmac("sha1",token).update(url+form).digest("base64");
}
export async function waitFor(condition, timeout = 2000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now()-start > timeout) throw new Error("Expected relay state did not arrive");
    await new Promise(resolve=>setTimeout(resolve,5));
  }
}
