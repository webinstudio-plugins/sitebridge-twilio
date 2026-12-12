import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import http from "node:http";
import { verifyTwilioSignature } from "../server/twilio-security.mjs";
import { resolveProvider } from "../server/llm.mjs";
import WebSocket from "ws";
import { createSiteBridgeServer } from "../server/index.mjs";
import { buildConversationRelayTwiml, sanitizeForVoice } from "../server/conversation-relay.mjs";

test("TwiML endpoint returns valid ConversationRelay XML with interruptible=true and dtmfDetection=true", async () => {
  const { server } = createSiteBridgeServer({ env: { TWILIO_AUTH_TOKEN: "fixture" }, port: 0, publicDomain: "sitebridge.example.com" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/twiml`, { method: "POST", headers: {
      "X-Twilio-Signature": createHmac("sha1", "fixture").update("https://sitebridge.example.com/twiml").digest("base64")
    } });
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.match(xml, /<ConversationRelay /);
    assert.match(xml, /url="wss:\/\/sitebridge\.example\.com\/ws\/conversation-relay"/);
    assert.match(xml, /interruptible="true"/);
    assert.match(xml, /dtmfDetection="true"/);
  } finally {
    server.close();
  }
});

test("Voice sanitizer strips markdown and expands severity codes for natural speech", () => {
  const out = sanitizeForVoice("**SEV-1** alert at `North Substation` — check *breaker*!");
  assert.equal(out, "severity one alert at North Substation — check breaker!");
  assert.equal(sanitizeForVoice("# **SEV-2** and [SEV-3](https://example.com)"), "severity two and severity three");
});

test("Full Twilio Conversation Relay WebSocket lifecycle: setup, incident log, runbook lookup, barge-in interrupt, DTMF escalation, and live Ops sync", async () => {
  const { server, store } = createSiteBridgeServer({ env: { SKIP_TWILIO_SIGNATURE: "true" }, port: 0 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  const opsEvents = [];
  const opsWs = new WebSocket(`ws://127.0.0.1:${port}/ws/ops`);
  await new Promise((r) => opsWs.once("open", r));
  opsWs.on("message", (d) => opsEvents.push(JSON.parse(d.toString())));

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((r) => ws.once("open", r));

  const collectTurn = () => new Promise((resolve) => {
    const tokens = [];
    const onMsg = (d) => {
      const m = JSON.parse(d.toString());
      if (m.type === "text") {
        tokens.push(m.token);
        if (m.last) {
          ws.off("message", onMsg);
          resolve(tokens.join(""));
        }
      }
    };
    ws.on("message", onMsg);
  });

  try {
    // 1. Setup call
    ws.send(JSON.stringify({ type: "setup", callSid: "CA_TEST_9001", from: "+14155550101", to: "+18005550199" }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.activeCalls.has("CA_TEST_9001"), true);

    // 2. Caller reports a SEV-1 substation breaker outage
    const turn1 = collectTurn();
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Critical breaker outage at Harbor Substation 7, generator frequency dropping" }));
    const reply1 = await turn1;
    assert.match(reply1, /priority zero/i);
    assert.match(reply1, /INC-104/);
    assert.equal(store.incidents[0].id, "INC-104");
    assert.equal(store.incidents[0].severity, "P0");

    // 3. Caller asks for runbook and then interrupts mid-speech (barge-in!)
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Read me the substation transfer switch runbook steps" }));
    await new Promise((r) => setTimeout(r, 45));
    ws.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "Runbook" }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.activeCalls.get("CA_TEST_9001").bargeIns, 1);

    // 4. Caller presses DTMF '1' for immediate escalation page
    const turnDtmf = collectTurn();
    ws.send(JSON.stringify({ type: "dtmf", digit: "1" }));
    const replyDtmf = await turnDtmf;
    assert.match(replyDtmf, /handoff recorded/i);
    assert.equal(store.incidents[0].escalations.length, 1);

    // 5. Verify live Ops Board received real-time events
    const types = new Set(opsEvents.filter((e) => e.type === "EVENT").map((e) => e.event.type));
    assert.ok(types.has("CALL_CONNECTED"));
    assert.ok(types.has("INCIDENT_CREATED"));
    assert.ok(types.has("BARGE_IN"));
    assert.ok(types.has("ESCALATION_DISPATCHED"));
  } finally {
    ws.close();
    opsWs.close();
    await new Promise((r) => setTimeout(r, 30));
    server.close();
  }
});

async function fixture(t, options = {}) {
  const { server, store, wssRelay, wssOps } = createSiteBridgeServer({ port: 0, ...options, env: { SKIP_TWILIO_SIGNATURE: "true", ...options.env } });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    for (const wss of [wssRelay, wssOps]) for (const ws of wss.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function connect(callSid = "CA_TEST") {
    const ws = new WebSocket(base.replace("http:", "ws:") + "/ws");
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "setup", callSid }));
    return ws;
  }
  return { store, base, connect };
}

