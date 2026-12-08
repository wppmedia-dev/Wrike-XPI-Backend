import { useEffect, useMemo, useRef, useState } from "react";
import xtendIcon from "../assets/xtend-logo-icon.png";
import {
  canPortal,
  clearPortalSession,
  createPortalEnvironment,
  deletePortalEnvironment,
  getMyPortalPermissions,
  getPortalOverview,
  getPortalRole,
  getPortalToken,
  listPortalEnvironmentsFull,
  updatePortalEnvironment,
  type PortalEnvironmentFull,
  type PortalEnvironmentInput,
  type PortalOverview,
  type PortalPermissionMatrix,
} from "../lib/portalAuthApi";
import { fetchAppConfig, DEFAULT_CONFIG, type AppConfig } from "../lib/appConfig";
import type { AdminToken } from "../lib/tokenPermissionsApi";
import { PageHeader, TopbarProvider, useTopbar } from "../components/ui/PageHeader";
import { useHashPage } from "../lib/useHashPage";
import EnvBadge from "../components/EnvBadge";
import WrikeEndpointPreview from "../components/WrikeEndpointPreview";
import McpLifetimeFields, {
  emptyLifetime,
  lifetimeFromSeconds,
  lifetimeToSeconds,
} from "../components/McpLifetimeFields";
import BuildTag from "../components/BuildTag";
import PortalActivityPage from "./PortalActivityPage";
import PortalCachePage from "./PortalCachePage";
import OAuthClients from "./OAuthClients";
import SyncSettings from "./SyncSettings";
import McpTokenSettings from "./McpTokenSettings";
import CrossTokenAccessSetting from "./CrossTokenAccessSetting";
import { portalSyncApi } from "../lib/portalSyncApi";
import { portalOAuthClientsApi } from "../lib/portalOAuthClientsApi";
import PortalApiTokensPage from "./PortalApiTokensPage";
import PortalEnvironmentAccess from "./PortalEnvironmentAccess";
import RedirectUrls from "./RedirectUrls";
import { PortalEnvironmentsTable } from "./PortalEnvironmentsTable";
import { PORTAL_HELP } from "../lib/pageHelp";
import TokenPermissions, {
  ENVIRONMENT_MODULES_COPY,
  type TokenPermissionsApi,
} from "./TokenPermissions";
import {
  getPortalEnvironmentModulePermissions,
  getPortalEnvironmentModulesCatalog,
  savePortalEnvironmentModulePermissions,
} from "../lib/portalEnvironmentModulesApi";
import "./PortalHome.css";

type PageId =
  | "overview"
  | "environments"
  | "api-tokens"
  | "activity"
  | "cache"
  | "oauth-clients"
  | "sync"
  | "security";

/**
 * The environment module-permission grid, pointed at the portal's own
 * endpoints. Module scope so its identity is stable: the editor's load effect
 * deliberately does not depend on it, and an object rebuilt on every render
 * would either refetch constantly or read a stale session. `getPortalToken()`
 * is called at request time for the same reason, so a re-login is picked up.
 */
const PORTAL_ENVIRONMENT_MODULES_API: TokenPermissionsApi = {
  loadCatalog: async () =>
    getPortalEnvironmentModulesCatalog(getPortalToken() || ""),
  load: async (envId) =>
    getPortalEnvironmentModulePermissions(getPortalToken() || "", envId),
  save: async (envId, permissions) =>
    savePortalEnvironmentModulePermissions(
      getPortalToken() || "",
      envId,
      permissions,
    ),
};

const PAGE_NAMES: Record<PageId, string> = {
  overview: "Overview",
  environments: "My Environments",
  "api-tokens": "Sessions",
  activity: "Activity Logs",
  cache: "Cache Settings",
  "oauth-clients": "OAuth Clients",
  sync: "Sync",
  security: "Security",
};

const PAGE_IDS = Object.keys(PAGE_NAMES) as PageId[];

/* ── Small shared helpers (ported 1:1 from the EJS <script>) ───────────── */

function decodeJwtPayload(
  token: string,
): { username?: string; email?: string; role?: string } | null {
  try {
    return JSON.parse(atob(token.split(".")[1]));
  } catch {
    return null;
  }
}

function formatLocalDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleString("en-US", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
  } catch {
    return "——";
  }
}

function escHtml(str: string | null | undefined): string {
  const div = document.createElement("div");
  div.textContent = str || "";
  return div.innerHTML;
}

/** Mask helper — shows first 6 chars + bullets, ported 1:1 from the EJS `mask()`. */
function maskHtml(str: string | null | undefined): string {
  if (!str) return '<span class="mval">—</span>';
  const visible = escHtml(str.substring(0, Math.min(6, str.length)));
  return `<span class="mval">${visible}••••••</span>`;
}

function toast(msg: string, type: "success" | "error" | "info" | "warning") {
  const palettes: Record<string, string> = {
    success: "linear-gradient(135deg,#008262,#006d52)",
    error: "linear-gradient(135deg,#f85149,#d03030)",
    info: "linear-gradient(135deg,#008262,#005c46)",
    warning: "linear-gradient(135deg,#d29922,#b07d12)",
  };
  const icons: Record<string, string> = {
    success: "fa-circle-check",
    error: "fa-circle-xmark",
    info: "fa-circle-info",
    warning: "fa-triangle-exclamation",
  };
  const Toastify = window.Toastify;
  if (!Toastify) return;
  const iconCls = icons[type] || "fa-circle-info";
  // Built as nodes so the message is only ever text, never parsed as HTML.
  const toastBody = document.createElement("div");
  toastBody.style.cssText = "display:flex;align-items:center;gap:10px";
  const icon = document.createElement("i");
  icon.className = `fa-solid ${iconCls}`;
  icon.style.cssText = "flex:none;color:#fff;font-size:15px";
  const text = document.createElement("span");
  text.style.flex = "1";
  text.textContent = msg || "";
  toastBody.append(icon, text);
  const toastInstance = Toastify({
    text: "",
    duration: 4500,
    gravity: "top",
    position: "right",
    stopOnFocus: true,
    style: {
      background: palettes[type] || palettes.info,
      borderRadius: "8px",
      fontFamily: "'Inter',sans-serif",
      fontSize: "13.5px",
      padding: "12px 18px",
      boxShadow: "0 6px 24px rgba(0,0,0,0.28)",
      minWidth: "260px",
    },
  }).showToast();
  // This Toastify build does not honour escapeHTML:false, so the icon/message
  // nodes are placed straight into the toast node after showToast().
  toastInstance?.toastElement?.replaceChildren(toastBody);
}

function StatusBadge({ active }: { active: boolean }) {
  return active ? (
    <span className="badge badge-success">
      <span className="dot" /> Active
    </span>
  ) : (
    <span className="badge badge-danger">
      <span className="dot" /> Inactive
    </span>
  );
}

