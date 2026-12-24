import { adminFetch } from "./authApi";

/* ── Types ──────────────────────────────────────────────────────────────
   Mirrors /api/v1/admin/activity/* (src/routes/admin/activity/index.js). */

export type Surface = "rest" | "mcp";

export interface ActivityRow {
  id: string;
  env_id: string | null;
  environment_name: string | null;
  /** The token that made the call — null for rows written before this was
      recorded, and for calls that fail before a token is identified. */
  token_id: string | null;
  surface: Surface;
  actor_email: string | null;
  action: string | null;
  resource: string;
  method: string | null;
  allowed: boolean;
  code: string | null;
  status_code: number | null;
  ip: string | null;
  category: string | null;
  /**
   * A friendly label for the caller's client (Claude, ChatGPT, VS Code,
   * GitHub Copilot, …), derived server-side from the stored User-Agent
   * header — there is no MCP client-info handshake captured anywhere in
   * this codebase, so the HTTP header is the only signal available. "Other"
   * means a header was captured but matched none of the known clients;
   * "Unknown" means no header was captured at all.
   */
  client: string;
  /**
   * The MCP tool(s) the agent called, in call order. Null for REST rows and for
   * an MCP request that only handshook — the row is written before the tool
   * runs, and annotated once it has (src/controllers/activityLog.js
   * SetMcpTools).
   */
  mcp_tool: string | null;
  /**
   * The reference the caller was shown when this call failed (the `reference`
   * field in the error body, "XPI-XXXXXXXX"). Set only on error rows: a call
   * that succeeded was never given one. src/utils/activityReference.js.
   */
  reference_id: string | null;
  /** Why the call was refused: no_token, expired, revoked, wrong_token_type,
      token_not_found, invalid_token — or a sign-in step's failure. Never a token. */
  reason: string | null;
  /** The name the client gave in its initialize call (clientInfo.name). */
  client_info_name: string | null;
  /** False for a call refused before any sign-in was proven. */
  signed_in: boolean;
  /** Permitted, but the tool or request then failed (an error status). */
  failed: boolean;
  request_payload: unknown;
  response_payload: unknown;
  created_at: string;
}

export interface ActivityList {
  rows: ActivityRow[];
  total: number;
  limit: number;
  offset: number;
}

export interface ActivitySummary {
  total: number;
  allowed: number;
  denied: number;
}

export interface ActivityConfig {
  retention_days: number;
}

export interface ActivityFilters {
  env_id?: string;
  /** Exact token id — what the API Tokens table's "Activity logs" action
      sets, so the page opens on one token's history. */
  token_id?: string;
  /** Everything done with sign-ins from one registered OAuth client — what
      the OAuth Clients table's "Activity log" action sets. */
  oauth_client_id?: string;
  /** The one search box: matched against the caller's email and the reference
      id of a failed call, as substrings. */
  search?: string;
  surface?: Surface;
  allowed?: boolean;
  /** false = only calls refused before any sign-in (no token, or a token that
      was refused). */
  signed_in?: boolean;
  /** true = calls that were permitted but then failed (an error status). */
  failed?: boolean;
  /** One IP range as a group names it: an IPv4 /24 ("203.0.113.0/24") or an
      IPv6 /64 ("2001:db8:0:1::/64") — what "View calls" on a group applies. */
  ip_range?: string;
  /** Comma-separated GroupDimensions; only the /groups route reads it. */
  group_by?: string;
  /** The client key from AGENT_OPTIONS (src/utils/agentIdentity.js) — e.g.
      "claude", "copilot", "vscode", "other", "unknown". */
  agent?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

const BASE = "/api/v1/admin/activity";

async function request<T>(path: string): Promise<T> {
  const res = await adminFetch(`${BASE}${path}`);
  const json = await res.json().catch(() => null);

  if (!res.ok || json?.success === false) {
    throw new Error(json?.message || "Request failed");
  }

  return json?.data as T;
}

/**
 * A date input gives "YYYY-MM-DD". Sent as-is the server reads it as UTC
 * midnight, so a "to" date excluded its whole day and both ends were off by
 * the viewer's UTC offset. Turn it into the viewer's local start / end of that
 * day, as an absolute instant.
 */
const dayBoundary = (value: string, end: boolean): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return value;
  const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
  const date = end ? new Date(y, mo, d, 23, 59, 59, 999) : new Date(y, mo, d, 0, 0, 0, 0);
  return date.toISOString();
};

