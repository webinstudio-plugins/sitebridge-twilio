// SiteBridge HTTP + Twilio Conversation Relay WebSocket Server
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { IncidentStore } from "./incident-store.mjs";
import { ConversationRelaySession, buildConversationRelayTwiml } from "./conversation-relay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png"
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 128_000) { req.destroy(); reject(new Error("Body too large")); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createSiteBridgeServer({ port = Number(process.env.PORT || 8787), publicDomain = process.env.PUBLIC_DOMAIN || "" } = {}) {
  const store = new IncidentStore();
  const opsClients = new Set();

  store.subscribe((evt) => {
    const msg = JSON.stringify({ type: "EVENT", event: evt, snapshot: store.snapshot() });
    for (const c of opsClients) {
      if (c.readyState === 1) c.send(msg);
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    // 1. Twilio Voice Webhook -> Conversation Relay TwiML
    if (url.pathname === "/twiml") {
      const domain = publicDomain || req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`;
      const proto = domain.startsWith("localhost") || domain.startsWith("127.0.0.1") ? "ws" : "wss";
      const wsUrl = `${proto}://${domain.replace(/^https?:\/\//, "")}/ws`;
      const xml = buildConversationRelayTwiml({
        wsUrl,
        welcomeGreeting: "SiteBridge incident command online. Tell me the site and what happened, or ask for a field runbook. You can interrupt me anytime."
      });
      res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" });
      res.end(xml);
      return;
    }

    // 2. Live Operations Board Snapshot
    if (url.pathname === "/api/state" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({
        ok: true,
        twilioConfigured: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER),
        llmConfigured: Boolean(process.env.OPENAI_API_KEY || process.env.LLM_API_KEY),
        phoneNumber: process.env.TWILIO_PHONE_NUMBER || null,
        ...store.snapshot()
      }));
      return;
    }

    // 3. Outbound Demo Call Trigger (for Twilio judges to receive a live call!)
    if (url.pathname === "/api/call" && req.method === "POST") {
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const to = String(body.to || "").trim();
        if (!/^\+[1-9]\d{6,14}$/.test(to)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Provide an E.164 phone number (e.g. +14155550199)." }));
          return;
        }
        const sid = process.env.TWILIO_ACCOUNT_SID;
        const token = process.env.TWILIO_AUTH_TOKEN;
        const from = process.env.TWILIO_PHONE_NUMBER;
        const domain = publicDomain || req.headers["x-forwarded-host"] || req.headers.host;
        if (!sid || !token || !from || !domain) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Twilio outbound credentials or PUBLIC_DOMAIN not configured on this instance. Use the live WebSocket Voice Simulator below." }));
          return;
        }
        const twimlUrl = `https://${domain.replace(/^https?:\/\//, "")}/twiml`;
        const params = new URLSearchParams({ To: to, From: from, Url: twimlUrl });
        const auth = Buffer.from(`${sid}:${token}`).toString("base64");
        const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
          method: "POST",
          headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/x-www-form-urlencoded" },
          body: params.toString()
        });
        const data = await r.json();
        res.writeHead(r.ok ? 200 : r.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: r.ok, callSid: data.sid, status: data.status, error: data.message }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 4. Health check
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "sitebridge-twilio", activeCalls: store.activeCalls.size }));
      return;
    }

    // 5. Static frontend files
    const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
    const safePath = path.resolve(PUBLIC_DIR, rel);
    if (safePath.startsWith(PUBLIC_DIR) && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
      const ext = path.extname(safePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(safePath).pipe(res);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
  });

  const wssRelay = new WebSocketServer({ noServer: true });
  const wssOps = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/ws") {
      wssRelay.handleUpgrade(req, socket, head, (ws) => wssRelay.emit("connection", ws, req));
    } else if (url.pathname === "/ws/ops") {
      wssOps.handleUpgrade(req, socket, head, (ws) => wssOps.emit("connection", ws, req));
    } else {
      socket.destroy();
    }
  });

  wssRelay.on("connection", (ws) => {
    const session = new ConversationRelaySession({ ws, store });
    ws.on("message", (data) => { void session.handleMessage(data); });
    ws.on("close", () => session.close());
  });

  wssOps.on("connection", (ws) => {
    opsClients.add(ws);
    ws.send(JSON.stringify({ type: "SNAPSHOT", snapshot: store.snapshot() }));
    ws.on("close", () => opsClients.delete(ws));
  });

  return { server, store, wssRelay, wssOps };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8787);
  const { server } = createSiteBridgeServer({ port });
  server.listen(port, "0.0.0.0", () => {
    console.log(`SiteBridge Conversation Relay server listening on http://127.0.0.1:${port}`);
  });
}
