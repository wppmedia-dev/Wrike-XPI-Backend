/* Covers the Activity Log's grouped view: the IP range a caller is grouped
   under, and the roll-up of rejected calls into one line per environment,
   client and IP range, including the flag for places that never signed in.

   Why this file exists. A grouped view that merges the wrong things is worse
   than no grouping: two environments folded into one hides which connector is
   broken, and a "never signed in" flag that is wrong either cries wolf or
   misses the real problem. The database is stubbed, so this checks the roll-up
   rules, not the SQL.

   Run from the repo root:  node test/activityGroups.test.js */

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "current" } }]],
});
process.on("unhandledRejection", () => {});

const { ipRangeOf, ipRangeLikePatterns } = require("../src/utils/ipRange");
const models = require("../models");
const { Groups } = require("../src/controllers/activityLog");

let pass = 0;
let fail = 0;
const check = (label, actual, expected) => {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ok    ${label}`);
  } else {
    fail++;
    console.log(`  FAIL  ${label}\n          got ${a}, expected ${e}`);
  }
};

console.log("\nIP range");
check("IPv4 is grouped by /24", ipRangeOf("203.0.113.77"), "203.0.113.0/24");
check("a dual-stack IPv4 is the same range", ipRangeOf("::ffff:203.0.113.9"), "203.0.113.0/24");
check("IPv6 is grouped by /64", ipRangeOf("2001:0db8:0000:0001:abcd::9"), "2001:db8:0:1::/64");
check("a compressed IPv6 expands first", ipRangeOf("2001:db8::1"), "2001:db8:0:0::/64");
check("nothing is unknown", ipRangeOf(null), "unknown");
check("junk is unknown", ipRangeOf("not-an-ip"), "unknown");
check("an out-of-range octet is unknown", ipRangeOf("999.1.1.1"), "unknown");
check(
  "an IPv4 range filters by both spellings",
  ipRangeLikePatterns("203.0.113.0/24"),
  ["203.0.113.%", "::ffff:203.0.113.%"],
);
check("an IPv6 range cannot be filtered", ipRangeLikePatterns("2001:db8:0:1::/64"), null);

console.log("\nGrouping rejected calls");
(async () => {
  const ENV_A = "11111111-1111-1111-1111-111111111111";
  const ENV_B = "22222222-2222-2222-2222-222222222222";
  const t = (n) => new Date(Date.UTC(2026, 11, 20, 10, n)).toISOString();

  const rejected = [
    // Env A, Copilot Studio, one /24, two addresses, two reasons: one group.
    { env_id: ENV_A, environment_name: "A", ip: "203.0.113.5", ua: "CopilotStudio/1", reason: "no_token", n: "10", first_seen: t(1), last_seen: t(5), sample_reference: "XPI-MCP-AAAAAAAA" },
    { env_id: ENV_A, environment_name: "A", ip: "203.0.113.9", ua: "CopilotStudio/1", reason: "expired", n: "4", first_seen: t(2), last_seen: t(9), sample_reference: "XPI-MCP-BBBBBBBB" },
    // Env B, Claude, signs in successfully from the same place.
    { env_id: ENV_B, environment_name: "B", ip: "198.51.100.7", ua: "claude-code/1", reason: "expired", n: "3", first_seen: t(3), last_seen: t(4), sample_reference: "XPI-MCP-CCCCCCCC" },
    // No environment (general address).
    { env_id: null, environment_name: null, ip: "192.0.2.1", ua: null, reason: "no_token", n: "1", first_seen: t(6), last_seen: t(6), sample_reference: null },
  ];
  const signedIn = [{ env_id: ENV_B, ip: "198.51.100.200", ua: "claude-code/2", n: "40" }];

  const original = models.ApiActivityLogs.findAll;
  let calls = 0;
  models.ApiActivityLogs.findAll = async () => (calls++ === 0 ? rejected : signedIn);

  try {
    const out = await Groups({});
    check("environment, client and IP range are the default grouping", out.group_by, ["environment", "client", "ip_range"]);
    check("three groups, not four rows", out.totals.groups, 3);
    check("every rejected call is counted", out.totals.rejected, 18);

    const a = out.groups.find((g) => g.environment_name === "A");
    check("two addresses in a /24 fold into one group", [a.rejected, a.distinct_ips], [14, 2]);
    check("the Copilot Studio client is labelled", a.client, "Copilot Studio");
    check("the group's reasons are broken down", a.reasons, { no_token: 10, expired: 4 });
    check("first and last seen span the group", [a.first_seen, a.last_seen], [t(1), t(9)]);
    check("a place that never signed in is flagged", [a.never_signed_in, a.signed_in], [true, 0]);

    const b = out.groups.find((g) => g.environment_name === "B");
    check("a /24 that also signed in is not flagged", [b.never_signed_in, b.signed_in], [false, 40]);

    const none = out.groups.find((g) => g.environment_id === null);
    check("no environment is its own group", [none.rejected, none.client], [1, "Unknown"]);
    check("largest group first", out.groups[0].environment_name, "A");

    calls = 0;
    const byReason = await Groups({ groupBy: ["environment", "reason"] });
    check("grouping by reason splits one environment by reason", byReason.groups.filter((g) => g.environment_name === "A").length, 2);
    check("a dimension that was not asked for is null", byReason.groups[0].client, null);

    calls = 0;
    const lone = await Groups({ groupBy: ["nonsense"] });
    check("an unknown dimension falls back to the default", lone.group_by, ["environment", "client", "ip_range"]);
  } finally {
    models.ApiActivityLogs.findAll = original;
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
