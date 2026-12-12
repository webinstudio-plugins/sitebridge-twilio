import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { verifyTwilioSignature } from "./twilio-security.mjs";

export const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const localPeer = req => ["::1","127.0.0.1","::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
const sha = value => createHash("sha256").update(value).digest();

export function matchesSecret(expected, supplied) {
  return !!expected && typeof supplied === "string" && timingSafeEqual(sha(expected), sha(supplied));
}

export function originFor(domain) {
  if (!domain) return null;
  const url = new URL(domain.includes("://") ? domain : (loopback.test(domain) ? "http://" : "https://") + domain);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash ||
    !(url.protocol === "https:" || url.protocol === "http:" && loopback.test(url.host))) {
    throw new Error("Set PUBLIC_DOMAIN to an HTTPS host without a path");
  }
  return url;
}

export function security(env, external) {
  function localDev(req) {
    return env.NODE_ENV !== "production" && localPeer(req) && loopback.test(req.headers.host) &&
      (!external || loopback.test(external.host)) && !req.headers.forwarded && !req.headers["x-forwarded-for"];
  }

  function origin(req) {
    if (external) return external;
    if (loopback.test(req.headers.host)) return new URL("http://" + req.headers.host);
    return null;
  }

  function signed(req, params, upgrade = false) {
    const url = origin(req);
    if (!url) return false;
    if (env.SKIP_TWILIO_SIGNATURE === "true" && localDev(req)) return true;
    if (!env.TWILIO_AUTH_TOKEN) return false;
    // HTTPS Voice webhooks omit the port. Keep encoded query octets intact.
    const host = url.protocol === "https:" ? url.hostname : url.host;
    const candidates = [url.protocol + "//" + host + req.url];
    if (upgrade) {
      const wsOrigin = (url.protocol === "https:" ? "wss://" : "ws://") + url.host;
      candidates.push(wsOrigin + req.url);
      // Twilio documents a trailing slash variant on WS handshakes.
      for (const signedURL of candidates.slice()) candidates.push(signedURL.replace(/(\?|$)/, "/$1"));
    }
    return candidates.some(candidate => verifyTwilioSignature(env.TWILIO_AUTH_TOKEN,
      req.headers["x-twilio-signature"], candidate, params));
  }

  const secret = env.OPS_ACCESS_TOKEN;
  const cookieMac = expires => createHmac("sha256", secret).update("sitebridge-ops/" + expires).digest("base64url");
  function sameOrigin(req) {
    if (!req.headers.origin) return true;
    return req.headers.origin === origin(req)?.origin;
  }

  function operator(req) {
    if (!sameOrigin(req)) return false;
    if (!secret) return localDev(req);
    const token = req.headers.authorization;
    if (token?.startsWith("Bearer ") && matchesSecret(secret, token.slice(7))) return true;
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)sb_ops=(\d{13})\.([\w-]+)(?:;|$)/);
    return !!cookie && Number(cookie[1]) > Date.now() && matchesSecret(cookieMac(cookie[1]), cookie[2]);
  }

  function login(req, passcode) {
    if (!sameOrigin(req) || !matchesSecret(secret, passcode) || (!localDev(req) && external?.protocol !== "https:")) return null;
    const expires = Date.now() + 8 * 3600_000;
    return `sb_ops=${expires}.${cookieMac(expires)}; Max-Age=28800; Path=/; HttpOnly; SameSite=Strict${localDev(req) ? "" : "; Secure"}`;
  }
  return { origin, signed, operator, login };
}