const EMPTY_FORM = {
  name: "",
  clientId: "",
  clientSecret: "",
  accountId: "",
  xpiApiModules: "",
  xpiApiServices: "",
  xpiEntity: "",
  xpiFieldMapping: "",
  xpiReqFormField: "",
  xpiReqFormMapping: "",
  xpiSpaceName: "",
  campaignSpace: "",
  wrikeApiHost: "",
  // Per-environment MCP token lifetimes; a blank amount inherits the global value.
  mcpAccess: emptyLifetime("hours"),
  mcpRefresh: emptyLifetime("days"),
  active: true,
  visible: true,
  xtendTools: true,
};

type EnvForm = typeof EMPTY_FORM;

function formFromEnv(env: PortalEnvironmentFull): EnvForm {
  return {
    name: env.environment_name || "",
    clientId: env.client_id || "",
    clientSecret: env.client_secret || "",
    accountId: env.account_id || "",
    xpiApiModules: env.xpi_api_modules_datahub_id || "",
    xpiApiServices: env.xpi_api_services_datahub_id || "",
    xpiEntity: env.xpi_entity_datahub_id || "",
    xpiFieldMapping: env.xpi_field_mapping_datahub_id || "",
    xpiReqFormField: env.xpi_request_form_field_mapping_datahub_id || "",
    xpiReqFormMapping: env.xpi_request_form_mapping_datahub_id || "",
    xpiSpaceName: env.xpi_space_name_datahub_id || "",
    campaignSpace: env.campaign_space_id || "",
    wrikeApiHost: env.wrike_api_host || "",
    mcpAccess: lifetimeFromSeconds(env.mcp_access_token_ttl_seconds, "hours"),
    mcpRefresh: lifetimeFromSeconds(env.mcp_refresh_token_ttl_seconds, "days"),
    active: !!env.is_active,
    visible: !!env.is_visible,
    xtendTools: env.xtend_tools_enabled !== false,
  };
}