function nextEvent(store, type) {
  return new Promise(resolve => {
    const unsubscribe = store.subscribe(event => {
      if (event.type === type) { unsubscribe(); resolve(event.payload); }
    });
  });
}

function requestTurn(ws, frame) {
  return new Promise(resolve => {
    let spoken = "";
    function receive(raw) {
      const msg = JSON.parse(raw);
      if (msg.type !== "text") return;
      spoken += msg.token;
      if (msg.last) { ws.off("message", receive); resolve(spoken); }
    }
    ws.on("message", receive);
    ws.send(JSON.stringify(frame));
  });
}

test("Signature matches the published Twilio reference vector", () => {
  const params = new URLSearchParams({ Digits: "1234", From: "+14158675310", Caller: "+14158675310",
    To: "+18005551212", CallSid: "CA1234567890ABCDE" });
  assert.ok(verifyTwilioSignature("12345", "L/OH5YylLD5NRKLltdqwSvS0BnU=", "https://example.com/myapp.php?foo=1&bar=2", params));
});

test("Webhook accepts a signed public URL and sorted form, rejects invalid or missing signatures", async t => {
  const { base } = await fixture(t, { publicDomain: "https://voice.example:8443/", env: { TWILIO_AUTH_TOKEN: "test-token" } });
  const path = "/twiml?region=us%2Feast&line=2";
  const signature = createHmac("sha1", "test-token").update("https://voice.example" + path + "Digits9From+15551234567TagATagB").digest("base64");
  function post(signature, digits = "9") {
    const headers = signature ? { "X-Twilio-Signature": signature } : {};
    const body = new URLSearchParams("Tag=B&Tag=A&Tag=B&Digits=" + digits + "&From=%2B15551234567");
    return fetch(base + path, { method: "POST", headers, body });
  }
  const valid = await post(signature);
  assert.equal(valid.status, 200);
  assert.match(await valid.text(), /wss:\/\/voice\.example:8443\/ws/);
  assert.equal((await post(signature, "0")).status, 403);
  assert.equal((await post("bad")).status, 403);
  assert.equal((await post()).status, 403);
  assert.equal((await fetch(base + path)).status, 403);
});

test("Explicit local signature override permits the simulator webhook preview", async t => {
  const { base } = await fixture(t, { env: { TWILIO_AUTH_TOKEN: "test", SKIP_TWILIO_SIGNATURE: "true" } });
  assert.equal((await fetch(base + "/twiml")).status, 200);
  assert.match(buildConversationRelayTwiml({ wsUrl: "wss://example.test/ws?a=1&b=2", welcomeGreeting: '"<Ready>"' }), /&quot;&lt;Ready&gt;&quot;/);
});

test("Health aliases report configuration and /api/call validates E.164 before dialing", async t => {
  const { base, connect, store } = await fixture(t);
  const connected = nextEvent(store, "CALL_CONNECTED");
  await connect();
  await connected;
  for (const path of ["/health", "/api/health"]) {
    const data = await (await fetch(base + path)).json();
    assert.equal(data.ok, true);
    assert.equal(data.service, "sitebridge-twilio");
    assert.match(data.version, /^\d+\.\d+\.\d+/);
    assert.ok(Number.isInteger(data.uptimeSec) && data.uptimeSec >= 0);
    assert.equal(data.activeCalls, 1);
    assert.equal(data.twilioConfigured, false);
    assert.equal(data.llmProvider, "deterministic");
  }
  for (const [to, status] of [["555-1234", 400], ["+0123456789", 400], ["+1234567890123456", 400], ["+14155550199", 503]]) {
    const r = await fetch(base + "/api/call", { method: "POST", body: JSON.stringify({ to }) });
    assert.equal(r.status, status);
    assert.equal((await r.json()).ok, false);
  }
});

