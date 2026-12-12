import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { verifyTwilioSignature } from "../server/twilio-security.mjs";
import { verifyHandoff } from "../public/handoff.mjs";
import { scenarios } from "../public/ui.mjs";
import { serve, sign, waitFor } from "./helpers.mjs";

const path="/ws/conversation-relay", secure={ TWILIO_AUTH_TOKEN:"test-only", PUBLIC_DOMAIN:"voice.example" };
const header=url=>({"X-Twilio-Signature":sign(url)});
const webhook="https://voice.example/twiml";
const signedBody=(form, suffix="")=>({
  method:"POST",headers:{"X-Twilio-Signature":sign(webhook+suffix,undefined,[...form].sort(([a],[b])=>a<b?-1:1).flat().join(""))},body:form
});
const setup={type:"setup",callSid:"CA-TEST",sessionId:"VX-1",from:"+14155550109",to:"+14155550110"};
const prompt=(voicePrompt=scenarios[0].prompt)=>({type:"prompt",voicePrompt,last:true,lang:"en-US"});
async function rejected(ws, code=403) {
  const [error]=await once(ws,"error");
  assert.match(error.message,new RegExp(String(code)));
}

test("signature verifier fails closed on missing token, non-string or wrong-sized signatures",()=>{
  for(const [secret,signature] of [["",sign(webhook)],["test-only",undefined],["test-only",123],["test-only","wrong"]]) {
    assert.equal(verifyTwilioSignature(secret,signature,webhook),false);
  }
});
test("HMAC canonicalizes decoded Unicode form values and repeated keys",()=>{
  const url=webhook+"?p=a%26b&x=1";
  const params=new URLSearchParams("Z=2&A=é&A=a&A=a");
  const signature=sign(url,undefined,"AaAéZ2");
  assert.ok(verifyTwilioSignature("test-only",signature,url,params));
  assert.ok(!verifyTwilioSignature("test-only",signature,url.replace("%26","&"),params));
});
test("missing credentials and no explicit bypass deny webhook and relay",async t=>{
  const {base,socket}=await serve(t,{env:{}});
  assert.equal((await fetch(base+"/twiml")).status,403);
  await rejected(socket());
});
test("production and external origins cannot use SKIP_TWILIO_SIGNATURE",async t=>{
  for(const env of [{NODE_ENV:"production"},{PUBLIC_DOMAIN:"voice.example"}]) {
    const {base,socket}=await serve(t,{env:{...env,SKIP_TWILIO_SIGNATURE:"true"}});
    assert.equal((await fetch(base+"/twiml")).status,403);
    await rejected(socket());
  }
});
test("local bypass ignores neither forwarded traffic nor strict method rules",async t=>{
  const {base}=await serve(t);
  assert.equal((await fetch(base+"/twiml",{headers:{"x-forwarded-for":"192.0.2.1"}})).status,403);
  assert.equal((await fetch(base+"/twiml",{method:"PUT"})).status,405);
  assert.equal((await fetch(base+"/twiml")).status,200);
});
test("signed GET preserves the raw query and uses only the configured origin",async t=>{
  const {base}=await serve(t,{env:secure});
  const suffix="?x=a%20b&region=us%2Feast";
  const headers={...header(webhook+suffix),"x-forwarded-host":"other.example"};
  const r=await fetch(base+"/twiml"+suffix,{headers});
  assert.equal(r.status,200); assert.match(r.headers.get("content-type"),/xml/);
  const xml=await r.text();
  assert.ok(xml.includes("wss://voice.example"+path));
  assert.ok(!xml.includes("other.example"));
  assert.equal((await fetch(base+"/twiml"+suffix.replace("%20","+"),{headers})).status,403);
});
test("valid POST keeps every form parameter in the signature",async t=>{
  const {base}=await serve(t,{env:secure});
  const form=new URLSearchParams({To:"+14155550101",From:"+14155550102",Custom:"a & b"});
  const opts=signedBody(form);
  assert.equal((await fetch(base+"/twiml",opts)).status,200);
  form.append("Extra","1");
  assert.equal((await fetch(base+"/twiml",opts)).status,403);
});
test("unexpected signed JSON content and oversized bodies fail cleanly",async t=>{
  const {base}=await serve(t,{env:secure});
  assert.equal((await fetch(base+"/twiml",{headers:{...header(webhook),"content-type":"application/json"},method:"POST",body:"{}"})).status,403);
  assert.equal((await fetch(base+"/twiml",{method:"POST",body:"a".repeat(64001)})).status,413);
  assert.equal((await fetch(base+"/api/health")).status,200);
});
test("unsigned, wrong-path and wrong-secret WebSocket upgrades are denied before setup",async t=>{
  const {socket,store}=await serve(t,{env:secure});
  await rejected(socket()); await rejected(socket("/ws"));
  await rejected(socket(path,header(webhook)));
  await rejected(socket(path,{"X-Twilio-Signature":"bogus"}));
  await rejected(socket("/missing"),404);
  assert.equal(store.activeCalls.size,0);
});
for (const url of ["wss://voice.example"+path,"https://voice.example"+path,"wss://voice.example"+path+"/"]) {
  test("signed upgrade accepts "+url,async t=>{
    const {socket,store}=await serve(t,{env:secure});
    const ws=socket(path,header(url)); await once(ws,"open");
    ws.sendFrame(setup); await waitFor(()=>store.activeCalls.has(setup.callSid));
  });
}
test("signed /ws alias still accepts v1 callers without a last flag",async t=>{
  const {socket}=await serve(t,{env:secure});
  const ws=socket("/ws",header("wss://voice.example/ws")); await once(ws,"open");
  ws.sendFrame(setup); ws.sendFrame({type:"prompt",voicePrompt:scenarios[2].prompt});
  await waitFor(()=>ws.frames.at(-1)?.last);
  assert.match(ws.frames.map(f=>f.token).join(""),/priority one/i);
});
test("configured account mismatch closes a signed connection",async t=>{
  const {socket}=await serve(t,{env:{...secure,TWILIO_ACCOUNT_SID:"account-fixture"}});
  const ws=socket(path,header("wss://voice.example"+path)); await once(ws,"open");
  ws.sendFrame({...setup,accountSid:"unrelated"});
  assert.equal((await once(ws,"close"))[0],1008);
});
test("binary frames cannot be treated as speech commands",async t=>{
  const {socket}=await serve(t);
  const ws=socket(); await once(ws,"open");
  ws.send(Buffer.from(JSON.stringify(setup)));
  assert.equal((await once(ws,"close"))[0],1003);
});
test("oversized WebSocket frames are rejected by the payload cap",async t=>{
  const {socket}=await serve(t);
  const ws=socket(); await once(ws,"open");
  ws.send("x".repeat(33000));
  assert.equal((await once(ws,"close"))[0],1009);
});

