"use strict";

// Importing Modules to Start Server
import AutoLoad from "@fastify/autoload";
import path from "path";
import Fastify from "fastify";
import dotenv from "dotenv";
dotenv.config();

// Importing Routes
import { PrivateRouters, PublicRouters } from "./routes";
import { adminRoute } from "./routes/admin";
import { portalRoute } from "./routes/portal";
import oauthWellKnownRoute from "./routes/oauth/wellKnown";
import oauthRoute from "./routes/oauth";
import mcpDocsRoute from "./routes/mcpDocs";
import docsRoute from "./routes/docs";
import wrikeIconDataUri from "./mcp/wrikeIcon";
import { syncSecrets } from "./utils/azure_vault";
import { AZURE_SECRET_NAMES } from "./utils/syncSources";
import { findRedirectionURL } from "./utils/wrikeRedirect";
import { isCalendarSyncFlag, TOKEN_PURPOSE } from "./utils/tokenPurpose";
import {
  syncWrikeCredentialsFromDB,
  getCachedVisibleWrikeCredentials,
  startCredentialsResync,
  stopCredentialsResync,
} from "./utils/wrikeCredentials";
import { startRetentionSweep } from "./utils/activityLog";
import { startMcpTokenSweep } from "./utils/mcpTokenSweep";
import { getBuildInfo } from "./utils/version";
import { verifyAdminJWT } from "./middlewares/adminAuth";
import redisClient from "./utils/redis";
import { trustProxySetting } from "./utils/trustProxy";
import db from "../models";

// Readiness / shutdown tuning.
const READY_DB_TIMEOUT_MS =
  parseInt(process.env.READY_DB_TIMEOUT_MS, 10) > 0
    ? parseInt(process.env.READY_DB_TIMEOUT_MS, 10)
    : 3000;
const SHUTDOWN_TIMEOUT_MS =
  parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10) > 0
    ? parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10)
    : 25000;

const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms).unref?.(),
    ),
  ]);

