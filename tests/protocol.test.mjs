import test from "node:test";
import assert from "node:assert/strict";
import { buildConversationRelayTwiml, parseInbound, reconcilePrefix, sanitizeForVoice, validInbound, validOutbound } from "../public/protocol.mjs";
import { local, waitFor } from "./helpers.mjs";
import { scenarios } from "../public/ui.mjs";

test("TwiML uses Google TTS and requests speech and keypad interruptions", () => {
  const xml = buildConversationRelayTwiml({ wsUrl:"wss://example.test/ws/conversation-relay" });
  assert.match(xml,/^<\?xml version="1.0" encoding="UTF-8"\?>\s*<Response>\s*<Connect>\s*<ConversationRelay/);
  for (const attr of ['dtmfDetection="true"','interruptible="true"','reportInputDuringAgentSpeech="any"',
    'ttsProvider="Google"','voice="en-US-Journey-O"','language="en-US"']) assert.ok(xml.includes(attr));
  assert.match(xml,/\/>\s*<\/Connect>\s*<\/Response>$/);
});

test("TwiML escapes XML delimiters in URL, greeting, language, voice and action", () => {
  const xml = buildConversationRelayTwiml({ wsUrl:"wss://example.test/ws?a=1&b=2", welcomeGreeting:'"hey"\x05 <foo>&',
    language:'"de"',voice:"s'am",action:'https://example.test/a?x=3&y=5' });
  assert.match(xml,/a=1&amp;b=2/);
  assert.match(xml,/&quot;hey&quot; &lt;foo&gt;&amp;/);
  assert.match(xml,/s&apos;am/);
  assert.match(xml,/&quot;de&quot;/);
  assert.match(xml,/<Connect action="https:\/\/example.test\/a\?x=3&amp;y=5" method="POST">/);
  assert.throws(()=>buildConversationRelayTwiml({wsUrl:"http://untrusted.test"}));
});

test("voice sanitizer strips SSML tags, normalizes priority and unit voltage",()=>{
  assert.equal(sanitizeForVoice("<voice>**P0** 13kV  P1   P2</voice>"),"priority zero thirteen kilovolt priority one priority two");
});

test("representative Twilio setup accepts optional call and connection metadata",()=>{
  assert.ok(validInbound({ type:"setup",callSid:"CA_FIXTURE",sessionId:"VX_DEMO", direction:"inbound", callType:"PSTN",
    forwardedFrom:null, parentCallSid:"", callerName:"", connectionType:"initial", customParameters:{zone:"B4"} }));
});

for (const [why, frame] of [
  ["non-object",[]], ["null",null], ["missing setup SID",{type:"setup"}],
  ["malformed SID",{type:"setup",callSid:"<script>"}], ["object in setup endpoint",{type:"setup",callSid:"S",from:{}}],
  ["setup parameter type",{type:"setup",callSid:"S",customParameters:{op:{}}}],
  ["empty prompt",{type:"prompt",last:true,voicePrompt:" "}], ["missing last",{type:"prompt",voicePrompt:"arcing"}],
  ["non-boolean last",{type:"prompt",last:"false",voicePrompt:"arcing"}],
  ["oversized prompt",{type:"prompt",voicePrompt:"x".repeat(1601),last:true}],
  ["invalid language tag",{type:"prompt",voicePrompt:"hola",lang:"x<script>",last:true}],
  ["conflicting turn marker",{type:"prompt",last:true,voicePrompt:"arcing",turnState:"interim"}],
  ["extra action field",{type:"prompt",last:true,voicePrompt:"Hello",tool_calls:[{}]}],
  ["numeric DTMF",{type:"dtmf",digit:1}], ["multiple keypad digits",{type:"dtmf",digit:"1#"}],
  ["unsupported digit",{type:"dtmf",digit:"X"}], ["omitted boundary",{type:"interrupt"}],
  ["negative playback time",{type:"interrupt",utteranceUntilInterrupt:"ok",durationUntilInterruptMs:-1}],
  ["empty error",{type:"error",description:""}], ["wrong direction end",{type:"end"}],
  ["spoofed assistant token",{type:"text",token:"shutoff",last:true}], ["invented tokens type",{type:"tokens",token:"foo"}]
]) test("Inbound rejects "+why, () => assert.equal(validInbound(frame),false));

