import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { launch, root } from "./chromium.mjs";
import { verifyHandoff } from "../public/handoff.mjs";

const url = "https://webinstudio-plugins.github.io/sitebridge-twilio/";
const dir = path.join(root,"docs");
const files = (await fs.readdir(dir,{ recursive:true, withFileTypes:true }))
  .filter(item=>item.isFile())
  .map(item=>path.relative(dir,path.join(item.parentPath,item.name)).split(path.sep).join("/")).sort();

const browser = await launch();
try {
  const page = await browser.newPage({ viewport:{width:1440,height:900}, acceptDownloads:true });
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if (m.type()==="error") errors.push(m.text());});
  page.on("requestfailed",r=>errors.push(r.url()+" "+r.failure()?.errorText));
  page.on("request",r=>{if (!r.url().startsWith(url)) errors.push("Unexpected request "+r.url());});
  page.on("websocket",ws=>errors.push("Unexpected WebSocket "+ws.url()));
  const response = await page.goto(url,{waitUntil:"load"});
  console.log(response.status(),response.url());
  assert.equal(response.status(),200);
  assert.equal(response.url(),url);
  assert.ok((await response.body()).equals(await fs.readFile(path.join(dir,"index.html"))),
    "The public HTML does not match docs/index.html. Check Pages build and CDN status.");
  await page.waitForSelector(".agent");
  assert.equal(await page.innerText("#mode"),"Browser Simulator Mode");
  await page.click("#interrupt");
  await page.waitForSelector("#isolation");
  assert.match(await page.innerText("#isolation"),/pending/);
  assert.match(await page.innerText('[data-unit="H-02"]'),/En route/);
  assert.match(await page.innerText('[data-unit="E-04"]'),/Available/);
  const prefix = await page.textContent(".boundary mark");
  assert.ok(prefix.length);
  await page.click('nav a[href="#protocol"]');
  await page.waitForSelector("#wire-repair .kept");
  const event = JSON.parse(await page.textContent("#json"));
  assert.equal(event.type,"interrupt");
  assert.equal(event.utteranceUntilInterrupt,prefix);
  await page.click('nav a[href="#board"]');

  // Check all resources, including fonts and their licenses. Requests use
  // the published URLs, without version overrides or cache-busting suffixes.
  const remote = await page.evaluate(async files=>Promise.all(files.map(async file=>{
    const response = await fetch(file,{cache:"no-cache"});
    if (!response.ok) throw new Error(file+" HTTP "+response.status);
    const bytes = await crypto.subtle.digest("SHA-256",await response.arrayBuffer());
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
  })),files);
  for (const [i,file] of files.entries()) {
    const local = createHash("sha256").update(await fs.readFile(path.join(dir,file))).digest("hex");
    assert.equal(remote[i],local,"Deployed bytes differ for "+file);
  }
  const idle = () => page.waitForFunction(()=>document.querySelector("#turn-state").textContent==="Listening");
  await idle();
  await page.click('[data-digit="#"]');
  await page.waitForSelector("#isolation.confirmed");
  await idle();
  await page.click('[data-digit="1"]');
  await page.waitForFunction(()=>document.querySelector("#transcript").innerText.includes("commander"));
  await page.click('nav a[href="#report"]');
  await page.waitForSelector(".digest code");
  await page.click("#toggle-seal");
  await page.waitForFunction(()=>document.querySelector("#report-time").textContent.includes("Sealed handoff"));
  const [file] = await Promise.all([page.waitForEvent("download"),page.click("#export")]);
  const packet = JSON.parse(await fs.readFile(await file.path(),"utf8"));
  assert.ok(await verifyHandoff(packet));
  assert.equal(packet.reason,"Incident commander");
  assert.equal(packet.incidents[0].isolation.method,"DTMF #");
  assert.equal(packet.calls[0].repairs[0].heard,prefix);
  assert.equal(packet.calls[0].repairs[0].exact,true);
  packet.incidents[0].site = "Changed for verification";
  assert.equal(await verifyHandoff(packet),false);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({
    checkedAt:new Date().toISOString(),filesMatched:files.length,chromium:browser.version(),
    turns:packet.telemetry.totalTurns,tools:packet.telemetry.toolCallCount,cutMs:packet.telemetry.lastBargeInAbortMs,
    prefixMatched:true,checksumVerified:true,editDetected:true,errors:errors.length
  }));
} finally {
  await browser.close();
}
