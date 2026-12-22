/* Covers what the Sessions page says about a token's sign-ins: the status of a
   sign-in, the state of its access and refresh tokens, and the dates worked
   out from what is stored.

   Why this file exists. This page answers "why am I being asked to sign in
   again?", so a wrong state is worse than none: an active sign-in shown as
   revoked sends a user to re-add a connector that was fine, and a dead one
   shown as active hides the very thing support is looking for. The access
   token is also the one value that is estimated rather than read (it is never
   stored), so the estimate is pinned here. The database is not touched.

   Run from the repo root:  node test/sessionDetails.test.js */

require("@babel/register")({
  presets: [["@babel/preset-env", { targets: { node: "current" } }]],
});

const { describeSession, buildSessionDetails } = require("../src/utils/sessionDetails");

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

const NOW = Date.UTC(2026, 11, 22, 12, 0, 0);
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60000).toISOString();
const ahead = (minutes) => new Date(NOW + minutes * 60000).toISOString();

const base = {
  created_at: at(600),
  last_rotated_at: at(20),
  last_used_at: at(5),
  revoked_at: null,
  revoked_reason: null,
  client_id: "c1",
  client_name: "Copilot Studio",
  refresh_count: 4,
  refresh_issued_at: at(20),
  // Issued 20 minutes ago with a seven day lifetime.
  refresh_expires_at: ahead(60 * 24 * 7 - 20),
};
const describe = (row, ttl = 3600) =>
  describeSession({ ...base, ...row }, { accessTtlSeconds: ttl, now: NOW });

console.log("\nA live sign-in");
{
  const d = describe({});
  check("is active", d.status, "active");
  check("its access token is valid (issued 20 min ago, lives an hour)", d.access_token.state, "valid");
  check("and expires 40 minutes from now", d.access_token.expires_at, ahead(40));
  check("the access expiry is flagged as an estimate", d.access_token.estimated, true);
  check("its refresh token is valid", d.refresh_token.state, "valid");
  check("it has been rotated three times (four tokens, one current)", d.refresh_token.rotations, 3);
  check("its refresh lifetime is read from what was issued", d.refresh_token.lifetime_seconds, 7 * 24 * 3600);
  check("the OAuth client is named", d.oauth_client, { id: "c1", name: "Copilot Studio" });
  check("last active is the latest of use, refresh and sign-in", d.last_active_at, at(5));
}

console.log("\nAn expired access token is routine");
{
  const d = describe({ last_rotated_at: at(120) });
  check("the sign-in is still active", d.status, "active");
  check("the access token has expired", d.access_token.state, "expired");
  check("and renews with the refresh token", d.access_token.renews_with_refresh, true);
}

console.log("\nA sign-in that ended");
{
  const expired = describe({ refresh_expires_at: at(1) });
  check("an expired refresh token ends it", expired.status, "expired");
  check("the refresh token says so", expired.refresh_token.state, "expired");
  check("and the access token can no longer renew", expired.access_token.renews_with_refresh, false);

  const revoked = describe({ revoked_at: at(3), revoked_reason: "client_revoked" });
  check("a revoked sign-in is revoked", revoked.status, "revoked");
  check("its access token is invalid even if unexpired", revoked.access_token.state, "invalid");
  check("its refresh token is revoked", revoked.refresh_token.state, "revoked");
  check("the reason is kept", revoked.revoked_reason, "client_revoked");

  const reuse = describe({ revoked_at: at(3), revoked_reason: "refresh_token_reuse" });
  check("a reused refresh token is called out", reuse.refresh_token.reuse_detected, true);
  check("a normal revoke is not", revoked.refresh_token.reuse_detected, false);
}

console.log("\nA purged refresh token");
{
  const d = describe({ refresh_count: 0, refresh_issued_at: null, refresh_expires_at: null });
  check("is not shown as active", d.status, "expired");
  check("says its record was cleaned up", d.refresh_token.cleaned_up, true);
  check("and has no dates", [d.refresh_token.issued_at, d.refresh_token.expires_at], [null, null]);
}

console.log("\nA sign-in that predates tracking");
{
  const d = describe({ client_id: null, client_name: null, last_used_at: null, last_rotated_at: null });
  check("has no OAuth client", d.oauth_client, null);
  check("has no last-used time", d.last_used_at, null);
  check("its access token is dated from the sign-in", d.access_token.issued_at, base.created_at);
}

console.log("\nWhat the popup is given");
{
  const record = { id: "t1", client_name: "x", environment_name: "Prod", token_expires_at: ahead(5), is_active: true };
  const mcp = buildSessionDetails({ record, rows: [base], lifetimes: { accessTtlSeconds: 3600, refreshTtlSeconds: 604800 }, now: NOW });
  check("a token with sign-ins is an MCP token", mcp.kind, "mcp");
  check("the lifetimes in force are included", mcp.lifetimes, { access_seconds: 3600, refresh_seconds: 604800 });
  const api = buildSessionDetails({ record, rows: [], lifetimes: { accessTtlSeconds: 3600 }, now: NOW });
  check("a token with none is the long-lived API token", [api.kind, api.sessions.length], ["api", 0]);
  const text = JSON.stringify(mcp);
  check("no credential-shaped field is ever returned", /token_hash|wrapped_dek|encrypted|password|salt/i.test(text), false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
