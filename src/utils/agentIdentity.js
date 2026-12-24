/**
 * Turns a call's stored User-Agent header into a friendly client label —
 * "Claude", "ChatGPT", "VS Code", "GitHub Copilot", and so on — for the
 * Activity Log's Client column and filter.
 *
 * There is no MCP client-info handshake captured anywhere in this codebase
 * (no server here reads the `initialize` request's `clientInfo`), so the
 * User-Agent header src/utils/capture.js already stores on every row
 * (`request_payload.headers['user-agent']`) is the only signal available.
 * That means this is best-effort: an agent that sends a generic or spoofed
 * UA, or none at all, falls through to "Other" / "Unknown" rather than a
 * wrong guess.
 *
 * Patterns are ordered most-specific first, since several of these overlap
 * (VS Code's own UA also shows up inside a Copilot Chat request).
 */

/**
 * One entry per recognised client. `terms` are plain substrings (used for
 * the server-side filter, a SQL ILIKE per term — see agentFilterClause
 * below) rather than the `re` regex, because a regex alternation doesn't
 * translate to a single ILIKE pattern; `re` (built from the same terms,
 * plus the odd extra case a substring can't express, like Claude Code's
 * "not Claude" carve-out) is what the display label actually matches on,
 * so keeping both in one entry is what keeps them from drifting apart.
 */