// Faithful React port of views/portal/user.ejs (served at GET /portal/home).
export default function PortalHome() {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activePage, setActivePage] = useHashPage<PageId>(PAGE_IDS, "overview");
  // Slots in the top bar that each page's <PageHeader /> fills.
  const topbar = useTopbar(activePage);
  const [environments, setEnvironments] = useState<PortalEnvironmentFull[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // Bumped by the top-bar Refresh button; the data pages watch it so their
  // own reload matches the shell's, exactly as the admin console's Activity
  // Log does with `refreshKey`.
  const [dataRefreshKey, setDataRefreshKey] = useState(0);

  const token = getPortalToken();
  const role = getPortalRole();
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);
  const { appUrl, wrikeRedirectUrl } = config;

  useEffect(() => {
    fetchAppConfig().then(setConfig);
  }, []);

  /* ── Permission matrix — drives which nav items, pages and CRUD buttons
     render at all. Server-side enforcement (requirePortalPermission) is
     what actually blocks a denied request; this is what keeps a user from
     ever being shown a control that would 403. ─────────────────────────── */
  const [permissions, setPermissions] = useState<PortalPermissionMatrix | null>(null);
  const [permissionsLoaded, setPermissionsLoaded] = useState(false);

  useEffect(() => {
    if (!token) return;
    getMyPortalPermissions(token)
      .then((res) => setPermissions(res.permissions))
      .catch((err) => {
        console.error(err);
        setPermissions({});
      })
      .finally(() => setPermissionsLoaded(true));
  }, [token]);

  const can = (moduleKey: string, action: "read" | "create" | "update" | "delete") =>
    canPortal(permissions, moduleKey, action);

  const canSeeOverview = can("overview", "read");
  const canSeeEnvironments = can("environments", "read");
  const canSeeApiTokens = can("api_tokens", "read");
  const canSeeActivity = can("activity_logs", "read");
  const canSeeCache = can("cache", "read");
  // Read lists the clients; update (Disconnect) and delete (Revoke) are passed
  // to the page as flags, so a read-only user is never shown a control that
  // would 403 and sign them out.
  const canSeeOAuthClients = can("oauth_clients", "read");
  // Read shows the Sync page; update (passed to it as a flag) draws Sync now.
  const canSeeSync = can("sync", "read");
  // Read shows the Security page; update lets its two settings be changed.
  const canSeeSecurity = can("security", "read");
  const canSeeEnvironmentAccess = can("environment_access", "read");
  const canSeeRedirectUrls = can("redirect_urls", "read");
  // The module ceiling of each environment. Read shows the Modules column and
  // the row action; update opens that grid as an editor. It hangs off the
  // Environments page, so it is only reachable alongside environments:read.
  const canSeeEnvironmentModules = can("environment_modules", "read");
  const canUpdateEnvironmentModules = can("environment_modules", "update");
  // Per-environment MCP token lifetimes. Update implies read (the server does
  // the same), so a user who may change them always sees the current values.
  const canEditMcpLifetimes = can("environment_token_lifetimes", "update");
  const canSeeMcpLifetimes =
    canEditMcpLifetimes || can("environment_token_lifetimes", "read");

  /** A portal user can legitimately be created with nothing granted; the
      shell then has no page to show, so it says so instead of rendering an
      empty frame. */
  const hasAnyAccess =
    canSeeOverview ||
    canSeeEnvironments ||
    canSeeApiTokens ||
    canSeeActivity ||
    canSeeCache ||
    canSeeOAuthClients ||
    canSeeSync ||
    canSeeSecurity;

  /* ── Session guard (mirrors the EJS inline script exactly) ──────────── */
  useEffect(() => {
    if (!token) {
      window.location.replace("/portal/login");
    } else if (role === "admin") {
      window.location.replace("/portal/dashboard");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Sidebar user info ─────────────────────────────────────────────── */
  const jwtPayload = useMemo(() => (token ? decodeJwtPayload(token) : null), [token]);
  const username = jwtPayload?.username || jwtPayload?.email || "User";
  const roleLabel = jwtPayload?.role === "admin" ? "Portal Admin" : "Portal User";

  /* ── Data loading ───────────────────────────────────────────────────── */
  const loadEnvironments = async () => {
    if (!token || !canSeeEnvironments) return;
    window.NProgress?.start();
    try {
      const data = await listPortalEnvironmentsFull(token);
      setEnvironments(data);
    } catch (err) {
      toast("Failed to load environments", "error");
      console.error(err);
    } finally {
      setLoaded(true);
      window.NProgress?.done();
    }
  };

  useEffect(() => {
    if (!permissionsLoaded) return;
    window.NProgress?.configure({ showSpinner: false, minimum: 0.15 });
    if (canSeeEnvironments) {
      loadEnvironments();
    } else {
      setLoaded(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, permissionsLoaded, canSeeEnvironments]);

  /* The dashboard counts come from their own endpoint, gated by
     requirePortalPermission("overview", "read") — deliberately not derived
     from the Environments list, which needs a different grant. Not fetched
     at all without the grant: portalFetch treats any 403 as an expired
     session and would sign the user out. */
  const [overview, setOverview] = useState<PortalOverview | null>(null);

  useEffect(() => {
    if (!token || !permissionsLoaded || !canSeeOverview) return;

    let cancelled = false;
    getPortalOverview(token)
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, permissionsLoaded, canSeeOverview, dataRefreshKey]);

  // If the current page requires a permission the matrix doesn't grant (a
  // stale #hash, or an admin revoked access mid-session), move to the first
  // page this user can actually use. With nothing granted at all there is no
  // such page, so the shell's own "no access" panel takes over instead.
  useEffect(() => {
    if (!permissionsLoaded) return;

    /* Every page the shell can show, and the grant it needs. The type is what
       keeps this honest: a page missing from the map reads as "not granted",
       and the guard below then bounces it to another page, which is how the
       API Tokens page first shipped (reachable from the nav, then straight
       back to Overview). `Record<PageId, boolean>` is what turns a forgotten
       entry into a compile error rather than a mysterious redirect. */
    const granted: Record<PageId, boolean> = {
      overview: canSeeOverview,
      environments: canSeeEnvironments,
      "api-tokens": canSeeApiTokens,
      activity: canSeeActivity,
      cache: canSeeCache,
      "oauth-clients": canSeeOAuthClients,
      sync: canSeeSync,
      security: canSeeSecurity,
    };
    if (granted[activePage]) return;

    // Order matters: this is where a user with a stale link lands.
    const fallback = (
      ["overview", "environments", "api-tokens", "activity", "cache", "oauth-clients", "sync", "security"] as PageId[]
    ).find((page) => granted[page]);
    if (fallback) setActivePage(fallback);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    permissionsLoaded,
    activePage,
    canSeeOverview,
    canSeeEnvironments,
    canSeeApiTokens,
    canSeeActivity,
    canSeeCache,
    canSeeOAuthClients,
    canSeeSync,
    canSeeSecurity,
  ]);

  const recentEnvs = environments.slice(0, 5);

  /* ── Environment API access drawer (environment_access:read) ─────────
     Opened from an environment row's "API Access Scope" action, which the
     table only renders when the matrix grants that module read. The drawer
     itself is read-only — see PortalEnvironmentAccess.tsx. */
  const [accessEnvId, setAccessEnvId] = useState<string | null>(null);
  const [accessEnvName, setAccessEnvName] = useState<string | null>(null);
  const [accessOpen, setAccessOpen] = useState(false);

  /* The token whose activity log is being viewed. Set by the API Tokens
     table's "Activity logs" action, cleared either from the chip on the log
     page or by opening that page from the sidebar, so it never outlives the
     visit that set it. */
  const [activityToken, setActivityToken] = useState<{
    id: string;
    label: string;
  } | null>(null);

  /* The environment whose tokens are being viewed. Set by the Environments
     table's "View tokens" action, cleared by the chip on the API Tokens page
     or by opening that page from the sidebar. */
  const [tokensEnvScope, setTokensEnvScope] = useState<{
    id: string;
    name: string;
  } | null>(null);

  /* The environment whose activity log is being viewed. Set by the
     Environments table's "Activity logs" action. The log's own environment
     filter is a first-class control, so this pre-selects it rather than adding
     a second way to see the same scope. */
  const [activityEnv, setActivityEnv] = useState<{ id: string; name: string } | null>(
    null,
  );

  /* The OAuth client whose activity is being viewed. Set by the OAuth Clients
     page's "Activity log" action, cleared by the chip on the log or by opening
     the log from the sidebar. */
  const [activityOAuthClient, setActivityOAuthClient] = useState<{
    id: string;
    label: string;
  } | null>(null);

  /* ── Redirect URL allow list drawer (redirect_urls:read) ─────────────
     Opened from an environment row's "Redirect URLs" action. Memoised: the
     drawer reloads when its transport changes, and a fresh object per render
     would make that every render. */
  const [redirectEnvId, setRedirectEnvId] = useState<string | null>(null);
  const [redirectEnvName, setRedirectEnvName] = useState<string | null>(null);
  const [redirectOpen, setRedirectOpen] = useState(false);
  const redirectTransport = useMemo(() => ({ surface: "portal" as const, token }), [token]);

  function openRedirectDrawer(env: PortalEnvironmentFull) {
    setRedirectEnvId(env.id);
    setRedirectEnvName(env.environment_name);
    setRedirectOpen(true);
  }

  function openAccessDrawer(env: PortalEnvironmentFull) {
    setAccessEnvId(env.id);
    setAccessEnvName(env.environment_name);
    setAccessOpen(true);
  }

  /* ── Environment module permissions ──────────────────────────────────── */
  // The ceiling this environment holds every token to, opened from its row.
  // The same grid the admin console opens for a token, with the environment's
  // copy and API, so the two layers are one control rather than two.
  const [envModsEnvId, setEnvModsEnvId] = useState<string | null>(null);
  const [envModsLabel, setEnvModsLabel] = useState<string | null>(null);
  const [envModsOpen, setEnvModsOpen] = useState(false);

  function openEnvironmentModules(env: PortalEnvironmentFull) {
    setEnvModsEnvId(env.id);
    setEnvModsLabel(env.environment_name);
    setEnvModsOpen(true);
  }

  /* ── Add/Edit Environment modal ────────────────────────────────────── */
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [envEditId, setEnvEditId] = useState<string | null>(null);
  const [form, setForm] = useState<EnvForm>(EMPTY_FORM);
  const [secretVisible, setSecretVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const setField = <K extends keyof EnvForm>(key: K, value: EnvForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  function openEnvModal(env: PortalEnvironmentFull | null) {
    setEnvEditId(env ? env.id : null);
    setSecretVisible(false);
    setForm(env ? formFromEnv(env) : EMPTY_FORM);
    setEnvModalOpen(true);
    setTimeout(() => nameInputRef.current?.focus(), 80);
  }

  function closeEnvModal() {
    setEnvModalOpen(false);
    setEnvEditId(null);
  }

  const editingEnv = envEditId ? environments.find((e) => e.id === envEditId) || null : null;
  const showRedirectSection = !!(envEditId && wrikeRedirectUrl && appUrl && editingEnv?.id);

  /* ── Save environment (validation order matches the EJS handler) ────── */
  const handleSave = async () => {
    if (!token) return;
    const name = form.name.trim();
    const clientId = form.clientId.trim();
    const clientSecret = form.clientSecret.trim();
    const accountId = form.accountId.trim();
    const xpiApiModules = form.xpiApiModules.trim();
    const xpiApiServices = form.xpiApiServices.trim();
    const xpiEntity = form.xpiEntity.trim();
    const xpiFieldMapping = form.xpiFieldMapping.trim();
    const xpiReqFormField = form.xpiReqFormField.trim();
    const xpiReqFormMapping = form.xpiReqFormMapping.trim();
    const xpiSpaceName = form.xpiSpaceName.trim();
    const campaignSpace = form.campaignSpace.trim();

    if (!name) return toast("Environment name is required", "warning");
    if (!clientId) return toast("Client ID is required", "warning");
    if (!clientSecret) return toast("Client Secret is required", "warning");

    // Only sent by a user granted environment_token_lifetimes:update; the
    // server refuses them from anyone else, and a user without the grant has
    // not been shown the stored values to round-trip anyway.
    let lifetimeInput: Pick<
      PortalEnvironmentInput,
      "mcp_access_token_ttl_seconds" | "mcp_refresh_token_ttl_seconds"
    > = {};
    if (canEditMcpLifetimes) {
      try {
        lifetimeInput = {
          mcp_access_token_ttl_seconds: lifetimeToSeconds(form.mcpAccess, "Access token lifetime"),
          mcp_refresh_token_ttl_seconds: lifetimeToSeconds(form.mcpRefresh, "Refresh token lifetime"),
        };
      } catch (err) {
        return toast((err as Error).message, "warning");
      }
    }

    setSaving(true);
    try {
      const input: PortalEnvironmentInput = {
        environment_name: name,
        client_id: clientId,
        client_secret: clientSecret,
        account_id: accountId || null,
        xpi_api_modules_datahub_id: xpiApiModules,
        xpi_api_services_datahub_id: xpiApiServices,
        xpi_entity_datahub_id: xpiEntity,
        xpi_field_mapping_datahub_id: xpiFieldMapping,
        xpi_request_form_field_mapping_datahub_id: xpiReqFormField,
        xpi_request_form_mapping_datahub_id: xpiReqFormMapping,
        xpi_space_name_datahub_id: xpiSpaceName,
        campaign_space_id: campaignSpace,
        wrike_api_host: form.wrikeApiHost.trim(),
        ...lifetimeInput,
        is_active: form.active,
        is_visible: form.visible,
        // Blank Datahub IDs force the flag off, matching the warning on the form.
        xtend_tools_enabled:
          form.xtendTools && !!(xpiEntity && xpiFieldMapping && xpiReqFormField && xpiReqFormMapping && xpiSpaceName && campaignSpace),
      };

      const isEdit = !!envEditId;
      const saved = isEdit
        ? await updatePortalEnvironment(token, envEditId as string, input)
        : await createPortalEnvironment(token, input);

      closeEnvModal();

      if (!isEdit && wrikeRedirectUrl && appUrl && saved?.id) {
        const redirectUrl = wrikeRedirectUrl;
        const loginUrl = appUrl + "?environmentId=" + saved.id;
        setTimeout(() => showRedirectUrlModal(redirectUrl, loginUrl), 300);
      } else {
        toast(isEdit ? "Environment updated" : "Environment created", "success");
      }

      await loadEnvironments();
    } catch (err) {
      toast((err as Error).message || "Failed to save environment", "error");
    } finally {
      setSaving(false);
    }
  };

  /* ── Delete environment ─────────────────────────────────────────────── */
  const handleDeleteEnvironment = async (id: string, name: string) => {
    if (!token) return;
    const Swal = window.Swal;
    const result = Swal
      ? await Swal.fire({
          title: "Delete environment?",
          html: `This will permanently delete <strong>${escHtml(name)}</strong>. This cannot be undone.`,
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: "Delete",
          cancelButtonText: "Cancel",
          reverseButtons: true,
          customClass: { confirmButton: "swal2-confirm swal2-danger" },
        })
      : { isConfirmed: true };

    if (!result.isConfirmed) return;

    try {
      await deletePortalEnvironment(token, id);
      toast("Environment deleted", "success");
      await loadEnvironments();
    } catch (err) {
      toast((err as Error).message || "Failed to delete environment", "error");
    }
  };

  /* ── Redirect URL success modal ────────────────────────────────────── */
  const [redirectModalOpen, setRedirectModalOpen] = useState(false);
  const [successRedirectUrl, setSuccessRedirectUrl] = useState("");
  const [successLoginUrl, setSuccessLoginUrl] = useState("");
  const [countdown, setCountdown] = useState(8);
  const countdownIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  function showRedirectUrlModal(redirectUrl: string, loginUrl: string) {
    setSuccessRedirectUrl(redirectUrl);
    setSuccessLoginUrl(loginUrl);
    setRedirectModalOpen(true);
    setCountdown(8);

    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    countdownIntervalRef.current = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
          setRedirectModalOpen(false);
          return 0;
        }
        return c - 1;
      });
    }, 1000);
  }

  function closeRedirectUrlModal() {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setRedirectModalOpen(false);
  }

  useEffect(() => {
    return () => {
      if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    };
  }, []);

  /* ── Copy-to-clipboard icon feedback (redirect/login URL boxes) ─────── */
  const [copiedIcon, setCopiedIcon] = useState<string | null>(null);
  const copyWithFeedback = (text: string, iconKey: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedIcon(iconKey);
      setTimeout(() => setCopiedIcon((cur) => (cur === iconKey ? null : cur)), 1500);
    });
  };

  /* ── Actions ────────────────────────────────────────────────────────── */
  const handleNav = (page: PageId) => {
    setActivePage(page);
    setMobileOpen(false);
  };

  /**
   * The API Tokens page's "Activity logs" row action: switch to the log with
   * that one token's rows filtered in. Same flow as the admin console's
   * (frontend/src/pages/AdminDashboard.tsx openTokenActivityLogs), including
   * the removable chip on the log, and it is only offered at all when this
   * user may read the log (the table drops the action when no handler is
   * passed, so nobody is sent to a page the guard would bounce them off).
   */
  const openTokenActivityLogs = (row: AdminToken) => {
    setActivityOAuthClient(null);
    setActivityToken({
      id: row.id,
      label:
        [row.environment_name, row.account_id].filter(Boolean).join(" · ") ||
        row.id,
    });
    setActivePage("activity");
  };

  /**
   * The OAuth Clients page's "Activity log" row action: the log filtered to
   * that client's sign-ins. Only offered with activity_logs:read (the page
   * drops the action when no handler is passed), because the log and its API are
   * behind that grant.
   */
  const openOAuthClientActivityLogs = (client: { id: string; label: string }) => {
    setActivityToken(null);
    setActivityOAuthClient(client);
    setActivePage("activity");
  };

  /**
   * The Environments table's "View tokens" action: the tokens issued for one
   * environment, with that filter already applied on arrival. The same pair of
   * props the admin console hands its table (envScope + onClearEnvScope), so
   * the chip behaves identically in both consoles.
   */
  const openTokensForEnv = (env: PortalEnvironmentFull) => {
    setTokensEnvScope({ id: env.id, name: env.environment_name });
    setActivePage("api-tokens");
  };

  /**
   * The Environments table's "Activity logs" action: the log filtered to one
   * environment. Offered only with activity_logs:read (the table drops the
   * action when no handler is passed), because the page and its API are behind
   * that grant and a row action that 403s would sign the user out.
   */
  const openEnvActivityLogs = (env: PortalEnvironmentFull) => {
    setActivityEnv({ id: env.id, name: env.environment_name });
    setActivePage("activity");
  };

  const handleRefresh = () => {
    setRefreshing(true);
    setDataRefreshKey((k) => k + 1);
    loadEnvironments().finally(() => {
      setTimeout(() => setRefreshing(false), 600);
    });
  };

  const handleLogout = async () => {
    const Swal = window.Swal;
    const result = Swal
      ? await Swal.fire({
          title: "Sign out?",
          html: "Your portal session will be ended.",
          icon: "question",
          showCancelButton: true,
          confirmButtonText:
            '<i class="fa-solid fa-right-from-bracket" style="margin-right:6px"></i>Sign Out',
          cancelButtonText: "Stay",
          reverseButtons: true,
        })
      : { isConfirmed: true };

    if (!result.isConfirmed) return;

    clearPortalSession();
    window.location.replace("/portal/login");
  };

  const pageTitle = PAGE_NAMES[activePage];

  // The xtend_* MCP tools need all five of these; a blank one switches them off.
  const xtendMissing = [form.xpiEntity, form.xpiFieldMapping, form.xpiReqFormField, form.xpiReqFormMapping, form.xpiSpaceName, form.campaignSpace].some((v) => !v.trim());

  if (!token || role === "admin") return null;

  return (
    <div id="app">
      {/* ═══════════ SIDEBAR ═══════════ */}
      <nav id="sidebar" className={`${collapsed ? "collapsed " : ""}${mobileOpen ? "mobile-open" : ""}`.trim()}>
        <div className="sidebar-logo-row">
          <a className="sidebar-logo" href="/portal/home">
            <div className="logo-mark">
              <img src={xtendIcon} alt="Xtend" />
            </div>
            <div className="logo-text">
              <span className="brand">
                Xtend Backend
                <BuildTag />
              </span>
              <span
                className="sub"
                style={{ display: "flex", alignItems: "center", gap: 6 }}
              >
                User Portal
                {!collapsed && <EnvBadge />}
              </span>
            </div>
          </a>
          <button
            className="sidebar-collapse-btn"
            title="Collapse sidebar"
            onClick={() => setCollapsed((v) => !v)}
          >
            <i className={`fa-solid ${collapsed ? "fa-chevron-right" : "fa-chevron-left"}`} />
          </button>
        </div>

        <div className="sidebar-nav">
          <div className="nav-group-label">Workspace</div>
          {canSeeOverview && (
            <div
              className={`nav-item${activePage === "overview" ? " active" : ""}`}
              onClick={() => handleNav("overview")}
            >
              <span className="ni">
                <i className="fa-solid fa-chart-pie" />
              </span>
              <span className="nl">Overview</span>
            </div>
          )}
          {canSeeEnvironments && (
            <div
              className={`nav-item${activePage === "environments" ? " active" : ""}`}
              onClick={() => handleNav("environments")}
            >
              <span className="ni">
                <i className="fa-solid fa-layer-group" />
              </span>
              <span className="nl">Environments</span>
              <span className="nav-badge">{environments.length}</span>
            </div>
          )}
          {canSeeApiTokens && (
            <div
              className={`nav-item${activePage === "api-tokens" ? " active" : ""}`}
              onClick={() => {
                // Opening the page from the sidebar means "all my tokens", so a
                // scope set by an environment row's action does not persist
                // under a nav click that did not ask for it.
                setTokensEnvScope(null);
                handleNav("api-tokens");
              }}
            >
              <span className="ni">
                <i className="fa-solid fa-key" />
              </span>
              <span className="nl">Sessions</span>
            </div>
          )}

          {(canSeeCache || canSeeActivity || canSeeOAuthClients || canSeeSync || canSeeSecurity) && (
            <div className="nav-group-label" style={{ marginTop: 6 }}>
              Settings
            </div>
          )}
          {canSeeCache && (
            <div
              className={`nav-item${activePage === "cache" ? " active" : ""}`}
              onClick={() => handleNav("cache")}
            >
              <span className="ni">
                <i className="fa-solid fa-database" />
              </span>
              <span className="nl">Cache Settings</span>
            </div>
          )}
          {canSeeSecurity && (
            <div
              className={`nav-item${activePage === "security" ? " active" : ""}`}
              onClick={() => handleNav("security")}
            >
              <span className="ni">
                <i className="fa-solid fa-lock" />
              </span>
              <span className="nl">Security</span>
            </div>
          )}
          {canSeeSync && (
            <div
              className={`nav-item${activePage === "sync" ? " active" : ""}`}
              onClick={() => handleNav("sync")}
            >
              <span className="ni">
                <i className="fa-solid fa-arrows-rotate" />
              </span>
              <span className="nl">Sync</span>
            </div>
          )}
          {canSeeOAuthClients && (
            <div
              className={`nav-item${activePage === "oauth-clients" ? " active" : ""}`}
              onClick={() => handleNav("oauth-clients")}
            >
              <span className="ni">
                <i className="fa-solid fa-plug" />
              </span>
              <span className="nl">
                OAuth Clients <span className="oc-beta">Beta</span>
              </span>
            </div>
          )}
          {canSeeActivity && (
            <div
              className={`nav-item${activePage === "activity" ? " active" : ""}`}
              onClick={() => {
                // Opening the log from the sidebar means "the whole log", so a
                // token or environment scope left over from a row action does
                // not persist silently under a nav click that did not ask for
                // it.
                setActivityToken(null);
                setActivityOAuthClient(null);
                setActivityEnv(null);
                handleNav("activity");
              }}
            >
              <span className="ni">
                <i className="fa-solid fa-clock-rotate-left" />
              </span>
              <span className="nl">Activity Log</span>
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          <div className="user-row">
            <div className="user-row-left">
              <div className="user-avatar">{username.charAt(0).toUpperCase()}</div>
              <div className="user-meta">
                <div className="user-name">{username}</div>
                <div className="user-role">{roleLabel}</div>
              </div>
            </div>
            <button className="signout-icon-btn" title="Sign Out" onClick={handleLogout}>
              <i className="fa-solid fa-right-from-bracket" />
            </button>
          </div>
        </div>
      </nav>

      <div id="sidebar-overlay" onClick={() => setMobileOpen(false)} />

      {/* ═══════════ MAIN ═══════════ */}
      <div id="main">
        <TopbarProvider value={topbar.value}>
        <div id="topbar">
          <div className="topbar-left">
            <div className="topbar-mobile-btn" onClick={() => setMobileOpen((v) => !v)}>
              <i className="fa-solid fa-bars" />
            </div>
            <div className="topbar-heading">
              <div className="page-title">
                {pageTitle}
                <span className="topbar-title-extra" ref={topbar.refs.titleExtra} />
              </div>
              <div className="topbar-desc" ref={topbar.refs.description} />
            </div>
          </div>
          <div className="topbar-right">
            <div className="topbar-actions" ref={topbar.refs.actions} />
            <div className="topbar-icon-btn" title="Refresh data" onClick={handleRefresh}>
              <i className={`fa-solid fa-rotate-right${refreshing ? " fa-spin" : ""}`} />
            </div>
          </div>
        </div>

        <div id="content">
          {/* ══════ NO ACCESS YET ══════ */}
          {!hasAnyAccess && (
            <div className="page active" id="page-no-access">
              <div className="empty-state">
                <div className="empty-state-icon">
                  <i className="fa-solid fa-user-lock" />
                </div>
                <h3>No portal access yet</h3>
                <p>
                  Your account is active, but no areas of the portal have been shared with you
                  yet. Ask an administrator to grant what you need.
                </p>
              </div>
            </div>
          )}

          {/* ══════ OVERVIEW PAGE ══════ */}
          {canSeeOverview && (
          <div className={`page${activePage === "overview" ? " active" : ""}`} id="page-overview">
            <PageHeader
              page="overview"
              title="Dashboard Overview"
              description={`Welcome back, ${username}`}
              help={PORTAL_HELP.overview}
            />

            <div className="stats-grid">
              <div className="stat-card blue">
                <div className="stat-icon blue">
                  <i className="fa-solid fa-layer-group" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{overview ? overview.total : "—"}</div>
                  <div className="stat-label">Total Environments</div>
                </div>
              </div>
              <div className="stat-card green">
                <div className="stat-icon green">
                  <i className="fa-solid fa-circle-check" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{overview ? overview.active : "—"}</div>
                  <div className="stat-label">Active</div>
                </div>
              </div>
              <div className="stat-card red">
                <div className="stat-icon red">
                  <i className="fa-solid fa-circle-xmark" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{overview ? overview.inactive : "—"}</div>
                  <div className="stat-label">Inactive</div>
                </div>
              </div>
              <div className="stat-card yellow">
                <div className="stat-icon yellow">
                  <i className="fa-solid fa-eye" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{overview ? overview.visible : "—"}</div>
                  <div className="stat-label">Visible</div>
                </div>
              </div>
            </div>

            {canSeeEnvironments && (
            <div className="card">
              <div className="card-header">
                <div className="card-title">
                  <i className="fa-solid fa-clock-rotate-left" />
                  Recent Environments
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => handleNav("environments")}>
                  View All &nbsp;<i className="fa-solid fa-arrow-right" />
                </button>
              </div>
              <div id="recentEnvsBody">
                {recentEnvs.length === 0 ? (
                  <div className="empty-state">
                    <div className="empty-state-icon">
                      <i className="fa-regular fa-folder-open" />
                    </div>
                    <h3>No environments yet</h3>
                    <p>Add your first Wrike environment to get started.</p>
                  </div>
                ) : (
                  <table className="dt">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Env ID</th>
                        <th>Client ID</th>
                        <th>Created</th>
                        <th>Status</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {recentEnvs.map((env) => (
                        <tr key={env.id}>
                          <td>
                            <strong>{env.environment_name}</strong>
                          </td>
                          <td>
                            <div className="action-cell">
                              <code style={{ fontSize: 11, color: "var(--text-muted)" }}>{env.id}</code>
                              <button
                                className="icon-btn copy-id-btn"
                                title="Copy ID"
                                style={{ marginLeft: 4 }}
                              >
                                <i className="fa-solid fa-copy" />
                              </button>
                            </div>
                          </td>
                          <td dangerouslySetInnerHTML={{ __html: maskHtml(env.client_id) }} />
                          <td>{formatLocalDate(env.created_at)}</td>
                          <td>
                            <StatusBadge active={env.is_active} />
                          </td>
                          <td>
                            {can("environments", "update") && (
                              <button
                                className="btn btn-ghost btn-sm"
                                onClick={() => openEnvModal(env)}
                              >
                                <i className="fa-solid fa-pen-to-square" /> Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
            )}
          </div>
          )}

          {/* ══════ ENVIRONMENTS PAGE ══════ */}
          {canSeeEnvironments && (
          <div className={`page${activePage === "environments" ? " active" : ""}`} id="page-environments">
            <PageHeader
              page="environments"
              title="My Environments"
              description="Manage your Wrike environments"
              help={PORTAL_HELP.environments}
              actions={
                can("environments", "create") ? (
                  <button className="btn btn-primary" onClick={() => openEnvModal(null)} title="Add Environment">
                    <i className="fa-solid fa-plus" />
                    <span className="btn-text">Add Environment</span>
                  </button>
                ) : undefined
              }
            />

            <div className="card">
              <div className="card-body">
                <PortalEnvironmentsTable
                  environments={environments}
                  loading={!loaded}
                  canUpdate={can("environments", "update")}
                  canDelete={can("environments", "delete")}
                  canSeeAccess={canSeeEnvironmentAccess}
                  canSeeRedirectUrls={canSeeRedirectUrls}
                  // The admin console's Environments table offers this too; a
                  // portal user with api_tokens:read gets the same shortcut
                  // (the server scopes the list to their own environments).
                  canViewTokens={canSeeApiTokens}
                  canSeeModules={canSeeEnvironmentModules}
                  canUpdateModules={canUpdateEnvironmentModules}
                  onModulePermissions={openEnvironmentModules}
                  // Only with the grant: the log page and its API sit behind
                  // activity_logs:read, and portalFetch signs a user out on a
                  // 403, so offering this without it would be a trap.
                  canSeeActivity={canSeeActivity}
                  onEdit={openEnvModal}
                  onDelete={(env) => handleDeleteEnvironment(env.id, env.environment_name)}
                  onManageAccess={openAccessDrawer}
                  onManageRedirectUrls={openRedirectDrawer}
                  onViewTokens={openTokensForEnv}
                  onViewActivityLogs={openEnvActivityLogs}
                  onAdd={() => openEnvModal(null)}
                />
              </div>
            </div>
          </div>
          )}

          {/* ══════ TOKENS PAGE ══════ */}
          {canSeeApiTokens && (
          <div className={`page${activePage === "api-tokens" ? " active" : ""}`} id="page-api-tokens">
            <PortalApiTokensPage
              // Update is this module's one write grant: it opens the editor in
              // the permissions popup and it draws the Status switch.
              canUpdate={can("api_tokens", "update")}
              // Only offered when this user may read the log at all.
              onViewActivityLogs={canSeeActivity ? openTokenActivityLogs : undefined}
              envScope={tokensEnvScope}
              onClearEnvScope={() => setTokensEnvScope(null)}
            />
          </div>
          )}

          {/* ══════ ACTIVITY LOGS PAGE ══════ */}
          {canSeeActivity && (
          <div className={`page${activePage === "activity" ? " active" : ""}`} id="page-activity">
            <PortalActivityPage
              active={activePage === "activity"}
              environments={environments}
              refreshKey={dataRefreshKey}
              tokenFilter={activityToken}
              onClearTokenFilter={() => setActivityToken(null)}
              oauthClientFilter={activityOAuthClient}
              onClearOAuthClientFilter={() => setActivityOAuthClient(null)}
              envScope={activityEnv}
            />
          </div>
          )}

          {/* ══════ CACHE SETTINGS PAGE ══════ */}
          {canSeeCache && (
          <div className={`page${activePage === "cache" ? " active" : ""}`} id="page-cache">
            <PortalCachePage active={activePage === "cache"} canDelete={can("cache", "delete")} />
          </div>
          )}

          {/* ══════ SYNC PAGE ══════ */}
          {canSeeSync && (
          <div className={`page${activePage === "sync" ? " active" : ""}`} id="page-sync">
            <PageHeader
              page="sync"
              title="Sync"
              description="Reload secrets without restarting the service"
              help={PORTAL_HELP.sync}
            />

            <SyncSettings
              refreshKey={dataRefreshKey}
              api={portalSyncApi}
              canRun={can("sync", "update")}
            />
          </div>
          )}

          {/* ══════ SECURITY PAGE ══════ */}
          {canSeeSecurity && (
          <div className={`page${activePage === "security" ? " active" : ""}`} id="page-security">
            <PageHeader
              page="security"
              title="Security"
              description="Token lifetimes and cross-token access"
              help={PORTAL_HELP.security}
            />

            <div className="card">
              <McpTokenSettings transport={redirectTransport} canUpdate={can("security", "update")} />
            </div>

            <div className="card" style={{ marginTop: 16 }}>
              <CrossTokenAccessSetting transport={redirectTransport} canUpdate={can("security", "update")} />
            </div>
          </div>
          )}

          {/* ══════ OAUTH CLIENTS PAGE ══════ */}
          {canSeeOAuthClients && (
          <div className={`page${activePage === "oauth-clients" ? " active" : ""}`} id="page-oauth-clients">
            <PageHeader
              page="oauth-clients"
              title="OAuth Clients"
              description="MCP connectors that signed in to your environments"
              help={PORTAL_HELP.oauthClients}
              badge={<span className="oc-beta" title="This page is new and may change">Beta</span>}
            />

            {/* Mounted only while open, so it fetches on first visit. */}
            {activePage === "oauth-clients" && (
              <OAuthClients
                refreshKey={dataRefreshKey}
                api={portalOAuthClientsApi}
                canDisconnect={can("oauth_clients", "update")}
                canRevoke={can("oauth_clients", "delete")}
                onViewActivity={canSeeActivity ? openOAuthClientActivityLogs : undefined}
              />
            )}
          </div>
          )}
        </div>
      </TopbarProvider>
      </div>

      {/* ════════════ ENVIRONMENT API ACCESS DRAWER ════════════ */}
      <PortalEnvironmentAccess
        envId={accessEnvId}
        envName={accessEnvName}
        environment={environments.find((e) => e.id === accessEnvId) || null}
        open={accessOpen}
        onClose={() => setAccessOpen(false)}
        onChanged={loadEnvironments}
        canCreate={can("environment_access", "create")}
        canUpdate={can("environment_access", "update")}
        canDelete={can("environment_access", "delete")}
      />

      {/* ════════════ REDIRECT URL ALLOW LIST DRAWER ════════════ */}
      <RedirectUrls
        envId={redirectEnvId}
        envName={redirectEnvName}
        open={redirectOpen}
        onClose={() => setRedirectOpen(false)}
        canCreate={can("redirect_urls", "create")}
        canUpdate={can("redirect_urls", "update")}
        canDelete={can("redirect_urls", "delete")}
        transport={redirectTransport}
      />

      {/* ════════ ENVIRONMENT MODULE PERMISSIONS GRID ════════ */}
      {/* The other half of "who may call this, and what may they reach": the
          access drawer above decides who gets in, this decides what any of
          them can touch once they are in. Read-only without the update grant,
          which the server enforces again (requirePortalPermission). */}
      <TokenPermissions
        tokenId={envModsEnvId}
        tokenLabel={envModsLabel}
        open={envModsOpen}
        onClose={() => setEnvModsOpen(false)}
        readOnly={!canUpdateEnvironmentModules}
        copy={ENVIRONMENT_MODULES_COPY}
        api={PORTAL_ENVIRONMENT_MODULES_API}
        // The Modules column is derived from what this saves.
        onSaved={loadEnvironments}
      />

      {/* ════════════ REDIRECT URL SUCCESS MODAL ════════════ */}
      <div className={`modal-backdrop${redirectModalOpen ? " open" : ""}`}>
        <div
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="redirectModalTitle"
          style={{ maxWidth: 480 }}
        >
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-link" style={{ color: "var(--success)" }} />
              <span id="redirectModalTitle">Environment Created Successfully</span>
            </div>
            <button className="modal-close" aria-label="Close" onClick={closeRedirectUrlModal}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>

          <div className="modal-body">
            <div style={{ marginBottom: 16 }}>
              <p style={{ color: "var(--text-secondary)", marginBottom: 8, fontSize: 13 }}>
                Redirect URL (for Wrike OAuth):
              </p>
              <div className="redirect-url-box" style={{ position: "relative" }}>
                <div className="redirect-url-text" style={{ marginRight: 36 }}>
                  {successRedirectUrl}
                </div>
                <i
                  className={`fa-solid ${copiedIcon === "successUrl" ? "fa-check" : "fa-copy"}`}
                  title="Copy URL"
                  onClick={() => copyWithFeedback(successRedirectUrl, "successUrl")}
                />
              </div>
            </div>

            <div style={{ marginBottom: 16 }}>
              <p style={{ color: "var(--text-secondary)", marginBottom: 8, fontSize: 13 }}>
                Login URL (with environment):
              </p>
              <div className="redirect-url-box" style={{ position: "relative" }}>
                <div className="redirect-url-text" style={{ marginRight: 36 }}>
                  {successLoginUrl}
                </div>
                <i
                  className={`fa-solid ${copiedIcon === "successLoginUrl" ? "fa-check" : "fa-copy"}`}
                  title="Copy URL"
                  onClick={() => copyWithFeedback(successLoginUrl, "successLoginUrl")}
                />
              </div>
            </div>
          </div>

          <div className="modal-footer" style={{ justifyContent: "space-between" }}>
            <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
              Close in <strong>{countdown}</strong>s
            </div>
            <button className="btn btn-primary" onClick={closeRedirectUrlModal}>
              <i className="fa-solid fa-check" /> Done
            </button>
          </div>
        </div>
      </div>

      {/* ════════════ ADD / EDIT ENVIRONMENT MODAL ════════════ */}
      <div
        className={`modal-backdrop${envModalOpen ? " open" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeEnvModal();
        }}
      >
        <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div className="modal-title">
              <i className={`fa-solid ${envEditId ? "fa-pen-to-square" : "fa-layer-group"}`} />
              <span>{envEditId ? "Edit Environment" : "Add Environment"}</span>
            </div>
            <button className="modal-close" onClick={closeEnvModal}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <div className="form-group">
              <label className="form-label" htmlFor="envModalName">
                Environment Name <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <input
                ref={nameInputRef}
                type="text"
                className="form-control"
                id="envModalName"
                placeholder="e.g. Production, Staging, Development"
                maxLength={255}
                value={form.name}
                onChange={(e) => setField("name", e.target.value)}
              />
            </div>

            <div className="form-section-label">Credentials</div>

            <div className="form-group">
              <label className="form-label" htmlFor="envModalClientId">
                Client ID <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalClientId"
                placeholder="Enter Client ID"
                autoComplete="off"
                value={form.clientId}
                onChange={(e) => setField("clientId", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalClientSecret">
                Client Secret <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <div style={{ position: "relative" }}>
                <input
                  type={secretVisible ? "text" : "password"}
                  className="form-control"
                  id="envModalClientSecret"
                  placeholder="Enter Client Secret"
                  autoComplete="new-password"
                  style={{ paddingRight: 38 }}
                  value={form.clientSecret}
                  onChange={(e) => setField("clientSecret", e.target.value)}
                />
                <button
                  type="button"
                  tabIndex={-1}
                  style={{
                    position: "absolute",
                    right: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                    color: "var(--text-muted)",
                    fontSize: 14,
                    padding: 0,
                    lineHeight: 1,
                  }}
                  onClick={() => setSecretVisible((v) => !v)}
                >
                  <i className={`fa-solid ${secretVisible ? "fa-eye-slash" : "fa-eye"}`} />
                </button>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalAccountId">
                Account ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalAccountId"
                placeholder="Enter Wrike Account ID"
                maxLength={255}
                value={form.accountId}
                onChange={(e) => setField("accountId", e.target.value)}
              />
            </div>

            <div className="form-section-label">Datahub IDs</div>

            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiApiModules">
                XPI API Modules Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiApiModules"
                placeholder="Enter XPI API Modules Datahub ID (optional)"
                value={form.xpiApiModules}
                onChange={(e) => setField("xpiApiModules", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiApiServices">
                XPI API Services Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiApiServices"
                placeholder="Enter XPI API Services Datahub ID (optional)"
                value={form.xpiApiServices}
                onChange={(e) => setField("xpiApiServices", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiEntity">
                XPI Entity Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiEntity"
                placeholder="Enter XPI Entity Datahub ID (optional)"
                value={form.xpiEntity}
                onChange={(e) => setField("xpiEntity", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiFieldMapping">
                XPI Field Mapping Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiFieldMapping"
                placeholder="Enter XPI Field Mapping Datahub ID (optional)"
                value={form.xpiFieldMapping}
                onChange={(e) => setField("xpiFieldMapping", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiReqFormField">
                XPI Request Form Field Mapping Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiReqFormField"
                placeholder="Enter XPI Request Form Field Mapping Datahub ID (optional)"
                value={form.xpiReqFormField}
                onChange={(e) => setField("xpiReqFormField", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiReqFormMapping">
                XPI Request Form Mapping Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiReqFormMapping"
                placeholder="Enter XPI Request Form Mapping Datahub ID (optional)"
                value={form.xpiReqFormMapping}
                onChange={(e) => setField("xpiReqFormMapping", e.target.value)}
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="envModalXpiSpaceName">
                XPI Space Name Datahub ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalXpiSpaceName"
                placeholder="Enter XPI Space Name Datahub ID (optional)"
                value={form.xpiSpaceName}
                onChange={(e) => setField("xpiSpaceName", e.target.value)}
              />
            </div>

            <div className="form-section-label">Space IDs</div>

            <div className="form-group">
              <label className="form-label" htmlFor="envModalCampaignSpace">
                Campaign Space ID
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalCampaignSpace"
                placeholder="Enter Campaign Space ID (optional)"
                value={form.campaignSpace}
                onChange={(e) => setField("campaignSpace", e.target.value)}
              />
            </div>

            <div className="form-section-label">Wrike API</div>

            <div className="form-group">
              <label className="form-label" htmlFor="envModalWrikeApiHost">
                Wrike API Host
              </label>
              <input
                type="text"
                className="form-control"
                id="envModalWrikeApiHost"
                placeholder="https://app-us.wrike.com (blank uses app-eu.wrike.com)"
                value={form.wrikeApiHost}
                onChange={(e) => setField("wrikeApiHost", e.target.value)}
              />
              <WrikeEndpointPreview host={form.wrikeApiHost} />
            </div>

            {canSeeMcpLifetimes && (
              <McpLifetimeFields
                idPrefix="envModal"
                access={form.mcpAccess}
                refresh={form.mcpRefresh}
                readOnly={!canEditMcpLifetimes}
                onAccessChange={(next) => setField("mcpAccess", next)}
                onRefreshChange={(next) => setField("mcpRefresh", next)}
              />
            )}

            <hr style={{ border: "none", borderTop: "1px solid var(--border)", margin: "8px 0 14px" }} />
            <div className="toggle-row">
              <div className="toggle-row-info">
                <div className="toggle-row-label">Active Status</div>
                <div className="toggle-row-desc">Enable or disable this environment</div>
              </div>
              <label className="toggle-wrap">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) => setField("active", e.target.checked)}
                />
                <span className="toggle-track"></span>
              </label>
            </div>
            <div className="toggle-row">
              <div className="toggle-row-info">
                <div className="toggle-row-label">Xtend MCP Tools</div>
                <div className="toggle-row-desc" style={xtendMissing ? { color: "var(--danger)" } : undefined}>
                  {xtendMissing
                    ? "Some Datahub IDs or the Campaign Space ID are empty (all except API Modules / Services). The xtend_* MCP tools will be lost for this environment and this switch will be saved as off. Fill in all of them to keep them."
                    : "Offer the xtend_* MCP tools for this environment."}
                </div>
              </div>
              <label className="toggle-wrap">
                <input
                  type="checkbox"
                  checked={form.xtendTools && !xtendMissing}
                  disabled={xtendMissing}
                  onChange={(e) => setField("xtendTools", e.target.checked)}
                />
                <span className="toggle-track"></span>
              </label>
            </div>
            <div className="toggle-row">
              <div className="toggle-row-info">
                <div className="toggle-row-label">Visibility</div>
                <div className="toggle-row-desc">Show or hide in environment dropdowns</div>
              </div>
              <label className="toggle-wrap">
                <input
                  type="checkbox"
                  checked={form.visible}
                  onChange={(e) => setField("visible", e.target.checked)}
                />
                <span className="toggle-track"></span>
              </label>
            </div>

            {envEditId && (
              <div id="envRedirectUrlContainer">
                <div className="form-section-label">URLs</div>
                <div>
                  <p style={{ color: "var(--text-secondary)", marginBottom: 6, fontSize: 12 }}>
                    Redirect URL:
                  </p>
                  {showRedirectSection ? (
                    <div className="redirect-url-box">
                      <div className="redirect-url-text">{wrikeRedirectUrl}</div>
                      <i
                        className={`fa-solid ${copiedIcon === "envRedirect" ? "fa-check" : "fa-copy"}`}
                        onClick={() => copyWithFeedback(wrikeRedirectUrl, "envRedirect")}
                      />
                    </div>
                  ) : (
                    <div
                      style={{
                        padding: 12,
                        background: "var(--bg-surface)",
                        borderRadius: "var(--radius-sm)",
                        color: "var(--text-muted)",
                        fontSize: 13,
                      }}
                    >
                      <em>Save the environment first to generate the redirect and login URLs.</em>
                    </div>
                  )}
                </div>
                {showRedirectSection && (
                  <div style={{ marginTop: 12 }}>
                    <p style={{ color: "var(--text-secondary)", marginBottom: 6, fontSize: 12 }}>
                      Login URL:
                    </p>
                    <div className="redirect-url-box">
                      <div className="redirect-url-text">
                        {appUrl + "?environmentId=" + (editingEnv?.id || "")}
                      </div>
                      <i
                        className={`fa-solid ${copiedIcon === "envLogin" ? "fa-check" : "fa-copy"}`}
                        onClick={() =>
                          copyWithFeedback(appUrl + "?environmentId=" + (editingEnv?.id || ""), "envLogin")
                        }
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={closeEnvModal}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={saving} onClick={handleSave}>
              {saving ? (
                <>
                  <i className="fa-solid fa-spinner fa-spin" /> Saving…
                </>
              ) : (
                <>
                  <i className="fa-solid fa-floppy-disk" /> Save
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
