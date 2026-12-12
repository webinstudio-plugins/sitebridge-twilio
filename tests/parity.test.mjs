import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ConversationRelaySession as NodeSession } from "../server/conversation-relay.mjs";
import { IncidentStore as NodeStore } from "../server/incident-store.mjs";
import { ConversationRelaySession as PagesSession } from "../docs/conversation-relay.mjs";
import { IncidentStore as PagesStore } from "../docs/incident-store.mjs";
import { scenarios } from "../public/ui.mjs";
import { buildHandoff } from "../public/handoff.mjs";

const files=folder=>fs.readdirSync(folder,{recursive:true}).filter(name=>fs.statSync(path.join(folder,name)).isFile()).sort();
test("public and Pages mirror contain exactly the same files and bytes",()=>{
  const source=files("public");
  assert.deepEqual(files("docs"),source);
  for(const file of source) {
    assert.ok(fs.readFileSync(path.join("public",file)).equals(fs.readFileSync(path.join("docs",file))),file);
  }
});
test("bundled fonts are exactly the licensed files pinned by the lockfile",()=>{
  for(const [output,packagePath] of [
    ["inter","@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"],
    ["plex-mono","@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2"]
  ]) {
    assert.ok(fs.readFileSync("public/fonts/"+output+".woff2").equals(fs.readFileSync("node_modules/"+packagePath)));
    assert.match(fs.readFileSync("public/fonts/"+output+"-license.txt","utf8"),/OPEN FONT LICENSE/i);
  }
});
test("static assets are project-relative and shared modules do not import Node or provider code",()=>{
  const html=fs.readFileSync("docs/index.html","utf8");
  assert.ok(html.includes('data-target="browser"'));
  assert.doesNotMatch(html,/(?:src|href)="(?:https?:|\/)/);
  for(const file of files("docs").filter(f=>f.endsWith(".mjs"))) {
    const code=fs.readFileSync(path.join("docs",file),"utf8");
    assert.doesNotMatch(code,/node:|process\.env|TWILIO_AUTH_TOKEN|LLM_API_KEY|OPENAI_API_KEY|GEMINI_API_KEY/);
  }
});
test("identical inputs and clocks produce byte-identical Node and Pages calls, handoffs and wire frames",async()=>{
  async function exercise(Session,Store) {
    const store=new Store({now:()=>1797000000000});
    const wire=[];
    const s=new Session({store,ws:{readyState:1,send:raw=>wire.push(raw)},clock:()=>1,mode:"fixture",tokenDelay:0});
    const events=[
      {type:"setup",callSid:"COMPARE"},
      {type:"prompt",voicePrompt:scenarios[0].prompt,last:true},
      {type:"interrupt",utteranceUntilInterrupt:"Priority zero",durationUntilInterruptMs:280},
      {type:"prompt",voicePrompt:scenarios[0].override,last:true},
      ...["#","2","1","3","0"].map(digit=>({type:"dtmf",digit}))
    ];
    for(const event of events) await s.handleMessage(JSON.stringify(event));
    return {wire, state:store.snapshot(),report:await buildHandoff(store),seals:[...store.seals]};
  }
  assert.deepEqual(await exercise(NodeSession,NodeStore),await exercise(PagesSession,PagesStore));
});
test("Docker, Render and Fly agree on the service port, start command and health path",()=>{
  for(const file of ["Dockerfile","render.yaml","fly.toml"]) {
    const descriptor=fs.readFileSync(file,"utf8");
    assert.match(descriptor,/8787/); assert.match(descriptor,/\/api\/health/);
  }
  const docker=fs.readFileSync("Dockerfile","utf8");
  for(const pattern of [/npm ci --omit=dev/,/USER node/,/server\/index\.mjs/,/COPY public/,/COPY server/]) assert.match(docker,pattern);
});

test("release evidence includes four full-size 1440×900 command-center PNGs",()=>{
  for(const name of ["01_ops_command_board","02_barge_in_interruption_repair","03_protocol_wire_inspector","04_after_action_audit_packet"]) {
    const png=fs.readFileSync("assets/"+name+".png");
    assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16),1440);
    assert.equal(png.readUInt32BE(20),900);
  }
});
