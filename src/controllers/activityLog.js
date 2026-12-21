import models from "../../models";
import {
  agentIdentityOf,
  agentFilterClause,
  clientInfoNameOf,
} from "../utils/agentIdentity";
import {
  NOT_SIGNED_IN_CODES,
  OAUTH_CATEGORY,
  isFullReference,
} from "../utils/notSignedIn";
import { buildResponseSnapshot } from "../utils/capture";

const { Op } = models.Sequelize;

/**
 * Adds the derived client label to a row already shaped by `.get({ plain:
 * true })`. Computed here rather than stored on write, because the
 * detection rules (src/utils/agentIdentity.js) are meant to improve over
 * time as new clients show up — a stored value would go stale the moment a
 * pattern changes, while a derived one is always read with today's rules.
 */
const withAgent = (row) => ({
  ...row,
  client: agentIdentityOf(row).label,
  // The name the client gave in its `initialize` call (e.g. McpToolsListClient),
  // for the row details. Null when the request was not an initialize.
  client_info_name: clientInfoNameOf(row),
  // False for a call refused before any sign-in was proven.
  signed_in: !NOT_SIGNED_IN_CODES.includes(row.code),
});

/**
 * API/MCP call activity log — storage only. Written on essentially every
 * authenticated request, so every query here stays index-backed and cheap;
 * policy (what gets logged, retention) lives in src/utils/activityLog.js.
 */

const ROW_ATTRS = [
  "id",
  "env_id",
  "environment_name",
  "token_id",
  "surface",
  "actor_email",
  "action",
  "resource",
  "method",
  "allowed",
  "code",
  "status_code",
  "ip",
  "category",
  "mcp_tool",
  "reference_id",
  "reason",
  "request_payload",
  "response_payload",
  "created_at",
];

export const Record = async (entry) => {
  return models.ApiActivityLogs.create({
    env_id: entry.envId || null,
    environment_name: entry.environmentName || null,
    token_id: entry.tokenId || null,
    surface: entry.surface,
    actor_email: entry.actorEmail || null,
    action: entry.action || null,
    resource: entry.resource,
    method: entry.method || null,
    allowed: !!entry.allowed,
    code: entry.code || null,
    status_code: entry.statusCode ?? null,
    ip: entry.ip || null,
    category: entry.category || null,
    reference_id: entry.referenceId || null,
    reason: entry.reason ? String(entry.reason).slice(0, 64) : null,
    request_payload: entry.requestPayload || null,
    response_payload: entry.responsePayload || null,
  });
};

/**
 * Fill in the MCP tool(s) a request called, on the row that request already
 * wrote — plus the outcome, when a tool call was refused.
 *
 * An update rather than a second row, because the request row is the unit
 * everything else here counts (the retention sweep, the console's totals, the
 * filters): adding a row per tool call would double the log for one visible
 * call. The exception is the outcome. The request row is written before the
 * tool call happens, so it records "the connection was authorised" — and a
 * refused tool call would otherwise sit behind a green row. When one was
 * refused, that is what the row now says.
 *
 * Never throws: the row exists and is correct without this, and an agent's
 * call must not fail because the log could not be annotated.
 *
 * `referenceId` is set only when a tool call was refused: the refusal is the
 * error response on this surface, and the row is where the reference the agent
 * was given has to end up (see src/mcp/tools/permission.js).
 */
export const SetMcpTools = async (
  id,
  { tool, code, referenceId, failure } = {},
) => {
  if (!id || !tool) return null;

  const patch = { mcp_tool: String(tool).slice(0, 255) };
  // The tool ran and failed (not refused): the request row was written as 200
  // before the call, so record the real status and the message, as the REST
  // path does for its 4xx/5xx rows. `allowed` stays as it is.
  if (failure?.statusCode >= 400) {
    patch.status_code = failure.statusCode;
    patch.response_payload = buildResponseSnapshot(failure.statusCode, {
      success: false,
      message: failure.message,
    });
  }
  if (code) {
    patch.allowed = false;
    patch.code = code;
  }
  if (referenceId) patch.reference_id = String(referenceId).slice(0, 32);

  try {
    return await models.ApiActivityLogs.update(patch, { where: { id } });
  } catch (err) {
    console.error(
      new Date().toISOString(),
      "[activity-log] could not record the MCP tool on row",
      id,
      err?.message || err,
    );
    return null;
  }
};

