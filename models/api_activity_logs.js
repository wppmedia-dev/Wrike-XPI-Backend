"use strict";

const { Model } = require("sequelize");

module.exports = (sequelize, DataTypes) => {
  class ApiActivityLogs extends Model {
    static associate(models) {
      ApiActivityLogs.belongsTo(models.WrikeCredentials, {
        as: "environment",
        foreignKey: "env_id",
        onUpdate: "CASCADE",
        onDelete: "SET NULL",
      });
    }
  }

  ApiActivityLogs.init(
    {
      id: {
        primaryKey: true,
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
      },
      env_id: { type: DataTypes.UUID, allowNull: true },
      environment_name: { type: DataTypes.STRING(255), allowNull: true }, // Which token made the call. Null for rows written before this column
      // existed, for the public token-service routes, and for any call that
      // fails before a token is identified. See
      // migrations/20260917000001-add-token-id-to-api-activity-logs.js.
      token_id: {
        type: DataTypes.UUID,
        allowNull: true,
        comment: "user_tokens.id of the token that made the call",
      },
      surface: { type: DataTypes.ENUM("rest", "mcp"), allowNull: false },
      actor_email: { type: DataTypes.STRING(320), allowNull: true },
      action: { type: DataTypes.STRING(255), allowNull: true },
      resource: { type: DataTypes.STRING(255), allowNull: false },
      method: { type: DataTypes.STRING(8), allowNull: true },
      allowed: { type: DataTypes.BOOLEAN, allowNull: false },
      code: { type: DataTypes.STRING(64), allowNull: true },
      status_code: { type: DataTypes.INTEGER, allowNull: true },
      ip: { type: DataTypes.STRING(64), allowNull: true },
      category: { type: DataTypes.STRING(32), allowNull: true },
      /**
       * The MCP tool(s) this request called, comma-separated in call order.
       * Null for REST rows, and for an MCP request that only handshook (an
       * `initialize` or `tools/list` exchanges no tool call). Written after the
       * call completes, onto the row the request already wrote — see
       * migrations/20260918150000-add-mcp-tool-to-api-activity-logs.js.
       */
      mcp_tool: { type: DataTypes.STRING(255), allowNull: true },
      /**
       * The reference the caller was shown when this request failed, so the
       * message they are holding can be looked up. Null on a successful call —
       * a reference is only created for an error response. See
       * migrations/20260918160000-add-reference-id-to-api-activity-logs.js.
       */
      reference_id: { type: DataTypes.STRING(32), allowNull: true },
      /**
       * The specific refusal reason (no_token, expired, revoked,
       * wrong_token_type, token_not_found, ...) or a sign-in step's failure.
       * Never a token. See
       * migrations/20261221000000-add-reason-to-api-activity-logs.js.
       */
      reason: { type: DataTypes.STRING(64), allowNull: true },
      request_payload: { type: DataTypes.JSON, allowNull: true },
      response_payload: { type: DataTypes.JSON, allowNull: true },
      created_at: { type: DataTypes.DATE },
    },
    {
      sequelize,
      modelName: "ApiActivityLogs",
      tableName: "api_activity_logs",
      underscored: true,
      createdAt: "created_at",
      updatedAt: false,
    },
  );

  return ApiActivityLogs;
};
