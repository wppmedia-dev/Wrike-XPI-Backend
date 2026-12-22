import { ActivityLog, Tokens, WrikeCredentials } from "../../../controllers";
import { retentionDays } from "../../../utils/activityLog";
import { toCsv } from "../../../utils/csv";
import { isFullReference } from "../../../utils/notSignedIn";
import { ACTIVITY_CSV_COLUMNS, toCsvRow } from "../../../utils/activityCsv";
import {
  isEnvironmentInScope,
  scopedEnvironmentIdsFor,
} from "../../../utils/portalScope";
import {
  ListSchema,
  SummarySchema,
  ExportSchema,
  GroupsSchema,
} from "../../admin/activity/schema";
import {
  verifyPortalJWT,
  requirePasswordChanged,
  requirePortalPermission,
} from "../../../middlewares/portalAuth";

/**
 * Read-only portal API over the API/MCP call activity log — the same data
 * src/routes/admin/activity/index.js exposes to the super-admin console,
 * gated here behind the "activity_logs" portal-permission module instead of
 * verifyAdminJWT (src/utils/portalPermissionCatalog.js declares it
 * read-only, so there is no write route to mirror).
 *
 * Row-level scoping: unlike the admin console (which can see every
 * environment), a portal user may only query env_id values they actually
 * own — the same ownership check src/routes/portal/environments/handlers/
 * getEnvironments.js applies (admin-role portal users see everything,
 * matching GetMyEnvironments there). Without this, activity_logs:read would
 * let a portal user read another tenant's log rows just by passing a
 * different env_id.
 */
/**
 * The value that matches no row, for "you asked for something outside your
 * scope".
 *
 * It has to be a well-formed UUID: env_id and token_id are UUID columns, so a
 * readable string like "__none__" is not castable by Postgres and fails the
 * query outright (22P02) instead of quietly matching nothing. The nil UUID is
 * the one value no row can legitimately carry.
 */
const NO_MATCH_UUID = "00000000-0000-0000-0000-000000000000";

/**
 * The portal's CSV export is capped at a one-week date range — the "/"
 * list route below has no such limit, same as the admin console
 * (src/routes/admin/activity/index.js). Export is the one that pulls every
 * matching row in a single response rather than a page at a time, so it's
 * the one whose date span actually needs bounding; the console already
 * clamps the export inputs to this (frontend/src/pages/PortalActivityPage.tsx),
 * but that is a UI convenience, not enforcement — a caller hitting this
 * route directly could otherwise export an unbounded range.
 */
const MAX_RANGE_DAYS = 7;
const MAX_RANGE_MS = MAX_RANGE_DAYS * 24 * 60 * 60 * 1000;

/**
 * Throws when `from`/`to` are both given and span more than MAX_RANGE_DAYS.
 * Either end alone (an open-ended range) is left alone — the cap is on the
 * width of an explicit window, not on how far back a single bound can reach,
 * which the server's own row limit and retention window already bound.
 */
const assertRangeWithinLimit = (from, to) => {
  if (!from || !to) return;
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return;
  if (toMs - fromMs > MAX_RANGE_MS) {
    const err = new Error(
      `The date range can span at most ${MAX_RANGE_DAYS} days.`,
    );
    err.statusCode = 400;
    throw err;
  }
};

