/**
 * Fastify's `trustProxy` option, from TRUST_PROXY.
 *
 * Each proxy adds the address it received the request from to the END of
 * X-Forwarded-For; anything before that is whatever the caller chose to send.
 * So only as many entries as there are proxies are believed. Trusting them all
 * would let a caller pick their own req.ip, and with it pass the environment IP
 * allow list and dodge the rate limit.
 *
 *   unset / "true"   one proxy in front of the app (the default)
 *   "2", "3", ...    that many proxies, e.g. Front Door then App Gateway
 *   IPs / CIDRs      comma separated, only these proxies are believed
 *   "false" / "0"    no proxy, X-Forwarded-* is ignored
 *
 * A hop count assumes nothing but the proxy can reach this process.
 */
export const trustProxySetting = (raw = process.env.TRUST_PROXY) => {
  const value = String(raw ?? "")
    .trim()
    .toLowerCase();

  if (value === "false" || value === "0") return false;

  const isCount = /^\d+$/.test(value);
  if (value && value !== "true" && !isCount) return value;

  // A function, because Fastify ignores a plain number here.
  const hops = isCount ? Number(value) : 1;
  return (_address, hop) => hop < hops;
};
