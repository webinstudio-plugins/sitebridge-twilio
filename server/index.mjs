// SiteBridge HTTP + Twilio Conversation Relay WebSocket Server
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { IncidentStore } from "./incident-store.mjs";
import { ConversationRelaySession, buildConversationRelayTwiml } from "./conversation-relay.mjs";
import { resolveProvider } from "./llm.mjs";
import { verifyTwilioSignature } from "./twilio-security.mjs";
import { buildHandoff } from "./handoff.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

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

export function createSiteBridgeServer({ env = process.env, port = Number(env.PORT || 8787),
  publicDomain = env.PUBLIC_DOMAIN || env.RENDER_EXTERNAL_HOSTNAME || "", llmProvider } = {}) {
  const store = new IncidentStore();
  const opsClients = new Set();
  const provider = resolveProvider(env);
  const twilioConfigured = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_PHONE_NUMBER);
  const outboundIpHits = new Map();
  let outboundDayHits = [];
  const outboundMaxPerIpHour = Number(env.OUTBOUND_MAX_PER_IP_HOUR || 3);
  const outboundMaxPerDay = Number(env.OUTBOUND_MAX_PER_DAY || 20);
  const outboundAllowedPrefixes = String(env.OUTBOUND_ALLOWED_PREFIXES || "+1,+82")
    .split(",").map((s) => s.trim()).filter(Boolean);
  const outboundMaxDurationSec = Math.min(Math.max(Number(env.OUTBOUND_MAX_DURATION_SEC || 300), 30), 600);
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i;
  const defaultScheme = loopback.test(publicDomain) ? "http://" : "https://";
  const externalOrigin = publicDomain ? new URL(publicDomain.includes("://") ? publicDomain : defaultScheme + publicDomain) : null;

  store.subscribe((evt) => {
    if (!opsClients.size) return;
    const msg = JSON.stringify({ type: "EVENT", event: evt, snapshot: store.snapshot() });
    for (const c of opsClients) {
      if (c.readyState === 1) c.send(msg);
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    // 1. Twilio Voice Webhook -> Conversation Relay TwiML
    if (url.pathname === "/twiml") {
      if (!["GET", "POST"].includes(req.method)) { res.writeHead(405, { Allow: "GET, POST" }).end(); return; }
      const domain = externalOrigin?.host || req.headers["x-forwarded-host"] || req.headers.host || `localhost:${port}`;
      const local = loopback.test(domain);
      const https = externalOrigin ? externalOrigin.protocol === "https:" :
        (req.headers["x-forwarded-proto"] ? req.headers["x-forwarded-proto"] === "https" : !local);
      if (env.TWILIO_AUTH_TOKEN && env.SKIP_TWILIO_SIGNATURE !== "true") {
        let valid = false;
        try {
          const origin = externalOrigin || new URL((https ? "https://" : "http://") + domain);
          // Twilio omits ports on HTTPS Voice callbacks. Keep the raw path/query encoding.
          const signedUrl = origin.protocol + "//" + (https ? origin.hostname : origin.host) + req.url;
          const body = req.method === "POST" ? await readBody(req) : "";
          if (!body || req.headers["content-type"]?.split(";")[0].trim() === "application/x-www-form-urlencoded") {
            valid = verifyTwilioSignature(env.TWILIO_AUTH_TOKEN, req.headers["x-twilio-signature"], signedUrl, new URLSearchParams(body));
          }
        } catch { /* Invalid public origin or unreadable request body. */ }
        if (!valid) { res.writeHead(403, { "Content-Type": "text/plain" }).end("Invalid Twilio signature."); return; }
      }
      const wsUrl = `${https ? "wss" : "ws"}://${domain}/ws`;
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
        twilioConfigured,
        llmConfigured: Boolean(provider.key),
        phoneNumber: env.TWILIO_PHONE_NUMBER || null,
        ...store.snapshot()
      }));
      return;
    }

    // 3. Outbound Demo Call Trigger (for Twilio judges to receive a live call, with budget & abuse guards)
    if (url.pathname === "/api/call" && req.method === "POST") {
      try {
        const body = JSON.parse((await readBody(req)) || "{}");
        const to = String(body.to || "").trim();
        if (!/^\+[1-9]\d{6,14}$/.test(to)) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Provide an E.164 phone number (e.g. +14155550199)." }));
          return;
        }
        if (env.OUTBOUND_CALL_SECRET) {
          const supplied = String(req.headers["x-sitebridge-secret"] || body.secret || "");
          if (supplied !== env.OUTBOUND_CALL_SECRET) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: "Valid outbound call passcode required." }));
            return;
          }
        }
        if (outboundAllowedPrefixes.length && !outboundAllowedPrefixes.some((p) => to.startsWith(p))) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: `Outbound demo calls are limited to ${outboundAllowedPrefixes.join(", ")} numbers. Judges can also dial the inbound Twilio number directly.` }));
          return;
        }
        const sid = env.TWILIO_ACCOUNT_SID;
        const token = env.TWILIO_AUTH_TOKEN;
        const from = env.TWILIO_PHONE_NUMBER;
        const domain = externalOrigin?.host || req.headers["x-forwarded-host"] || req.headers.host;
        if (!sid || !token || !from || !domain) {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Twilio outbound credentials or PUBLIC_DOMAIN not configured on this instance. Use the live WebSocket Voice Simulator below." }));
          return;
        }
        const now = Date.now();
        const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
        const ipRecent = (outboundIpHits.get(ip) || []).filter((ts) => now - ts < 3_600_000);
        outboundDayHits = outboundDayHits.filter((ts) => now - ts < 86_400_000);
        if (ipRecent.length >= outboundMaxPerIpHour || outboundDayHits.length >= outboundMaxPerDay) {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Outbound demo rate limit reached. Dial the inbound SiteBridge number directly or retry later." }));
          return;
        }
        ipRecent.push(now);
        outboundIpHits.set(ip, ipRecent);
        outboundDayHits.push(now);
        const twimlUrl = `https://${domain.replace(/^https?:\/\//, "")}/twiml`;
        const params = new URLSearchParams({ To: to, From: from, Url: twimlUrl, TimeLimit: String(outboundMaxDurationSec) });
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
    if (url.pathname === "/health" || (url.pathname === "/api/health" && req.method === "GET")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "sitebridge-twilio", version, uptimeSec: Math.floor(process.uptime()),
        activeCalls: store.activeCalls.size, twilioConfigured, llmProvider: provider.name }));
      return;
    }

    if (url.pathname === "/api/handoff" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify(buildHandoff(store)));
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

  const wssRelay = new WebSocketServer({ noServer: true, maxPayload: 128_000 });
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
    const session = new ConversationRelaySession({ ws, store, provider, llmProvider });
    ws.on("message", (data) => { session.handleMessage(data).catch(() => ws.close(1011, "Relay error")); });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => session.close());
  });

  wssOps.on("connection", (ws) => {
    opsClients.add(ws);
    ws.on("error", () => ws.terminate());
    ws.send(JSON.stringify({ type: "SNAPSHOT", snapshot: store.snapshot() }));
    ws.on("close", () => opsClients.delete(ws));
  });

  return { server, store, wssRelay, wssOps };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (fs.existsSync(".env")) process.loadEnvFile(".env");
  const port = Number(process.env.PORT || 8787);
  const { server } = createSiteBridgeServer({ port });
  server.listen(port, "0.0.0.0", () => {
    console.log(`SiteBridge Conversation Relay server listening on http://127.0.0.1:${port}`);
  });
}
