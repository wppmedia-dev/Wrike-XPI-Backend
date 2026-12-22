import { REFRESH_REUSE_GRACE_SECONDS } from "./mcpTokenPolicy";

/**
 * What the Sessions page can say about a token's sign-ins: pure functions over
 * what is stored, with no I/O, so the rules can be tested without a database.
 *
 * Nothing here is, or is derived from, a credential. An access token is a
 * signed JWT that is never stored, and a refresh token is stored only as a
 * hash; what the page shows is everything AROUND them: when each was issued,
 * how long it lives, when it stops working, how often it has been rotated,
 * and why it ended. That is also all anybody needs to answer "why am I being
 * asked to sign in again?".
 *
 * The access token is the one thing that is estimated rather than read. It is
 * not stored, so its expiry is the moment it was last issued (sign-in or the
 * latest refresh, both recorded) plus the access lifetime now in force. If
 * that lifetime was changed after it was issued, the estimate is off by the
 * difference, and the page says "estimated".
 */

const ms = (value) => {
  if (!value) return null;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
};

const iso = (t) => (t === null ? null : new Date(t).toISOString());

/**
 * One sign-in (a refresh token family), described.
 *
 * `row` is the stored facts (see McpTokens.GetSessions); `accessTtlSeconds`
 * is the access lifetime in force for the token's environment.
 */
export const describeSession = (row, { accessTtlSeconds, now = Date.now() }) => {
  const signedInAt = ms(row.created_at);
  const lastRotatedAt = ms(row.last_rotated_at);
  const lastUsedAt = ms(row.last_used_at);
  const revokedAt = ms(row.revoked_at);
  const revoked = revokedAt !== null;

  const accessIssuedAt = lastRotatedAt ?? signedInAt;
  const accessExpiresAt =
    accessIssuedAt !== null && accessTtlSeconds
      ? accessIssuedAt + accessTtlSeconds * 1000
      : null;

  const refreshIssuedAt = ms(row.refresh_issued_at);
  const refreshExpiresAt = ms(row.refresh_expires_at);
  // Expired refresh tokens are deleted a day after they lapse
  // (McpTokens.PurgeExpired), so "none left" means it ran out long ago, not
  // that this sign-in is fine.
  const refreshGone = !(Number(row.refresh_count) > 0);
  const refreshExpired =
    refreshGone || (refreshExpiresAt !== null && refreshExpiresAt <= now);

  // A sign-in is only as alive as its refresh token and its revocation flag.
  const status = revoked ? "revoked" : refreshExpired ? "expired" : "active";

  const accessState = revoked
    ? "invalid"
    : accessExpiresAt !== null && accessExpiresAt > now
      ? "valid"
      : "expired";

  const refreshState = revoked ? "revoked" : refreshExpired ? "expired" : "valid";

  const rotations = Math.max(0, (Number(row.refresh_count) || 0) - 1);
  const lastActiveAt = Math.max(
    lastUsedAt ?? 0,
    lastRotatedAt ?? 0,
    signedInAt ?? 0,
  );

  return {
    status,
    signed_in_at: iso(signedInAt),
    last_used_at: iso(lastUsedAt),
    last_active_at: iso(lastActiveAt || null),
    oauth_client: row.client_id
      ? { id: row.client_id, name: row.client_name || null }
      : null,
    revoked_at: iso(revokedAt),
    revoked_reason: row.revoked_reason || null,
    access_token: {
      kind: "MCP access token (signed, short-lived, good only on /mcp)",
      state: accessState,
      lifetime_seconds: accessTtlSeconds || null,
      issued_at: iso(accessIssuedAt),
      expires_at: iso(accessExpiresAt),
      // Not stored anywhere, so its expiry is worked out, not read.
      estimated: true,
      // An expired access token is routine: the client swaps its refresh
      // token for a new one on the next call. Only a dead refresh token ends
      // the sign-in.
      renews_with_refresh: !revoked && !refreshExpired,
    },
    refresh_token: {
      state: refreshState,
      // True once the expired token's record has been cleaned up: its dates
      // are gone, only the fact that it expired remains.
      cleaned_up: refreshGone,
      issued_at: iso(refreshIssuedAt),
      expires_at: iso(refreshExpiresAt),
      lifetime_seconds:
        refreshIssuedAt !== null && refreshExpiresAt !== null
          ? Math.round((refreshExpiresAt - refreshIssuedAt) / 1000)
          : null,
      rotations,
      // Spent and replaced by a newer one is normal; presenting a spent one
      // again, outside the grace window, revokes the whole sign-in.
      reuse_detected: row.revoked_reason === "refresh_token_reuse",
      reuse_grace_seconds: REFRESH_REUSE_GRACE_SECONDS,
    },
  };
};

/**
 * Everything the popup shows for one token record.
 *
 * `record` is the token as the console already knows it (Tokens.GetRecord),
 * `rows` its sign-ins newest first, `lifetimes` what applies to its
 * environment. A token with no sign-ins is not an MCP sign-in at all: it is
 * the long-lived Xtend API token, which has no refresh token, so the popup
 * says that instead of showing empty boxes.
 */
export const buildSessionDetails = ({ record, rows, lifetimes, now = Date.now() }) => ({
  token_id: record.id,
  kind: rows.length ? "mcp" : "api",
  client_name: record.client_name || null,
  environment_name: record.environment_name || null,
  token_created_at: record.created_at || null,
  token_expires_at: record.token_expires_at || null,
  is_active: record.is_active !== false,
  lifetimes: {
    access_seconds: lifetimes?.accessTtlSeconds || null,
    refresh_seconds: lifetimes?.refreshTtlSeconds || null,
  },
  sessions: rows.map((row) =>
    describeSession(row, { accessTtlSeconds: lifetimes?.accessTtlSeconds, now }),
  ),
});