/**
 * The created_at bounds for a from/to filter. A bare "YYYY-MM-DD" `to` means
 * the whole of that day, so it runs to the end of it instead of stopping at
 * midnight and dropping every row from that day.
 */
const createdAtRange = (from, to) => {
  const range = {};
  if (from) range[Op.gte] = new Date(from);
  if (to) {
    const end = new Date(to);
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(to).trim()))
      end.setUTCHours(23, 59, 59, 999);
    range[Op.lte] = end;
  }
  return range;
};

/**
 * Limit a query to the calls made with sign-ins that came from one registered
 * OAuth client. An activity row records the token that made the call, not the
 * client, and a client's sign-ins are recorded in mcp_token_families
 * (client_id -> token_id), so the filter goes through that table. Only
 * sign-ins made after connection tracking was added can be attributed.
 *
 * `clientId` is validated as a UUID by the route schema, and is escaped here
 * as well because it is placed into a literal sub-select.
 */
const withOAuthClient = (where, clientId) => {
  if (!clientId) return;
  where[Op.and] = [
    ...(where[Op.and] || []),
    {
      token_id: {
        [Op.in]: models.sequelize.literal(
          `(SELECT token_id FROM mcp_token_families WHERE client_id = ${models.sequelize.escape(clientId)})`,
        ),
      },
    },
  ];
};

/**
 * "Not signed in": the calls refused before any sign-in was proven (no token,
 * or a token that was refused). `signedIn === false` keeps only those;
 * `true` keeps everything else; undefined applies no filter.
 */
const withSignedIn = (where, signedIn) => {
  if (signedIn === undefined || signedIn === null) return;
  where[Op.and] = [
    ...(where[Op.and] || []),
    signedIn
      ? { [Op.or]: [{ code: null }, { code: { [Op.notIn]: NOT_SIGNED_IN_CODES } }] }
      : { code: { [Op.in]: NOT_SIGNED_IN_CODES } },
  ];
};

/**
 * One call's pre-sign-in row, looked up by its FULL reference, for a user who
 * does not own the environment (or the row has none).
 *
 * Only rows that are about a sign-in that never completed qualify: no
 * environment recorded, and either refused for lack of a valid token or a
 * /oauth step. Nothing else is reachable this way, and only these fields come
 * back: time, result, reason and client. No IP, no email, no payloads, no
 * environment: the caller holds the reference from their own error message and
 * is owed an explanation of that one call, not a view of anyone's activity.
 */
export const FindPreAuthByReference = async (reference) => {
  const ref = String(reference || "").trim().toUpperCase();
  if (!isFullReference(ref)) return null;

  const row = await models.ApiActivityLogs.findOne({
    attributes: [
      "id",
      "surface",
      "action",
      "allowed",
      "code",
      "reason",
      "status_code",
      "category",
      "reference_id",
      "request_payload",
      "created_at",
    ],
    where: {
      reference_id: ref,
      env_id: null,
      [Op.or]: [
        { code: { [Op.in]: NOT_SIGNED_IN_CODES } },
        { category: OAUTH_CATEGORY },
      ],
    },
  });
  if (!row) return null;

  const plain = row.get({ plain: true });
  return {
    id: plain.id,
    env_id: null,
    environment_name: null,
    token_id: null,
    surface: plain.surface,
    actor_email: null,
    action: plain.action,
    resource: "",
    method: null,
    allowed: plain.allowed,
    code: plain.code,
    reason: plain.reason,
    status_code: plain.status_code,
    ip: null,
    category: plain.category,
    mcp_tool: null,
    reference_id: plain.reference_id,
    request_payload: null,
    response_payload: null,
    created_at: plain.created_at,
    client: agentIdentityOf(plain).label,
    client_info_name: null,
    signed_in: !NOT_SIGNED_IN_CODES.includes(plain.code),
  };
};

/**
 * Paginated, filtered listing for the admin console. `limit` is capped hard
 * (this table can get large fast) rather than trusting the caller.
 */
