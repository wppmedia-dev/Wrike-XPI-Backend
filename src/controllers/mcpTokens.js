import models from "../../models";
import * as crypto from "../utils/crypto";
import { REFRESH_REUSE_GRACE_SECONDS } from "../utils/mcpTokenPolicy";

/**
 * Storage for the MCP OAuth flow's rotating refresh tokens. A "family" is one
 * sign-in: the user_tokens row that holds the encrypted Wrike credential, plus
 * the chain of refresh tokens issued from it. See
 * migrations/20261027000001-create-mcp-token-families.js and
 * 20261027000002-create-mcp-refresh-tokens.js for the layout.
 *
 * Every rejection is the same `invalid_grant` error with the same message, so
 * a caller cannot tell an unknown token from an expired, spent or revoked one.
 */

/**
 * The caller always gets the same message (an unknown token must look like an
 * expired one). `reason` and `tokenId` are for the activity log only:
 *
 *   not_found   no such refresh token
 *   expired     the refresh token's lifetime has passed
 *   revoked     its sign-in was switched off (sign-out, admin)
 *   reused      it was presented again after use: the sign-in is now revoked
 */
const invalidGrant = (reason = "not_found", tokenId = null) => ({
  statusCode: 400,
  code: "invalid_grant",
  message: "Refresh token is invalid or expired",
  reason,
  tokenId,
});

const expiryFrom = (now, ttlSeconds) =>
  new Date(now.getTime() + ttlSeconds * 1000);

/**
 * The expiry shown in the admin console for an MCP token row is the refresh
 * token's, since that is when the integration stops working without a new
 * sign-in.
 */
const stampTokenExpiry = (tokenId, expiresAt, transaction) =>
  models.UserTokens.update(
    { token_expires_at: expiresAt, updated_at: new Date() },
    { where: { id: tokenId }, transaction },
  );

/**
 * Start a family for a freshly minted token row and hand back its first
 * refresh token.
 */
export const Issue = async ({ tokenId, dek, refreshTtlSeconds, clientId = null }) => {
  const now = new Date();
  const refreshToken = crypto.generateRefreshToken();
  const expiresAt = expiryFrom(now, refreshTtlSeconds);

  const familyId = await models.sequelize.transaction(async (transaction) => {
    const family = await models.McpTokenFamilies.create(
      { token_id: tokenId, created_at: now },
      { transaction },
    );
    await models.McpRefreshTokens.create(
      {
        family_id: family.id,
        token_hash: crypto.hashRefreshToken(refreshToken),
        wrapped_dek: crypto.wrapDekForRefreshToken(dek, refreshToken),
        expires_at: expiresAt,
        created_at: now,
      },
      { transaction },
    );
    await stampTokenExpiry(tokenId, expiresAt, transaction);
    return family.id;
  });

  // clientId is the registered OAuth client this sign-in came from (null for an
  // unregistered or pre-registry client). It only feeds the admin console's
  // connection status, so it is recorded AFTER the sign-in committed and its
  // failure is swallowed: a sign-in must never depend on it (for example when
  // the column's migration has not run yet).
  if (clientId) {
    try {
      await models.sequelize.query(
        "UPDATE mcp_token_families SET client_id = :clientId WHERE id = :familyId",
        { replacements: { clientId, familyId } },
      );
    } catch (err) {
      console.warn(
        new Date().toISOString(),
        `[mcp-tokens] could not record the client for sign-in ${familyId}: ${err?.message || err}`,
      );
    }
  }

  return { familyId, refreshToken, refreshExpiresAt: expiresAt };
};

/**
 * Exchange a refresh token for the next one.
 *
 * Runs under a row lock on the presented token, so two requests (or two server
 * instances) presenting the same token are serialised by the database. The
 * second sees the first's `used_at` and is judged against the grace window.
 *
 * A token that was already used outside the grace window is a replay: either
 * the legitimate client or a thief holds a stale copy, and there is no telling
 * which, so the whole family is revoked and the user signs in again. That
 * revoke has to commit, which is why it is returned as a result rather than
 * thrown from inside the transaction.
 *
 * Resolves { familyId, tokenId, dek, refreshToken, refreshExpiresAt }.
 */
