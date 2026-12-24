/**
 * The network a caller's address belongs to, for grouping repeated rejections.
 *
 * One misconfigured connector, or one scanner, tends to arrive from a handful
 * of neighbouring addresses (a NAT pool, a cloud region), so the exact address
 * splits what is really one problem into many rows. IPv4 is grouped by /24 and
 * IPv6 by /64, the usual size of one site or one subscriber.
 *
 * Pure string work, no network and no database. An address that is not an IP
 * (or is missing) is "unknown", so it never breaks a grouping.
 */

export const UNKNOWN_RANGE = "unknown";

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const octetsOf = (value) => {
  const m = V4.exec(value);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
};

/** The eight 16-bit groups of an IPv6 address, or null when it is not one. */
const hextetsOf = (value) => {
  if (!/^[0-9a-f:]+$/i.test(value) || !value.includes(":")) return null;
  const halves = value.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (all.length !== 8 || !all.every((h) => /^[0-9a-f]{1,4}$/i.test(h))) return null;
  return all.map((h) => parseInt(h, 16));
};

/** "203.0.113.0/24", "2001:db8:0:1::/64", or "unknown". */
export const ipRangeOf = (ip) => {
  let value = String(ip || "").trim().toLowerCase();
  if (!value) return UNKNOWN_RANGE;
  // An IPv4 address seen through a dual-stack socket: ::ffff:203.0.113.7
  if (value.startsWith("::ffff:")) value = value.slice(7);

  const v4 = octetsOf(value);
  if (v4) return `${v4[0]}.${v4[1]}.${v4[2]}.0/24`;

  const v6 = hextetsOf(value);
  if (v6) return `${v6.slice(0, 4).map((n) => n.toString(16)).join(":")}::/64`;

  return UNKNOWN_RANGE;
};

/**
 * The SQL LIKE patterns that match every address in an IPv4 /24, in both the
 * plain and the dual-stack spelling. Null for anything else: an IPv6 address
 * is stored in whatever compressed form the socket reported, so a text prefix
 * cannot match a /64 reliably, and the caller falls back to no address filter
 * rather than a wrong one.
 */
export const ipRangeLikePatterns = (range) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.0\/24$/.exec(String(range || ""));
  if (!m) return null;
  const prefix = `${m[1]}.${m[2]}.${m[3]}.`;
  return [`${prefix}%`, `::ffff:${prefix}%`];
};

/**
 * Whether `range` is an IPv6 range as ipRangeOf writes it ("2001:db8:0:1::/64").
 * IPv6 addresses are stored in whatever compressed form the socket reported, so
 * filtering by one is done by comparing ipRangeOf of each stored address (see
 * the activity controller) rather than by a text prefix.
 */
export const isIpv6Range = (range) =>
  /^[0-9a-f]{1,4}(:[0-9a-f]{1,4}){3}::\/64$/.test(String(range || ""));