test("Interrupt aborts the active signal and repairs history at the spoken boundary", { timeout: 5000 }, async t => {
  const contexts = [];
  const { connect, store } = await fixture(t, { llmProvider: async ctx => {
    contexts.push(ctx);
    return contexts.length === 1 ? "Copy. " + "unheard ".repeat(80) : "Acknowledged.";
  } });
  const ws = await connect();
  const first = once(ws, "message");
  ws.send(JSON.stringify({ type: "prompt", voicePrompt: "start" }));
  assert.equal(JSON.parse((await first)[0]).token, "Copy.");
  const cut = nextEvent(store, "BARGE_IN");
  ws.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "Copy." }));
  await cut;
  assert.ok(contexts[0].signal.aborted);
  const interrupted = store.snapshot().telemetry;
  assert.equal(interrupted.turnState, "BARGE_IN_ABORTED");
  assert.equal(interrupted.bargeInCount, 1);
  for (const value of [interrupted.lastTtftMs, interrupted.lastBargeInAbortMs]) assert.ok(Number.isFinite(value) && value >= 0);
  assert.equal(await requestTurn(ws, { type: "prompt", voicePrompt: "continue" }), "Acknowledged.");
  assert.deepEqual(contexts[1].history.map(m => m.content), ["start", "Copy.", "continue"]);
  assert.equal(store.telemetry.totalTurns, 2);
  const states = store.eventLog.filter(e => e.type === "TELEMETRY").map(e => e.payload.turnState);
  for (const state of ["SPEAKING", "THINKING", "LISTENING", "BARGE_IN_ABORTED"]) assert.ok(states.includes(state));
});

test("DTMF 1, 0 and 9 act on the correct incident while another call is active", { timeout: 6000 }, async t => {
  const { connect, store } = await fixture(t);
  const first = await connect("CA_A"), other = await connect("CA_B");
  await requestTurn(first, { type: "prompt", voicePrompt: "SEV-2 chiller failure at East Data Center." });
  await requestTurn(other, { type: "prompt", voicePrompt: "SEV-1 fiber vault cut at North Tower." });
  for (const digit of ["9", "9"]) assert.match(await requestTurn(first, { type: "dtmf", digit }), /safety hold verified.*INC-104/i);
  assert.match(await requestTurn(first, { type: "dtmf", digit: "1" }), /INC-104.*handoff/i);
  assert.match(await requestTurn(first, { type: "dtmf", digit: "0" }), /supervisor requested/i);
  const [fiber, chiller] = store.incidents;
  assert.equal(chiller.safetyHoldVerified, true);
  assert.equal(chiller.timeline.filter(e => e.kind === "SAFETY_HOLD_VERIFIED").length, 1);
  assert.ok(!fiber.safetyHoldVerified);
  assert.equal(chiller.escalations.length, 2);
  assert.equal(store.telemetry.toolCallCount, 4);
  assert.ok(store.eventLog.some(e => e.type === "TELEMETRY" && e.payload.turnState === "TOOL_RUNNING"));
});

test("Post-call handoff retains sanitized records and late playback interruption after event rotation", { timeout: 6000 }, async t => {
  const { connect, store, base } = await fixture(t);
  const ws = await connect();
  await requestTurn(ws, { type: "prompt", voicePrompt: "**SEV-1** fiber cut at Tower, contact ops@example.test or +14155550199." });
  await requestTurn(ws, { type: "dtmf", digit: "1" });
  const cut = nextEvent(store, "BARGE_IN");
  ws.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "" }));
  await cut;
  const ended = nextEvent(store, "CALL_ENDED");
  ws.close();
  await ended;
  for (let i = 0; i < 125; i++) store.emit("ROTATE", {});
  const response = await fetch(base + "/api/handoff");
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.equal(report.telemetry.turnState, "IDLE");
  assert.equal(report.telemetry.bargeInCount, 1);
  assert.equal(report.calls[0].status, "ENDED");
  assert.ok(report.incidents.some(i => i.id === "INC-104"));
  assert.ok(report.escalations.some(e => e.incidentId === "INC-104"));
  assert.equal(report.runbooksReferenced[0].id, "RB-NET-02");
  assert.match(report.transcript[0].text, /SEV-1.*\[email redacted\].*\[phone redacted\]/);
  assert.deepEqual(report.transcript.slice(-1).map(t => [t.text, t.interrupted]), [["", true]]);
  assert.doesNotMatch(JSON.stringify(report), /ops@example|14155550199/);
  for (const section of ["Incidents", "Runbooks referenced", "Escalations dispatched", "Barge-in telemetry", "Transcript"])
    assert.ok(report.markdown.includes("## " + section));
});

