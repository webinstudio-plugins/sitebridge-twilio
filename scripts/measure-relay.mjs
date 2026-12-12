import { once } from "node:events";
import { createHmac, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createSiteBridgeServer } from "../server/index.mjs";
import { scenarios } from "../public/ui.mjs";

// A local measurement with real HTTP upgrades, no telephony or model network.
process.env.CUDA_VISIBLE_DEVICES = "";
const token = randomBytes(32).toString("hex"), ops = randomBytes(32).toString("hex");
const domain = "relay.example";
const { server } = createSiteBridgeServer({ env:{
  NODE_ENV:"production", PUBLIC_DOMAIN:domain, TWILIO_AUTH_TOKEN:token, OPS_ACCESS_TOKEN:ops
}});
server.listen(0,"127.0.0.1");
await once(server,"listening");
const origin = "ws://127.0.0.1:"+server.address().port;
const route = "/ws/conversation-relay";
const relay = new WebSocket(origin+route,{headers:{
  "X-Twilio-Signature":createHmac("sha1",token).update("wss://"+domain+route).digest("base64")
}});
const board = new WebSocket(origin+"/ws/ops",{headers:{Authorization:"Bearer "+ops}});

function until(socket, accept) {
  return new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>{ stop(); reject(new Error("Relay event timed out")); },5000);
    function stop() { clearTimeout(timeout); socket.off("message",receive); }
    function receive(raw) {
      const frame = JSON.parse(raw);
      if (accept(frame)) { stop(); resolve(frame); }
    }
    socket.on("message",receive);
  });
}
const send = data => relay.send(JSON.stringify(data));
const prompt = voicePrompt => send({ type:"prompt",voicePrompt,last:true });
const summary = samples => {
  const sorted = samples.slice().sort((a,b)=>a-b);
  const rank = p => Number(sorted[Math.ceil(p*sorted.length)-1].toFixed(3));
  return { p50:rank(.5),p95:rank(.95),max:rank(1) };
};

try {
  await Promise.all([once(relay,"open"),once(board,"open")]);
  send({type:"setup",callSid:"LOCAL-MEASUREMENT"});
  const first = until(relay,f=>f.type==="text" && f.last);
  prompt(scenarios[0].prompt);
  await first;
  const cuts = [], observed = [];
  for (let i=0; i<100; i++) {
    const tokens = [];
    let started;
    const third = until(relay,frame=>{
      if (frame.type!=="text") return false;
      started ??= performance.now();
      tokens.push(frame.token);
      return tokens.length===3;
    });
    prompt("status");
    const frame = await third;
    assert.equal(frame.last,false);
    const prefix = tokens.slice(0,2).join("");
    const repair = until(board,f=>f.type==="EVENT" && f.event.type==="BARGE_IN");
    const sentAt = performance.now();
    send({type:"interrupt",utteranceUntilInterrupt:prefix,durationUntilInterruptMs:Math.round(sentAt-started)});
    const {event,snapshot} = await repair;
    observed.push(performance.now()-sentAt);
    assert.equal(event.payload.exact,true);
    assert.equal(event.payload.heard,prefix);
    assert.equal(snapshot.activeCalls[0].transcript.at(-1).text,prefix);
    assert.equal(snapshot.activeCalls[0].telemetry.bargeInCount,i+1);
    cuts.push(event.payload.cutMs);
  }
  const pending = until(board,f=>f.type==="EVENT" && f.event.type==="ISOLATION_PENDING");
  prompt(scenarios[0].override);
  const { snapshot } = await pending;
  assert.equal(snapshot.incidents[0].isolation.status,"PENDING");
  assert.equal(snapshot.roster.find(u=>u.skill==="Electrical").assignment,null);
  assert.equal(snapshot.roster.find(u=>u.skill==="Hazmat").assignment.incidentId,snapshot.incidents[0].id);
  console.log(JSON.stringify({ node:process.version, exactPrefixRepairs:cuts.length,
    sessionRepairMs:summary(cuts), loopbackToOpsEventMs:summary(observed), override:"Hazmat assigned, shutoff pending" }));
} finally {
  relay.terminate();
  board.terminate();
  server.close();
}
