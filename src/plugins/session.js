"use strict";

const fp = require("fastify-plugin");
require("dotenv").config();

const session = require("@fastify/session");
const SequelizeStore = require("connect-session-sequelize")(session.Store);
const db = require("../../models");

// @fastify/session >= 11.1.6 updates an existing session through
// compareAndSet. connect-session-sequelize does not provide it, and the one it
// inherits from the in-memory base store fails on every call.
class SessionStore extends SequelizeStore {
  // Write only if the row still exists and holds the expected generation, so a
  // request that started before a logout or regenerate cannot restore it.
  compareAndSet(sid, expectedGeneration, data, callback) {
    this.options.db
      .transaction(async (transaction) => {
        const row = await this.sessionModel.findOne({
          where: { sid },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        const stored = row && JSON.parse(row.data);
        const generation = stored?.__fastifySessionMetadata?.generation ?? sid;

        if (!row || generation !== expectedGeneration) {
          const error = new Error("The session does not exist or has changed");
          error.code = "ENOENT";
          throw error;
        }

        await row.update(
          { data: JSON.stringify(data), expires: this.expiration(data) },
          { transaction },
        );
      })
      .then(
        () => callback(),
        (error) => callback(error),
      );
  }
}

module.exports = fp(async function (fastify, opts) {
  fastify.register(session, {
    cookieName: "sessionId",
    saveUninitialized: false,
    secret: process.env.SESSION_SECRET,
    cookie: {
      // "auto": Secure whenever the request arrived over HTTPS (honours
      // X-Forwarded-Proto via trustProxy, see src/index.js), so production
      // behind TLS gets a Secure cookie while plain-http local dev still works.
      // SESSION_COOKIE_SECURE=true forces it on regardless.
      secure: process.env.SESSION_COOKIE_SECURE === "true" ? true : "auto",
      httpOnly: true,
      sameSite: process.env.SESSION_COOKIE_SAMESITE || "lax",
      maxAge: 259200000,
    },
    store: new SessionStore({
      db: db.sequelize,
      tableName: "sessions",
      disableTouch: true,
      expiration: 259200000,
      checkExpirationInterval: 900000,
    }),
  });
});
