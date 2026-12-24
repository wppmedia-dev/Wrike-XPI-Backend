import { WrikeCredentials, Tokens, McpTokens } from "../controllers";
import { log as logActivity } from "./activityLog";
import { captureRequest, buildResponseSnapshot } from "./capture";
import { clientIp } from "./environmentAccess";
import { referenceFor } from "./activityReference";
import {
  NOT_SIGNED_IN_CODES,
  OAUTH_CATEGORY,
  isFullReference,
} from "./notSignedIn";

/**
 * Activity recorded before anybody has signed in.
 *
 * Until a sign-in completes Xtend cannot know who is calling, but it can still
 * record what it can see: the environment named in the URL, the client, the IP
 * and, above all, why the call was refused. Two kinds of row come from here:
 *
 *   - /mcp calls refused for a missing or bad token (src/plugins/mcp.js), whose
 *     code is one of NOT_SIGNED_IN_CODES;
 *   - each step of the /oauth sign-in (register, authorize, token, refresh,
 *     revoke), category "oauth" (src/routes/oauth/index.js).
 *
 * Nothing recorded here is a credential. The token itself is never stored, only
 * whether one was sent and why it was refused.
 */

export { NOT_SIGNED_IN_CODES, OAUTH_CATEGORY, isFullReference };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Rejected calls arrive unauthenticated and can be repeated at will, so the
// environment lookup behind them is cached briefly rather than hitting the
// database once per rejected call. Bounded so a flood of made-up ids cannot
// grow it.
const ENV_CACHE_TTL_MS = 60 * 1000;
const ENV_CACHE_MAX = 500;
const envCache = new Map();

/**
 * The environment a URL names, or {} when it is absent or not a real one.
 *
 * Not verified in the sense that matters: anyone can put any environment id in
 * a URL, so this says "the caller aimed at this environment", never "the caller
 * belongs to it". It is checked to exist only so the activity row's foreign key
 * holds; an unknown id is simply not recorded.
 */
export const environmentFromUrl = async (rawId) => {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!UUID_RE.test(id)) return {};

  const hit = envCache.get(id);
  if (hit && hit.until > Date.now()) return hit.value;

  let value = {};
  try {
    const env = await WrikeCredentials.GetById(id);
    if (env?.id) value = { envId: env.id, environmentName: env.environment_name };
  } catch {
    // A lookup failure must not cost the row: record it without an environment.
    return {};
  }

  if (envCache.size >= ENV_CACHE_MAX) envCache.clear();
  envCache.set(id, { value, until: Date.now() + ENV_CACHE_TTL_MS });
  return value;
};

/**
 * Write one row for a sign-in step. Fire-and-forget and never throws: a
 * sign-in must not fail because its log line could not be written.
 *
 * `body` is the response about to be sent (an error body, for a refusal). On a
 * refusal the row gets a reference, the same one the error hook then puts in
 * the body the client reads, so the message and the row name each other.
 *
 * Returns the reference for a refusal, or null.
 */
export const logOAuthStep = ({
  req,
  step,
  statusCode,
  allowed,
  code = null,
  reason = null,
  environmentId = null,
  tokenId = null,
  // The name the connector registered under. Given when the step knows its
  // client (authorize, token); looked up from the token otherwise (refresh).
  clientName = null,
  body = null,
}) => {
  const refused = !allowed;
  let reference = null;
  try {
    if (refused) reference = referenceFor(req, "mcp");

    const responsePayload =
      refused && body
        ? buildResponseSnapshot(statusCode, { ...body, reference })
        : null;
    const requestPayload = captureRequest(req);
    const resource = String(req.raw?.url || req.url || "/oauth").split("?")[0];
    const ip = clientIp(req);

    // Read now: /oauth/token sets it on the request before the access check, so
    // it is there for a refusal by the allow list as well as for a success.
    const callerEmail = req.callerEmail || null;

    (async () => {
      // When the step is about a known token (a refresh, a sign-out, a
      // sign-in that just minted one) the token says which environment and
      // whose it is; that is better than the URL, which is only where the
      // caller aimed, and it is what lets an environment's owner see the row.
      const who = tokenId ? await Tokens.GetIdentity(tokenId) : null;
      // These calls come from the connector's servers, whose user-agent is an
      // HTTP library (python-httpx), so the row would read "Other". The name
      // the connector registered under says which product it is.
      const oauthClientName =
        clientName || (tokenId ? await McpTokens.GetClientName(tokenId) : null);
      const env = who?.envId
        ? { envId: who.envId, environmentName: who.environmentName }
        : await environmentFromUrl(environmentId);
      logActivity({
        envId: env.envId || null,
        environmentName: env.environmentName || null,
        tokenId: who?.tokenId || null,
        actorEmail: callerEmail || who?.email || null,
        surface: "mcp",
        action: step,
        resource: resource.slice(0, 255),
        method: req.method || null,
        allowed: !!allowed,
        code,
        reason,
        statusCode,
        referenceId: reference,
        ip,
        category: OAUTH_CATEGORY,
        requestPayload: oauthClientName
          ? { ...(requestPayload || {}), oauth_client_name: oauthClientName }
          : requestPayload,
        responsePayload,
      });
    })().catch(() => {});

    if (refused) {
      console.log(
        new Date().toISOString(),
        `[oauth] ${step} refused: ${code || statusCode} reason=${reason || "-"} ref=${reference}`,
      );
    }
  } catch (err) {
    console.error(
      new Date().toISOString(),
      "[oauth] could not log the sign-in step:",
      err?.message || err,
    );
  }
  return reference;
};