const PATTERNS = [
  // MCP/agent clients — the ones the console actually gets asked about.
  {
    key: "claude_code",
    label: "Claude Code",
    // "claude-code" in a user-agent, "Claude Code" as a registered client name.
    terms: ["claude-code", "claude code"],
    re: /claude[\s_-]?code/i,
  },
  {
    key: "claude",
    label: "Claude",
    terms: ["claude", "anthropic"],
    re: /claude(?!.?code)|anthropic-claude/i,
  },
  { key: "chatgpt", label: "ChatGPT", terms: ["chatgpt", "openai"], re: /chatgpt|openai/i },
  // Copilot Studio (user-agent "CopilotStudio") must come before the generic
  // copilot entry below, or it is labelled GitHub Copilot.
  {
    key: "copilot_studio",
    label: "Copilot Studio",
    terms: ["copilotstudio", "copilot studio", "copilot-studio"],
    re: /copilot[\s_-]?studio/i,
  },
  {
    key: "copilot",
    label: "GitHub Copilot",
    terms: ["copilot"],
    // Anything with "copilot" in it that is not Copilot Studio.
    notTerms: ["copilotstudio", "copilot studio", "copilot-studio"],
    re: /copilot(?![\s_-]?studio)/i,
  },
  { key: "cursor", label: "Cursor", terms: ["cursor"], re: /cursor/i },
  { key: "windsurf", label: "Windsurf", terms: ["windsurf"], re: /windsurf/i },
  {
    key: "vscode",
    label: "VS Code",
    terms: ["vscode", "visual studio code"],
    re: /vscode|visual studio code/i,
  },
  {
    key: "jetbrains",
    label: "JetBrains",
    terms: ["jetbrains", "intellij", "webstorm", "pycharm"],
    re: /jetbrains|intellij|webstorm|pycharm/i,
  },
  { key: "cline", label: "Cline", terms: ["cline"], re: /\bcline\b/i },

  // Browsers — a human using the admin/portal console itself, or testing a
  // token by hand in a browser tab.
  { key: "chrome", label: "Chrome", terms: ["chrome/"], re: /chrome\//i },
  { key: "edge", label: "Edge", terms: ["edg/"], re: /edg\//i },
  { key: "firefox", label: "Firefox", terms: ["firefox/"], re: /firefox\//i },
  { key: "safari", label: "Safari", terms: ["safari/"], re: /safari\//i },

  // Scripts and tooling — the other common source of real traffic.
  { key: "postman", label: "Postman", terms: ["postman"], re: /postman/i },
  { key: "curl", label: "curl", terms: ["curl/"], re: /^curl\//i },
  {
    key: "python",
    label: "Python",
    terms: ["python-requests", "python-urllib"],
    re: /python-requests|python-urllib/i,
  },
  {
    key: "node",
    label: "Node.js",
    terms: ["node-fetch", "axios", "node.js"],
    re: /node-fetch|axios|node\.js/i,
  },
];

/**
 * `row` is one activity-log row as List/ExportRows already return it
 * (request_payload included). Returns a stable key (for filtering/grouping)
 * and a display label. `unknown` means no User-Agent was captured at all;
 * `other` means one was captured but matched none of the known clients.
 */
/**
 * Generic HTTP libraries. Their user-agent says what the code is built with, not
 * which product made the call, so a registered OAuth client's own name beats
 * them (Claude's servers sign in with `python-httpx`). A user-agent that names a
 * product (a browser, an IDE) is never overridden: that is the real caller.
 */
const LIBRARY_KEYS = new Set(["python", "node", "curl"]);

const matchText = (text) =>
  typeof text === "string" && text ? PATTERNS.find((p) => p.re.test(text)) : null;

export const agentIdentityOf = (row) => {
  const ua = row?.request_payload?.headers?.["user-agent"];
  // The name the client registered under at /oauth/register, stored on the
  // sign-in rows (token, refresh, authorize) because their user-agent rarely
  // identifies the product (src/utils/preAuthActivity.js).
  const registered = matchText(row?.request_payload?.oauth_client_name);
  const fromUa = matchText(ua);
  if (registered && (!fromUa || LIBRARY_KEYS.has(fromUa.key))) {
    return { key: registered.key, label: registered.label };
  }
  if (!ua || typeof ua !== "string") return { key: "unknown", label: "Unknown" };

  const hit = PATTERNS.find((p) => p.re.test(ua));
  return hit ? { key: hit.key, label: hit.label } : { key: "other", label: "Other" };
};

/**
 * The name the client gave in its `initialize` call (`clientInfo.name`, e.g.
 * "McpToolsListClient"), read from the captured request body. Null when the
 * request was not an initialize, or carried no name. Shown in the row details
 * only: it identifies the software, but unlike the User-Agent it is not a
 * column the filter runs on.
 */
export const clientInfoNameOf = (row) => {
  const body = row?.request_payload?.body;
  const messages = Array.isArray(body) ? body : body ? [body] : [];
  for (const msg of messages) {
    if (msg?.method !== "initialize") continue;
    const name = msg?.params?.clientInfo?.name;
    if (typeof name === "string" && name.trim()) return name.trim().slice(0, 100);
  }
  return null;
};

/** The vocabulary the filter/column offer, in the order they should list —
    recognised clients first, then the two catch-alls. */
export const AGENT_OPTIONS = [
  ...PATTERNS.map((p) => ({ value: p.key, label: p.label })),
  { value: "other", label: "Other" },
  { value: "unknown", label: "Unknown" },
];

const KNOWN_KEYS = new Set(PATTERNS.map((p) => p.key));

/**
 * Builds the Sequelize `where` fragment for `agentKey` — one ILIKE per term
 * for a recognised client (OR'd together, since any of its terms counts as
 * a match), or the special "no header at all" / "header present but
 * unrecognised" cases for unknown/other.
 *
 * Postgres-specific (JSON path + ILIKE), matching how List/ExportRows
 * already filter this same column (Op.iLike is already in use there) — this
 * app's models/api_activity_logs.js is Postgres-only (JSON column type,
 * existing Op.iLike usage), so no other dialect needs covering here.
 *
 * Returns `null` for an unrecognised key (falls through to "no filter")
 * rather than throwing — the route validates the key against AGENT_OPTIONS
 * before this is ever called, so null here is a defensive fallback, not the
 * expected path.
 */
export const agentFilterClause = (agentKey, { Op }) => {
  // Sequelize/Postgres nested-JSON-path syntax: a dot-joined STRING key,
  // not an array — `{ [["a","b"]]: ... }` silently stringifies to the
  // literal column name "a,b" instead of a JSON path (confirmed against
  // this project's actual Sequelize version before relying on it), while
  // `"a.b"` compiles to `"col"#>>'{a,b}'`, the real Postgres JSON extraction
  // operator.
  const uaPath = "request_payload.headers.user-agent";
  const namePath = "request_payload.oauth_client_name";

  const anyOf = (path, terms) => ({
    [Op.or]: terms.map((t) => ({ [path]: { [Op.iLike]: `%${t}%` } })),
  });
  const allTerms = PATTERNS.flatMap((p) => p.terms);
  // A user-agent that names a product, as opposed to an HTTP library.
  const productTerms = PATTERNS.filter((p) => !LIBRARY_KEYS.has(p.key)).flatMap(
    (p) => p.terms,
  );

  if (agentKey === "unknown") {
    // No header captured at all: either the key path is null, or the
    // request_payload itself is null (a row from before headers were
    // captured, or a call that failed before any payload was recorded). A
    // sign-in row that carries a recognised OAuth client name is labelled by it,
    // so it is not unknown.
    return {
      [Op.and]: [
        { [Op.or]: [{ request_payload: null }, { [uaPath]: null }] },
        { [Op.not]: anyOf(namePath, allTerms) },
      ],
    };
  }

  if (agentKey === "other") {
    // A header was captured, but it matched none of the known clients: NOT
    // any of their terms, and not null.
    return {
      [Op.and]: [
        { [uaPath]: { [Op.ne]: null } },
        { [Op.not]: anyOf(uaPath, allTerms) },
        { [Op.not]: anyOf(namePath, allTerms) },
      ],
    };
  }

  if (!KNOWN_KEYS.has(agentKey)) return null;

  const entry = PATTERNS.find((p) => p.key === agentKey);
  // e.g. GitHub Copilot: matches "copilot", but not the Copilot Studio ones.
  const notThese = (path) =>
    entry.notTerms?.length ? [{ [Op.not]: anyOf(path, entry.notTerms) }] : [];

  // The row is labelled by its user-agent...
  const byUa = {
    [Op.and]: [
      anyOf(uaPath, entry.terms),
      ...notThese(uaPath),
      // ...unless it is a generic HTTP library, which a registered client's
      // name overrides (agentIdentityOf).
      ...(LIBRARY_KEYS.has(entry.key) ? [{ [Op.not]: anyOf(namePath, allTerms) }] : []),
    ],
  };
  // ...or, when that says nothing about the product, by the client's name.
  const byName = {
    [Op.and]: [
      anyOf(namePath, entry.terms),
      ...notThese(namePath),
      { [Op.not]: anyOf(uaPath, productTerms) },
    ],
  };
  return { [Op.or]: [byUa, byName] };
};