test("Resolver selects OpenAI, Gemini Flash, a custom endpoint, or zero-key dispatch", () => {
  assert.equal(resolveProvider({}).name, "deterministic");
  assert.equal(resolveProvider({ OPENAI_API_KEY: "openai" }).model, "gpt-4o-mini");
  const gemini = resolveProvider({ GEMINI_API_KEY: "gemini" });
  assert.equal(gemini.model, "gemini-2.5-flash");
  assert.equal(gemini.base + "/chat/completions", "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  const custom = resolveProvider({ GEMINI_API_KEY: "gemini", OPENAI_API_KEY: "openai", LLM_API_KEY: "custom", LLM_BASE_URL: "https://llm.example/v1", LLM_MODEL: "local-model" });
  assert.equal(custom.key, "custom");
  assert.equal(custom.name, "custom");
  assert.equal(custom.model, "local-model");
});

test("Compatible provider streams speech before completion and assembles fragmented tool arguments", { timeout: 6000 }, async t => {
  const requests = [];
  let finishStream;
  const upstream = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, authorization: req.headers.authorization, ...JSON.parse(body) });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    function delta(delta, finish_reason = null) {
      res.write("data: " + JSON.stringify({ choices: [{ delta, finish_reason }] }) + "\r\n\r\n");
    }
    if (requests.length === 1) {
      delta({ tool_calls: [{ index: 0, id: "tc1", function: { name: "lookup_runbook", arguments: '{"query":' } }] });
      delta({ tool_calls: [{ index: 0, function: { arguments: '"chiller"}' } }] }, "tool_calls");
      res.end("data: [DONE]\r\n\r\n");
    } else {
      delta({ content: "Copy SE" });
      finishStream = () => {
        delta({ content: "V-2 confirmed." }, "stop");
        res.end("data: [DONE]\r\n\r\n");
      };
    }
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const { connect, store, base } = await fixture(t, { env: {
    LLM_API_KEY: "fixture", LLM_BASE_URL: "http://127.0.0.1:" + upstream.address().port + "/v1/", LLM_MODEL: "test-model"
  } });
  const ws = await connect();
  const first = once(ws, "message");
  const turn = requestTurn(ws, { type: "prompt", voicePrompt: "Chiller status" });
  assert.equal(JSON.parse((await first)[0]).token, "Copy");
  assert.equal(store.snapshot().telemetry.turnState, "SPEAKING");
  finishStream();
  assert.equal(await turn, "Copy severity two confirmed.");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "/v1/chat/completions");
  assert.equal(requests[0].authorization, "Bearer fixture");
  assert.equal(requests[0].stream, true);
  assert.equal(requests[0].model, "test-model");
  assert.equal(requests[1].messages.at(-1).tool_call_id, "tc1");
  assert.equal(store.telemetry.toolCallCount, 0, "read-only assistant cannot change dispatch telemetry");
  assert.equal((await (await fetch(base + "/api/health")).json()).llmProvider, "custom");
});

test("Outbound /api/call enforces prefix allowlist and optional passcode before dialing", async t => {
  const { base } = await fixture(t, { env: {
    OUTBOUND_CALL_SECRET: "judge-pass",
    OUTBOUND_ALLOWED_PREFIXES: "+1,+82"
  } });
  const rNoSecret = await fetch(base + "/api/call", { method: "POST", body: JSON.stringify({ to: "+14155550199" }) });
  assert.equal(rNoSecret.status, 403);
  const rBadPrefix = await fetch(base + "/api/call", {
    method: "POST",
    headers: { "x-sitebridge-secret": "judge-pass" },
    body: JSON.stringify({ to: "+442079460199" })
  });
  assert.equal(rBadPrefix.status, 403);
  const rAllowed = await fetch(base + "/api/call", {
    method: "POST",
    headers: { "x-sitebridge-secret": "judge-pass" },
    body: JSON.stringify({ to: "+821012345678" })
  });
  // Passes prefix + passcode guards, reaches Twilio credentials check cleanly
  assert.equal(rAllowed.status, 503);
});
