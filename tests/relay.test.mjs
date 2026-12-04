import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createSiteBridgeServer } from "../server/index.mjs";
import { buildConversationRelayTwiml, sanitizeForVoice } from "../server/conversation-relay.mjs";

test("TwiML endpoint returns valid ConversationRelay XML with interruptible=true and dtmfDetection=true", async () => {
  const { server } = createSiteBridgeServer({ port: 0, publicDomain: "sitebridge.example.com" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/twiml`, { method: "POST" });
    assert.equal(res.status, 200);
    const xml = await res.text();
    assert.match(xml, /<ConversationRelay /);
    assert.match(xml, /url="wss:\/\/sitebridge\.example\.com\/ws"/);
    assert.match(xml, /interruptible="true"/);
    assert.match(xml, /dtmfDetection="true"/);
  } finally {
    server.close();
  }
});

test("Voice sanitizer strips markdown and expands severity codes for natural speech", () => {
  const out = sanitizeForVoice("**SEV-1** alert at `North Substation` — check *breaker*!");
  assert.equal(out, "severity one alert at North Substation — check breaker!");
});

test("Full Twilio Conversation Relay WebSocket lifecycle: setup, incident log, runbook lookup, barge-in interrupt, DTMF escalation, and live Ops sync", async () => {
  const { server, store } = createSiteBridgeServer({ port: 0 });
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
    assert.match(reply1, /severity one/i);
    assert.match(reply1, /INC-104/);
    assert.equal(store.incidents[0].id, "INC-104");
    assert.equal(store.incidents[0].severity, "SEV-1");

    // 3. Caller asks for runbook and then interrupts mid-speech (barge-in!)
    ws.send(JSON.stringify({ type: "prompt", voicePrompt: "Read me the substation transfer switch runbook steps" }));
    await new Promise((r) => setTimeout(r, 45));
    ws.send(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "Runbook Substation Transfer Switch Failover." }));
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(store.activeCalls.get("CA_TEST_9001").bargeIns, 1);

    // 4. Caller presses DTMF '1' for immediate escalation page
    const turnDtmf = collectTurn();
    ws.send(JSON.stringify({ type: "dtmf", digit: "1" }));
    const replyDtmf = await turnDtmf;
    assert.match(replyDtmf, /paged/i);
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