export const portalActivityRoute = (fastify, opts, done) => {
  const guard = {
    preHandler: [
      verifyPortalJWT,
      requirePasswordChanged,
      requirePortalPermission("activity_logs", "read"),
    ],
  };

  const fail = (reply, err) =>
    reply.code(err?.statusCode || 400).send({
      success: false,
      message: err?.message || err || "Request failed",
    });

  /**
   * Resolves the env_id list this portalUser may query. Admin-role portal
   * users are unrestricted (null = "no filter", same meaning ActivityLog.List
   * /Summary already give an absent envId). Everyone else is restricted to
   * their own environments — a requested env_id outside that set is dropped
   * rather than honoured, so the caller silently gets "no rows" instead of
   * someone else's data. With no env_id requested the result is the array of
   * every environment mapped to them.
   */
  const resolveAllowedEnvId = async (portalUser, requestedEnvId) => {
    if (portalUser.role === "admin") return requestedEnvId;

    const owned = await WrikeCredentials.GetByOwnerId(portalUser.id);
    const ownedIds = new Set((owned || []).map((env) => env.id));

    if (requestedEnvId) {
      return ownedIds.has(requestedEnvId) ? requestedEnvId : NO_MATCH_UUID;
    }
    // No env_id requested: span every environment mapped to this user, as
    // an IN list (a Sequelize array value), and nothing beyond them. Falling
    // back to a single environment made a user with several mappings see an
    // empty log whenever that one had no traffic. The sentinel still stands
    // in when they own none, so "no environments" matches nothing rather
    // than dropping the filter.
    return ownedIds.size ? [...ownedIds] : NO_MATCH_UUID;
  };

  /**
   * The same rule for a token filter, which the API Tokens page's "Activity
   * logs" action sends. A token outside the caller's environments matches
   * nothing rather than being reported as forbidden, using the same sentinel
   * the environment filter above uses, so the screen shows an empty log
   * instead of confirming that another tenant's token exists.
   *
   * The token's own environment comes back with it, because a non-admin's
   * default environment is their first one: without this, filtering to a token
   * that lives in their second environment would return nothing and look like
   * the token had never been used.
   */
  const resolveAllowedTokenFilter = async (
    portalUser,
    requestedTokenId,
    requestedEnvId,
  ) => {
    if (!requestedTokenId) return { tokenId: undefined, envId: requestedEnvId };

    const record = await Tokens.GetRecord(requestedTokenId);
    if (!record) return { tokenId: NO_MATCH_UUID, envId: requestedEnvId };
    if (portalUser.role === "admin") {
      return { tokenId: requestedTokenId, envId: requestedEnvId };
    }

    const envIds = await scopedEnvironmentIdsFor(portalUser);
    if (!isEnvironmentInScope(envIds, record.env_id)) {
      return { tokenId: NO_MATCH_UUID, envId: requestedEnvId };
    }

    return {
      tokenId: requestedTokenId,
      envId: requestedEnvId || record.env_id,
    };
  };

  fastify.get("/config", guard, async (req, reply) =>
    reply
      .code(200)
      .send({ success: true, data: { retention_days: retentionDays() } }),
  );

  fastify.get(
    "/summary",
    { ...SummarySchema, ...guard },
    async (req, reply) => {
      try {
        const envId = await resolveAllowedEnvId(
          req.portalUser,
          req.query.env_id,
        );
        const tokenFilter = await resolveAllowedTokenFilter(
          req.portalUser,
          req.query.token_id,
          envId,
        );
        const data = await ActivityLog.Summary({
          envId: tokenFilter.envId,
          tokenId: tokenFilter.tokenId,
          // Narrows further, on top of the environment scope above: only rows
          // that are both in the user's environments and from this client.
          oauthClientId: req.query.oauth_client_id,
          since: req.query.since,
        });
        return reply.code(200).send({ success: true, data });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  // Repeated rejections, grouped. Scoped by the same two resolvers as the list,
  // so a user can only ever group calls aimed at their own environments: the
  // general MCP address (no environment) is never part of anyone's groups.
  fastify.get("/groups", { ...GroupsSchema, ...guard }, async (req, reply) => {
    try {
      const envId = await resolveAllowedEnvId(req.portalUser, req.query.env_id);
      const tokenFilter = await resolveAllowedTokenFilter(
        req.portalUser,
        req.query.token_id,
        envId,
      );
      const data = await ActivityLog.Groups({
        envId: tokenFilter.envId,
        tokenId: tokenFilter.tokenId,
        oauthClientId: req.query.oauth_client_id,
        search: req.query.search,
        agent: req.query.agent,
        from: req.query.from,
        to: req.query.to,
        groupBy: req.query.group_by ? req.query.group_by.split(",") : undefined,
      });
      return reply.code(200).send({ success: true, data });
    } catch (err) {
      return fail(reply, err);
    }
  });

  fastify.get("/", { ...ListSchema, ...guard }, async (req, reply) => {
    try {
      const {
        search,
        surface,
        allowed,
        signed_in,
        failed,
        ip_range,
        agent,
        from,
        to,
        limit,
        offset,
      } = req.query;
      const envId = await resolveAllowedEnvId(req.portalUser, req.query.env_id);
      const tokenFilter = await resolveAllowedTokenFilter(
        req.portalUser,
        req.query.token_id,
        envId,
      );

      const data = await ActivityLog.List({
        envId: tokenFilter.envId,
        tokenId: tokenFilter.tokenId,
        oauthClientId: req.query.oauth_client_id,
        search,
        surface,
        allowed: allowed === undefined ? undefined : allowed === "true",
        signedIn: signed_in === undefined ? undefined : signed_in === "true",
        failed: failed === "true",
        ipRange: ip_range,
        agent,
        from,
        to,
        limit,
        offset,
      });

      // Calls that never signed in can carry no environment at all (the
      // general MCP address, the early sign-in steps), so the environment
      // scope above cannot show them. A user who holds the full reference from
      // their own error message may look that one call up. Only for a
      // non-admin whose scoped search found nothing: admins already see it.
      if (
        req.portalUser.role !== "admin" &&
        !data.rows.length &&
        !offset &&
        isFullReference(search)
      ) {
        const own = await ActivityLog.FindPreAuthByReference(search);
        if (own) {
          data.rows = [own];
          data.total = 1;
        }
      }

      return reply.code(200).send({ success: true, data });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Same filters and the same row-level scoping as the list above, minus
  // pagination — "export everything that matches", capped server-side
  // (ActivityLog.ExportRows) rather than trusting the caller.
  fastify.get(
    "/export",
    { ...ExportSchema, ...guard },
    async (req, reply) => {
      try {
        const {
          search,
          surface,
          allowed,
          signed_in,
          failed,
          ip_range,
          agent,
          from,
          to,
        } = req.query;
        assertRangeWithinLimit(from, to);
        const envId = await resolveAllowedEnvId(req.portalUser, req.query.env_id);
        const tokenFilter = await resolveAllowedTokenFilter(
          req.portalUser,
          req.query.token_id,
          envId,
        );

        const rows = await ActivityLog.ExportRows({
          envId: tokenFilter.envId,
          tokenId: tokenFilter.tokenId,
          oauthClientId: req.query.oauth_client_id,
          search,
          surface,
          allowed: allowed === undefined ? undefined : allowed === "true",
          signedIn: signed_in === undefined ? undefined : signed_in === "true",
        failed: failed === "true",
        ipRange: ip_range,
          agent,
          from,
          to,
        });

        const csv = toCsv(rows.map(toCsvRow), ACTIVITY_CSV_COLUMNS);
        const stamp = new Date().toISOString().slice(0, 10);

        return reply
          .code(200)
          .header("Content-Type", "text/csv; charset=utf-8")
          .header(
            "Content-Disposition",
            `attachment; filename="activity-log-${stamp}.csv"`,
          )
          .send(csv);
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  done();
};

export default portalActivityRoute;