test("real /ws/conversation-relay streams a cut, override, confirmation and seal to /ws/ops",async t=>{
  const {socket,store,base}=await serve(t,{tokenDelay:7});
  const ops=socket("/ws/ops"); await once(ops,"open");
  const ws=socket(); await once(ws,"open"); ws.sendFrame(setup);
  ws.sendFrame(prompt());
  await waitFor(()=>ws.frames.length>=5);
  assert.equal(ops.frames[0].type,"SNAPSHOT");
  ws.sendFrame({type:"interrupt",utteranceUntilInterrupt:"Priority zero",durationUntilInterruptMs:645});
  ws.sendFrame(prompt(scenarios[0].override));
  await waitFor(()=>ws.frames.at(-1)?.last);
  assert.equal(ws.frames.filter(f=>f.last).length,1);
  assert.equal(store.activeCalls.get(setup.callSid).transcript[1].text,"Priority zero");
  const inc=store.incidents[0];
  assert.equal(inc.isolation.status,"PENDING");
  for(const digit of ["#","1"]) {
    const start=ws.frames.length;
    ws.sendFrame({type:"dtmf",digit});
    await waitFor(()=>ws.frames.length>start && ws.frames.at(-1).last);
  }
  assert.equal(inc.isolation.status,"CONFIRMED");
  await waitFor(()=>ops.frames.some(f=>f.event?.type==="HANDOFF_SEALED"));
  const opsTypes=new Set(ops.frames.map(f=>f.event?.type));
  for (const type of ["INCIDENT_CREATED","BARGE_IN","UNIT_RELEASED","CREW_ASSIGNED","ISOLATION_CONFIRMED","TOOL_RESULT"]) {
    assert.ok(opsTypes.has(type),type);
  }
  const frames=ops.frames.filter(f=>f.type==="WIRE").map(f=>f.record.frame);
  assert.deepEqual(frames.filter(f=>f.type!=="text").map(f=>f.type),["setup","prompt","interrupt","prompt","dtmf","dtmf"]);
  assert.equal(frames[0].from,"[redacted]");
  assert.ok(frames.some(f=>f.type==="text" && f.last));
  const sealed=await (await fetch(base+"/api/handoff?incidentId="+inc.id+"&sealed=1")).json();
  assert.ok(await verifyHandoff(sealed));
  ws.close(); await waitFor(()=>ops.frames.some(f=>f.event?.type==="CALL_ENDED"));
  assert.equal(store.completedCalls[0].bargeIns,1);
  assert.equal(store.telemetry.turnState,"IDLE");
});
test("two operators receive identical snapshots and read-only clients cannot drive calls",async t=>{
  const {socket,store}=await serve(t);
  const a=socket("/ws/ops"), b=socket("/ws/ops");
  await waitFor(()=>a.frames.length && b.frames.length);
  const ws=socket(); await once(ws,"open"); ws.sendFrame(setup); ws.sendFrame(prompt());
  await waitFor(()=>a.frames.some(f=>f.event?.type==="CREW_ASSIGNED") && b.frames.some(f=>f.event?.type==="CREW_ASSIGNED"));
  const getCrew=ops=>ops.frames.find(f=>f.event?.type==="CREW_ASSIGNED").snapshot.roster;
  assert.deepEqual(getCrew(a),getCrew(b));
  a.sendFrame({type:"dtmf",digit:"#"});
  assert.equal((await once(a,"close"))[0],1008);
  assert.equal(store.incidents[0].isolation.status,"NONE");
});
test("operator authentication covers state, report, dialer and ops socket, but health remains public",async t=>{
  const {base,socket}=await serve(t,{env:{OPS_ACCESS_TOKEN:"operator-fixture"}});
  for(const endpoint of ["/api/state","/api/handoff","/api/call"]) assert.equal((await fetch(base+endpoint)).status,403);
  assert.equal((await fetch(base+"/health")).status,200);
  await rejected(socket("/ws/ops"));
  const headers={Authorization:"Bearer operator-fixture"};
  const ws=socket("/ws/ops",headers); await once(ws,"open");
  assert.equal((await fetch(base+"/api/state",{headers})).status,200);
  await rejected(socket("/ws/ops",{...headers,Origin:"https://other.example"}));
});
test("operator login mints an HTTP-only cookie with bounded lifetime and rejects tampering",async t=>{
  const {base}=await serve(t,{env:{OPS_ACCESS_TOKEN:"operator-fixture"}});
  const login=passcode=>fetch(base+"/api/ops/login",{method:"POST",body:JSON.stringify({passcode})});
  assert.equal((await login("wrong")).status,403);
  const cookie=(await login("operator-fixture")).headers.get("set-cookie");
  assert.match(cookie,/HttpOnly; SameSite=Strict/);
  assert.match(cookie,/Max-Age=28800/);
  const check=token=>fetch(base+"/api/state",{headers:{Cookie:token}});
  assert.equal((await check(cookie.split(";")[0])).status,200);
  assert.equal((await check(cookie.split(";")[0]+"x")).status,403);
});
test("production build fails closed without operator credentials",async t=>{
  const {base,socket}=await serve(t,{env:{NODE_ENV:"production"}});
  assert.equal((await fetch(base+"/api/state")).status,403);
  await rejected(socket("/ws/ops"));
  assert.match(await (await fetch(base)).text(),/data-access="disabled"/);
});
test("HTTP surface serves ESM and bundled fonts without leaking project files",async t=>{
  const {base}=await serve(t);
  for(const endpoint of ["/.env","/server/index.mjs","/.git/config","/package.json","/README.md","/fonts/%2e%2e%2f.env"]) {
    assert.equal((await fetch(base+endpoint)).status,404);
  }
  for(const [endpoint,type] of [["/app.js","javascript"],["/conversation-relay.mjs","javascript"],["/fonts/inter.woff2","woff2"]]) {
    const r=await fetch(base+endpoint);
    assert.equal(r.status,200); assert.ok(r.headers.get("content-type").includes(type));
    assert.equal(r.headers.get("x-content-type-options"),"nosniff");
  }
});
test("a verified supervisor callback dials one configured destination only once",async t=>{
  const {base,socket}=await serve(t,{env:{...secure,TWILIO_SUPERVISOR_NUMBER:"+14155550123"}});
  const xml=await (await fetch(base+"/twiml",{headers:header(webhook)})).text();
  assert.match(xml,/<Connect action="https:\/\/voice.example\/twiml\/handoff"/);
  const ws=socket(path,header("wss://voice.example"+path)); await once(ws,"open");
  ws.sendFrame(setup); ws.sendFrame({type:"dtmf",digit:"0"});
  await waitFor(()=>ws.frames.at(-1)?.type==="end");
  const form=new URLSearchParams({CallSid:setup.callSid,HandoffData:ws.frames.at(-1).handoffData});
  const callback=()=>fetch(base+"/twiml/handoff",signedBody(form,"/handoff"));
  assert.equal((await fetch(base+"/twiml/handoff",{method:"POST",body:form})).status,403);
  assert.match(await (await callback()).text(),/<Number>\+14155550123<\/Number>/);
  assert.match(await (await callback()).text(),/<Hangup\/>/);
});
test("outbound request uses a fixed URL, capped duration and non-spoofable rate budget with a stub transport",async t=>{
  const calls=[];
  const {base}=await serve(t,{env:{...secure,OPS_ACCESS_TOKEN:"test-operator",TWILIO_ACCOUNT_SID:"fixture",
    TWILIO_PHONE_NUMBER:"+14155550120",OUTBOUND_MAX_DURATION_SEC:"980",OUTBOUND_MAX_PER_IP_HOUR:"1"},
    outboundRequest:async(url,opts)=>{calls.push({url,body:new URLSearchParams(opts.body)});return Response.json({sid:"stub",status:"queued"});}});
  const dial=ip=>fetch(base+"/api/call",{method:"POST",headers:{Authorization:"Bearer test-operator","x-forwarded-for":ip},
    body:JSON.stringify({to:"+14155550123"})});
  assert.equal((await dial("192.0.2.1")).status,200);
  assert.equal((await dial("192.0.2.2")).status,429);
  assert.equal(calls.length,1);
  assert.equal(calls[0].body.get("TimeLimit"),"600");
  assert.equal(calls[0].body.get("Url"),webhook);
});