export const List = async ({
  envId,
  tokenId,
  oauthClientId,
  search,
  surface,
  allowed,
  signedIn,
  agent,
  from,
  to,
  limit = 50,
  offset = 0,
} = {}) => {
  const where = {};
  if (envId) where.env_id = envId;
  // Exact match, not a like: a token id is a UUID, and "show me everything
  // this token did" means that token, not anything whose id contains it.
  if (tokenId) where.token_id = tokenId;
  withOAuthClient(where, oauthClientId);
  // One box, several columns. The consoles have a single search field, and
  // what gets typed into it is whatever the person already has in hand: the
  // caller's email, or the reference id out of an error message. Both are
  // matched as substrings, case-insensitively, so "XPI-8ZTJ" is enough —
  // the point of a reference that gets read out loud is that half of it
  // should still find the row.
  if (search) {
    const term = `%${String(search).trim().toLowerCase()}%`;
    where[Op.or] = [
      { actor_email: { [Op.iLike]: term } },
      { reference_id: { [Op.iLike]: term } },
      { reason: { [Op.iLike]: term } },
    ];
  }
  if (surface) where.surface = surface;
  if (allowed !== undefined && allowed !== null) where.allowed = allowed;
  withSignedIn(where, signedIn);
  if (from || to) where.created_at = createdAtRange(from, to);
  // Derived from the stored User-Agent header, not its own column — see
  // src/utils/agentIdentity.js for why (no MCP client-info handshake is
  // captured anywhere in this codebase, so the HTTP header is what there is).
  // Kept in its own Op.and entry rather than merged into `where` directly:
  // the search clause above already owns the top-level Op.or key, and a
  // second assignment to the same Symbol key would silently replace it
  // instead of combining with it.
  if (agent) {
    const clause = agentFilterClause(agent, { Op });
    if (clause) where[Op.and] = [...(where[Op.and] || []), clause];
  }

  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

  const { rows, count } = await models.ApiActivityLogs.findAndCountAll({
    attributes: ROW_ATTRS,
    where,
    order: [["created_at", "DESC"]],
    limit: safeLimit,
    offset: safeOffset,
  });

  return {
    rows: rows.map((r) => withAgent(r.get({ plain: true }))),
    total: count,
    limit: safeLimit,
    offset: safeOffset,
  };
};

/**
 * The full filtered set, for CSV export — same filters as `List` but with no
 * page: pagination is a table-reading concern, and an export is "everything
 * that matches", not "whatever page I'm looking at". Capped at EXPORT_MAX
 * rows so one export can't try to pull the whole table into memory; a filter
 * narrow enough to export usefully (a day, an environment, a token) will
 * never get near that cap.
 */
const EXPORT_MAX = 20000;

export const ExportRows = async ({
  envId,
  tokenId,
  oauthClientId,
  search,
  surface,
  allowed,
  signedIn,
  agent,
  from,
  to,
} = {}) => {
  const where = {};
  if (envId) where.env_id = envId;
  if (tokenId) where.token_id = tokenId;
  withOAuthClient(where, oauthClientId);
  if (search) {
    const term = `%${String(search).trim().toLowerCase()}%`;
    where[Op.or] = [
      { actor_email: { [Op.iLike]: term } },
      { reference_id: { [Op.iLike]: term } },
      { reason: { [Op.iLike]: term } },
    ];
  }
  if (surface) where.surface = surface;
  if (allowed !== undefined && allowed !== null) where.allowed = allowed;
  withSignedIn(where, signedIn);
  if (from || to) where.created_at = createdAtRange(from, to);
  if (agent) {
    const clause = agentFilterClause(agent, { Op });
    if (clause) where[Op.and] = [...(where[Op.and] || []), clause];
  }

  const rows = await models.ApiActivityLogs.findAll({
    attributes: ROW_ATTRS,
    where,
    order: [["created_at", "DESC"]],
    limit: EXPORT_MAX,
  });

  return rows.map((r) => withAgent(r.get({ plain: true })));
};

/** Quick counts for the console's summary strip. */
export const Summary = async ({ envId, tokenId, oauthClientId, since } = {}) => {
  const where = {};
  if (envId) where.env_id = envId;
  if (tokenId) where.token_id = tokenId;
  withOAuthClient(where, oauthClientId);
  if (since) where.created_at = { [Op.gte]: new Date(since) };

  const [total, denied] = await Promise.all([
    models.ApiActivityLogs.count({ where }),
    models.ApiActivityLogs.count({ where: { ...where, allowed: false } }),
  ]);

  return { total, denied, allowed: total - denied };
};

/** Hard-deletes rows older than `cutoff`. Used by the retention sweep. */
export const DeleteOlderThan = async (cutoff) => {
  return models.ApiActivityLogs.destroy({
    where: { created_at: { [Op.lt]: cutoff } },
  });
};
