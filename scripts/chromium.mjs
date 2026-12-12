import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const root = fileURLToPath(new URL("../",import.meta.url));
process.env.CUDA_VISIBLE_DEVICES = "";
const temp = path.join(root, ".qa", "temp");
fs.mkdirSync(temp, { recursive:true });
process.env.TEMP = process.env.TMP = process.env.TMPDIR = temp;
export async function launch() {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/usr/bin/chromium","/usr/bin/google-chrome","/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
    .find(p => p && fs.existsSync(p));
  return chromium.launch({
    headless:true, executablePath,
    args:["--disable-gpu","--disable-gpu-compositing","--disable-gpu-rasterization","--disable-webgl",
      "--disable-accelerated-2d-canvas","--disable-accelerated-video-decode","--disable-accelerated-video-encode",
      "--disable-features=WebGPU,Vulkan","--disable-dev-shm-usage","--no-first-run","--mute-audio"]
  });
}

export async function staticMirror(dir = "docs") {
  const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript", ".mjs":"text/javascript",
    ".woff2":"font/woff2", ".svg":"image/svg+xml", ".css":"text/css" };
  const server = http.createServer((req,res) => {
    const name = new URL(req.url,"http://localhost").pathname.replace(/^\/sitebridge-twilio\//,"") || "index.html";
    const file = path.resolve(root, dir, name);
    if (!file.startsWith(path.resolve(root, dir)+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.writeHead(200,{"Content-Type":mime[path.extname(name)] || "text/plain"});
    fs.createReadStream(file).pipe(res);
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return { url: "http://127.0.0.1:"+server.address().port+"/sitebridge-twilio/", close:()=>server.close() };
}
