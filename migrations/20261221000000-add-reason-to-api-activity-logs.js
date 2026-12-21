"use strict";

/**
 * Why a call was refused, in a form a filter and a person can both use.
 *
 * `code` says what the gate decided (UNAUTHORIZED, TOKEN_INVALID, ...). For a
 * call that never signed in that is not enough: TOKEN_INVALID covers an
 * expired token, a revoked sign-in, the wrong kind of token and a token whose
 * record is gone, and each of those needs a different fix. `reason` holds the
 * specific one (no_token, expired, revoked, wrong_token_type, token_not_found,
 * invalid_token) or, for a sign-in step under /oauth, the step's failure.
 *
 * Never holds a token: only a short, fixed vocabulary.
 *
 * The (code, created_at) index backs the "not signed in" filter and the
 * grouped view of repeated rejections.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn("api_activity_logs", "reason", {
      type: Sequelize.STRING(64),
      allowNull: true,
      comment: "Specific refusal reason, or null when there is none",
    });

    await queryInterface.addIndex("api_activity_logs", ["code", "created_at"], {
      name: "api_activity_logs_code_created_idx",
    });
  },

  down: async (queryInterface) => {
    await queryInterface.removeIndex(
      "api_activity_logs",
      "api_activity_logs_code_created_idx",
    );
    await queryInterface.removeColumn("api_activity_logs", "reason");
  },
};
