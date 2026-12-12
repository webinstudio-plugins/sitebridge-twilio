import test from "node:test";
import assert from "node:assert/strict";
import { CLASSIFY, DISPATCH, ESCALATE, ISOLATE, TOOL_DEFS, classify, validTool, verbalConfirmation, CONFIRM_MS } from "../public/dispatcher.mjs";
import { IncidentStore, CREWS, ZONES, estimate, positionOnRoute, routeFor } from "../public/incident-store.mjs";
import { scenarios } from "../public/ui.mjs";
import { local } from "./helpers.mjs";

const arc = scenarios[0].prompt;
const stage = "Request a utility shutoff";
async function pending(opts) {
  const h=local(opts);
  await h.prompt(arc);
  await h.prompt(stage);
  assert.equal(h.inc.isolation.status,"PENDING");
  return h;
}
test("four typed mission tools reject unknown fields and privilege arguments",()=>{
  assert.deepEqual(TOOL_DEFS.map(d=>d.function.name),[CLASSIFY,DISPATCH,ISOLATE,ESCALATE]);
  const request={operation:"request",kind:"lockout"};
  assert.ok(validTool(ISOLATE,request));
  assert.ok(!validTool(ISOLATE,{...request,confirmed:true}));
  assert.ok(!validTool(ISOLATE,{...request,callSid:"OTHER"}));
  assert.ok(!validTool(DISPATCH,{skill:"Robot",operation:"assign",skip:""}));
  assert.ok(!validTool("toString",{}));
  assert.ok(!validTool("dispatch_field_crew",null));
});
for (const [i,zone,hazard,unit,severity,sla] of [
  [0,"B4","Electrical","E-04","P0",8], [1,"C2","Hazmat","H-02","P0",8], [2,"B6","Structural","S-07","P1",15]
]) test(scenarios[i].name+" assigns only a qualified unit with correct deadline", async()=>{
  const h=local();
  await h.prompt(scenarios[i].prompt);
  assert.equal(h.inc.severity,severity);
  assert.equal(h.inc.zone,zone);
  assert.equal(h.inc.site,ZONES[zone].name);
  assert.equal(h.inc.hazard,hazard);
  assert.equal(h.inc.deadline-Date.parse(h.inc.createdAt),sla*60000);
  assert.equal(h.inc.assignments.length,1);
  assert.equal(h.inc.assignments[0].unit,unit);
  assert.deepEqual(h.call.tools.map(t=>t.name),[CLASSIFY,DISPATCH]);
  assert.equal(h.store.roster.filter(c=>!c.assignment).length,3);
  assert.match(h.last,/estimated arrival/);
});
test("medical injury gets the medical unit",async()=>{
  const h=local();
  await h.prompt("Worker injured at Pump Station 2, send an ambulance");
  assert.equal(h.inc.assignments[0].unit,"M-01");
  assert.equal(h.inc.site,"Pump Station 2");
  assert.equal(h.inc.severity,"P0");
});
test("minor drift opens a P2 without inventing a specialist",async()=>{
  const h=local();
  await h.prompt("Minor routine sensor drift in Sector C2");
  assert.equal(h.inc.severity,"P2");
  assert.equal(h.inc.deadline-Date.parse(h.inc.createdAt),1800000);
  assert.equal(h.inc.zone,"C2");
  assert.equal(h.inc.assignments.length,0);
});
test("emergency hazard wins over an explicit minor priority",()=>{
  assert.equal(classify("P2 minor 13 kV arcing").severity,"P0");
});
test("travel estimates scale with distance and crew readiness",()=>{
  for (const c of CREWS) for (const zone of Object.keys(ZONES)) {
    const estimateData=estimate(c,zone);
    assert.ok(estimateData.distanceKm>0);
    assert.ok(estimateData.etaSec > c.ready && estimateData.etaSec < 1500);
    const route=routeFor(c,zone);
    assert.deepEqual(positionOnRoute(route,0),c.base);
    assert.deepEqual(positionOnRoute(route,1).map(Math.round),ZONES[zone].point);
  }
});
test("repeated site report does not duplicate the incident or dispatch",async()=>{
  const h=local();
  await h.prompt(arc); await h.prompt(arc);
  assert.equal(h.store.incidents.length,1);
  assert.equal(h.inc.assignments.length,1);
  assert.equal(h.inc.timeline.filter(t=>t.kind==="CREW_ASSIGNED").length,1);
});
test("urgent override skips Unit 4, reassigns Hazmat and only stages the shutoff",async()=>{
  const h=local();
  await h.prompt(arc); await h.cut("Priority");
  await h.prompt("Stop—skip Unit 4, there's live 13kV arcing, send Hazmat + Utility Shutoff now!");
  assert.equal(h.store.incidents.length,1);
  assert.equal(h.store.roster[0].assignment,null);
  assert.equal(h.store.roster[1].assignment.incidentId,h.inc.id);
  assert.equal(h.inc.assignments[0].releasedAt.length,24);
  assert.equal(h.inc.isolation.status,"PENDING");
  assert.match(h.last,/confirm shutoff/i);
});
for (const index of [1,2]) test(scenarios[index].short+" override adds Medical and stages the requested isolation",async()=>{
  const h=local();
  await h.prompt(scenarios[index].prompt);
  const first=h.inc.assignments[0].unit;
  await h.prompt(scenarios[index].override);
  assert.equal(h.inc.severity,"P0");
  assert.deepEqual(h.inc.assignments.map(a=>a.unit),[first,"M-01"]);
  assert.equal(h.inc.isolation.kind,index===1?"shutoff":"lockout");
  assert.equal(h.inc.isolation.status,"PENDING");
});
test("concurrent calls cannot double-book a crew, and releasing it makes it available",async()=>{
  const store=new IncidentStore();
  const a=local({store,sid:"A"}), b=local({store,sid:"B"});
  await Promise.all([a.prompt(arc),b.prompt(arc)]);
  assert.equal(a.inc.assignments.length,1);
  assert.equal(b.inc.assignments.length,0);
  assert.match(b.last,/no electrical crew is available/i);
  await a.prompt("ResolveD");
  await b.prompt(arc);
  assert.equal(b.inc.assignments.length,1);
  assert.equal(store.roster[0].assignment.incidentId,b.inc.id);
});
test("one utterance containing both request and confirmation never commits",async()=>{
  const h=local();
  await h.prompt("Live 13 kV arcing at Harbor Substation 7. Request utility shutoff. Yes, I confirm shutoff!");
  assert.equal(h.inc.isolation.status,"PENDING");
  assert.ok(!h.inc.timeline.some(t=>t.kind==="ISOLATION_CONFIRMED"));
});
test("arbitrary model-style calls cannot manufacture a confirmation proof",async()=>{
  const h=await pending();
  const r=await h.session.dispatch.invoke(ISOLATE,{operation:"confirm",kind:"shutoff"});
  assert.equal(r.ok,false);
  assert.equal(h.inc.isolation.status,"PENDING");
});
test("spoken confirmation must match the pending isolation kind",async()=>{
  const h=await pending();
  await h.prompt("Confirm lockout");
  assert.equal(h.inc.isolation.status,"PENDING");
  await h.prompt("Yes, I confirm the utility shut off.");
  assert.equal(h.inc.isolation.status,"CONFIRMED");
  assert.equal(h.inc.isolation.method,"Verbal");
});
test("a separate verbal lockout confirmation commits once",async()=>{
  const h=local();
  await h.prompt(scenarios[2].prompt); await h.prompt("request lockout");
  await h.prompt("I confirm lock out."); await h.prompt("Confirm lockout");
  assert.equal(h.inc.isolation.kind,"lockout");
  assert.equal(h.inc.isolation.status,"CONFIRMED");
  assert.equal(h.inc.timeline.filter(t=>t.kind==="ISOLATION_CONFIRMED").length,1);
});
test("a bare yes, quoted command or dictated hash is not consent",async()=>{
  const h=await pending();
  for (const text of ["yes","confirm","go ahead","#","Please repeat confirm shutoff","do it"]) {
    assert.equal(verbalConfirmation(text),null);
    await h.prompt(text);
    assert.notEqual(h.inc.isolation.status,"CONFIRMED");
  }
});
test("DTMF # confirms only a pending request and stays idempotent",async()=>{
  const h=local();
  await h.key("#"); assert.equal(h.store.incidents.length,0);
  await h.prompt(arc); await h.key("#"); assert.equal(h.inc.isolation.status,"NONE");
  await h.prompt(stage); await h.key("#"); await h.key("#");
  assert.equal(h.inc.isolation.method,"DTMF #");
  assert.equal(h.inc.timeline.filter(t=>t.kind==="ISOLATION_CONFIRMED").length,1);
});
test("a partial confirmation does not grant authority",async()=>{
  const h=await pending(); await h.prompt("confirm shutoff",false);
  assert.equal(h.inc.isolation.status,"PENDING");
});
test("declining a request cancels the gate",async()=>{
  const h=await pending(); await h.prompt("Do not confirm shutoff");
  await h.key("#"); assert.equal(h.inc.isolation.status,"CANCELLED");
});
test("confirmation expires on the exact gate boundary",async()=>{
  let now=Date.now();
  const h=await pending({store:new IncidentStore({now:()=>now})});
  now+=CONFIRM_MS;
  await h.key("#"); assert.equal(h.inc.isolation.status,"CANCELLED");
  assert.match(h.last,/expired/i);
});
test("gate proof cannot cross phone calls",async()=>{
  const a=await pending(), b=local({store:a.store,sid:"B"});
  await b.prompt(scenarios[1].prompt); await b.key("#");
  assert.equal(a.inc.isolation.status,"PENDING"); assert.equal(b.inc.isolation.status,"NONE");
});
test("a changed site invalidates a pending request",async()=>{
  const h=await pending();
  await h.prompt("Gas main rupture near Westport School");
  await h.key("#");
  assert.equal(h.inc.isolation.status,"CANCELLED");
});
test("disconnect withdraws unconfirmed isolation",async()=>{
  const h=await pending();
  h.session.close(); assert.equal(h.inc.isolation.status,"CANCELLED");
});
test("legacy keypad 9 never authorizes a lockout",async()=>{
  const h=await pending(); await h.key("9"); assert.equal(h.inc.safetyHoldVerified,true);
  assert.equal(h.inc.isolation.status,"PENDING");
});
test("DTMF 1 escalates P1 to P0 and shortens the deadline",async()=>{
  const h=local(); await h.prompt(scenarios[2].prompt);
  const original=h.inc.deadline; await h.key("1");
  assert.equal(h.inc.severity,"P0"); assert.ok(h.inc.deadline<original);
  assert.equal(h.inc.escalations[0].to,"Incident commander");
  assert.ok(h.store.seals.has(h.inc.id));
});
test("DTMF 2 repeats without re-running dispatch",async()=>{
  const h=local(); await h.prompt(arc);
  const before=h.last; await h.key("2");
  assert.equal(h.last,before); assert.equal(h.call.telemetry.toolCallCount,2);
});
test("DTMF 2 cannot replay speculative words after interruption",async()=>{
  const h=local(); await h.prompt(arc); await h.cut("Priority zero"); await h.key("2");
  assert.equal(h.last,"Priority zero");
});
test("DTMF 3 records on-site status once and stops SLA timing",async()=>{
  const h=local(); await h.prompt(arc); await h.key("3"); await h.key("3");
  assert.equal(h.inc.status,"ON SITE");
  assert.equal(h.inc.arrivedAt,h.store.roster[0].assignment.arrivedAt);
  assert.equal(h.inc.timeline.filter(t=>t.kind==="ON_SITE").length,1);
});
test("DTMF 0 seals a human supervisor request then emits Twilio end",async()=>{
  const h=await pending(); await h.key("0");
  assert.equal(h.inc.isolation.status,"CANCELLED");
  assert.equal(h.inc.escalations[0].to,"Human supervisor");
  assert.equal(h.wire.at(-1).type,"end");
  assert.deepEqual(JSON.parse(h.wire.at(-1).handoffData),{reason:"human-supervisor",incidentId:h.inc.id});
  assert.equal(h.store.activeCalls.size,0);
});
test("unmapped digits have no effects on the caller or pending isolation",async()=>{
  const h=await pending(); const n=h.wire.length;
  await h.key("*"); await h.key("5");
  assert.equal(h.wire.length,n); assert.equal(h.inc.isolation.status,"PENDING");
});

