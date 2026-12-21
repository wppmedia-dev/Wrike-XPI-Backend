/**
 * What marks an activity row as "not signed in". A leaf module (no imports), so
 * the activity controller and the pre-sign-in logger can both use it without
 * importing each other.
 */

/** The `code` values that mean "this call never signed in". */
export const NOT_SIGNED_IN_CODES = ["UNAUTHORIZED", "TOKEN_INVALID"];

/** `category` of the rows that record a sign-in step under /oauth. */
export const OAUTH_CATEGORY = "oauth";

// A whole reference as the error message shows it: XPI-MCP-4K7P2QWD.
const FULL_REFERENCE_RE =
  /^XPI-(?:API|MCP)-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/i;

/** True for a complete XPI reference, not a fragment of one. */
export const isFullReference = (value) =>
  FULL_REFERENCE_RE.test(String(value || "").trim());
