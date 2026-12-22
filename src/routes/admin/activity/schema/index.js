import { AGENT_OPTIONS } from "../../../../utils/agentIdentity";

// The set of client keys the "Client" filter accepts — kept in lockstep with
// the detection list (src/utils/agentIdentity.js) rather than duplicated
// here, so a client added to one is valid input on the other automatically.
const AGENT_KEYS = AGENT_OPTIONS.map((o) => o.value);

export const ListSchema = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        env_id: { type: "string", format: "uuid" },
        // Set by the API Tokens table's "Activity logs" row action, so the
        // log opens filtered to one token instead of its whole environment.
        token_id: { type: "string", format: "uuid" },
        // Set by the OAuth Clients table's "Activity log" row action: everything
        // done with sign-ins that came from one registered OAuth client.
        oauth_client_id: { type: "string", format: "uuid" },
        // The console's one search box. Free text across the columns a person
        // arrives with: the caller's email, or the reference id from an error
        // message. Both are matched as substrings, so a partial reference is
        // enough.
        search: { type: "string", maxLength: 320 },
        surface: { type: "string", enum: ["rest", "mcp"] },
        allowed: { type: "string", enum: ["true", "false"] },
        // "false" = only calls refused before any sign-in (no token, or a
        // token that was refused); "true" = everything else.
        signed_in: { type: "string", enum: ["true", "false"] },
        // "true" = permitted calls that then failed (an error status).
        failed: { type: "string", enum: ["true"] },
        // One IPv4 /24, as a group's "IP range" names it (203.0.113.0/24).
        ip_range: { type: "string", maxLength: 64 },
        // The client that made the call (Claude, ChatGPT, VS Code, GitHub
        // Copilot, …), derived from the stored User-Agent header — see
        // src/utils/agentIdentity.js for why this isn't its own column.
        agent: { type: "string", enum: AGENT_KEYS },
        from: { type: "string" },
        to: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        offset: { type: "integer", minimum: 0 },
      },
    },
  },
};

export const SummarySchema = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        env_id: { type: "string", format: "uuid" },
        token_id: { type: "string", format: "uuid" },
        // Set by the OAuth Clients table's "Activity log" row action: everything
        // done with sign-ins that came from one registered OAuth client.
        oauth_client_id: { type: "string", format: "uuid" },
        since: { type: "string" },
      },
    },
  },
};

// Same shape as ListSchema minus limit/offset — export has no page.
export const ExportSchema = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        env_id: { type: "string", format: "uuid" },
        token_id: { type: "string", format: "uuid" },
        // Set by the OAuth Clients table's "Activity log" row action: everything
        // done with sign-ins that came from one registered OAuth client.
        oauth_client_id: { type: "string", format: "uuid" },
        search: { type: "string", maxLength: 320 },
        surface: { type: "string", enum: ["rest", "mcp"] },
        allowed: { type: "string", enum: ["true", "false"] },
        // "false" = only calls refused before any sign-in (no token, or a
        // token that was refused); "true" = everything else.
        signed_in: { type: "string", enum: ["true", "false"] },
        // "true" = permitted calls that then failed (an error status).
        failed: { type: "string", enum: ["true"] },
        // One IPv4 /24, as a group's "IP range" names it (203.0.113.0/24).
        ip_range: { type: "string", maxLength: 64 },
        agent: { type: "string", enum: AGENT_KEYS },
        from: { type: "string" },
        to: { type: "string" },
      },
    },
  },
};

/**
 * Repeated rejections, grouped (ActivityLog.Groups). The same scope filters as
 * the list, minus paging and result: the grouped view is always "calls that
 * were refused before sign-in", so those two controls do not apply.
 */
export const GroupsSchema = {
  schema: {
    querystring: {
      type: "object",
      properties: {
        env_id: { type: "string", format: "uuid" },
        token_id: { type: "string", format: "uuid" },
        oauth_client_id: { type: "string", format: "uuid" },
        search: { type: "string", maxLength: 320 },
        agent: { type: "string", enum: AGENT_KEYS },
        from: { type: "string" },
        to: { type: "string" },
        // Comma-separated subset of environment, client, ip_range, reason.
        group_by: {
          type: "string",
          pattern: "^(environment|client|ip_range|reason)(,(environment|client|ip_range|reason))*$",
        },
      },
    },
  },
};
