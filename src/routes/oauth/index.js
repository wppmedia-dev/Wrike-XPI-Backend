import crypto from "crypto";
import { findRedirectionURL } from "../../utils/wrikeRedirect";
import { getCachedVisibleWrikeCredentials } from "../../utils/wrikeCredentials";
import { WrikeTokenExchange } from "../tokens/handlers/wrikeTokenExchange";
import { clientIp } from "../../utils/environmentAccess";
import { verifyFastifyJwt, verifyJwt } from "../../utils/jwtSecrets";
import { OAuthClients } from "../../controllers";
import { McpTokens } from "../../controllers";
import { getMcpTokenLifetimes } from "../../utils/mcpTokenSettings";
import { escapeHtml } from "../../utils/escapeHtml";
import { logOAuthStep } from "../../utils/preAuthActivity";
import { isRedirectUriAllowed } from "../../utils/redirectAllowlist";

// Marks a signed token as an MCP access token. Only /mcp accepts one, and /mcp
// accepts nothing else (src/middlewares/authentication.js verifyJWE).
export const MCP_TOKEN_USE = "mcp";

// OAuth responses carry credentials, so no cache or intermediary may keep them
// (RFC 6749 section 5.1).
const noStore = (reply) =>
  reply.header("Cache-Control", "no-store").header("Pragma", "no-cache");

const positiveInt = (value, fallback) => {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Dynamic client registration hardening.
 *
 *   OAUTH_CLIENT_TTL_DAYS              lifetime of a newly registered
 *                                      client_id (default 365; was 10 years).
 *   OAUTH_REGISTER_RATE_LIMIT          registrations per IP per window
 *                                      (default 20).
 *   OAUTH_REGISTER_RATE_LIMIT_TIME     that window (default "1 hour").
 *   OAUTH_ACCEPT_LEGACY_CLIENTS        "false" rejects client_ids minted
 *                                      before registrations were stored (no
 *                                      jti, so they cannot be revoked one by
 *                                      one). Default: still accepted, so
 *                                      existing connectors keep working.
 */
const OAUTH_CLIENT_TTL_DAYS = positiveInt(process.env.OAUTH_CLIENT_TTL_DAYS, 365);
const REGISTER_RATE_LIMIT = {
  max: positiveInt(process.env.OAUTH_REGISTER_RATE_LIMIT, 20),
  timeWindow: process.env.OAUTH_REGISTER_RATE_LIMIT_TIME || "1 hour",
};
const acceptLegacyClients = () =>
  process.env.OAUTH_ACCEPT_LEGACY_CLIENTS !== "false";

// Bounds on an unauthenticated write.
const MAX_REDIRECT_URIS = 20;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_CLIENT_NAME_LENGTH = 200;

const isExpiredError = (err) =>
  err?.code === "FAST_JWT_EXPIRED" || err?.name === "TokenExpiredError";

/**
 * Everything /authorize and /token need to know about a client_id.
 *
 *   absent            no client_id given
 *   invalid           not a client_id we signed — treated as an unregistered
 *                     client (loopback redirect only), exactly as before
 *   expired           a client_id we signed whose lifetime has passed
 *   revoked           an admin revoked this registration
 *   legacy_rejected   pre-registry client_id while legacy ones are disabled
 *   ok                usable; `claims` carries redirect_uris / client_name
 *
 * The revocation lookup fails OPEN on a database error (logged): signature
 * and expiry are still enforced, and an outage of the registry table must not
 * take every MCP sign-in down with it.
 */
const inspectClient = async (fastify, clientId) => {
  if (!clientId) return { state: "absent" };

  let claims;
  try {
    claims = verifyFastifyJwt(fastify, clientId);
  } catch (err) {
    return { state: isExpiredError(err) ? "expired" : "invalid" };
  }

  if (!claims?.jti) {
    return acceptLegacyClients()
      ? { state: "ok", claims }
      : { state: "legacy_rejected" };
  }

  try {
    if ((await OAuthClients.GetStatus(claims.jti)) === "revoked") {
      return { state: "revoked", claims };
    }
  } catch (err) {
    console.warn(
      new Date().toISOString(),
      `[oauth] client registry lookup failed, allowing signed client ${claims.jti}: ${err?.message || err}`,
    );
  }
  return { state: "ok", claims };
};

const CLIENT_REJECTION = {
  expired:
    "This client registration has expired. Register the client again (POST /oauth/register).",
  revoked: "This client registration has been revoked by an administrator.",
  legacy_rejected:
    "This client registration predates the client registry. Register the client again (POST /oauth/register).",
};

// The display name a client registered at /register, read back out of the
// signed client_id it was given. This is what labels the token that client ends
// up minting, and the only thing that distinguishes two tokens a user holds for
// the same environment in the admin console. A missing label must never be a
// reason to refuse a token, so anything unexpected yields null.
const clientNameFromClaims = (claims) => {
  const name = claims?.client_name;
  if (typeof name !== "string") return null;
  return name.trim().slice(0, 100) || null;
};

const isLoopback = (urlString) => {
  try {
    const { hostname } = new URL(urlString);
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
};

const isHttps = (urlString) => {
  try {
    return new URL(urlString).protocol === "https:";
  } catch {
    return false;
  }
};


// The only parameters /authorize reads. Anything else is dropped rather than
// echoed back into the picker form.
const AUTHORIZE_PARAMS = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "environment",
  "accountId",
  "scope",
  "resource",
]);

