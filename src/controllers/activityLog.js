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
import {
  ipRangeOf,
  ipRangeLikePatterns,
  isIpv6Range,
} from "../utils/ipRange";
import { buildResponseSnapshot } from "../utils/capture";

const { Op } = models.Sequelize;

/**
 * Adds the derived client label to a row already shaped by `.get({ plain:
 * true })`. Computed here rather than stored on write, because the
 * detection rules (src/utils/agentIdentity.js) are meant to improve over
 * time as new clients show up — a stored value would go stale the moment a
 * pattern changes, while a derived one is always read with today's rules.
 */
const isSignedIn = (row) =>
  !NOT_SIGNED_IN_CODES.includes(row.code) &&
  !(row.category === OAUTH_CATEGORY && row.allowed === false);

const isFailed = (row) => row.allowed === true && (row.status_code ?? 0) >= 400;

const withAgent = (row) => ({
  ...row,
  client: agentIdentityOf(row).label,
  // The name the client gave in its `initialize` call (e.g. McpToolsListClient),
  // for the row details. Null when the request was not an initialize.
  client_info_name: clientInfoNameOf(row),
  // False for a call refused before any sign-in was proven, and for a
  // sign-in step (under /oauth) that did not complete.
  signed_in: isSignedIn(row),
  // Permitted, but the tool or request then failed (an error status).
  failed: isFailed(row),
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
  // Not signed in = refused for lack of a valid token, or a sign-in step that
  // did not complete (an /oauth row that was refused).
  const notSignedIn = {
    [Op.or]: [
      { code: { [Op.in]: NOT_SIGNED_IN_CODES } },
      { [Op.and]: [{ category: OAUTH_CATEGORY }, { allowed: false }] },
    ],
  };
  where[Op.and] = [
    ...(where[Op.and] || []),
    signedIn ? { [Op.not]: notSignedIn } : notSignedIn,
  ];
};

// The most distinct IPv6 addresses looked at when filtering by an IPv6 range.
const IPV6_SCAN_MAX = 5000;

/**
 * Keep only calls from one IP range (what a group's "IP range" names). A value
 * that is not a range this app writes is ignored rather than turned into a wrong
 * match.
 *
 * IPv4 /24 is a text prefix. IPv6 cannot be: an address is stored in whatever
 * compressed form the socket reported ("2001:db8::1" and "2001:db8:0:0:0:0:0:1"
 * are one address), so a prefix misses some of a /64. Instead the distinct IPv6
 * addresses already narrowed by the other filters are read, the ones that fall in
 * the range are picked in code (the same ipRangeOf the groups use, so a group and
 * its "View calls" can never disagree), and the query is limited to those. Async,
 * and called last, so the other filters have already narrowed that scan.
 */
const withIpRange = async (where, ipRange) => {
  const patterns = ipRangeLikePatterns(ipRange);
  if (patterns) {
    where[Op.and] = [
      ...(where[Op.and] || []),
      { [Op.or]: patterns.map((pattern) => ({ ip: { [Op.like]: pattern } })) },
    ];
    return;
  }
  if (!isIpv6Range(ipRange)) return;

  const { fn, col, literal } = models.sequelize;
  const found = await models.ApiActivityLogs.findAll({
    attributes: [[fn("DISTINCT", col("ip")), "ip"]],
    where: { ...where, ip: { [Op.like]: "%:%" } },
    limit: IPV6_SCAN_MAX,
    raw: true,
  });
  const inRange = found.map((r) => r.ip).filter((ip) => ipRangeOf(ip) === ipRange);

  where[Op.and] = [
    ...(where[Op.and] || []),
    // No address in that range: match nothing, rather than everything.
    inRange.length ? { ip: { [Op.in]: inRange } } : literal("FALSE"),
  ];
};

/**
 * "Failed": the call was permitted but then failed, so it is allowed and has an
 * error status (a tool that errored, a Wrike error). Without this such rows only
 * show up under Allowed.
 */
const withFailed = (where, failed) => {
  if (!failed) return;
  where[Op.and] = [
    ...(where[Op.and] || []),
    { allowed: true },
    { status_code: { [Op.gte]: 400 } },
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
    signed_in: isSignedIn(plain),
    failed: false,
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
  failed,
  ipRange,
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
  withFailed(where, failed);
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

  await withIpRange(where, ipRange);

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
  failed,
  ipRange,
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
  withFailed(where, failed);
  if (from || to) where.created_at = createdAtRange(from, to);
  if (agent) {
    const clause = agentFilterClause(agent, { Op });
    if (clause) where[Op.and] = [...(where[Op.and] || []), clause];
  }

  await withIpRange(where, ipRange);

  const rows = await models.ApiActivityLogs.findAll({
    attributes: ROW_ATTRS,
    where,
    order: [["created_at", "DESC"]],
    limit: EXPORT_MAX,
  });

  return rows.map((r) => withAgent(r.get({ plain: true })));
};

/**
 * Repeated rejections, grouped.
 *
 * One misconfigured connector shows up as hundreds of identical rows, which is
 * the opposite of useful on a page meant for spotting problems. This folds the
 * rejected calls (no token, a refused token, a sign-in step that did not
 * complete) into one line per environment, client and IP range, and says
 * whether anything from that same place EVER signed in: a group that is only
 * rejected is a connector that is broken, not one that is merely retrying.
 *
 * "Client" is derived from the User-Agent in JavaScript (the labels are code,
 * see src/utils/agentIdentity.js), and "IP range" from the address
 * (src/utils/ipRange.js), so the database does the heavy part, one aggregate
 * over the raw dimensions, and the roll-up to whichever dimensions were asked
 * for happens here. The agent cannot be a key: an unsigned call has none.
 *
 * Only the MCP surface: that is where a call can fail before it is known who
 * is calling. Scoped exactly like the list (the route narrows envId first), so
 * an environment owner only ever groups their own environments' calls.
 */
export const GROUP_DIMENSIONS = ["environment", "client", "ip_range", "reason"];
const GROUP_SCAN_MAX = 5000;
const UA_SQL = `("ApiActivityLogs"."request_payload"#>>'{headers,user-agent}')`;
// The registered client's name, stored on sign-in rows (preAuthActivity).
const OAUTH_CLIENT_SQL = `("ApiActivityLogs"."request_payload"#>>'{oauth_client_name}')`;

export const Groups = async ({
  envId,
  tokenId,
  oauthClientId,
  search,
  agent,
  from,
  to,
  groupBy = ["environment", "client", "ip_range"],
} = {}) => {
  const dims = GROUP_DIMENSIONS.filter((d) => groupBy.includes(d));
  if (!dims.length) dims.push("environment", "client", "ip_range");

  const base = {};
  if (envId) base.env_id = envId;
  if (tokenId) base.token_id = tokenId;
  withOAuthClient(base, oauthClientId);
  if (search) {
    const term = `%${String(search).trim().toLowerCase()}%`;
    base[Op.or] = [
      { actor_email: { [Op.iLike]: term } },
      { reference_id: { [Op.iLike]: term } },
      { reason: { [Op.iLike]: term } },
    ];
  }
  base.surface = "mcp";
  if (from || to) base.created_at = createdAtRange(from, to);
  if (agent) {
    const clause = agentFilterClause(agent, { Op });
    if (clause) base[Op.and] = [...(base[Op.and] || []), clause];
  }

  const rejectedWhere = { ...base };
  withSignedIn(rejectedWhere, false);

  // What counts as "signed in" from the same place: permitted calls that did
  // not fail, from anything that is not itself a refusal.
  const signedInWhere = { ...base, allowed: true };
  withSignedIn(signedInWhere, true);
  signedInWhere[Op.and] = [
    ...(signedInWhere[Op.and] || []),
    { [Op.or]: [{ status_code: null }, { status_code: { [Op.lt]: 400 } }] },
  ];

  const { fn, col, literal } = models.sequelize;
  const ua = literal(UA_SQL);
  const oauthClient = literal(OAUTH_CLIENT_SQL);

  const [rejectedRows, signedInRows] = await Promise.all([
    models.ApiActivityLogs.findAll({
      attributes: [
        "env_id",
        "environment_name",
        "ip",
        [ua, "ua"],
        [oauthClient, "oauth_client"],
        "reason",
        [fn("COUNT", col("id")), "n"],
        [fn("MIN", col("created_at")), "first_seen"],
        [fn("MAX", col("created_at")), "last_seen"],
        [fn("MAX", col("reference_id")), "sample_reference"],
      ],
      where: rejectedWhere,
      group: ["env_id", "environment_name", "ip", ua, oauthClient, "reason"],
      order: [[literal("n"), "DESC"]],
      limit: GROUP_SCAN_MAX,
      raw: true,
    }),
    models.ApiActivityLogs.findAll({
      attributes: [
        "env_id",
        "ip",
        [ua, "ua"],
        [oauthClient, "oauth_client"],
        [fn("COUNT", col("id")), "n"],
      ],
      where: signedInWhere,
      group: ["env_id", "ip", ua, oauthClient],
      limit: GROUP_SCAN_MAX * 4,
      raw: true,
    }),
  ]);

  // Labelled the way the list labels a row: by user-agent, or for a sign-in
  // step by the name its connector registered under (Claude's servers sign in
  // as python-httpx).
  const clientOf = (row) =>
    agentIdentityOf({
      request_payload: {
        headers: { "user-agent": row.ua },
        oauth_client_name: row.oauth_client,
      },
    }).label;

  // The key a call falls under, for the dimensions that were asked for. The
  // reason is not part of the "did anything sign in" key: a call that signed in
  // has no refusal reason to match on.
  const keyOf = (row, { withReason, withEnvironment = true }) =>
    [
      withEnvironment && dims.includes("environment") ? row.env_id || "" : "",
      dims.includes("client") ? clientOf(row) : "",
      dims.includes("ip_range") ? ipRangeOf(row.ip) : "",
      withReason && dims.includes("reason") ? row.reason || "" : "",
    ].join("\u0001");

  const signedIn = new Map();
  // The same counts with the environment left out, for rejected calls that name
  // none (the general MCP address, the early sign-in steps). Such a call can
  // never match a signed-in one on environment, since every signed-in call has
  // one, so matching on it would flag every group of them as "never signed in".
  const signedInAnywhere = new Map();
  for (const row of signedInRows) {
    const n = Number(row.n);
    const key = keyOf(row, { withReason: false });
    signedIn.set(key, (signedIn.get(key) || 0) + n);
    const anywhere = keyOf(row, { withReason: false, withEnvironment: false });
    signedInAnywhere.set(anywhere, (signedInAnywhere.get(anywhere) || 0) + n);
  }
  // Without a client or an IP range to go on, "signed in from the same place" has
  // no meaning for a call with no environment: matching on nothing would count
  // any sign-in anywhere. Those groups keep the strict, environment-based match.
  const canMatchWithoutEnvironment =
    dims.includes("client") || dims.includes("ip_range");

  const groups = new Map();
  for (const row of rejectedRows) {
    const key = keyOf(row, { withReason: true });
    const n = Number(row.n);
    let g = groups.get(key);
    if (!g) {
      g = {
        environment_id: dims.includes("environment") ? row.env_id || null : null,
        environment_name: dims.includes("environment")
          ? row.environment_name || null
          : null,
        client: dims.includes("client") ? clientOf(row) : null,
        ip_range: dims.includes("ip_range") ? ipRangeOf(row.ip) : null,
        reason: dims.includes("reason") ? row.reason || null : null,
        rejected: 0,
        reasons: {},
        first_seen: row.first_seen,
        last_seen: row.last_seen,
        sample_reference: row.sample_reference || null,
        _signedInKey: keyOf(row, { withReason: false }),
        _anywhereKey: keyOf(row, { withReason: false, withEnvironment: false }),
        _noEnvironment: dims.includes("environment") && !row.env_id,
        _ips: new Set(),
      };
      groups.set(key, g);
    }
    g.rejected += n;
    const reason = row.reason || "unspecified";
    g.reasons[reason] = (g.reasons[reason] || 0) + n;
    if (new Date(row.first_seen) < new Date(g.first_seen)) g.first_seen = row.first_seen;
    if (new Date(row.last_seen) > new Date(g.last_seen)) {
      g.last_seen = row.last_seen;
      g.sample_reference = row.sample_reference || g.sample_reference;
    }
    if (row.ip) g._ips.add(row.ip);
  }

  const list = [
    ...groups.values(),
  ].map(({ _signedInKey, _anywhereKey, _noEnvironment, _ips, ...g }) => {
    const ok =
      _noEnvironment && canMatchWithoutEnvironment
        ? signedInAnywhere.get(_anywhereKey) || 0
        : signedIn.get(_signedInKey) || 0;
    return {
      ...g,
      signed_in: ok,
      // Rejected from this place and never once signed in from it: a broken
      // connector, not a retry.
      never_signed_in: ok === 0,
      distinct_ips: _ips.size,
    };
  });

  list.sort((a, b) => b.rejected - a.rejected);

  return {
    group_by: dims,
    groups: list,
    totals: {
      groups: list.length,
      rejected: list.reduce((sum, g) => sum + g.rejected, 0),
      never_signed_in_groups: list.filter((g) => g.never_signed_in).length,
    },
    // The scan is capped: say so, rather than present a partial picture as whole.
    truncated: rejectedRows.length >= GROUP_SCAN_MAX,
  };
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
