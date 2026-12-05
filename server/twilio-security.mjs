import { createHmac, timingSafeEqual } from "node:crypto";

// Sign the original public URL verbatim, including its encoded query string.
export function verifyTwilioSignature(token, signature, url, params = new URLSearchParams()) {
  if (!token || typeof signature !== "string") return false;
  const mac = createHmac("sha1", token).update(url);
  for (const key of [...new Set(params.keys())].sort()) {
    for (const value of [...new Set(params.getAll(key))].sort()) mac.update(key + value);
  }
  const expected = Buffer.from(mac.digest("base64"));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