export const Rotate = async ({
  refreshToken,
  refreshTtlSeconds,
  lifetimesFor,
}) => {
  if (typeof refreshToken !== "string" || !refreshToken)
    throw invalidGrant("not_found");

  const tokenHash = crypto.hashRefreshToken(refreshToken);
  const now = new Date();

  const outcome = await models.sequelize.transaction(async (transaction) => {
    const row = await models.McpRefreshTokens.findOne({
      where: { token_hash: tokenHash },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!row) return { invalid: true, reason: "not_found" };

    const family = await models.McpTokenFamilies.findByPk(row.family_id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!family) return { invalid: true, reason: "not_found" };
    const familyTokenId = family.token_id;
    if (family.revoked_at) {
      return {
        invalid: true,
        tokenId: familyTokenId,
        reason:
          family.revoked_reason === "refresh_token_reuse" ? "reused" : "revoked",
      };
    }
    if (row.expires_at <= now) {
      return { invalid: true, tokenId: familyTokenId, reason: "expired" };
    }

    if (row.used_at) {
      const sinceUse = (now.getTime() - row.used_at.getTime()) / 1000;
      if (sinceUse > REFRESH_REUSE_GRACE_SECONDS) {
        await family.update(
          { revoked_at: now, revoked_reason: "refresh_token_reuse" },
          { transaction },
        );
        return { invalid: true, tokenId: familyTokenId, reason: "reused" };
      }
    } else {
      await row.update({ used_at: now }, { transaction });
    }

    // A token that no longer opens its DEK (MCP_REFRESH_TOKEN_SALT changed) can
    // never work again, so the client is told to sign in rather than to retry.
    let dek;
    try {
      dek = crypto.unwrapDekForRefreshToken(row.wrapped_dek, refreshToken);
    } catch (err) {
      console.error(new Date().toISOString(), "Refresh unwrap:", err?.message);
      return { invalid: true };
    }
    const nextToken = crypto.generateRefreshToken();

    // The lifetimes depend on the environment the sign-in belongs to, which
    // is only known once the family is found. `lifetimesFor` (cached, and
    // never throws for a missing override) supplies both; otherwise the
    // caller's single refresh TTL is used as before.
    let refreshTtl = refreshTtlSeconds;
    let accessTtlSeconds;
    if (typeof lifetimesFor === "function") {
      const tokenRow = await models.UserTokens.findByPk(family.token_id, {
        attributes: ["env_id"],
        transaction,
      });
      const lifetimes = await lifetimesFor(tokenRow?.env_id ?? null);
      refreshTtl = lifetimes.refreshTtlSeconds;
      accessTtlSeconds = lifetimes.accessTtlSeconds;
    }
    const expiresAt = expiryFrom(now, refreshTtl);

    await models.McpRefreshTokens.create(
      {
        family_id: family.id,
        token_hash: crypto.hashRefreshToken(nextToken),
        wrapped_dek: crypto.wrapDekForRefreshToken(dek, nextToken),
        expires_at: expiresAt,
        created_at: now,
      },
      { transaction },
    );
    await family.update({ last_rotated_at: now }, { transaction });
    await stampTokenExpiry(family.token_id, expiresAt, transaction);

    return {
      familyId: family.id,
      tokenId: family.token_id,
      dek,
      refreshToken: nextToken,
      refreshExpiresAt: expiresAt,
      accessTtlSeconds,
    };
  });

  if (outcome.invalid) throw invalidGrant(outcome.reason, outcome.tokenId);
  return outcome;
};

/**
 * The token a refresh token belongs to, read without changing anything, so a
 * sign-out (/oauth/revoke) can be attributed. Null when it is unknown.
 */
export const FindTokenIdByRefreshToken = async (refreshToken) => {
  if (typeof refreshToken !== "string" || !refreshToken) return null;
  const row = await models.McpRefreshTokens.findOne({
    attributes: ["family_id"],
    where: { token_hash: crypto.hashRefreshToken(refreshToken) },
  });
  if (!row) return null;
  const family = await models.McpTokenFamilies.findByPk(row.family_id, {
    attributes: ["token_id"],
  });
  return family?.token_id || null;
};

/**
 * The stored facts about a token's sign-ins, newest first, for the Sessions
 * page (src/utils/sessionDetails.js turns them into what is shown).
 *
 * Metadata only: no token, no hash, no wrapped key is selected. client_id and
 * last_used_at are columns the model deliberately does not declare (see
 * models/mcp_token_families.js), so this is plain SQL, and it degrades to the
 * columns every database has when those migrations have not run yet, rather
 * than failing the whole popup.
 */
export const GetSessions = async (tokenId, { limit = 5 } = {}) => {
  if (!tokenId) return [];

  const latestRefresh = `
    LEFT JOIN LATERAL (
      SELECT r.created_at, r.expires_at
        FROM mcp_refresh_tokens r
       WHERE r.family_id = f.id
       ORDER BY r.created_at DESC
       LIMIT 1
    ) lr ON TRUE`;
  const refreshCount = `(SELECT COUNT(*)::int FROM mcp_refresh_tokens r WHERE r.family_id = f.id)`;

  const run = (sql) =>
    models.sequelize.query(sql, {
      replacements: { tokenId, limit },
      type: models.Sequelize.QueryTypes.SELECT,
    });

  try {
    return await run(`
      SELECT f.created_at, f.last_rotated_at, f.last_used_at, f.revoked_at,
             f.revoked_reason, f.client_id, c.client_name,
             ${refreshCount} AS refresh_count,
             lr.created_at AS refresh_issued_at, lr.expires_at AS refresh_expires_at
        FROM mcp_token_families f
        LEFT JOIN oauth_clients c ON c.id = f.client_id
        ${latestRefresh}
       WHERE f.token_id = :tokenId
       ORDER BY f.created_at DESC
       LIMIT :limit`);
  } catch (err) {
    console.warn(
      new Date().toISOString(),
      `[mcp-tokens] sign-in details without client and last-used (migrations not run?): ${err?.message || err}`,
    );
    return run(`
      SELECT f.created_at, f.last_rotated_at, f.revoked_at, f.revoked_reason,
             ${refreshCount} AS refresh_count,
             lr.created_at AS refresh_issued_at, lr.expires_at AS refresh_expires_at
        FROM mcp_token_families f
        ${latestRefresh}
       WHERE f.token_id = :tokenId
       ORDER BY f.created_at DESC
       LIMIT :limit`);
  }
};

/**
 * The name a token's connector registered under at /oauth/register ("Claude"),
 * or null when it signed in without a registered client. Labels sign-in rows in
 * the activity log, whose user-agent is a generic HTTP library. client_id is a
 * column the model does not declare, so this is plain SQL and gives up quietly
 * (null) when that migration has not run.
 */
export const GetClientName = async (tokenId) => {
  if (!tokenId) return null;
  try {
    const [row] = await models.sequelize.query(
      `SELECT c.client_name
         FROM mcp_token_families f
         JOIN oauth_clients c ON c.id = f.client_id
        WHERE f.token_id = :tokenId
        ORDER BY f.created_at DESC
        LIMIT 1`,
      { replacements: { tokenId }, type: models.Sequelize.QueryTypes.SELECT },
    );
    return row?.client_name || null;
  } catch {
    return null;
  }
};

/** Whether a family may still be used. False for unknown and revoked ones. */
export const IsFamilyActive = async (familyId) => {
  if (!familyId) return false;
  const family = await models.McpTokenFamilies.findByPk(familyId, {
    attributes: ["id", "revoked_at"],
  });
  return !!family && !family.revoked_at;
};

const revokeWhere = async (where, reason) => {
  const [affected] = await models.McpTokenFamilies.update(
    { revoked_at: new Date(), revoked_reason: reason },
    { where: { ...where, revoked_at: null } },
  );
  return affected;
};

/** RFC 7009: revoke the family a refresh token belongs to. Unknown is a no-op. */
export const RevokeByRefreshToken = async (refreshToken) => {
  if (typeof refreshToken !== "string" || !refreshToken) return 0;
  const row = await models.McpRefreshTokens.findOne({
    attributes: ["family_id"],
    where: { token_hash: crypto.hashRefreshToken(refreshToken) },
  });
  return row ? revokeWhere({ id: row.family_id }, "client_revoked") : 0;
};

/**
 * RFC 7009: revoke by family id, for a client that presents its (possibly
 * expired) ACCESS token instead of its refresh token. The caller has already
 * verified the token's signature, which is what vouches for the family id.
 */
export const RevokeFamily = async (familyId, reason = "client_revoked") =>
  familyId ? revokeWhere({ id: familyId }, reason) : 0;

/** Revoke every live MCP sign-in a registered OAuth client holds (admin action). */
export const RevokeByClient = async (clientId, reason = "admin_disconnected") => {
  if (!clientId) return 0;
  const [, meta] = await models.sequelize.query(
    `UPDATE mcp_token_families
        SET revoked_at = NOW(), revoked_reason = :reason
      WHERE client_id = :clientId AND revoked_at IS NULL`,
    { replacements: { clientId, reason } },
  );
  return meta?.rowCount ?? 0;
};

/**
 * Note that an access token of this sign-in was just used at /mcp. This is
 * what lets the admin console tell a client that is being used from one that
 * has gone quiet (or was disconnected on its own side without telling us).
 *
 * Built never to hurt the request that triggers it: fire-and-forget, written
 * at most once per TOUCH_EVERY_MS per sign-in (so a busy client costs one
 * small UPDATE a minute), and any failure is swallowed. If the column's
 * migration has not run, the first failure switches tracking off for this
 * process instead of failing on every request.
 */
const TOUCH_EVERY_MS = 60 * 1000;
const lastTouched = new Map();
let touchDisabled = false;

export const TouchFamily = (familyId) => {
  if (touchDisabled || !familyId) return;

  const now = Date.now();
  const last = lastTouched.get(familyId);
  if (last && now - last < TOUCH_EVERY_MS) return;
  lastTouched.set(familyId, now);

  // Bounded: forget the oldest entries rather than grow with every sign-in.
  if (lastTouched.size > 5000) {
    let drop = 1000;
    for (const key of lastTouched.keys()) {
      lastTouched.delete(key);
      if (--drop <= 0) break;
    }
  }

  Promise.resolve(
    models.sequelize.query(
      "UPDATE mcp_token_families SET last_used_at = NOW() WHERE id = :familyId",
      { replacements: { familyId } },
    ),
  ).catch((err) => {
    if ((err?.original?.code || err?.parent?.code) === "42703") {
      touchDisabled = true; // column missing: the migration has not run yet
      console.warn(
        new Date().toISOString(),
        "[mcp-tokens] last_used_at column missing; usage tracking is off until the migration runs and the process restarts",
      );
    } else {
      console.warn(
        new Date().toISOString(),
        `[mcp-tokens] could not record use of sign-in ${familyId}: ${err?.message || err}`,
      );
    }
  });
};

/** Revoke every MCP sign-in behind a token row (admin action). */
export const RevokeByTokenId = (tokenId, reason = "admin_revoked") =>
  revokeWhere({ token_id: tokenId }, reason);

/** Housekeeping: drop refresh tokens that expired more than a day ago. */
export const PurgeExpired = async () => {
  const { Op } = models.Sequelize;
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  return models.McpRefreshTokens.destroy({
    where: { expires_at: { [Op.lt]: cutoff } },
  });
};
