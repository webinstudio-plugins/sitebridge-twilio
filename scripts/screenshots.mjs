import { launch, staticMirror, root } from "./chromium.mjs";
import path from "node:path";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const dir = path.join(root,"assets");
await mkdir(dir, {recursive:true});
const mirror = await staticMirror();
let browser;
try {
  browser = await launch();
  const page = await browser.newPage({ viewport: { width:1440, height:900 }, deviceScaleFactor:1 });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type()==="error") errors.push(m.text()); });
  const waitSpeech = phrase => page.waitForFunction(s => document.querySelector(".agent:last-child p")?.textContent.includes(s),phrase);
  const idle = () => page.waitForFunction(()=>document.querySelector("#turn-state").textContent==="Listening");
  async function capture(name) {
    await page.mouse.move(3,3);
    await page.evaluate(()=>document.fonts.ready);
    const png = await page.screenshot({ path:path.join(dir,name+".png") });
    assert.equal(png.readUInt32BE(16),1440);
    assert.equal(png.readUInt32BE(20),900);
    assert.deepEqual(errors,[]);
    console.log(name, png.length, "bytes");
  }
  await page.goto(mirror.url);
  await waitSpeech("additional");
  await capture("01_ops_command_board");
  await page.reload();
  await waitSpeech("assigned");
  await page.click("#interrupt");
  await page.waitForSelector("#isolation:not([hidden])");
  await page.click("#inspect-repair");
  await page.waitForSelector("#modal .override");
  const heard = await page.textContent("#modal .kept");
  await capture("02_barge_in_interruption_repair");
  await page.click("#inspect-cut");
  await page.waitForSelector("#wire-repair .kept");
  const frame = JSON.parse(await page.textContent("#json"));
  assert.equal(frame.type,"interrupt");
  assert.equal(frame.utteranceUntilInterrupt,heard);
  await page.waitForFunction(()=>[...document.querySelectorAll("#frames .out .payload")].some(el=>el.textContent.includes("Hazmat")));
  await capture("03_protocol_wire_inspector");
  await page.click('nav a[href="#board"]');
  await idle();
  await page.click('[data-digit="#"]');
  await page.waitForSelector("#isolation.confirmed");
  await idle();
  await page.click('[data-digit="1"]');
  await waitSpeech("commander");
  await idle();
  await page.click('nav a[href="#report"]');
  await page.waitForSelector(".digest code");
  await page.click("#toggle-seal");
  await page.waitForFunction(()=>document.querySelector("#report-time").textContent.includes("Sealed handoff"));
  await capture("04_after_action_audit_packet");
  console.log(`Chromium ${browser.version()} · ${errors.length} page and console errors`);
} finally {
  await browser?.close();
  mirror.close();
}