(async () => {
  // Configure the framework and instantiate it
  const fastify = Fastify({
    logger: true,
    // Required for req.ip (used by the environment IP allow list, see
    // src/utils/environmentAccess.js) to reflect the real caller instead of
    // the reverse proxy in front of this app — without it every request
    // looks like it came from the proxy. Only safe when nothing except that
    // proxy can reach this process directly; set TRUST_PROXY=false to
    // disable if that's not true of this deployment. How many proxies are
    // believed is explained in src/utils/trustProxy.js.
    trustProxy: trustProxySetting(),
  });

  // app.use(express.static("public"));
  // app.set("view engine", "ejs");

  // This loads all plugins defined in plugins those should be support plugins that are reused through your application
  fastify.register(AutoLoad, {
    dir: path.join(process.cwd(), "/src/plugins"),
    ignorePattern: /mcp\.js/,
  });

  // fastify.get("/", (req, res) => {
  //   res.code(200).send({ message: "Server is running..." });
  // });

  //routes
  fastify.register(PublicRouters, { prefix: "/api/v1" });
  fastify.register(PrivateRouters, { prefix: "/api/v1" });
  fastify.register(adminRoute, { prefix: "/admin" });
  fastify.register(portalRoute, { prefix: "/portal" });

  // MCP OAuth (discovery metadata must live at the host root per RFC 8414/9728)
  fastify.register(oauthWellKnownRoute);
  fastify.register(oauthRoute, { prefix: "/oauth" });
  fastify.register(mcpDocsRoute);
  fastify.register(docsRoute);

  // Hooks
  fastify.addHook("onError", async (request, reply, error) => {
    console.log(new Date() + " : " + error?.message || error);
    reply.code(500).send({ success: false, message: error?.message || error });
  });

  // fastify.addHook("onSend", function (request, reply, payload, done) {
  //   try {
  //     if (!reply.sent && payload) {
  //       done(null, payload);
  //     }
  //   } catch (err) {
  //     console.error(new Date().toISOString() + " : " + err?.message || err);
  //   }
  // });

  // Build identity (see src/utils/version.js). Unauthenticated, for deploy
  // smoke checks and monitoring — the same info is embedded in the app UI's
  // sidebar footer / login pages via GET /api/v1/app-config.
  fastify.get("/version", async (request, reply) => {
    reply.send(getBuildInfo());
  });

  let shuttingDown = false;

  // Health check endpoint — LIVENESS: "the process is up and serving".
  // Deliberately checks no dependency, so a database or Redis blip never
  // makes an orchestrator restart a healthy process. Unchanged contract.
  // Use GET /ready for readiness (dependencies + draining).
  fastify.all("/health", async (request, reply) => {
    const healthcheck = {
      uptime: process.uptime(),
      message: "OK",
      timestamp: Date.now(),
      memoryUsage: process.memoryUsage(),
      version: process.version,
      build: getBuildInfo(),
    };
    try {
      reply.code(200).send(healthcheck);
    } catch (error) {
      healthcheck.message = error;
      reply.code(503).send(healthcheck);
    }
  });

  // READINESS: "send me traffic". 503 while draining for shutdown or when
  // PostgreSQL does not answer. Redis is reported but never fails readiness:
  // every Redis-backed cache falls back to the source when it is down.
  // Wrike is not pinged — it is an external dependency per request, and
  // taking every instance out of rotation because Wrike is slow would turn a
  // partial outage into a full one.
  fastify.get("/ready", async (request, reply) => {
    const checks = {};
    let ready = !shuttingDown;

    try {
      const started = Date.now();
      await withTimeout(db.sequelize.query("SELECT 1"), READY_DB_TIMEOUT_MS, "database ping");
      checks.database = { ok: true, latencyMs: Date.now() - started };
    } catch (err) {
      ready = false;
      checks.database = { ok: false, error: err?.message || String(err) };
    }

    const redis = redisClient.status();
    checks.redis = { ok: redis.ready, required: false, ...redis };

    reply.code(ready ? 200 : 503).send({
      status: ready ? "ready" : shuttingDown ? "draining" : "not_ready",
      checks,
      timestamp: Date.now(),
      build: getBuildInfo(),
    });
  });

  // Sync Secrets from Azure Vault at Startup
  await syncSecrets(AZURE_SECRET_NAMES);

  // Sync Wrike Credentials from Database at Startup. No broadcast: a new
  // instance coming up is not a change the others need to react to.
  try {
    await syncWrikeCredentialsFromDB({ broadcast: false });
  } catch (err) {
    console.error(
      "Error syncing Wrike credentials from DB at startup:",
      err.message,
    );
  }

  // Safety-net resync so instances converge even if a cache-bus message is
  // lost (src/utils/wrikeCredentials.js).
  startCredentialsResync();

  // Activity log retention — starts a background sweep so the log table
  // never grows unbounded. Idempotent; safe even if something elsewhere
  // imports src/utils/activityLog.js first.
  startRetentionSweep();
  startMcpTokenSweep();

  // Operational re-syncs. Admin only: the same Authorization: Bearer <admin
  // token> every other admin API takes. Anonymous callers must not be able to
  // make the service hammer Key Vault or the database.
  const syncGuard = { preHandler: [verifyAdminJWT] };

  fastify.get("/api/v1/sync-secrets", syncGuard, async (req, res) => {
    try {
      await syncSecrets(AZURE_SECRET_NAMES);
      console.log("Secrets synchronized successfully");
      res.send({ success: true, message: "Secrets synchronized successfully" });
    } catch (err) {
      console.error(new Date().toISOString(), err);
      res
        .status(500)
        .send({ success: false, message: "Failed to synchronize secrets" });
    }
  });

  // Sync Wrike Credentials from Database
  fastify.get("/api/v1/sync-db-credentials", syncGuard, async (req, res) => {
    try {
      await syncWrikeCredentialsFromDB();
      console.log("Database credentials synchronized successfully");
      res.send({
        success: true,
        message: "Database credentials synchronized successfully",
      });
    } catch (err) {
      console.error(new Date().toISOString(), err);
      res.status(500).send({
        success: false,
        message: "Failed to synchronize database credentials",
      });
    }
  });

  // Root-level favicon — several tools (browsers, Claude.ai's connector
  // list icon lookup, etc.) fetch this conventional path directly rather
  // than reading the MCP serverInfo.icons field, so serve real bytes here
  // too (same icon embedded as a data URI in src/mcp/wrikeIcon.js).
  fastify.get("/favicon.ico", async (req, res) => {
    const base64 = wrikeIconDataUri.split(",")[1];
    res
      .type("image/x-icon")
      .header("Cache-Control", "public, max-age=86400")
      .send(Buffer.from(base64, "base64"));
  });

  // The public sign-in routes below are declared inside plugins so they load
  // after src/plugins: a route declared directly on the root instance misses
  // the rate limit and security headers.
  fastify.register(async (app) => {
    // Generate redirect URL dynamically based on environment selection
    //
    // Open on purpose (the login page calls it before anyone has signed in), so
    // a redirectUri it is given is checked against the environment's redirect
    // allow list before it is signed into the state: an unlisted one is a 400.
    app.get("/get-redirect-url", async (req, res) => {
      try {
        const { redirectUrl } = await findRedirectionURL(req.query, fastify);

        res.send({ success: true, redirectUrl });
      } catch (err) {
        res
          .code(err?.statusCode || 400)
          .send({ success: false, message: err?.message || "Bad request" });
      }
    });

    // Environment list + which one is currently selected, for the root
    // login page's dropdown (frontend/src/pages/RootLogin.tsx fetches this
    // client-side instead of it being server-injected into the HTML — see
    // frontend/src/lib/rootLoginApi.ts).
    app.get("/environments", async (req, res) => {
      // Only the picker's selection is wanted here, so any redirectUri is left
      // out: it is neither used nor worth refusing the list of environments
      // over.
      const { selectedEnvironment } = await findRedirectionURL(
        { ...req.query, redirectUri: undefined },
        fastify,
      );
      const visibleCreds = getCachedVisibleWrikeCredentials();
      const environments = Object.keys(visibleCreds || {});

      // findRedirectionURL can default to the most recently added environment
      // even if it's hidden/admin-only (not in the visible list this dropdown
      // offers) — fall back to the most recent *visible* one so the picker
      // never pre-selects something that isn't one of its own options.
      const resolvedSelection = environments.includes(selectedEnvironment)
        ? selectedEnvironment
        : environments[0] || "";

      res.send({
        success: true,
        environments,
        selectedEnvironment: resolvedSelection,
      });
    });
  });

  // View Handlers
  // Served from the React build (frontend/ -> public/app/, see
  // src/plugins/appStatic.js). autoRedirect is still handled server-side
  // with a raw 302 (must happen before any HTML/JS ever loads) — everything
  // else (environment list, initial redirect URL) is now fetched
  // client-side via /environments and /get-redirect-url instead of being
  // injected into the served HTML, same plain-sendFile pattern as every
  // other migrated page.
  //
  // `calendarSync` is the same idea as `autoRedirect`, for the other sign-in:
  // one address that goes straight to the Calendar Sync flow instead of
  // stopping on this page. It exists so a caller can hand somebody a single
  // link for "put my Wrike tasks in my calendar" without explaining which of
  // the two buttons to press. Like autoRedirect it carries the environment in
  // the same query (environmentId=…), and with neither, the most recently
  // added environment is used.
  fastify.register(async (app) => {
    app.get("/", async (req, res) => {
      const { autoRedirect, calendarSync } = req.query;

      // The purpose is set here rather than taken from the query, so a link
      // carrying this flag cannot ask for an ordinary token instead. This is
      // the same rule /docs/calendar/connect follows, and the flag is spelled
      // out rather than "anything truthy" so a typo starts no sign-in at all.
      if (isCalendarSyncFlag(calendarSync)) {
        const { redirectUrl } = await findRedirectionURL(
          { ...req.query, purpose: TOKEN_PURPOSE.CALENDAR_SYNC },
          fastify,
        );
        return res.redirect(redirectUrl);
      }

      if (autoRedirect == "true" || autoRedirect == "1") {
        const { redirectUrl } = await findRedirectionURL(req.query, fastify);
        return res.redirect(redirectUrl);
      }

      return res.sendFile("root-login.html", process.cwd() + "/public/app");
    });
  });

  // Graceful shutdown. On SIGTERM/SIGINT: mark not-ready (so a balancer polling
  // /ready drains this instance), stop accepting connections and let in-flight
  // requests finish (fastify.close), then release Redis and the DB pool. A
  // hard deadline (SHUTDOWN_TIMEOUT_MS) guarantees the process still exits if
  // something hangs. SIGUSR2 (nodemon restarts) is left alone.
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    fastify.log.info(`${signal} received, shutting down gracefully`);

    const deadline = setTimeout(() => {
      fastify.log.error(`Shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    deadline.unref?.();

    let exitCode = 0;
    try {
      await fastify.close();
    } catch (err) {
      exitCode = 1;
      fastify.log.error(err, "Error while closing HTTP server");
    }

    stopCredentialsResync();
    await redisClient.disconnect().catch(() => {});
    await db.sequelize.close().catch((err) => {
      exitCode = 1;
      fastify.log.error(err, "Error while closing database pool");
    });

    clearTimeout(deadline);
    fastify.log.info("Shutdown complete");
    process.exit(exitCode);
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  // Run the server!
  fastify.listen(
    { port: process.env.PORT, host: "0.0.0.0" },
    function (err, address) {
      if (err) {
        fastify.log.error(err);
      }
      fastify.log.info(`Server listening on ${address}`);
    },
  );
})();