test("an idle confirmation expires with no subsequent keypad input", async () => {
  let now=Date.now();
  const store=new IncidentStore({now:()=>now});
  const h=await pending({store});
  now+=CONFIRM_MS-1; store.expirePending();
  assert.equal(h.inc.isolation.status,"PENDING");
  now+=1; store.expirePending(); store.expirePending();
  assert.equal(h.inc.isolation.status,"CANCELLED");
  assert.equal(h.inc.timeline.filter(t=>t.kind==="ISOLATION_EXPIRED").length,1);
  await h.key("#"); assert.match(h.last,/expired/i);
});

test("interrupted confirmation audio never undoes a committed gate or permits a second commit",async()=>{
  const h=await pending(); await h.key("#"); await h.cut("Utility");
  assert.equal(h.inc.isolation.status,"CONFIRMED");
  await h.prompt("Confirm shutoff");
  assert.equal(h.inc.timeline.filter(t=>t.kind==="ISOLATION_CONFIRMED").length,1);
});

test("slow prior checksum cannot overwrite a later commander handoff",async t=>{
  const h=local();
  await h.prompt(arc);
  const subtle=crypto.subtle;
  const original=subtle.digest.bind(subtle);
  let finish;
  t.mock.method(subtle,"digest",(...args)=>new Promise(resolve=>{finish=()=>resolve(original(...args));}),{times:1});
  const pending=h.key("1");
  await h.cut("");
  await h.key("3");
  await h.key("1");
  const current=h.store.seals.get(h.inc.id);
  assert.equal(current.incidents[0].status,"ON SITE");
  finish(); await pending;
  assert.deepEqual(h.store.seals.get(h.inc.id),current);
  assert.equal(h.inc.lastSeal.checksum,current.integrity.checksum);
});

test("a field report ending with a question still routes the urgent hazard",async()=>{
  const h=local();
  await h.prompt("13 kV arcing at Harbor Substation 7. Can you send Electrical?");
  assert.equal(h.inc.severity,"P0");
  assert.equal(h.inc.assignments[0].unit,"E-04");
});
test("active assignments keep their ended call selectable through history rotation",async()=>{
  const h=local();
  await h.prompt(scenarios[2].prompt);
  h.session.close();
  for(let i=0;i<105;i++) {
    const idle=local({store:h.store,sid:"IDLE-"+i});
    idle.session.close();
  }
  assert.equal(h.store.completedCalls.length,100);
  assert.ok(h.store.snapshot().completedCalls.some(c=>c.callSid===h.sid));
  h.store.resolve(h.inc,"operator");
  assert.equal(h.store.snapshot().completedCalls.length,10);
  assert.ok(h.store.roster.every(c=>!c.assignment));
});