test("raw protocol rejects invalid JSON, huge frames and coercible prompt objects",()=>{
  assert.equal(parseInbound("{broken"),null);
  assert.equal(parseInbound(" ".repeat(33000)+'{"type":"dtmf","digit":"#"}'),null);
  assert.equal(parseInbound('{"type":"prompt","voicePrompt":{},"last":true}'),null);
});
test("legacy /ws compatibility only defaults a missing last flag",()=>{
  const raw = '{"type":"prompt","voicePrompt":"copy"}';
  assert.equal(parseInbound(raw),null);
  assert.equal(parseInbound(raw,true).last,true);
});
test("outbound validator enforces Twilio text tokens, flags and string handoffs",()=>{
  assert.ok(validOutbound({type:"text",token:" a",last:false,interruptible:true}));
  assert.ok(validOutbound({type:"end",handoffData:'{"reason":"done"}'}));
  for (const f of [{type:"text",token:null,last:true},{type:"text",token:"t",last:1},{type:"tokens",token:"t",last:true},
    {type:"end",handoffData:{}},{type:"error",description:"bad"},{type:"text",token:"t",last:true,debug:"unsafe"}]) assert.equal(validOutbound(f),false);
});
test("pre-setup prompts create no transcript or effects",async()=>{
  const h = local({init:false});
  await h.prompt(scenarios[0].prompt);
  assert.equal(h.store.activeCalls.size,0);
  assert.equal(h.store.incidents.length,0);
  assert.equal(h.wire.length,0);
});
test("three malformed frames close the line with a policy violation",async()=>{
  const h=local();
  for (const frame of ["[]","null","{"]) await h.session.handleMessage(frame);
  assert.equal(h.ws.code,1008);
  assert.equal(h.store.completedCalls.length,1);
});
test("a second setup cannot change call identity",async()=>{
  const h=local();
  await h.frame({type:"setup", callSid:"OTHER"});
  assert.equal(h.ws.code,1008);
  assert.equal(h.store.activeCalls.size,0);
});
test("partial prompts are visible on the wire but cannot invoke tools",async()=>{
  const h=local();
  await h.prompt("request utility shutoff at Harbor Substation",false);
  assert.equal(h.call.transcript.length,0);
  assert.equal(h.call.tools.length,0);
  assert.equal(h.store.frames.at(-1).frame.last,false);
});
test("successful turns preserve spaces, synchronize history, and set last once on a real token",async()=>{
  const h=local();
  await h.prompt(scenarios[0].prompt);
  assert.ok(h.wire.length>10 && h.wire.every(validOutbound));
  assert.equal(h.wire.filter(f=>f.last).length,1);
  assert.ok(h.wire.at(-1).last && h.wire.at(-1).token);
  assert.equal(h.wire.map(f=>f.token).join(""),h.last);
  assert.equal(h.call.transcript.at(-1).text,h.last);
  assert.equal(h.call.telemetry.turnState,"LISTENING");
});
test("an advisory Twilio error is recorded and leaves the line usable",async()=>{
  const h=local();
  await h.frame({type:"error",description:"Invalid message received, code 64107"});
  assert.ok(h.store.eventLog.some(e=>e.type==="RELAY_ERROR"));
  await h.prompt(scenarios[0].prompt);
  assert.equal(h.inc.severity,"P0");
});
test("explicit end is idempotent and further input cannot mutate the board",async()=>{
  const h=local();
  h.session.end(); h.session.end();
  await h.prompt(scenarios[0].prompt);
  assert.equal(h.wire.length,1);
  assert.equal(h.wire[0].type,"end");
  assert.ok(validOutbound(h.wire[0]));
  assert.equal(h.store.incidents.length,0);
});
test("prefix reconciliation preserves whitespace and handles split words without normalizing",()=>{
  assert.deepEqual(reconcilePrefix("  Line  seven.","  Line  se"),{heard:"  Line  se",buffered:"ven.",exact:true});
});
test("mismatched provider boundary cannot append forged assistant speech",()=>{
  assert.deepEqual(reconcilePrefix("Stand by","Stand down"),{ heard:"Stand ",buffered:"by",exact:false });
  assert.equal(reconcilePrefix("🔥 hazard","🔒").heard,"");
});
test("cut while streaming cancels the speculative tail and cannot emit a stale final token",async()=>{
  const h=local({tokenDelay:10});
  const pending=h.prompt(scenarios[0].prompt);
  await waitFor(()=>h.wire.length>=5);
  const old=h.session.turn;
  await h.cut("Priority ze",570);
  const sent=h.wire.length;
  await pending;
  assert.ok(old.controller.signal.aborted);
  assert.equal(h.wire.length,sent);
  assert.equal(h.wire.filter(f=>f.last).length,0);
  const repair=h.call.repairs[0];
  assert.equal(repair.heard,"Priority ze");
  assert.equal(repair.durationUntilInterruptMs,570);
  assert.equal(repair.heard+repair.buffered+repair.unsent,old.planned);
  assert.ok(repair.buffered.length>0 && repair.unsent.length>0);
  assert.equal(h.call.transcript.at(-1).text,"Priority ze");
  assert.equal(h.last,"Priority ze");
  h.session.tokenDelay=0;
  await h.prompt(scenarios[0].override);
  assert.match(h.last,/hazmat/i);
  assert.ok(!h.last.includes("Unit 4"));
});
test("interrupt after last repairs the same history entry, including a trailing space",async()=>{
  const h=local();
  await h.prompt(scenarios[0].prompt);
  const prefix="Priority zero ";
  await h.cut(prefix);
  assert.equal(h.last,prefix);
  assert.equal(h.call.transcript.length,2);
  assert.equal(h.call.transcript[1].text,prefix);
  assert.equal(h.call.repairs[0].unsent,"");
  assert.equal(h.call.repairs[0].exact,true);
});
test("empty interrupt erases the assistant entry from model context",async()=>{
  const h=local();
  await h.prompt(scenarios[0].prompt);
  await h.cut("");
  assert.equal(h.session.history.length,1);
  assert.equal(h.call.transcript.at(-1).text,"");
  assert.equal(h.call.transcript.at(-1).interrupted,true);
});
test("duplicate interrupt cannot trim a second turn or count twice",async()=>{
  const h=local();
  await h.prompt(scenarios[0].prompt);
  await h.cut("Priority"); await h.cut("");
  assert.equal(h.last,"Priority");
  assert.equal(h.call.bargeIns,1);
});
test("cut latency measures cancellation rather than the provider playback duration",async()=>{
  let now=1;
  const h=local({clock:()=>{now+=.125;return now;}});
  await h.prompt(scenarios[0].prompt);
  await h.cut("Priority",780);
  assert.equal(h.call.repairs[0].cutMs,.125);
  assert.equal(h.call.telemetry.lastBargeInAbortMs,.125);
});
test("a provider that resolves after cancellation cannot leak late speech",async()=>{
  let finish;
  const h=local({llmProvider:()=>new Promise(r=>{finish=r;})});
  const q=h.prompt("hello");
  await waitFor(()=>finish);
  await h.cut("");
  await h.prompt(scenarios[2].prompt);
  finish("never transmit this");
  await q;
  assert.doesNotMatch(JSON.stringify(h.wire),/never transmit/);
  assert.equal(h.wire.filter(f=>f.last).length,1);
});

test("a mid-stream protocol advisory neither cuts audio nor falsifies abort latency",async()=>{
  const h=local({tokenDelay:4});
  const pending=h.prompt(scenarios[0].prompt);
  await waitFor(()=>h.wire.length>0);
  await h.frame({type:"error",description:"Invalid message received, code 64107"});
  assert.equal(h.call.telemetry.turnState,"SPEAKING");
  await pending;
  assert.equal(h.wire.at(-1).last,true);
  assert.equal(h.call.repairs.length,0);
  assert.equal(h.call.telemetry.bargeInCount,0);
  assert.equal(h.call.telemetry.lastBargeInAbortMs,null);
});
