import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { IncidentStore } from "./incident-store.mjs";
import { ConversationRelaySession, buildConversationRelayTwiml } from "./conversation-relay.mjs";
import { resolveProvider, readOnlyAssistant } from "./llm.mjs";
import { buildHandoff } from "./handoff.mjs";
import { RELAY_PATH, MAX_FRAME } from "../public/protocol.mjs";
import { security, originFor } from "./access.mjs";
import { outboundDialer, e164 } from "./outbound.mjs";

const PUBLIC_DIR = fileURLToPath(new URL("../public/", import.meta.url));
const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"
};

function readBody(req, max = 64_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", c => {
      size += c.length;
      if (size <= max) chunks.push(c);
      else reject(new RangeError("Body too large"));
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function serveStatic(req, res, url, target) {
  const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (!/^(?:fonts\/)?[a-z0-9][a-z0-9._-]*$/i.test(rel)) return false;
  const file = path.join(PUBLIC_DIR, rel);
  const mime = MIME[path.extname(file)];
  if (!mime || !fs.existsSync(file) || !fs.lstatSync(file).isFile()) return false;
  res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-cache" });
  if (req.method === "HEAD") res.end();
  else if (rel === "index.html") {
    res.end(fs.readFileSync(file, "utf8").replace('data-target="browser"', `data-target="server" data-access="${target}"`));
  } else fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  return true;
}

function safeWire(record) {
  if (record.frame.type !== "setup") return record;
  const frame = { ...record.frame };
  for (const field of ["accountSid", "customParameters", "callerName", "forwardedFrom", "from", "to"]) {
    if (frame[field] != null) frame[field] = "[redacted]";
  }
  return { ...record, frame };
}

export function createSiteBridgeServer({ env = process.env,
  publicDomain = env.PUBLIC_DOMAIN || env.RENDER_EXTERNAL_HOSTNAME || (env.FLY_APP_NAME ? env.FLY_APP_NAME + ".fly.dev" : ""), llmProvider, tokenDelay = 12, outboundRequest } = {}) {
  const store = new IncidentStore();
  const external = originFor(publicDomain);
  const access = security(env, external);
  const provider = resolveProvider(env);
  const assistant = llmProvider || readOnlyAssistant(provider);
  const dial = outboundDialer(env, external, outboundRequest);
  const twilioConfigured = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && e164(env.TWILIO_PHONE_NUMBER));
  const transferEnabled = e164(env.TWILIO_SUPERVISOR_NUMBER);
  const connections = { twilioConfigured, llmConfigured: !!provider.key, outboundConfigured: twilioConfigured && external?.protocol === "https:",
    outboundPasscode: !!env.OUTBOUND_CALL_SECRET, transferEnabled };

  async function webhook(req, res, url) {
    if (!["POST","GET"].includes(req.method) || (url.pathname !== "/twiml" && req.method !== "POST")) {
      return res.writeHead(405, { Allow: url.pathname === "/twiml" ? "GET, POST" : "POST" }).end();
    }
    const body = req.method === "POST" ? await readBody(req) : "";
    const params = new URLSearchParams(body);
    if ((body && req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/x-www-form-urlencoded") ||
        !access.signed(req, params)) return res.writeHead(403).end("Invalid Twilio signature.");
    const origin = access.origin(req);
    const domain = origin.host;
    const wsUrl = (origin.protocol === "https:" ? "wss://" : "ws://") + domain + RELAY_PATH;
    const xml = content => res.writeHead(200, { "Content-Type": "text/xml; charset=utf-8" }).end(content);
    if (url.pathname === "/twiml") {
      return xml(buildConversationRelayTwiml({ wsUrl, action: transferEnabled ? origin.origin + "/twiml/handoff" : undefined }));
    }
    const callSid = params.get("CallSid");
    const call = store.activeCalls.get(callSid) || store.completedCalls.findLast(c => c.callSid === callSid);
    let data;
    try { data = JSON.parse(params.get("HandoffData")); } catch { /* Fail closed. */ }
    if (transferEnabled && call?.supervisorRequested && data?.reason === "human-supervisor" && !call.transferAttempted) {
      call.transferAttempted = true;
      return xml(`<Response><Dial timeout="20" timeLimit="300"><Number>${env.TWILIO_SUPERVISOR_NUMBER}</Number></Dial></Response>`);
    }
    return xml("<Response><Hangup/></Response>");
  }

  const server = http.createServer(async (req, res) => {
    const json = (status, body) => res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self' wss: ws:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (!req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) throw new Error("Bad request");
      const url = new URL(req.url, "http://localhost");
      const get = req.method === "GET";
      if (["/twiml","/twiml/handoff"].includes(url.pathname)) return await webhook(req, res, url);
      if (get && ["/health","/api/health"].includes(url.pathname)) {
        return json(200, { ok: true, service: "sitebridge-twilio", version, uptimeSec: Math.floor(process.uptime()),
          activeCalls: store.activeCalls.size, twilioConfigured, llmProvider: provider.name });
      }
      if (req.method === "POST" && url.pathname === "/api/ops/login") {
        const data = JSON.parse(await readBody(req, 2048));
        const cookie = access.login(req, data?.passcode);
        if (!cookie) return json(403, { ok: false, error: "Operator access denied." });
        res.setHeader("Set-Cookie", cookie);
        return json(200, { ok: true });
      }
      if (url.pathname.startsWith("/api/") && !access.operator(req)) {
        return json(403, { ok: false, error: "Operator access required." });
      }
      if (get && url.pathname === "/api/state") return json(200, { ok: true, ...connections, ...store.snapshot() });
      if (get && url.pathname === "/api/handoff") {
        const incidentId = url.searchParams.get("incidentId");
        if (incidentId && !store.incidents.some(i => i.id === incidentId)) return json(404, { error: "Unknown incident" });
        if (url.searchParams.get("sealed") === "1") {
          const packet = store.seals.get(incidentId);
          return packet ? json(200, packet) : json(404, { error: "No sealed handoff" });
        }
        return json(200, await buildHandoff(store, { incidentId }));
      }
      const closeId = url.pathname.match(/^\/api\/incidents\/(INC-\d+)\/resolve$/)?.[1];
      if (req.method === "POST" && closeId) {
        if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
          return json(415, { error: "JSON required." });
        }
        const body = JSON.parse(await readBody(req, 2048));
        const incident = store.incidents.find(i => i.id === closeId);
        if (!incident) return json(404, { error: "Unknown incident." });
        if (store.activeCalls.has(incident.callSid) || incident.status === "RESOLVED" ||
            body?.callSid !== incident.callSid || body.updatedAt !== incident.updatedAt) {
          return json(409, { error: "Incident changed or call active. Review the board." });
        }
        store.resolve(incident, "operator");
        return json(200, { ok: true, incidentId: incident.id, status: incident.status });
      }
      if (req.method === "POST" && url.pathname === "/api/call") {
        return await dial(req, JSON.parse(await readBody(req, 2048)), json);
      }
      if ((get || req.method === "HEAD") && serveStatic(req, res, url,
        access.operator(req) ? "open" : env.OPS_ACCESS_TOKEN ? "locked" : "disabled")) return;
      json(404, { ok: false, error: "Not found" });
    } catch (error) {
      if (!res.headersSent) json(error instanceof RangeError ? 413 : 400, { ok: false, error: "Invalid request." });
    }
  });

  const wssRelay = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
  const wssOps = new WebSocketServer({ noServer: true, maxPayload: 512 });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    const deny = status => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    const route = req.url.split("?")[0];
    let wss;
    if (route === RELAY_PATH || route === "/ws") {
      if (!access.signed(req, new URLSearchParams(), true)) return deny("403 Forbidden");
      wss = wssRelay;
    } else if (route === "/ws/ops") {
      if (!access.operator(req)) return deny("403 Forbidden");
      wss = wssOps;
    } else return deny("404 Not Found");
    wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
  });

  wssRelay.on("connection", (ws, req) => {
    const session = new ConversationRelaySession({ ws, store, llmProvider: assistant, tokenDelay,
      accountSid: env.TWILIO_ACCOUNT_SID, legacy: req.url.split("?")[0] === "/ws" });
    const deadline = setTimeout(() => { if (!session.callSid) ws.close(1008, "Setup timeout"); }, 10_000);
    deadline.unref();
    ws.on("message", (data, binary) => {
      if (binary) return ws.close(1003, "Text frames required");
      session.handleMessage(data).catch(() => ws.close(1011, "Relay error"));
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => { clearTimeout(deadline); session.close(); });
  });

  const broadcast = message => {
    const raw = JSON.stringify(message);
    for (const ws of wssOps.clients) {
      if (ws.bufferedAmount > 2_000_000) ws.close(1013, "Slow operator connection");
      else if (ws.readyState === 1) ws.send(raw);
    }
  };
  store.onWire(record => {
    if (wssOps.clients.size) broadcast({ type: "WIRE", record: safeWire(record) });
  });
  store.subscribe(event => {
    if (wssOps.clients.size) broadcast({ type: "EVENT", event, snapshot: store.snapshot() });
  });
  wssOps.on("connection", ws => {
    ws.on("error", () => ws.terminate());
    ws.on("message", () => ws.close(1008, "Read-only feed"));
    ws.send(JSON.stringify({ type: "SNAPSHOT", ...connections, snapshot: store.snapshot(), frames: store.frames.map(safeWire) }));
  });

  // Detect dead links, including disconnected Twilio peers behind a proxy.
  const heartbeat = setInterval(() => {
    for (const wss of [wssOps, wssRelay]) for (const ws of wss.clients) {
      if (ws.waitingForPong) ws.terminate();
      else if (ws.readyState === 1) {
        ws.waitingForPong = true;
        ws.once("pong", () => { ws.waitingForPong = false; });
        ws.ping();
      }
    }
  }, 30_000);
  heartbeat.unref();
  const expiry = setInterval(() => store.expirePending(), 1000);
  expiry.unref();
  server.on("close", () => { clearInterval(heartbeat); clearInterval(expiry); });
  return { server, store, wssRelay, wssOps };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (fs.existsSync(".env")) process.loadEnvFile(".env");
  const port = Number(process.env.PORT || 8787);
  const { server } = createSiteBridgeServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`SiteBridge v${version} listening on http://127.0.0.1:${port}`);
  });
}