const qs = (filters: ActivityFilters): string => {
  const params = new URLSearchParams();
  if (filters.env_id) params.set("env_id", filters.env_id);
  if (filters.token_id) params.set("token_id", filters.token_id);
  if (filters.oauth_client_id) params.set("oauth_client_id", filters.oauth_client_id);
  if (filters.search) params.set("search", filters.search);
  if (filters.surface) params.set("surface", filters.surface);
  if (filters.allowed !== undefined) params.set("allowed", String(filters.allowed));
  if (filters.signed_in !== undefined) params.set("signed_in", String(filters.signed_in));
  if (filters.failed) params.set("failed", "true");
  if (filters.ip_range) params.set("ip_range", filters.ip_range);
  if (filters.group_by) params.set("group_by", filters.group_by);
  if (filters.agent) params.set("agent", filters.agent);
  if (filters.from) params.set("from", dayBoundary(filters.from, false));
  if (filters.to) params.set("to", dayBoundary(filters.to, true));
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.offset) params.set("offset", String(filters.offset));
  const s = params.toString();
  return s ? `?${s}` : "";
};

export const getActivityConfig = () => request<ActivityConfig>("/config");

/** The strip above the list counts the same slice of the log the list shows,
    so a token-filtered view does not report the whole environment's totals. */
export const getActivitySummary = (
  filters: { env_id?: string; token_id?: string; oauth_client_id?: string } = {},
) => {
  const params = new URLSearchParams();
  if (filters.env_id) params.set("env_id", filters.env_id);
  if (filters.token_id) params.set("token_id", filters.token_id);
  if (filters.oauth_client_id) params.set("oauth_client_id", filters.oauth_client_id);
  const s = params.toString();
  return request<ActivitySummary>(`/summary${s ? `?${s}` : ""}`);
};

export const listActivity = (filters: ActivityFilters = {}) =>
  request<ActivityList>(`${qs(filters)}`);

/* ── Grouped view ───────────────────────────────────────────────────────
   Mirrors GET /api/v1/admin/activity/groups (ActivityLog.Groups). */

/** What repeated rejections can be folded by. */
export type GroupDimension = "environment" | "client" | "ip_range" | "reason";

export interface ActivityGroup {
  /** null when that dimension was not grouped by. */
  environment_id: string | null;
  environment_name: string | null;
  client: string | null;
  /** "203.0.113.0/24", "2001:db8:0:1::/64" or "unknown". */
  ip_range: string | null;
  reason: string | null;
  /** Calls refused before sign-in, in this group. */
  rejected: number;
  /** Calls that DID sign in from the same place. */
  signed_in: number;
  /** Rejected from here and never once signed in: a broken connector, not a retry. */
  never_signed_in: boolean;
  /** Reason -> how many of the rejected calls had it. */
  reasons: Record<string, number>;
  distinct_ips: number;
  first_seen: string;
  last_seen: string;
  /** One reference from the group, to open a real call. */
  sample_reference: string | null;
}

export interface ActivityGroups {
  group_by: GroupDimension[];
  groups: ActivityGroup[];
  totals: { groups: number; rejected: number; never_signed_in_groups: number };
  /** The scan hit its cap: the groups shown are the biggest, not all of them. */
  truncated: boolean;
}

export const listActivityGroups = (filters: ActivityFilters = {}) =>
  request<ActivityGroups>(`/groups${qs(filters)}`);

/**
 * GET /api/v1/admin/activity/export — same filters as the list, minus
 * pagination, streamed back as a CSV file. Goes through adminFetch (not a
 * plain <a href>) because the route needs the Bearer token; the response is
 * read as a blob and handed to the browser as a download rather than
 * navigated to, so the admin console never leaves the page.
 */
export const exportActivityCsv = async (
  filters: Omit<ActivityFilters, "limit" | "offset"> = {},
): Promise<void> => {
  const res = await adminFetch(`${BASE}/export${qs(filters)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.message || "Export failed");
  }
  const blob = await res.blob();
  const match = res.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/);
  downloadBlob(blob, match?.[1] || "activity-log.csv");
};

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