test("operator closure requires an ended line, matching revision, JSON and operator credentials",async t=>{
  const {socket,base,store}=await serve(t,{env:{SKIP_TWILIO_SIGNATURE:"true",OPS_ACCESS_TOKEN:"local-ops"}});
  const ws=socket(); await once(ws,"open");
  ws.sendFrame(setup); ws.sendFrame(prompt());
  await waitFor(()=>store.incidents[0]?.assignments.length);
  const inc=store.incidents[0], {callSid,updatedAt}=inc;
  const post=async(body={callSid,updatedAt},type="application/json",secret="local-ops")=>
    (await fetch(base+"/api/incidents/"+inc.id+"/resolve",{
      method:"POST",headers:{"Content-Type":type,Authorization:"Bearer "+secret},body:JSON.stringify(body)
    })).status;
  assert.equal(await post(),409);
  ws.close(); await waitFor(()=>!store.activeCalls.size);
  assert.equal(await post(undefined,undefined,"wrong"),403);
  assert.equal(await post(undefined,"text/plain"),415);
  assert.equal(await post({callSid,updatedAt:"stale"}),409);
  assert.equal(await post({callSid:"other",updatedAt}),409);
  assert.ok(store.roster.some(c=>c.assignment));
  assert.equal(await post(),200);
  assert.equal(inc.status,"RESOLVED");
  assert.equal(await post(),409);
  assert.ok(store.roster.every(c=>!c.assignment));
  assert.match(inc.timeline.at(-1).text,/operator/);
});
