import { matchesSecret } from "./access.mjs";

export const e164 = v => typeof v === "string" && /^\+[1-9]\d{6,14}$/.test(v);
function limit(value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

export function outboundDialer(env, external, request = fetch) {
  const hourly = limit(env.OUTBOUND_MAX_PER_IP_HOUR, 3);
  const daily = limit(env.OUTBOUND_MAX_PER_DAY, 20);
  const prefixes = (env.OUTBOUND_ALLOWED_PREFIXES || "+1,+82").split(",").map(s => s.trim()).filter(p => /^\+\d{1,5}$/.test(p));
  const seconds = Math.min(600, Math.max(30, limit(env.OUTBOUND_MAX_DURATION_SEC, 300)));
  let hits = [];
  return async function dial(req, body, json) {
    const fail = (status, error) => json(status, { ok: false, error });
    const to = typeof body?.to === "string" ? body.to.trim() : "";
    if (!e164(to)) return fail(400, "Provide an E.164 number.");
    if (env.OUTBOUND_CALL_SECRET && !matchesSecret(env.OUTBOUND_CALL_SECRET, req.headers["x-sitebridge-secret"] || body.secret)) {
      return fail(403, "Valid outbound call passcode required.");
    }
    if (!prefixes.some(p => to.startsWith(p))) return fail(403, "Destination outside allowed calling regions.");
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: from } = env;
    if (!sid || !token || !e164(from) || external?.protocol !== "https:") {
      return fail(503, "Configure Twilio and a public HTTPS domain to place calls.");
    }
    const ip = req.socket.remoteAddress;
    const now = Date.now();
    hits = hits.filter(h => now - h.at < 86_400_000);
    if (hits.length >= daily || hits.filter(h => h.ip === ip && now - h.at < 3_600_000).length >= hourly) {
      return fail(429, "Call budget reached. Try again later.");
    }
    hits.push({ ip, at: now });
    const params = new URLSearchParams({ To: to, From: from, Url: external.origin + "/twiml", TimeLimit: String(seconds) });
    try {
      const response = await request(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
        method: "POST", signal: AbortSignal.timeout(10_000), redirect: "error",
        headers: { Authorization: "Basic " + Buffer.from(sid + ":" + token).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded" },
        body: params.toString()
      });
      if (!response.ok) return fail(502, "Twilio declined the call. Check the server account.");
      const data = await response.json();
      json(200, { ok: true, callSid: data.sid, status: data.status });
    } catch { fail(502, "Call status unavailable. Check Twilio before retrying."); }
  };
}