const renderEnvironmentPicker = ({ visibleCreds, query }) => {
  // Where the sign-in will hand the person back to, so a link that points
  // somewhere unexpected is visible before they continue.
  let returnHost = "";
  try {
    returnHost = new URL(query.redirect_uri).host;
  } catch {
    returnHost = "";
  }

  const hiddenFields = Object.entries(query)
    .filter(([key]) => AUTHORIZE_PARAMS.has(key))
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("\n");

  const options = Object.entries(visibleCreds || {})
    .map(
      ([envName, envData]) =>
        `<option value="${escapeHtml(envData.id)}">${escapeHtml(envName)}</option>`,
    )
    .join("");

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Connect to WrikeXPI</title>
  <link rel="icon" href="https://cdn.wrike.com/static/branding/wrike/favicons/favicon.ico">
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Inter', sans-serif;
      height: 100vh;
      background: linear-gradient(-45deg, #1f1c2c, #928dab, #2e2e52, #515175);
      background-size: 400% 400%;
      animation: gradient 15s ease infinite;
      display: flex;
      align-items: center;
      justify-content: center;
      color: #fff;
    }
    @keyframes gradient {
      0% { background-position: 0% 50%; }
      50% { background-position: 100% 50%; }
      100% { background-position: 0% 50%; }
    }
    .card {
      backdrop-filter: blur(16px);
      background-color: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.15);
      border-radius: 24px;
      padding: 50px 40px;
      max-width: 400px;
      width: 90%;
      text-align: center;
    }
    h1 { font-size: 1.5rem; margin-bottom: 12px; }
    p { font-size: 0.9rem; color: #cccccc; margin-bottom: 24px; }
    .env-select-wrapper { width: 100%; margin-bottom: 20px; text-align: left; }
    .env-select-label { display: block; margin-bottom: 8px; color: #e2e8f0; font-size: 0.95rem; font-weight: 600; }
    .env-select {
      width: 100%;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.35);
      background: rgba(255, 255, 255, 0.15);
      color: #e2e8f0;
      font-size: 0.95rem;
    }
    .env-select option { color: #0f172a; background: rgba(255,255,255,0.95); }
    button {
      width: 100%;
      padding: 14px 26px;
      font-size: 1rem;
      font-weight: 600;
      color: white;
      background: #4CAF50;
      border: none;
      border-radius: 12px;
      cursor: pointer;
      position: relative;
      transition: background 0.15s;
    }
    button:hover:not(:disabled) { background: #45a049; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    /* Submitting this form leaves the page: the browser waits on the server,
       which then redirects to Wrike. That wait is long enough to be felt, and
       an unchanged button reads as a click that did nothing, so people click
       it again. Same treatment as the console's Sign In button: hide the
       label and draw a spinner over it, so the button keeps its size. */
    button.loading { color: transparent; pointer-events: none; }
    button.loading::after {
      content: "";
      position: absolute;
      width: 16px;
      height: 16px;
      top: 50%;
      left: 50%;
      margin: -8px 0 0 -8px;
      border: 2px solid rgba(255, 255, 255, 0.4);
      border-top-color: #fff;
      border-radius: 50%;
      animation: spin 0.65s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect to Wrike Xtend</h1>
    <p>Choose which Wrike environment this connection should use.${
      returnHost
        ? ` You will be returned to <strong>${escapeHtml(returnHost)}</strong> afterwards.`
        : ""
    }</p>
    <form method="GET" action="/oauth/authorize">
      ${hiddenFields}
      <div class="env-select-wrapper">
        <label for="envSelect" class="env-select-label">Choose Environment</label>
        <select id="envSelect" name="environment_id" class="env-select" required>
          <option value="" disabled selected>Select an environment</option>
          ${options}
        </select>
      </div>
      <button type="submit" id="continueBtn">Continue</button>
    </form>
  </div>
  <script>
    // Only runs once the form actually passes validation, so the spinner can
    // never get stuck on a form the browser refused to submit (the select is
    // required, and its own message is the feedback in that case).
    (function () {
      var form = document.querySelector("form");
      var button = document.getElementById("continueBtn");

      form.addEventListener("submit", function () {
        button.classList.add("loading");
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
      });

      // Coming back through the browser's cache restores the page as it was
      // left, spinner and all. Put the button back so it can be used again.
      window.addEventListener("pageshow", function (event) {
        if (!event.persisted) return;
        button.classList.remove("loading");
        button.disabled = false;
        button.removeAttribute("aria-busy");
      });
    })();
  </script>
</body>
</html>`;
};

export const oauthRoute = (fastify, opts, done) => {
  // MCP token requests are typically application/x-www-form-urlencoded; scope
  // a parser to this plugin only (no global body-parsing change).
  fastify.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (req, body, cb) => {
      try {
        cb(null, Object.fromEntries(new URLSearchParams(body)));
      } catch (err) {
        cb(err);
      }
    },
  );

  /**
   * Sign-in steps are written to the activity log (category "oauth"), each with
   * its result and, for a refusal, a short reason and the reference the client
   * is shown. Until now nothing under /oauth was logged, so a sign-in window
   * that closed straight away left no trace. Never the token, code or verifier
   * themselves (src/utils/capture.js redacts those).
   */
  const refuse = (
    req,
    reply,
    step,
    status,
    body,
    { reason, environmentId, tokenId, clientName } = {},
  ) => {
    logOAuthStep({
      req,
      step,
      statusCode: status,
      allowed: false,
      code: body?.error || null,
      reason,
      environmentId,
      tokenId,
      clientName,
      body,
    });
    return reply.code(status).send(body);
  };
  const accept = (req, step, statusCode, extra = {}) =>
    logOAuthStep({ req, step, statusCode, allowed: true, ...extra });

  // The access token: short-lived, signed, and good only on /mcp. `t` is the
  // token row, `d` the DEK that opens its stored Wrike credential, `f` the
  // refresh token family it belongs to, which is what revocation switches off.
  const signAccessToken = ({ tokenId, familyId, dek, ttlSeconds }) =>
    fastify.jwt.sign(
      { t: tokenId, d: dek.toString("base64"), f: familyId, s: MCP_TOKEN_USE },
      { expiresIn: ttlSeconds },
    );

  /**
   * Shared body for both /authorize routes below. `environmentId` is passed
   * in explicitly rather than read from req.query, so it can come from a URL
   * path segment (env-specific route) as well as the query string (generic
   * route) — see the two registrations right after this.
   */
  const handleAuthorize = async (req, reply, environmentId) => {
    try {
      const {
        response_type,
        client_id,
        redirect_uri,
        state,
        code_challenge,
        code_challenge_method,
        environment,
        accountId,
        scope,
      } = req.query;
      const environment_id = environmentId || req.query.environment_id;

      // Set once the client_id has been read, so every later row names it.
      let logClientName = null;
      const refuseAuthorize = (status, body, reason) =>
        refuse(req, reply, "authorize", status, body, {
          reason,
          environmentId: environment_id,
          clientName: logClientName,
        });

      if (!redirect_uri) {
        return refuseAuthorize(
          400,
          {
            error: "invalid_request",
            error_description: "redirect_uri is required",
          },
          "redirect_uri_missing",
        );
      }
      if (response_type && response_type !== "code") {
        return refuseAuthorize(
          400,
          { error: "unsupported_response_type" },
          "unsupported_response_type",
        );
      }
      if (!code_challenge || code_challenge_method !== "S256") {
        return refuseAuthorize(
          400,
          {
            error: "invalid_request",
            error_description:
              "PKCE (code_challenge + code_challenge_method=S256) is required",
          },
          "pkce_missing",
        );
      }

      // client_id is a signed JWT minted by /oauth/register embedding
      // { redirect_uris }. Unverifiable/absent ones fall back to loopback-only.
      const client = await inspectClient(fastify, client_id);
      logClientName = clientNameFromClaims(client.claims);
      if (CLIENT_REJECTION[client.state]) {
        return refuseAuthorize(
          401,
          {
            error: "invalid_client",
            error_description: CLIENT_REJECTION[client.state],
          },
          `client_${client.state}`,
        );
      }
      const allowedRedirects =
        client.state === "ok" && Array.isArray(client.claims?.redirect_uris)
          ? client.claims.redirect_uris
          : null;
      if (allowedRedirects) {
        if (!allowedRedirects.includes(redirect_uri)) {
          return refuseAuthorize(
            400,
            {
              error: "invalid_request",
              error_description:
                "redirect_uri is not registered for this client_id",
            },
            "redirect_uri_not_registered",
          );
        }
      } else if (!isLoopback(redirect_uri)) {
        return refuseAuthorize(
          400,
          {
            error: "invalid_request",
            error_description:
              "Unregistered clients must use a loopback (127.0.0.1/localhost) redirect_uri",
          },
          client.state === "invalid"
            ? "client_id_unrecognised"
            : "redirect_uri_not_loopback",
        );
      }

      const visibleCreds = getCachedVisibleWrikeCredentials();

      if (!environment_id) {
        accept(req, "authorize (environment picker)", 200);
        // The page's only script is inline, so it gets a hash-free but
        // otherwise locked-down policy; nothing external is loaded.
        // form-action also covers every redirect after the submit (Wrike, an
        // SSO provider, then the client's redirect_uri), so it allows any
        // https origin and loopback, matching what /register accepts.
        return reply
          .type("text/html")
          .header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://cdn.wrike.com; form-action 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; frame-ancestors 'none'",
          )
          .header("X-Content-Type-Options", "nosniff")
          .send(renderEnvironmentPicker({ visibleCreds, query: req.query }));
      }

      const knownEnv = Object.values(visibleCreds || {}).find(
        (c) => String(c.id) === String(environment_id),
      );
      if (!knownEnv) {
        return refuseAuthorize(
          400,
          {
            error: "invalid_request",
            error_description: `Unknown environment_id: ${environment_id}`,
          },
          "unknown_environment",
        );
      }

      // /register is open to anyone, so "registered for this client_id" proves
      // nothing about who owns the address. The authorization code is delivered
      // there, so for anything but loopback the environment's own redirect list
      // (the same one every other sign-in is held to) must also include it.
      // Checked here, once the environment is known, rather than at register
      // time, because the list is per environment.
      if (
        !isLoopback(redirect_uri) &&
        !(await isRedirectUriAllowed(knownEnv.id, redirect_uri))
      ) {
        return refuseAuthorize(
          400,
          {
            error: "invalid_request",
            error_description:
              "redirect_uri is not allowed for this environment. Ask an administrator to add it to the environment's Redirect URLs.",
          },
          "redirect_uri_not_allowlisted",
        );
      }

      // trusted: redirect_uri was checked above against the client's
      // registration and the environment's redirect list, and `extra` is built
      // here, not taken from the request.
      const { redirectUrl } = await findRedirectionURL(
        {
          environmentId: environment_id,
          environment,
          redirectUri: redirect_uri,
          accountId,
          // The standard OAuth `scope` the MCP client asked for, handed to
          // Wrike so the Wrike token is created with only those scopes.
          scope,
          extra: {
            code_challenge,
            code_challenge_method,
            client_state: state,
            client_id: client_id || null,
          },
        },
        fastify,
        { trusted: true },
      );

      accept(req, "authorize", 302, {
        environmentId: environment_id,
        clientName: logClientName,
      });
      return reply.redirect(redirectUrl);
    } catch (err) {
      return refuse(
        req,
        reply,
        "authorize",
        400,
        {
          error: "server_error",
          error_description: err?.message || "Failed to start authorization",
        },
        { reason: "authorize_failed", environmentId: req.query?.environment_id },
      );
    }
  };

  // Generic route: environment_id (if any) comes from the query string,
  // same as every other OAuth param. This is what a client reaches when it
  // omits environment_id entirely (the picker) or merges it correctly.
  fastify.get("/authorize", async (req, reply) => {
    return handleAuthorize(req, reply, null);
  });

  // Env-specific route: environment_id comes from the URL path instead of
  // the query string, so it can never collide with a client's own OAuth
  // params — a client that naively appends "?response_type=...&client_id=..."
  // to whatever authorization_endpoint it was given (rather than parsing and
  // merging query strings) cannot corrupt this the way it could corrupt
  // "/authorize?environment_id=...". This is what /.well-known/oauth-authorization-server/env/:environmentId
  // now advertises as authorization_endpoint (see ./wellKnown.js).
  fastify.get("/authorize/env/:environmentId", async (req, reply) => {
    return handleAuthorize(req, reply, req.params.environmentId);
  });

  fastify.post("/token", async (req, reply) => {
    // The step as the log names it, and the environment once the code has been
    // read (before that there is nothing to attribute it to).
    let step = "token";
    let logEnvironmentId = null;
    let logClientName = null;
    const refuseToken = (status, body, reason, tokenId) =>
      refuse(req, reply, step, status, body, {
        reason,
        environmentId: logEnvironmentId,
        tokenId,
        clientName: logClientName,
      });

    try {
      const body = req.body || {};
      const { grant_type } = body;

      if (grant_type === "authorization_code") {
        const { code, code_verifier, redirect_uri } = body;
        if (!code || !code_verifier) {
          return refuseToken(
            400,
            { error: "invalid_request" },
            !code ? "code_missing" : "code_verifier_missing",
          );
        }

        let decoded;
        try {
          decoded = verifyFastifyJwt(fastify, code);
        } catch (err) {
          return refuseToken(
            400,
            {
              error: "invalid_grant",
              error_description: "Authorization code is invalid or expired",
            },
            isExpiredError(err) ? "code_expired" : "code_invalid",
          );
        }
        logEnvironmentId = decoded.environmentId;

        if (
          redirect_uri &&
          decoded.redirect_uri &&
          redirect_uri !== decoded.redirect_uri
        ) {
          return refuseToken(
            400,
            {
              error: "invalid_grant",
              error_description:
                "redirect_uri does not match the one used at /authorize",
            },
            "redirect_uri_mismatch",
          );
        }

        const computedChallenge = crypto
          .createHash("sha256")
          .update(code_verifier)
          .digest("base64url");
        if (computedChallenge !== decoded.code_challenge) {
          return refuseToken(
            400,
            {
              error: "invalid_grant",
              error_description: "PKCE verification failed",
            },
            "pkce_failed",
          );
        }

        // Re-check the client: a registration revoked between /authorize
        // and here must not complete the exchange.
        const client = await inspectClient(fastify, decoded.client_id);
        logClientName = clientNameFromClaims(client.claims);
        if (CLIENT_REJECTION[client.state]) {
          return refuseToken(
            400,
            {
              error: "invalid_grant",
              error_description: CLIENT_REJECTION[client.state],
            },
            `client_${client.state}`,
          );
        }

        const result = await WrikeTokenExchange(
          {
            code: decoded.wrikeCode,
            environmentId: decoded.environmentId,
            ip: clientIp(req),
            // What to call the token this mints in the admin console. The
            // registered client name where there is one, otherwise a generic
            // label that is at least honest: reaching this line means something
            // completed a PKCE flow, so it is an MCP client.
            clientName:
              (client.state === "ok" && clientNameFromClaims(client.claims)) ||
              "MCP client",
          },
          fastify,
          req,
          { mcp: true },
        );

        if (client.claims?.jti) OAuthClients.TouchLastUsed(client.claims.jti);

        // The environment's own lifetimes where set, the global ones otherwise.
        const lifetimes = await getMcpTokenLifetimes(decoded.environmentId);
        const issued = await McpTokens.Issue({
          tokenId: result.tokenId,
          dek: result.dek,
          refreshTtlSeconds: lifetimes.refreshTtlSeconds,
          // Only a registered client has an id to record.
          clientId: OAuthClients.isClientId(client.claims?.jti)
            ? client.claims.jti
            : null,
        });

        accept(req, "token", 200, {
          environmentId: decoded.environmentId,
          tokenId: result.tokenId,
          clientName: logClientName,
        });
        noStore(reply);
        return reply.code(200).send({
          access_token: signAccessToken({
            tokenId: result.tokenId,
            familyId: issued.familyId,
            dek: result.dek,
            ttlSeconds: lifetimes.accessTtlSeconds,
          }),
          token_type: "Bearer",
          expires_in: lifetimes.accessTtlSeconds,
          refresh_token: issued.refreshToken,
        });
      }

      if (grant_type === "refresh_token") {
        step = "refresh";
        const { refresh_token } = body;
        if (!refresh_token) {
          return refuseToken(
            400,
            { error: "invalid_request" },
            "refresh_token_missing",
          );
        }

        let rotated;
        try {
          rotated = await McpTokens.Rotate({
            refreshToken: refresh_token,
            // Resolved per environment once the sign-in's family is known.
            lifetimesFor: getMcpTokenLifetimes,
          });
        } catch (err) {
          if (err?.code === "invalid_grant") {
            // The client gets the same answer whatever went wrong; the log
            // gets the specific one (expired, revoked, reused, not found),
            // and the sign-in it belonged to when that is known.
            return refuseToken(
              400,
              { error: "invalid_grant", error_description: err.message },
              `refresh_token_${err.reason || "rejected"}`,
              err.tokenId,
            );
          }
          // Anything else is on our side (database down, lock timeout). Saying
          // invalid_grant would make the client throw away a refresh token
          // that is still good, and its user would have to sign in again.
          console.log("Refresh failed:", err?.message || err);
          return refuseToken(
            503,
            {
              error: "temporarily_unavailable",
              error_description: "Try again shortly",
            },
            "server_unavailable",
          );
        }

        accept(req, "refresh", 200, { tokenId: rotated.tokenId });
        noStore(reply);
        return reply.code(200).send({
          access_token: signAccessToken({
            tokenId: rotated.tokenId,
            familyId: rotated.familyId,
            dek: rotated.dek,
            ttlSeconds: rotated.accessTtlSeconds,
          }),
          token_type: "Bearer",
          expires_in: rotated.accessTtlSeconds,
          refresh_token: rotated.refreshToken,
        });
      }

      return refuseToken(
        400,
        { error: "unsupported_grant_type" },
        "unsupported_grant_type",
      );
    } catch (err) {
      if (err?.statusCode === 403) {
        // Environment allow list rejected this caller (see
        // WrikeTokenExchange -> evaluateAccess): a real OAuth2 error code,
        // not a malformed/expired grant.
        return refuseToken(
          403,
          {
            error: "access_denied",
            error_description:
              err?.message || "Access denied for this environment",
          },
          "environment_access_denied",
        );
      }
      return refuseToken(
        400,
        {
          error: "invalid_grant",
          error_description: err?.message || "Token exchange failed",
        },
        "token_exchange_failed",
      );
    }
  });

  // RFC 7009 token revocation. A client signing out sends either its refresh
  // token or its access token (RFC 7009 allows both, and clients differ), and
  // either one switches off the whole sign-in, refresh tokens and access
  // tokens alike. An access token is accepted even if it has expired, since a
  // client that signs out late is still entitled to end its own sign-in.
  // Always 200, known token or not, so the endpoint cannot be used to probe
  // for valid ones. Each call is logged (never the token itself), because
  // whether a client signs out at all is otherwise invisible.
  fastify.post("/revoke", async (req, reply) => {
    let kind = "none";
    let revoked = 0;
    let revokedTokenId = null;
    try {
      const { token } = req.body || {};
      if (typeof token === "string" && token) {
        if (token.split(".").length === 3) {
          // Looks like a JWT: an MCP access token. The signature is checked
          // (with any retired secret still honoured); expiry is not.
          kind = "access_token";
          let claims = null;
          try {
            claims = verifyJwt(token, { ignoreExpiration: true });
          } catch {
            claims = null;
          }
          if (claims?.s === MCP_TOKEN_USE && claims.f) {
            // Signature verified, so the token it names is trustworthy.
            revokedTokenId = claims.t ?? claims.tid ?? null;
            revoked = await McpTokens.RevokeFamily(claims.f);
          }
        } else {
          kind = "refresh_token";
          revokedTokenId = await McpTokens.FindTokenIdByRefreshToken(token);
          revoked = await McpTokens.RevokeByRefreshToken(token);
        }
      }
    } catch (err) {
      console.log("Error while revoking a token:", err?.message || err);
    }
    console.log(
      new Date().toISOString(),
      `[oauth] /revoke called with ${kind}; ${revoked ? "sign-in revoked" : "nothing to revoke"}`,
    );
    // Always a 200 to the caller; the row says what, if anything, was revoked.
    accept(req, "revoke", 200, {
      tokenId: revokedTokenId,
      reason: revoked ? `revoked_${kind}` : kind === "none" ? "no_token" : "nothing_to_revoke",
    });
    return reply.code(200).send({});
  });

  // Unauthenticated by nature (RFC 7591 open registration), so it is
  // rate-limited per IP, bounded in size, and every registration is stored
  // so an admin can see and revoke it (/api/v1/admin/oauth-clients).
  fastify.post(
    "/register",
    { config: { rateLimit: REGISTER_RATE_LIMIT } },
    async (req, reply) => {
      const { redirect_uris, client_name } = req.body || {};

      const refuseRegister = (body, reason) =>
        refuse(req, reply, "register", 400, body, { reason });

      if (!Array.isArray(redirect_uris) || redirect_uris.length === 0) {
        return refuseRegister(
          {
            error: "invalid_client_metadata",
            error_description:
              "redirect_uris is required and must be a non-empty array",
          },
          "redirect_uris_missing",
        );
      }

      if (redirect_uris.length > MAX_REDIRECT_URIS) {
        return refuseRegister(
          {
            error: "invalid_client_metadata",
            error_description: `At most ${MAX_REDIRECT_URIS} redirect_uris may be registered`,
          },
          "too_many_redirect_uris",
        );
      }

      for (const uri of redirect_uris) {
        if (typeof uri !== "string" || uri.length > MAX_REDIRECT_URI_LENGTH) {
          return refuseRegister(
            {
              error: "invalid_redirect_uri",
              error_description: `redirect_uri must be a string of at most ${MAX_REDIRECT_URI_LENGTH} characters`,
            },
            "redirect_uri_invalid",
          );
        }
        if (!isLoopback(uri) && !isHttps(uri)) {
          return refuseRegister(
            {
              error: "invalid_redirect_uri",
              error_description: `redirect_uri must be loopback (127.0.0.1/localhost) or https: ${uri}`,
            },
            "redirect_uri_not_https",
          );
        }
      }

      const name =
        typeof client_name === "string" && client_name.trim()
          ? client_name.trim().slice(0, MAX_CLIENT_NAME_LENGTH)
          : null;

      const id = crypto.randomUUID();
      const issuedAt = Math.floor(Date.now() / 1000);
      const expiresAt = new Date(
        (issuedAt + OAUTH_CLIENT_TTL_DAYS * 24 * 60 * 60) * 1000,
      );

      // Stored so it can be listed and revoked. If the write fails the
      // registration still succeeds (logged): the client_id is signed and
      // expires on its own, and a registry outage must not block every new
      // MCP connector. Such a client simply cannot be revoked individually.
      try {
        await OAuthClients.Register({
          id,
          client_name: name,
          redirect_uris,
          expires_at: expiresAt,
          created_ip: clientIp(req),
          user_agent: req.headers["user-agent"],
        });
      } catch (err) {
        console.error(
          new Date().toISOString(),
          `[oauth] failed to store client registration ${id}: ${err?.message || err}`,
        );
      }

      // client_id is a signed JWT embedding the registered redirect_uris
      // (verified at /authorize and /token without a lookup); `jti` links it
      // to the stored row for revocation.
      const client_id = fastify.jwt.sign(
        { jti: id, redirect_uris, client_name: name },
        { expiresIn: `${OAUTH_CLIENT_TTL_DAYS}d` },
      );

      accept(req, "register", 201);
      return reply.code(201).send({
        client_id,
        client_id_issued_at: issuedAt,
        redirect_uris,
        client_name: name || undefined,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
    },
  );

  done();
};

export default oauthRoute;
