import { CacheTable } from "../components/CacheTable";
import xtendIcon from "../assets/xtend-logo-icon.png";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminLogout, clearAdminSession, getAccessToken } from "../lib/authApi";
import { fetchAppConfig, DEFAULT_CONFIG, type AppConfig } from "../lib/appConfig";
import { PageHeader, TopbarProvider, useTopbar } from "../components/ui/PageHeader";
import { useHashPage } from "../lib/useHashPage";
import {
  assignPortalUserEnvironment,
  bulkDeleteCacheEntries,
  createEnvironment,
  createPortalUser,
  deleteCacheEntry,
  deleteEnvironment,
  generatePortalUserCredentials,
  getCacheDetail,
  getPortalUserEnvironments,
  listCacheEntries,
  listEnvironments,
  listPortalUsers,
  resetPortalUserPassword,
  revokePortalUserEnvironment,
  toggleEnvironmentStatus,
  togglePortalUserStatus,
  updateEnvironment,
  updatePortalUser,
  type AdminEnvironment,
  type CacheEntry,
  type PortalUser,
} from "../lib/adminApi";
import {
  deactivateToken,
  getTokenSessions,
  listTokens,
  setTokenStatus,
  type AdminToken,
  type TokenListQuery,
} from "../lib/tokenPermissionsApi";
import TokenSessions from "../components/TokenSessions";
import EnvironmentAccess from "./EnvironmentAccess";
import RedirectUrls from "./RedirectUrls";
import PortalUserPermissions from "./PortalUserPermissions";
import TokenPermissions, {
  ENVIRONMENT_MODULES_COPY,
  type TokenPermissionsApi,
} from "./TokenPermissions";
import {
  getEnvironmentModulePermissions,
  getEnvironmentPermissionCatalog,
  setEnvironmentModulePermissions,
} from "../lib/environmentModulePermissionsApi";
import ActivityLog from "./ActivityLog";
import MfaSettings from "./MfaSettings";
import SyncSettings from "./SyncSettings";
import OAuthClients from "./OAuthClients";
import McpTokenSettings from "./McpTokenSettings";
import CrossTokenAccessSetting from "./CrossTokenAccessSetting";
import { EnvironmentsTable } from "./admin/EnvironmentsTable";
import { PortalUsersTable } from "./admin/PortalUsersTable";
import {
  EMPTY_FILTERS,
  TokensTable,
  toTokenListQuery,
  type TokenFilters,
} from "../components/TokensTable";
import EnvBadge from "../components/EnvBadge";
import WrikeEndpointPreview from "../components/WrikeEndpointPreview";
import McpLifetimeFields, {
  emptyLifetime,
  lifetimeFromSeconds,
  lifetimeToSeconds,
  type LifetimeField,
} from "../components/McpLifetimeFields";
import BuildTag from "../components/BuildTag";
import { CopyButton } from "../components/ui/CopyButton";
import { ADMIN_HELP } from "../lib/pageHelp";
import { ActiveBadge } from "../components/ui/Badge";
import { MaskedValue } from "../components/ui/MaskedValue";
import { copyToClipboard, formatDateTime } from "../lib/format";
import { confirmDanger, escHtml, toast } from "../lib/notify";
import "./AdminDashboard.css";

type PageId =
  | "overview"
  | "environments"
  | "sessions"
  | "users"
  | "settings"
  | "cache-settings"
  | "sync"
  | "oauth-clients"
  | "activity-log";

const PAGE_NAMES: Record<PageId, string> = {
  overview: "Overview",
  environments: "Environments",
  sessions: "Sessions",
  users: "Users",
  settings: "Settings",
  "cache-settings": "Cache Settings",
  sync: "Sync",
  "oauth-clients": "OAuth Clients",
  "activity-log": "Activity Log",
};

const PAGE_IDS = Object.keys(PAGE_NAMES) as PageId[];

/**
 * Where the environment module-permission grid reads and writes. A
 * module-scope constant because the editor's load effect deliberately does not
 * depend on its `api` prop: an inline literal would refetch on every render
 * (see the TokenPermissionsApi doc comment).
 */
const ENVIRONMENT_MODULES_API: TokenPermissionsApi = {
  // Same vocabulary as the token grid: one catalogue, fetched from the one
  // route that serves it (src/utils/tokenPermissionCatalog.js).
  loadCatalog: getEnvironmentPermissionCatalog,
  load: getEnvironmentModulePermissions,
  save: setEnvironmentModulePermissions,
};


/* ── Environment form shape (mirrors the #envForm fields) ──────────────── */

interface EnvFormState {
  environment_name: string;
  client_id: string;
  client_secret: string;
  account_id: string;
  xpi_api_modules_datahub_id: string;
  xpi_api_services_datahub_id: string;
  xpi_entity_datahub_id: string;
  xpi_field_mapping_datahub_id: string;
  xpi_request_form_field_mapping_datahub_id: string;
  xpi_request_form_mapping_datahub_id: string;
  xpi_space_name_datahub_id: string;
  campaign_space_id: string;
  wrike_api_host: string;
  /** Per-environment MCP token lifetimes; a blank amount inherits the global value. */
  mcp_access: LifetimeField;
  mcp_refresh: LifetimeField;
  is_visible: boolean;
  is_active: boolean;
  xtend_tools_enabled: boolean;
}

const EMPTY_ENV_FORM: EnvFormState = {
  environment_name: "",
  client_id: "",
  client_secret: "",
  account_id: "",
  xpi_api_modules_datahub_id: "",
  xpi_api_services_datahub_id: "",
  xpi_entity_datahub_id: "",
  xpi_field_mapping_datahub_id: "",
  xpi_request_form_field_mapping_datahub_id: "",
  xpi_request_form_mapping_datahub_id: "",
  xpi_space_name_datahub_id: "",
  campaign_space_id: "",
  wrike_api_host: "",
  mcp_access: emptyLifetime("hours"),
  mcp_refresh: emptyLifetime("days"),
  is_visible: true,
  is_active: true,
  xtend_tools_enabled: true,
};

function envToForm(env: AdminEnvironment): EnvFormState {
  return {
    environment_name: env.environment_name,
    client_id: env.client_id,
    client_secret: env.client_secret,
    account_id: env.account_id,
    xpi_api_modules_datahub_id: env.xpi_api_modules_datahub_id,
    xpi_api_services_datahub_id: env.xpi_api_services_datahub_id,
    xpi_entity_datahub_id: env.xpi_entity_datahub_id,
    xpi_field_mapping_datahub_id: env.xpi_field_mapping_datahub_id,
    xpi_request_form_field_mapping_datahub_id: env.xpi_request_form_field_mapping_datahub_id,
    xpi_request_form_mapping_datahub_id: env.xpi_request_form_mapping_datahub_id,
    xpi_space_name_datahub_id: env.xpi_space_name_datahub_id,
    campaign_space_id: env.campaign_space_id,
    wrike_api_host: env.wrike_api_host,
    mcp_access: lifetimeFromSeconds(env.mcp_access_token_ttl_seconds, "hours"),
    mcp_refresh: lifetimeFromSeconds(env.mcp_refresh_token_ttl_seconds, "days"),
    is_visible: env.is_visible,
    is_active: env.is_active,
    xtend_tools_enabled: env.xtend_tools_enabled,
  };
}

function envToDuplicateForm(env: AdminEnvironment): EnvFormState {
  let dupName = env.environment_name + " Copy";
  if (dupName.length > 255) {
    dupName = env.environment_name.substring(0, 245) + " Copy";
  }
  return {
    ...envToForm(env),
    environment_name: dupName,
    client_id: "",
    client_secret: "",
    account_id: "",
  };
}




/* ── Copy-icon button — used by the several "copy URL" icons in modals ─── */
function CopyIconButton({
  id,
  getText,
  title,
}: {
  id: string;
  getText: () => string;
  title: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <i
      className={`fa-solid ${copied ? "fa-check" : "fa-copy"}`}
      id={id}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const text = getText();
        if (!text) return;
        copyToClipboard(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    />
  );
}

// Faithful React port of views/admin/dashboard.ejs.
export default function AdminDashboard() {
  const token = getAccessToken();
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG);

  useEffect(() => {
    fetchAppConfig().then(setConfig);
  }, []);

  /* ── Session guard ────────────────────────────────────────────────── */
  useEffect(() => {
    if (!token) {
      window.location.href = "/admin/login";
    }
  }, [token]);

  /* ── Layout state ─────────────────────────────────────────────────── */
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activePage, setActivePage] = useHashPage<PageId>(PAGE_IDS, "overview");
  // Slots in the top bar that each page's <PageHeader /> fills.
  const topbar = useTopbar(activePage);

  const [refreshing, setRefreshing] = useState(false);
  // Bumped every time the top-bar Refresh is hit while the Activity Log page
  // is open; passed to <ActivityLog> so it re-fetches rows + summary.
  const [activityRefreshKey, setActivityRefreshKey] = useState(0);
  // Same idea for the Sync page, which owns its own fetch.
  const [syncRefreshKey, setSyncRefreshKey] = useState(0);
  // And for OAuth Clients, which also owns its fetch.
  const [oauthClientsRefreshKey, setOAuthClientsRefreshKey] = useState(0);

  /* ── Environments ─────────────────────────────────────────────────── */
  /* Two lists, deliberately.
   *
   * `environments` is the CATALOGUE: every environment, unfiltered. The nav
   * badge, the dashboard stats, the API access drawer and the
   * assign-environments picker all read it, and none of them may shrink to a
   * search somebody typed into the table's search box.
   *
   * `envRows` is what the Environments TABLE shows: the same list, or the
   * server's answer to the active search. The search is a query parameter
   * rather than a filter applied in the browser (src/utils/
   * environmentFilters.js), so the table renders what came back instead of
   * deciding for itself which of those rows match.
   */
  const [environments, setEnvironments] = useState<AdminEnvironment[]>([]);
  const [envRows, setEnvRows] = useState<AdminEnvironment[]>([]);
  const [envLoaded, setEnvLoaded] = useState(false);
  // The term the table is showing. A ref rather than state because the table
  // owns the visible term (it is its own input) and nothing renders off this
  // one; it exists so that a refresh triggered by a write re-asks the same
  // question instead of silently widening the table back to everything.
  const envSearchRef = useRef("");
  // Guards against an earlier search landing after a later one: the box has
  // moved on, so the older answer is not an answer any more.
  const envRequestRef = useRef(0);

  // API access scope drawer — opened from an environment row's shield
  // button, scoped to that one environment (see EnvironmentAccess.tsx).
  const [accessDrawerEnvId, setAccessDrawerEnvId] = useState<string | null>(null);
  const [accessDrawerEnvName, setAccessDrawerEnvName] = useState<string | null>(null);
  const [accessDrawerOpen, setAccessDrawerOpen] = useState(false);

  // Redirect URL allow list drawer, opened from the same row.
  const [redirectDrawerEnvId, setRedirectDrawerEnvId] = useState<string | null>(null);
  const [redirectDrawerEnvName, setRedirectDrawerEnvName] = useState<string | null>(null);
  const [redirectDrawerOpen, setRedirectDrawerOpen] = useState(false);

  function openRedirectDrawer(envId: string, envName: string) {
    setRedirectDrawerEnvId(envId);
    setRedirectDrawerEnvName(envName);
    setRedirectDrawerOpen(true);
  }

  function openAccessDrawer(envId: string, envName: string) {
    setAccessDrawerEnvId(envId);
    setAccessDrawerEnvName(envName);
    setAccessDrawerOpen(true);
  }

  /**
   * Load the environments, optionally as the answer to a search.
   *
   * Called with no argument by every write (an edit, a duplicate, a delete, a
   * switch flip), and then it re-asks whatever the table is currently showing
   * so a refresh cannot quietly widen the table while the box still displays a
   * term. While a search is active that is two questions — the table's rows
   * and the whole catalogue — because the catalogue is what the rest of the
   * page reads and it must not be left stale by the write that got us here.
   */
  const loadEnvironments = async (term = envSearchRef.current) => {
    const request = ++envRequestRef.current;
    window.NProgress?.start();
    try {
      const rows = await listEnvironments(term);
      if (request !== envRequestRef.current) return;
      setEnvRows(rows);

      if (term) {
        const all = await listEnvironments();
        if (request !== envRequestRef.current) return;
        setEnvironments(all);
      } else {
        setEnvironments(rows);
      }
    } catch (err) {
      toast("Failed to load environments", "error");
      console.error(err);
    } finally {
      setEnvLoaded(true);
      window.NProgress?.done();
    }
  };

  /* The Environments table's search box, debounced there. */
  const searchEnvironments = (term: string) => {
    envSearchRef.current = term;
    loadEnvironments(term);
  };

  /**
   * Write one environment's changed fields into BOTH lists this page keeps.
   *
   * It holds two: `environments` — what the stats, the recent list and the edit
   * modal read — and `envRows`, which is what the table actually renders (the
   * server's answer, narrowed when a search is active). Updating only the first
   * is why the Visibility switch flipped and snapped straight back: <Toggle />
   * drops its optimistic value when the write resolves and re-reads its
   * `checked` prop from the row, so a stale `envRows` put the switch back where
   * it started and only a refresh — which replaces both lists — showed the new
   * state.
   */
  const patchEnvironment = useCallback(
    (id: string, fields: Partial<AdminEnvironment>) => {
      const apply = (prev: AdminEnvironment[]) =>
        prev.map((row) => (row.id === id ? { ...row, ...fields } : row));
      setEnvironments(apply);
      setEnvRows(apply);
    },
    [],
  );

  useEffect(() => {
    window.NProgress?.configure({ showSpinner: false, minimum: 0.15 });
    loadEnvironments();
    loadPortalUsers();
    loadTokens();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stats = {
    total: environments.length,
    active: environments.filter((e) => e.is_active).length,
    get inactive() {
      return this.total - this.active;
    },
    withApi: environments.filter((e) => !!e.client_id).length,
  };

  const recentEnvs = environments.slice(0, 5);

  /* ── Environment modal (add / edit / duplicate) ──────────────────────── */
  const [envModalOpen, setEnvModalOpen] = useState(false);
  const [envModalMode, setEnvModalMode] = useState<"add" | "edit" | "duplicate">("add");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [envForm, setEnvForm] = useState<EnvFormState>(EMPTY_ENV_FORM);
  const [envSaving, setEnvSaving] = useState(false);
  const [duplicateSourceId, setDuplicateSourceId] = useState<string | null>(null);
  const envNameInputRef = useRef<HTMLInputElement>(null);
  const clientIdInputRef = useRef<HTMLInputElement>(null);

  const modalTitle =
    envModalMode === "add"
      ? "Add Environment"
      : envModalMode === "duplicate"
        ? `Duplicate: ${environments.find((e) => e.id === duplicateSourceId)?.environment_name ?? ""}`
        : `Edit: ${environments.find((e) => e.id === editingId)?.environment_name ?? ""}`;

  function openAddModal() {
    setEditingId(null);
    setDuplicateSourceId(null);
    setEnvModalMode("add");
    setEnvForm(EMPTY_ENV_FORM);
    setEnvModalOpen(true);
    setTimeout(() => envNameInputRef.current?.focus(), 120);
  }

  function openEditModal(id: string) {
    const env = environments.find((e) => e.id === id);
    if (!env) return;
    setEditingId(id);
    setDuplicateSourceId(null);
    setEnvModalMode("edit");
    setEnvForm(envToForm(env));
    setEnvModalOpen(true);
    setTimeout(() => clientIdInputRef.current?.focus(), 120);
  }

  function openDuplicateModal(id: string) {
    const env = environments.find((e) => e.id === id);
    if (!env) return;
    setEditingId(null);
    setDuplicateSourceId(id);
    setEnvModalMode("duplicate");
    setEnvForm(envToDuplicateForm(env));
    setEnvModalOpen(true);
    setTimeout(() => clientIdInputRef.current?.focus(), 120);
  }

  function closeEnvModal() {
    setEnvModalOpen(false);
    setEditingId(null);
    setDuplicateSourceId(null);
  }

  const wrikeRedirectUrl = config.wrikeRedirectUrl;
  const appUrl = config.appUrl;

  const showRedirectSectionInModal =
    envModalMode === "edit" && !!wrikeRedirectUrl && !!editingId && !!appUrl;
  const editModalLoginUrl = editingId && appUrl ? `${appUrl}?environmentId=${editingId}` : "";

  // The xtend_* MCP tools need all five of these; a blank one switches them off.
  const xtendIdsMissing = (f: EnvFormState) =>
    [
      f.xpi_entity_datahub_id,
      f.xpi_field_mapping_datahub_id,
      f.xpi_request_form_field_mapping_datahub_id,
      f.xpi_request_form_mapping_datahub_id,
      f.xpi_space_name_datahub_id,
      f.campaign_space_id,
    ].some((v) => !v.trim());
  const xtendMissing = xtendIdsMissing(envForm);

  async function handleSaveEnvironment() {
    const f = envForm;
    const trimmed = {
      environment_name: f.environment_name.trim(),
      client_id: f.client_id.trim(),
      client_secret: f.client_secret.trim(),
      account_id: f.account_id.trim(),
      xpi_api_modules_datahub_id: f.xpi_api_modules_datahub_id.trim(),
      xpi_api_services_datahub_id: f.xpi_api_services_datahub_id.trim(),
      xpi_entity_datahub_id: f.xpi_entity_datahub_id.trim(),
      xpi_field_mapping_datahub_id: f.xpi_field_mapping_datahub_id.trim(),
      xpi_request_form_field_mapping_datahub_id: f.xpi_request_form_field_mapping_datahub_id.trim(),
      xpi_request_form_mapping_datahub_id: f.xpi_request_form_mapping_datahub_id.trim(),
      xpi_space_name_datahub_id: f.xpi_space_name_datahub_id.trim(),
      campaign_space_id: f.campaign_space_id.trim(),
      wrike_api_host: f.wrike_api_host.trim(),
    };

    if (!trimmed.environment_name) return toast("Environment name is required", "error");
    if (!trimmed.client_id) return toast("Client ID is required", "error");
    if (!trimmed.client_secret) return toast("Client Secret is required", "error");

    let mcpAccessSeconds: number | null;
    let mcpRefreshSeconds: number | null;
    try {
      mcpAccessSeconds = lifetimeToSeconds(f.mcp_access, "Access token lifetime");
      mcpRefreshSeconds = lifetimeToSeconds(f.mcp_refresh, "Refresh token lifetime");
    } catch (err: any) {
      return toast(err.message, "error");
    }

    setEnvSaving(true);
    try {
      const payload = {
        ...trimmed,
        mcp_access_token_ttl_seconds: mcpAccessSeconds,
        mcp_refresh_token_ttl_seconds: mcpRefreshSeconds,
        is_visible: f.is_visible,
        is_active: f.is_active,
        // Blank Datahub IDs force the flag off, matching the warning on the form.
        xtend_tools_enabled: f.xtend_tools_enabled && !xtendIdsMissing(f),
      };
      const result = editingId
        ? await updateEnvironment(editingId, payload)
        : await createEnvironment(payload);

      if (!editingId && wrikeRedirectUrl && appUrl && result?.id) {
        const redirectUrl = wrikeRedirectUrl;
        const loginUrl = appUrl + "?environmentId=" + result.id;
        setTimeout(() => showRedirectUrlModal(redirectUrl, loginUrl), 300);
      } else {
        toast("Environment " + (editingId ? "updated" : "created") + " successfully", "success");
      }

      closeEnvModal();
      await loadEnvironments();
    } catch (err: any) {
      toast(err?.message || "An error occurred", "error");
    } finally {
      setEnvSaving(false);
    }
  }

  async function confirmDeleteEnvironment(id: string, name: string) {
    const Swal = window.Swal;
    const result = Swal
      ? await Swal.fire({
          title: "Delete Environment?",
          html: "This will permanently remove <strong>" + escHtml(name) + "</strong>. This cannot be undone.",
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: '<i class="fa-solid fa-trash" style="margin-right:6px"></i>Delete',
          cancelButtonText: "Cancel",
          focusConfirm: false,
          reverseButtons: true,
          customClass: { confirmButton: "swal2-confirm swal2-danger", cancelButton: "swal2-cancel" },
        })
      : { isConfirmed: true };

    if (!result.isConfirmed) return;

    window.NProgress?.start();
    try {
      await deleteEnvironment(id);
      toast("Environment deleted", "success");
      await loadEnvironments();
    } catch (err: any) {
      toast(err?.message || "Delete failed", "error");
    } finally {
      window.NProgress?.done();
    }
  }

  /* Flips one switch (Visibility or Status) from the Environments list.
   *
   * No list re-fetch: only this environment's field changed, so patching it
   * into state keeps the rest of the dashboard (stats, recent list, edit
   * modal) consistent without a round trip. Both lists, through
   * patchEnvironment — the table reads one of them and the stats read the
   * other. <Toggle /> owns the in-flight spinner and reverts itself if this
   * rejects, so the error is re-thrown rather than swallowed. */
  const handleEnvToggle = useCallback(
    async (env: AdminEnvironment, field: "is_active" | "is_visible", next: boolean) => {
      try {
        await toggleEnvironmentStatus(env.id, { [field]: next });
        patchEnvironment(
          env.id,
          field === "is_active" ? { is_active: next } : { is_visible: next },
        );
        toast(
          field === "is_active"
            ? next
              ? "Environment enabled"
              : "Environment disabled"
            : next
              ? "Environment is now visible"
              : "Environment is now hidden",
          "success",
        );
      } catch (err: any) {
        toast(err?.message || "Update failed", "error");
        throw err;
      }
    },
    [patchEnvironment],
  );

  /* ── Redirect URL success modal ──────────────────────────────────────── */
  const [redirectModalOpen, setRedirectModalOpen] = useState(false);
  const [redirectModalUrls, setRedirectModalUrls] = useState({ redirectUrl: "", loginUrl: "" });
  const [countdown, setCountdown] = useState(8);
  const countdownIntervalRef = useRef<number | null>(null);

  function showRedirectUrlModal(redirectUrl: string, loginUrl: string) {
    setRedirectModalUrls({ redirectUrl, loginUrl });
    setCountdown(8);
    setRedirectModalOpen(true);
  }

  function closeRedirectUrlModal() {
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    setRedirectModalOpen(false);
  }

  useEffect(() => {
    if (!redirectModalOpen) return;
    countdownIntervalRef.current = window.setInterval(() => {
      setCountdown((s) => {
        if (s <= 1) {
          if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
          setRedirectModalOpen(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => {
      if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    };
  }, [redirectModalOpen]);

  /* ── Tokens ───────────────────────────────────────────────────────── */
  const [tokens, setTokens] = useState<AdminToken[]>([]);
  // Mirrors envLoaded / puLoaded: the table shows its loading skeleton until
  // the first fetch resolves, so it never flashes "no tokens" at an admin
  // whose tokens are simply still in flight.
  const [tokLoaded, setTokLoaded] = useState(false);

  /** The filters the server was last asked for, and the search box's term.
      Both live here rather than in the table because they are the two inputs
      of one request: the table edits a draft and the server answers. */
  const [tokenFilters, setTokenFilters] = useState<TokenFilters>(EMPTY_FILTERS);
  const [tokenSearch, setTokenSearch] = useState("");
  // The environment picker's options and the scope's size, both from the
  // server's unfiltered view of the same request (see Tokens.ListForConsole).
  const [tokenEnvironments, setTokenEnvironments] = useState<
    { id: string; name: string }[]
  >([]);
  const [tokenHasUnassigned, setTokenHasUnassigned] = useState(false);
  const [tokenTotal, setTokenTotal] = useState(0);

  // Per-token module permission modal, opened from a token row. Held here
  // (rather than inside the table) for the same reason the portal-user one
  // is: the table stays presentational and the modal sits as a sibling of
  // #main, above everything.
  const [tokPermsTokenId, setTokPermsTokenId] = useState<string | null>(null);
  const [tokPermsLabel, setTokPermsLabel] = useState<string | null>(null);
  const [tokPermsOpen, setTokPermsOpen] = useState(false);

  // Sign-in details: the access and refresh token facts for one token.
  const [tokSessionsTokenId, setTokSessionsTokenId] = useState<string | null>(null);
  const [tokSessionsLabel, setTokSessionsLabel] = useState("");

  function openTokenSessions(token: AdminToken) {
    setTokSessionsTokenId(token.id);
    setTokSessionsLabel(tokenLabel(token));
  }

  function openTokenPermissions(token: AdminToken) {
    setTokPermsTokenId(token.id);
    setTokPermsLabel(tokenLabel(token));
    setTokPermsOpen(true);
  }

  // Per-environment module ceiling, opened from an environment's own row. The
  // same editor as the token grid above, with the environment's copy and API:
  // one component, two layers, so the two grids cannot drift apart.
  const [envModsEnvId, setEnvModsEnvId] = useState<string | null>(null);
  const [envModsLabel, setEnvModsLabel] = useState<string | null>(null);
  const [envModsOpen, setEnvModsOpen] = useState(false);

  function openEnvironmentModules(env: AdminEnvironment) {
    setEnvModsEnvId(env.id);
    setEnvModsLabel(env.environment_name);
    setEnvModsOpen(true);
  }

  /**
   * The list, fetched for whatever filters are currently applied.
   *
   * One request per committed change: the server filters, the table renders
   * what came back, and the response also carries the picker's options and the
   * unfiltered count, neither of which the table could derive from a filtered
   * array. Called with no arguments after a write, to reload with the filters
   * that are already applied.
   */
  const loadTokens = async (
    query: TokenListQuery = toTokenListQuery(tokenFiltersRef.current, tokenSearchRef.current),
  ) => {
    try {
      const data = await listTokens(query);
      setTokens(data.tokens);
      setTokenEnvironments(data.environments);
      setTokenHasUnassigned(!!data.has_unassigned);
      setTokenTotal(data.total);
    } catch (err: any) {
      toast(err?.message || "Failed to load tokens", "error");
    } finally {
      setTokLoaded(true);
    }
  };

  /* Read by loadTokens for the reloads triggered by a write (a status flip, a
     permission save), which must reuse the current query without making every
     callback identity depend on it. */
  const tokenFiltersRef = useRef(tokenFilters);
  tokenFiltersRef.current = tokenFilters;
  const tokenSearchRef = useRef(tokenSearch);
  tokenSearchRef.current = tokenSearch;

  /** A committed change: the new query is stored and fetched in one go. */
  const fetchTokensFor = useCallback(
    (filters: TokenFilters, search: string) => {
      setTokenFilters(filters);
      setTokenSearch(search);
      loadTokens(toTokenListQuery(filters, search));
    },
    [],
  );

  const applyTokenFilters = useCallback(
    (filters: TokenFilters) => fetchTokensFor(filters, tokenSearchRef.current),
    [fetchTokensFor],
  );

  const searchTokens = useCallback(
    (search: string) => {
      if (search === tokenSearchRef.current) return;
      fetchTokensFor(tokenFiltersRef.current, search);
    },
    [fetchTokensFor],
  );

  /**
   * The API Tokens table's Status switch, in both directions.
   *
   * Switching a token OFF asks first: it takes effect on the next request, so
   * whatever integration is using it starts failing 401 immediately, and that
   * is worth one confirmation. Switching one back on asks nothing.
   *
   * The OFF direction only lands here for a caller with no delete route of its
   * own. This console has one (DELETE /admin/tokens/:id, see
   * handleTokenDeactivate below), so the table sends the switch's OFF position
   * there instead, and that is the path an admin takes.
   */
  async function handleTokenToggle(token: AdminToken, next: boolean) {
    if (!next) {
      const confirmed = await confirmDanger({
        title: "Deactivate this token?",
        html: `Callers using <strong>${escHtml(
          token.account_id || token.id,
        )}</strong> on <strong>${escHtml(
          token.environment_name || "this environment",
        )}</strong> will start getting 401s on their next request.`,
        confirmText: "Deactivate",
      });
      if (!confirmed) return;
    }

    try {
      await setTokenStatus(token.id, next);
      setTokens((prev) =>
        prev.map((t) => (t.id === token.id ? { ...t, is_active: next } : t)),
      );
      toast(next ? "Token reactivated" : "Token deactivated", "success");
    } catch (err: any) {
      toast(err?.message || "Could not change the token status", "error");
    }
  }

  /* ── Portal users ─────────────────────────────────────────────────── */
  // Identifies a token in the UI without ever showing its credential: the
  // environment it acts for and the account it belongs to.
  const tokenLabel = (token: AdminToken) =>
    [token.environment_name, token.account_id].filter(Boolean).join(" · ") || token.id;

  // Token whose activity log is being viewed. Set by the API Tokens table's
  // "Activity logs" action, cleared either from the chip on the Activity Log
  // page or by opening that page from the sidebar, where the same click
  // means "the whole log", not "the last token I looked at".
  const [activityToken, setActivityToken] = useState<{
    id: string;
    label: string;
  } | null>(null);

  // Environment whose activity log is being viewed, set by the Environments
  // table's "Activity logs" action. The Activity Log page's environment filter
  // is a first-class control there, so this pre-selects it rather than adding
  // a second way to see the same scope.
  const [activityEnv, setActivityEnv] = useState<{ id: string; name: string } | null>(null);

  function openTokenActivityLogs(token: AdminToken) {
    setActivityOAuthClient(null);
    setActivityToken({ id: token.id, label: tokenLabel(token) });
    handleNav("activity-log");
  }

  // OAuth client whose activity is being viewed, set by the OAuth Clients
  // table's "Activity log" action. Cleared like the token scope above.
  const [activityOAuthClient, setActivityOAuthClient] = useState<{
    id: string;
    label: string;
  } | null>(null);

  function openOAuthClientActivityLogs(client: { id: string; label: string }) {
    setActivityToken(null);
    setActivityOAuthClient(client);
    handleNav("activity-log");
  }

  function openEnvActivityLogs(env: { id: string; environment_name: string }) {
    setActivityEnv({ id: env.id, name: env.environment_name });
    handleNav("activity-log");
  }

  // Environment the API Tokens page should open scoped to, set by the
  // Environments table's "View tokens" action. A fresh object per click, so
  // asking for the same environment twice re-applies the filter even if the
  // admin cleared it in between.
  const [tokensEnvScope, setTokensEnvScope] = useState<{ id: string; name: string } | null>(
    null,
  );

  function openTokensForEnv(env: { id: string; environment_name: string }) {
    setTokensEnvScope({ id: env.id, name: env.environment_name });
    handleNav("sessions");
  }

  /**
   * The Status switch's OFF position, which is the delete action and not the
   * status write: both end with the token switched off and kept, but only this
   * one goes through DELETE /admin/tokens/:id, so the console exercises the
   * same verb the portal's delete uses. Which route the switch reaches is the
   * table's business (./TokensTable): given an onDelete, it sends both the
   * switch and the delete there.
   */
  async function handleTokenDeactivate(token: AdminToken) {
    const confirmed = await confirmDanger({
      title: "Deactivate this token?",
      html: `Callers using <strong>${escHtml(token.username || token.id)}</strong> on <strong>${escHtml(
        token.environment_name || "this environment",
      )}</strong> will start getting 401s on their next request.`,
      confirmText: "Deactivate",
    });
    if (!confirmed) return;

    try {
      await deactivateToken(token.id);
      // Refetched rather than patched locally: this row left the list only if
      // the applied filters exclude switched-off tokens, and whether it did is
      // the server's answer to give, not this handler's to guess.
      await loadTokens();
      toast("Token deactivated", "success");
    } catch (err: any) {
      toast(err?.message || "Could not deactivate the token", "error");
    }
  }

  const [puUsers, setPuUsers] = useState<PortalUser[]>([]);
  // Mirrors envLoaded: the table shows its loading skeleton until the first
  // fetch resolves, so it never flashes the "no portal users" empty state.
  const [puLoaded, setPuLoaded] = useState(false);

  // Module-permission modal — opened from a user row's shield-icon button.
  const [permsUserId, setPermsUserId] = useState<string | null>(null);
  const [permsUsername, setPermsUsername] = useState<string | null>(null);
  const [permsOpen, setPermsOpen] = useState(false);

  function openPortalUserPermissions(userId: string, username: string) {
    setPermsUserId(userId);
    setPermsUsername(username);
    setPermsOpen(true);
  }

  const loadPortalUsers = async () => {
    try {
      const data = await listPortalUsers();
      setPuUsers(data);
    } catch (err: any) {
      toast(err?.message || "Failed to load portal users", "error");
    } finally {
      setPuLoaded(true);
    }
  };

  /* ── Add portal user modal ───────────────────────────────────────── */
  const [puAddModalOpen, setPuAddModalOpen] = useState(false);
  const [puUsername, setPuUsername] = useState("");
  const [puFullName, setPuFullName] = useState("");
  const [puEmail, setPuEmail] = useState("");
  const [puPassword, setPuPassword] = useState("");
  const [puPasswordVisible, setPuPasswordVisible] = useState(false);
  const [puSaving, setPuSaving] = useState(false);
  const [puGenLoading, setPuGenLoading] = useState(false);

  function openAddUserModal() {
    setPuUsername("");
    setPuFullName("");
    setPuEmail("");
    setPuPassword("");
    setPuPasswordVisible(false);
    setPuAddModalOpen(true);
  }

  async function handleGenerateCreds() {
    setPuGenLoading(true);
    try {
      const creds = await generatePortalUserCredentials();
      setPuUsername(creds.username);
      setPuPassword(creds.password);
      setPuPasswordVisible(true);
      toast("Credentials generated", "success");
    } catch (err: any) {
      toast(err?.message || "Failed to generate credentials", "error");
    } finally {
      setPuGenLoading(false);
    }
  }

  async function handleSaveUser() {
    const username = puUsername.trim();
    const password = puPassword;
    const role = "user";
    const full_name = puFullName.trim();
    const email = puEmail.trim();

    if (!username || !password || !role) {
      toast("Username, password and role are required", "error");
      return;
    }
    if (password.length < 10 || password.length > 16) {
      toast("Password must be 10 to 16 characters", "error");
      return;
    }

    setPuSaving(true);
    try {
      await createPortalUser({
        username,
        password,
        role,
        full_name: full_name || undefined,
        email: email || undefined,
      });
      toast("User created successfully", "success");
      setPuAddModalOpen(false);
      await loadPortalUsers();
    } catch (err: any) {
      toast(err?.message, "error");
    } finally {
      setPuSaving(false);
    }
  }

  /* ── Edit portal user modal ──────────────────────────────────────── */
  const [puEditModalOpen, setPuEditModalOpen] = useState(false);
  const [puEditId, setPuEditId] = useState<string | null>(null);
  const [puEditUsernameDisplay, setPuEditUsernameDisplay] = useState("");
  const [puEditUsernameInput, setPuEditUsernameInput] = useState("");
  const [puEditFullName, setPuEditFullName] = useState("");
  const [puEditEmail, setPuEditEmail] = useState("");
  const [puEditSaving, setPuEditSaving] = useState(false);
  const [puEditGenLoading, setPuEditGenLoading] = useState(false);

  function puOpenEdit(userId: string) {
    const user = puUsers.find((u) => u.id === userId);
    if (!user) return;
    setPuEditId(userId);
    setPuEditUsernameDisplay(user.username);
    setPuEditUsernameInput(user.username);
    setPuEditFullName(user.full_name || "");
    setPuEditEmail(user.email || "");
    setPuEditModalOpen(true);
  }

  async function handleEditGenUsername() {
    setPuEditGenLoading(true);
    try {
      const creds = await generatePortalUserCredentials();
      setPuEditUsernameInput(creds.username);
      toast("Username generated", "success");
    } catch (err: any) {
      toast(err?.message || "Failed to generate username", "error");
    } finally {
      setPuEditGenLoading(false);
    }
  }

  async function handleSaveEditUser() {
    if (!puEditId) return;
    const username = puEditUsernameInput.trim();
    const full_name = puEditFullName.trim();
    const email = puEditEmail.trim();

    setPuEditSaving(true);
    try {
      await updatePortalUser(puEditId, {
        username: username || undefined,
        full_name: full_name || null,
        email: email || null,
      });
      toast("User updated successfully", "success");
      setPuEditModalOpen(false);
      await loadPortalUsers();
    } catch (err: any) {
      toast(err?.message, "error");
    } finally {
      setPuEditSaving(false);
    }
  }

  /* ── Reset password modal ────────────────────────────────────────── */
  const [puResetModalOpen, setPuResetModalOpen] = useState(false);
  const [puResetId, setPuResetId] = useState<string | null>(null);
  const [puResetUsername, setPuResetUsername] = useState("");
  const [puResetPwdInput, setPuResetPwdInput] = useState("");
  const [puResetPwdVisible, setPuResetPwdVisible] = useState(false);
  const [puResetSaving, setPuResetSaving] = useState(false);

  function puOpenReset(userId: string, username: string) {
    setPuResetId(userId);
    setPuResetUsername(username);
    setPuResetPwdInput("");
    setPuResetPwdVisible(false);
    setPuResetModalOpen(true);
  }

  async function handleConfirmReset() {
    if (!puResetId) return;
    if (!puResetPwdInput || puResetPwdInput.length < 8) {
      toast("Password must be at least 8 characters", "error");
      return;
    }
    setPuResetSaving(true);
    try {
      await resetPortalUserPassword(puResetId, puResetPwdInput);
      toast("Password reset successfully", "success");
      setPuResetModalOpen(false);
      await loadPortalUsers();
    } catch (err: any) {
      toast(err?.message, "error");
    } finally {
      setPuResetSaving(false);
    }
  }

  async function puToggleStatus(userId: string, is_active: boolean) {
    const Swal = window.Swal;
    const confirmed = Swal
      ? await Swal.fire({
          title: (is_active ? "Enable" : "Disable") + " user?",
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: is_active ? "Enable" : "Disable",
          confirmButtonColor: is_active ? "#008262" : "#ef4444",
        })
      : { isConfirmed: true };
    if (!confirmed.isConfirmed) return;

    try {
      await togglePortalUserStatus(userId, is_active);
      toast("User " + (is_active ? "enabled" : "disabled"), "success");
      await loadPortalUsers();
    } catch (err: any) {
      toast(err?.message, "error");
    }
  }

  /* ── Assign environments modal ───────────────────────────────────── */
  const [puAssignModalOpen, setPuAssignModalOpen] = useState(false);
  const [puAssignId, setPuAssignId] = useState<string | null>(null);
  const [puAssignUsername, setPuAssignUsername] = useState("");
  const [puAssignedEnvs, setPuAssignedEnvs] = useState<AdminEnvironment[] | null>(null);
  const [puUnassignedEnvs, setPuUnassignedEnvs] = useState<AdminEnvironment[]>([]);
  const [puAssignSelectValue, setPuAssignSelectValue] = useState("");
  const [puAssignAdding, setPuAssignAdding] = useState(false);
  const [puAssignLoadError, setPuAssignLoadError] = useState(false);

  async function puOpenAssignEnv(userId: string, username: string) {
    setPuAssignId(userId);
    setPuAssignUsername(username);
    setPuAssignModalOpen(true);
    await puLoadEnvModal(userId);
  }

  async function puLoadEnvModal(userId: string) {
    setPuAssignedEnvs(null);
    setPuAssignLoadError(false);
    setPuAssignSelectValue("");
    try {
      const [userEnvs, allCreds] = await Promise.all([
        getPortalUserEnvironments(userId),
        listEnvironments(),
      ]);
      const assignedIds = new Set(userEnvs.map((e) => e.id));
      // An environment can be mapped to multiple users at once, so the only
      // thing that makes one unselectable here is this user already having it.
      const unassigned = allCreds.filter(
        (e) => !assignedIds.has(e.id) && e.is_active && !e.deleted_at,
      );
      setPuAssignedEnvs(userEnvs);
      setPuUnassignedEnvs(unassigned);
    } catch {
      setPuAssignLoadError(true);
    }
  }

  async function puRevokeEnv(userId: string, environmentId: string) {
    try {
      await revokePortalUserEnvironment(userId, environmentId);
      toast("Environment revoked", "success");
      await puLoadEnvModal(userId);
    } catch (err: any) {
      toast(err?.message, "error");
    }
  }

  async function handleAddEnvToUser() {
    if (!puAssignId) return;
    if (!puAssignSelectValue) {
      toast("Select an environment first", "warning");
      return;
    }
    setPuAssignAdding(true);
    try {
      await assignPortalUserEnvironment(puAssignId, puAssignSelectValue);
      toast("Environment assigned", "success");
      await puLoadEnvModal(puAssignId);
    } catch (err: any) {
      toast(err?.message, "error");
    } finally {
      setPuAssignAdding(false);
    }
  }

  /* ── Dead-in-the-original "Generated Credentials" modal ─────────────
     views/admin/dashboard.ejs ships this modal's markup (#puGenCredsModalBackdrop)
     but never wires anything to open it — the real "Auto Fill" flow (above)
     fills the Add User form directly. Kept here, inert, for visual fidelity. */
  const [puGenCredsModalOpen, setPuGenCredsModalOpen] = useState(false);

  /* ── Cache settings ──────────────────────────────────────────────── */
  const [cacheEntries, setCacheEntries] = useState<CacheEntry[]>([]);
  const [selectedCacheKeys, setSelectedCacheKeys] = useState<Set<string>>(new Set());
  const [cacheSearchPattern, setCacheSearchPattern] = useState("");
  // Read by callbacks that must not re-create themselves on every keystroke
  // (handleRefresh, the post-delete reload).
  const cacheSearchPatternRef = useRef(cacheSearchPattern);
  cacheSearchPatternRef.current = cacheSearchPattern;

  const loadCacheEntries = async (patternOverride?: string) => {
    const normalizedPattern =
      typeof patternOverride === "string" ? patternOverride.trim() : cacheSearchPatternRef.current;

    setCacheSearchPattern(normalizedPattern);

    window.NProgress?.start();
    try {
      const entries = await listCacheEntries(normalizedPattern);
      setCacheEntries(entries);
      setSelectedCacheKeys(new Set());
    } catch (err: any) {
      setCacheEntries([]);
      setSelectedCacheKeys(new Set());
      toast(err?.message || "Failed to load cache data", "error");
    } finally {
      window.NProgress?.done();
    }
  };

  /* Stable identity so <CacheTable />'s debounce effect isn't torn down and
     rebuilt on every parent render, which would restart the timer and mean
     the query never fires while the user keeps typing. */
  const handleCacheSearch = useCallback((pattern: string) => {
    loadCacheEntries(pattern);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function deleteCacheKeyWithConfirm(key: string) {
    const Swal = window.Swal;
    const decision = Swal
      ? await Swal.fire({
          title: "Delete Cache Key?",
          html: `This will remove <strong>${escHtml(key)}</strong> from Redis.`,
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: '<i class="fa-solid fa-trash" style="margin-right:6px"></i>Delete',
          cancelButtonText: "Cancel",
          reverseButtons: true,
        })
      : { isConfirmed: true };
    if (!decision.isConfirmed) return;

    await deleteCacheEntry(key);
    toast("Cache key deleted", "success");
    await loadCacheEntries(cacheSearchPatternRef.current);
  }

  const [cacheBulkDeleting, setCacheBulkDeleting] = useState(false);

  async function handleCacheBulkDelete() {
    const keys = selectedCacheKeys.size > 0 ? Array.from(selectedCacheKeys) : cacheEntries.map((e) => e.key);
    if (!keys.length) return;

    const isDeleteAll = selectedCacheKeys.size === 0;
    const Swal = window.Swal;
    const decision = Swal
      ? await Swal.fire({
          title: isDeleteAll ? "Delete All Cache Keys?" : "Delete Selected Cache Keys?",
          html: `You are deleting <strong>${keys.length}</strong> key(s).`,
          icon: "warning",
          showCancelButton: true,
          confirmButtonText: `<i class="fa-solid fa-trash" style="margin-right:6px"></i>${isDeleteAll ? "Delete All" : "Delete Selected"}`,
          cancelButtonText: "Cancel",
          reverseButtons: true,
        })
      : { isConfirmed: true };
    if (!decision.isConfirmed) return;

    setCacheBulkDeleting(true);
    try {
      const json = await bulkDeleteCacheEntries(keys);
      toast(json?.message || "Cache keys deleted", "success");
      await loadCacheEntries(cacheSearchPatternRef.current);
    } catch (err: any) {
      toast(err?.message || "Bulk delete failed", "error");
    } finally {
      setCacheBulkDeleting(false);
    }
  }

  /* ── Cache detail modal ──────────────────────────────────────────── */
  const [cacheDetailModalOpen, setCacheDetailModalOpen] = useState(false);
  const [cacheDetailKey, setCacheDetailKey] = useState<string | null>(null);
  const [cacheDetailType, setCacheDetailType] = useState("");
  const [cacheDetailTtl, setCacheDetailTtl] = useState("");
  const [cacheDetailValue, setCacheDetailValue] = useState("");

  async function openCacheDetailModal(key: string) {
    setCacheDetailKey(key);
    setCacheDetailType("Loading…");
    setCacheDetailTtl("Loading…");
    setCacheDetailValue("Loading…");
    setCacheDetailModalOpen(true);

    try {
      const detail = await getCacheDetail(key);
      setCacheDetailType(`${detail.redis_type || "unknown"} / ${detail.value_type || "unknown"}`);
      setCacheDetailTtl(detail.ttl_label || "Unavailable");
      const pretty =
        typeof detail.value === "string" ? detail.value : JSON.stringify(detail.value, null, 2);
      setCacheDetailValue(pretty || "(empty)");
    } catch (err: any) {
      setCacheDetailValue(err?.message || "Failed to load detail");
      toast(err?.message || "Failed to load cache detail", "error");
    }
  }

  function closeCacheDetailModal() {
    setCacheDetailKey(null);
    setCacheDetailModalOpen(false);
  }

  async function handleCacheDetailDelete() {
    if (!cacheDetailKey) return;
    try {
      await deleteCacheKeyWithConfirm(cacheDetailKey);
      closeCacheDetailModal();
    } catch (err: any) {
      toast(err?.message || "Failed to delete cache key", "error");
    }
  }

  /* ── Escape key closes the env + cache-detail modals ─────────────── */
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeEnvModal();
        closeCacheDetailModal();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  /* ── Navigation ───────────────────────────────────────────────────── */
  function handleNav(pageId: PageId) {
    setActivePage(pageId);
    setMobileOpen(false);

    if (pageId === "users") loadPortalUsers();
    if (pageId === "sessions") loadTokens();
    if (pageId === "cache-settings") loadCacheEntries(cacheSearchPatternRef.current);
  }

  function handleRefresh() {
    setRefreshing(true);
    let refreshPromise;
    if (activePage === "cache-settings") {
      refreshPromise = loadCacheEntries(cacheSearchPatternRef.current);
    } else if (activePage === "users") {
      refreshPromise = loadPortalUsers();
    } else if (activePage === "sessions") {
      refreshPromise = loadTokens();
    } else if (activePage === "sync") {
      setSyncRefreshKey((k) => k + 1);
      refreshPromise = Promise.resolve();
    } else if (activePage === "oauth-clients") {
      setOAuthClientsRefreshKey((k) => k + 1);
      refreshPromise = Promise.resolve();
    } else if (activePage === "activity-log") {
      // The Activity Log owns its own fetch (rows + summary) — bump its key
      // and let the child reload the current page.
      setActivityRefreshKey((k) => k + 1);
      refreshPromise = Promise.resolve();
    } else {
      refreshPromise = loadEnvironments();
    }

    Promise.resolve(refreshPromise).finally(() =>
      setTimeout(() => setRefreshing(false), 600),
    );
  }

  async function handleLogout() {
    const Swal = window.Swal;
    const result = Swal
      ? await Swal.fire({
          title: "Sign out?",
          html: "You will be logged out of the admin panel.",
          icon: "question",
          showCancelButton: true,
          confirmButtonText: '<i class="fa-solid fa-right-from-bracket" style="margin-right:6px"></i>Sign Out',
          cancelButtonText: "Stay",
          focusConfirm: false,
          reverseButtons: true,
          customClass: { confirmButton: "swal2-confirm", cancelButton: "swal2-cancel" },
        })
      : { isConfirmed: true };

    if (!result.isConfirmed) return;

    window.NProgress?.start();
    try {
      await adminLogout();
    } catch {
      clearAdminSession();
    } finally {
      window.location.href = "/admin/login";
    }
  }

  const pageTitle = PAGE_NAMES[activePage];
  const cacheAllCount = cacheEntries.length;
  const cacheSelectedCount = selectedCacheKeys.size;
  const bulkDeleteLabel =
    cacheAllCount === 0
      ? "Delete All"
      : cacheSelectedCount > 0
        ? `Delete Selected (${cacheSelectedCount})`
        : "Delete All";

  return (
    <div id="app">
      {/* ═══════════ SIDEBAR ═══════════ */}
      <nav id="sidebar" className={`${collapsed ? "collapsed " : ""}${mobileOpen ? "mobile-open" : ""}`.trim()}>
        <div className="sidebar-logo-row">
          <a className="sidebar-logo" href="#">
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
                Admin Portal
                {!collapsed && <EnvBadge />}
              </span>
            </div>
          </a>
          <button className="sidebar-collapse-btn" title="Collapse sidebar" onClick={() => setCollapsed((v) => !v)}>
            <i className={`fa-solid ${collapsed ? "fa-chevron-right" : "fa-chevron-left"}`} />
          </button>
        </div>

        <div className="sidebar-nav">
          <div className="nav-group-label">Workspace</div>

          <div
            className={`nav-item${activePage === "overview" ? " active" : ""}`}
            onClick={() => handleNav("overview")}
          >
            <span className="ni">
              <i className="fa-solid fa-chart-pie" />
            </span>
            <span className="nl">Overview</span>
          </div>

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

          <div className="nav-group-label" style={{ marginTop: 6 }}>
            Management
          </div>

          <div className={`nav-item${activePage === "users" ? " active" : ""}`} onClick={() => handleNav("users")}>
            <span className="ni">
              <i className="fa-solid fa-users" />
            </span>
            <span className="nl">Users</span>
          </div>

          <div
            className={`nav-item${activePage === "sessions" ? " active" : ""}`}
            onClick={() => {
              // From the sidebar this means every token, so an environment
              // scope left over from an Environments row is dropped here rather
              // than persisting behind a nav item that just says "Sessions".
              setTokensEnvScope(null);
              handleNav("sessions");
            }}
          >
            <span className="ni">
              <i className="fa-solid fa-key" />
            </span>
            <span className="nl">Sessions</span>
            <span className="nav-badge">{tokens.length}</span>
          </div>

          <div className="nav-group-label" style={{ marginTop: 6 }}>
            Settings
          </div>
          <div
            className={`nav-item${activePage === "settings" ? " active" : ""}`}
            onClick={() => handleNav("settings")}
          >
            <span className="ni">
              <i className="fa-solid fa-shield-halved" />
            </span>
            <span className="nl">Security</span>
          </div>

          <div
            className={`nav-item${activePage === "cache-settings" ? " active" : ""}`}
            onClick={() => handleNav("cache-settings")}
          >
            <span className="ni">
              <i className="fa-solid fa-database" />
            </span>
            <span className="nl">Cache Settings</span>
          </div>

          <div
            className={`nav-item${activePage === "sync" ? " active" : ""}`}
            onClick={() => handleNav("sync")}
          >
            <span className="ni">
              <i className="fa-solid fa-arrows-rotate" />
            </span>
            <span className="nl">Sync</span>
          </div>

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

          <div
            className={`nav-item${activePage === "activity-log" ? " active" : ""}`}
            onClick={() => {
              // Opening it from the sidebar means the whole log, so a token or
              // environment scope left over from a row action is dropped here
              // rather than silently persisting behind a nav item that says
              // "Activity Log".
              setActivityToken(null);
              setActivityOAuthClient(null);
              setActivityEnv(null);
              handleNav("activity-log");
            }}
          >
            <span className="ni">
              <i className="fa-solid fa-clock-rotate-left" />
            </span>
            <span className="nl">Activity Log</span>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="user-row">
            <div className="user-row-left">
              <div className="user-avatar">A</div>
              <div className="user-meta">
                <div className="user-name">Administrator</div>
                <div className="user-role">Super Admin</div>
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
          {/* ══════ OVERVIEW PAGE ══════ */}
          <div className={`page${activePage === "overview" ? " active" : ""}`} id="page-overview">
            <PageHeader
              page="overview"
              title="Dashboard Overview"
              description="Welcome back, Administrator"
              help={ADMIN_HELP.overview}
            />

            <div className="stats-grid">
              <div className="stat-card blue">
                <div className="stat-icon blue">
                  <i className="fa-solid fa-layer-group" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{envLoaded ? stats.total : "—"}</div>
                  <div className="stat-label">Total Environments</div>
                </div>
              </div>
              <div className="stat-card green">
                <div className="stat-icon green">
                  <i className="fa-solid fa-circle-check" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{envLoaded ? stats.active : "—"}</div>
                  <div className="stat-label">Active</div>
                </div>
              </div>
              <div className="stat-card red">
                <div className="stat-icon red">
                  <i className="fa-solid fa-circle-xmark" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{envLoaded ? stats.inactive : "—"}</div>
                  <div className="stat-label">Inactive</div>
                </div>
              </div>
              <div className="stat-card yellow">
                <div className="stat-icon yellow">
                  <i className="fa-solid fa-key" />
                </div>
                <div className="stat-body">
                  <div className="stat-value">{envLoaded ? stats.withApi : "—"}</div>
                  <div className="stat-label">With API Keys</div>
                </div>
              </div>
            </div>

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
                            <div className="env-name-cell">
                              <strong>{env.environment_name}</strong>
                              <div className="action-cell env-id-row">
                                <code className="env-id-code">{env.id}</code>
                                <CopyButton value={env.id} title="Copy ID" />
                              </div>
                            </div>
                          </td>
                          <td>
                            <MaskedValue value={env.client_id} />
                          </td>
                          <td>{formatDateTime(env.created_at)}</td>
                          <td>
                            <ActiveBadge active={env.is_active} />
                          </td>
                          <td>
                            <div className="action-cell">
                              <button
                                type="button"
                                className="icon-btn"
                                title="API access scope"
                                onClick={() => openAccessDrawer(env.id, env.environment_name)}
                              >
                                <i className="fa-solid fa-shield-halved" />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Redirect URLs"
                                onClick={() => openRedirectDrawer(env.id, env.environment_name)}
                              >
                                <i className="fa-solid fa-arrow-up-right-from-square" />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Edit environment"
                                onClick={() => openEditModal(env.id)}
                              >
                                <i className="fa-solid fa-pen-to-square" />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                title="Duplicate environment"
                                onClick={() => openDuplicateModal(env.id)}
                              >
                                <i className="fa-regular fa-clone" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>

          {/* ══════ ENVIRONMENTS PAGE ══════ */}
          <div className={`page${activePage === "environments" ? " active" : ""}`} id="page-environments">
            <PageHeader
              page="environments"
              title="Environments"
              description="Manage Wrike API credentials per environment"
              help={ADMIN_HELP.environments}
              actions={
                <button className="btn btn-primary" onClick={openAddModal} title="Add Environment">
                  <i className="fa-solid fa-plus" />
                  <span className="btn-text">Add Environment</span>
                </button>
              }
            />

            <div className="card">
              <div className="card-body">
                <EnvironmentsTable
                  environments={envRows}
                  loading={!envLoaded}
                  onSearch={searchEnvironments}
                  onAdd={openAddModal}
                  onEdit={(env) => openEditModal(env.id)}
                  onDuplicate={(env) => openDuplicateModal(env.id)}
                  onDelete={(env) => confirmDeleteEnvironment(env.id, env.environment_name)}
                  onOpenAccess={(env) => openAccessDrawer(env.id, env.environment_name)}
                  onOpenRedirectUrls={(env) => openRedirectDrawer(env.id, env.environment_name)}
                  onModulePermissions={openEnvironmentModules}
                  onViewTokens={openTokensForEnv}
                  onActivityLogs={openEnvActivityLogs}
                  onToggle={handleEnvToggle}
                />
              </div>
            </div>
          </div>

          {/* ══════ USERS PAGE ══════ */}
          <div className={`page${activePage === "users" ? " active" : ""}`} id="page-users">
            <PageHeader
              page="users"
              title="Portal Users"
              description="Manage portal user accounts and environment access"
              help={ADMIN_HELP.users}
              actions={
                <button className="btn btn-primary" onClick={openAddUserModal} title="Add User">
                  <i className="fa-solid fa-plus" />
                  <span className="btn-text">Add User</span>
                </button>
              }
            />
            <div className="card">
              <div className="card-body">
                <PortalUsersTable
                  users={puUsers}
                  loading={!puLoaded}
                  onAdd={openAddUserModal}
                  onPermissions={(user) => openPortalUserPermissions(user.id, user.username)}
                  onEdit={(user) => puOpenEdit(user.id)}
                  onResetPassword={(user) => puOpenReset(user.id, user.username)}
                  onMapEnvironment={(user) => puOpenAssignEnv(user.id, user.username)}
                  onToggleStatus={(user, nextActive) => puToggleStatus(user.id, nextActive)}
                />
              </div>
            </div>
          </div>

          {/* ══════ SESSIONS PAGE ══════ */}
          <div className={`page${activePage === "sessions" ? " active" : ""}`} id="page-sessions">
            <PageHeader
              page="sessions"
              title="Sessions"
              description="Every token this service has issued, and the modules each one may call"
              help={ADMIN_HELP.tokens}
            />
            <div className="card">
              <div className="card-body">
                <TokensTable
                  tokens={tokens}
                  loading={!tokLoaded}
                  filters={tokenFilters}
                  onApplyFilters={applyTokenFilters}
                  environmentOptions={tokenEnvironments}
                  hasUnassigned={tokenHasUnassigned}
                  total={tokenTotal}
                  onSearch={searchTokens}
                  onPermissions={openTokenPermissions}
                  onSessions={openTokenSessions}
                  onToggleStatus={handleTokenToggle}
                  onActivityLogs={openTokenActivityLogs}
                  envScope={tokensEnvScope}
                  onClearEnvScope={() => setTokensEnvScope(null)}
                  // The switch's OFF position is the delete verb, so it goes
                  // through the delete route the portal also uses.
                  onDelete={(token) => handleTokenDeactivate(token)}
                />
              </div>
            </div>
          </div>

          {/* ══════ SETTINGS PAGE ══════ */}
          <div className={`page${activePage === "settings" ? " active" : ""}`} id="page-settings">
            <PageHeader
              page="settings"
              title="Settings"
              description="Configure system preferences"
              help={ADMIN_HELP.settings}
            />

            <div className="card">
              <MfaSettings />
            </div>

            <div className="card" style={{ marginTop: 16 }}>
              <McpTokenSettings />
            </div>

            <div className="card" style={{ marginTop: 16 }}>
              <CrossTokenAccessSetting />
            </div>
          </div>

          {/* ══════ CACHE SETTINGS PAGE ══════ */}
          <div className={`page${activePage === "cache-settings" ? " active" : ""}`} id="page-cache-settings">
            <PageHeader
              page="cache-settings"
              title="Cache Settings"
              description="Manage cache keys and inspect Redis data"
              help={ADMIN_HELP.cache}
              actions={
                <button
                  className="btn btn-danger"
                  disabled={cacheAllCount === 0 || cacheBulkDeleting}
                  onClick={handleCacheBulkDelete}
                  title={bulkDeleteLabel}
                >
                  <i className="fa-solid fa-trash" />
                  <span className="btn-text">{bulkDeleteLabel}</span>
                </button>
              }
            />

            <div className="card">
              <div className="card-body">
                <CacheTable
                  entries={cacheEntries}
                  loading={false}
                  selectedKeys={selectedCacheKeys}
                  onSelectionChange={setSelectedCacheKeys}
                  onView={openCacheDetailModal}
                  onDelete={(key) => {
                    deleteCacheKeyWithConfirm(key).catch((err: any) =>
                      toast(err?.message || "Failed to delete cache key", "error"),
                    );
                  }}
                  onSearch={handleCacheSearch}
                />
              </div>
            </div>
          </div>

          {/* ══════ SYNC PAGE ══════ */}
          <div className={`page${activePage === "sync" ? " active" : ""}`} id="page-sync">
            <PageHeader
              page="sync"
              title="Sync"
              description="Reload secrets without restarting the service"
              help={ADMIN_HELP.sync}
            />

            <SyncSettings refreshKey={syncRefreshKey} />
          </div>

          {/* ══════ OAUTH CLIENTS PAGE ══════ */}
          <div className={`page${activePage === "oauth-clients" ? " active" : ""}`} id="page-oauth-clients">
            <PageHeader
              page="oauth-clients"
              title="OAuth Clients"
              description="MCP connectors registered with this service, and revoking them"
              help={ADMIN_HELP.oauthClients}
              badge={<span className="oc-beta" title="This page is new and may change">Beta</span>}
            />

            {/* Mounted only while open, so it fetches on first visit rather
                than on every console load. */}
            {activePage === "oauth-clients" && <OAuthClients refreshKey={oauthClientsRefreshKey} onViewActivity={openOAuthClientActivityLogs} />}
          </div>

          {/* ══════ ACTIVITY LOG PAGE ══════ */}
          <div className={`page${activePage === "activity-log" ? " active" : ""}`} id="page-activity-log">
            <ActivityLog
              environments={environments}
              active={activePage === "activity-log"}
              refreshKey={activityRefreshKey}
              tokenFilter={activityToken}
              onClearTokenFilter={() => setActivityToken(null)}
              oauthClientFilter={activityOAuthClient}
              onClearOAuthClientFilter={() => setActivityOAuthClient(null)}
              envScope={activityEnv}
            />
          </div>
        </div>
      </TopbarProvider>
      </div>

      {/* ═══════════ ENVIRONMENT API ACCESS DRAWER ═══════════ */}
      <EnvironmentAccess
        envId={accessDrawerEnvId}
        envName={accessDrawerEnvName}
        environment={environments.find((e) => e.id === accessDrawerEnvId) || null}
        open={accessDrawerOpen}
        onClose={() => setAccessDrawerOpen(false)}
        onChanged={loadEnvironments}
      />

      {/* ═══════════ REDIRECT URL ALLOW LIST DRAWER ═══════════ */}
      <RedirectUrls
        envId={redirectDrawerEnvId}
        envName={redirectDrawerEnvName}
        open={redirectDrawerOpen}
        onClose={() => setRedirectDrawerOpen(false)}
      />

      {/* ═══════════ PU: PERMISSIONS MODAL ═══════════ */}
      <PortalUserPermissions
        userId={permsUserId}
        username={permsUsername}
        open={permsOpen}
        onClose={() => setPermsOpen(false)}
      />

      {/* ═══════════ TOKEN: SIGN-IN DETAILS MODAL ═══════════ */}
      <TokenSessions
        tokenId={tokSessionsTokenId}
        tokenLabel={tokSessionsLabel}
        open={!!tokSessionsTokenId}
        onClose={() => setTokSessionsTokenId(null)}
        load={getTokenSessions}
        onError={(message) => toast(message, "error")}
      />

      {/* ═══════════ TOKEN: PERMISSIONS MODAL ═══════════ */}
      <TokenPermissions
        tokenId={tokPermsTokenId}
        tokenLabel={tokPermsLabel}
        open={tokPermsOpen}
        onClose={() => setTokPermsOpen(false)}
        // The Access column is derived from the matrix this popup saves, so the
        // list has to be re-read or the row would keep showing its old badge.
        onSaved={loadTokens}
      />

      {/* ═══════════ ENVIRONMENT: MODULE PERMISSIONS MODAL ═══════════ */}
      <TokenPermissions
        tokenId={envModsEnvId}
        tokenLabel={envModsLabel}
        open={envModsOpen}
        onClose={() => setEnvModsOpen(false)}
        copy={ENVIRONMENT_MODULES_COPY}
        api={ENVIRONMENT_MODULES_API}
        // Same reason as the token grid: the Modules column is derived from
        // what this popup saves.
        onSaved={loadEnvironments}
      />

      {/* ═══════════ PU: ADD USER MODAL ═══════════ */}
      <div className={`modal-backdrop${puAddModalOpen ? " open" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 440 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-user-plus" /> Add Portal User
            </div>
            <button className="modal-close" onClick={() => setPuAddModalOpen(false)}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <form autoComplete="off" onSubmit={(e) => e.preventDefault()}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "10px 12px",
                  marginBottom: 16,
                  gap: 12,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <i
                    className="fa-solid fa-wand-magic-sparkles"
                    style={{ color: "var(--accent)", fontSize: 13, flexShrink: 0 }}
                  />
                  <span style={{ fontSize: 12.5, color: "var(--text-secondary)", lineHeight: 1.4 }}>
                    Auto-fill username &amp; password with secure generated values.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ flexShrink: 0, padding: "5px 12px", fontSize: 12 }}
                  onClick={handleGenerateCreds}
                >
                  <i className={`fa-solid ${puGenLoading ? "fa-spinner fa-spin" : "fa-wand-magic-sparkles"}`} />
                  Auto Fill
                </button>
              </div>
              <div className="form-group">
                <label className="form-label">
                  Username <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <input
                  className="form-control"
                  type="text"
                  placeholder="e.g. john.doe"
                  autoComplete="off"
                  required
                  value={puUsername}
                  onChange={(e) => setPuUsername(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Full Name</label>
                <input
                  className="form-control"
                  type="text"
                  placeholder="Full name"
                  value={puFullName}
                  onChange={(e) => setPuFullName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Email</label>
                <input
                  className="form-control"
                  type="email"
                  placeholder="user@example.com"
                  value={puEmail}
                  onChange={(e) => setPuEmail(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">
                  Password <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <div style={{ position: "relative" }}>
                  <input
                    className="form-control"
                    type={puPasswordVisible ? "text" : "password"}
                    placeholder="Password"
                    autoComplete="new-password"
                    minLength={10}
                    maxLength={16}
                    style={{ paddingRight: 38 }}
                    required
                    value={puPassword}
                    onChange={(e) => setPuPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setPuPasswordVisible((v) => !v)}
                    style={{
                      position: "absolute",
                      right: 10,
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "none",
                      border: "none",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                      padding: 0,
                      fontSize: 13,
                    }}
                    tabIndex={-1}
                  >
                    <i className={`fa-solid ${puPasswordVisible ? "fa-eye-slash" : "fa-eye"}`} />
                  </button>
                </div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 6 }}>
                  <span style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                    <i className="fa-solid fa-circle-info" /> User will be required to change this on first login.
                  </span>
                </div>
              </div>
            </form>
          </div>
          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={() => setPuAddModalOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={puSaving} onClick={handleSaveUser}>
              <i className="fa-solid fa-floppy-disk" /> Save User
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ PU: GENERATE CREDENTIALS MODAL (inert — see comment above) ═══════════ */}
      <div className={`modal-backdrop${puGenCredsModalOpen ? " open show" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 400 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-wand-magic-sparkles" /> Generated Credentials
            </div>
            <button className="modal-close" onClick={() => setPuGenCredsModalOpen(false)}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
              Share these credentials securely. The password will not be shown again.
            </p>
            <div className="form-group">
              <label className="form-label">Username</label>
              <input className="form-control" type="text" readOnly onClick={(e) => (e.target as HTMLInputElement).select()} />
            </div>
            <div className="form-group">
              <label className="form-label">Password</label>
              <input className="form-control" type="text" readOnly onClick={(e) => (e.target as HTMLInputElement).select()} />
            </div>
            <div
              style={{
                background: "rgba(245, 158, 11, 0.1)",
                border: "1px solid rgba(245, 158, 11, 0.3)",
                borderRadius: 6,
                padding: "10px 12px",
                fontSize: 12.5,
                color: "#92400e",
                marginTop: 4,
              }}
            >
              <i className="fa-solid fa-triangle-exclamation" /> Store this password safely. It cannot be recovered.
            </div>
          </div>
          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={() => setPuGenCredsModalOpen(false)}>
              Close
            </button>
            <button className="btn btn-primary">
              <i className="fa-solid fa-user-plus" /> Use to Create User
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ PU: RESET PASSWORD MODAL ═══════════ */}
      <div className={`modal-backdrop${puResetModalOpen ? " open" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 380 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-key" /> Reset Password
            </div>
            <button className="modal-close" onClick={() => setPuResetModalOpen(false)}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 16 }}>
              Set a new password for <strong>{puResetUsername}</strong>. The user must change it on next login.
            </p>
            <div className="form-group">
              <label className="form-label">
                New Password <span style={{ color: "var(--danger)" }}>*</span>
              </label>
              <div style={{ position: "relative" }}>
                <input
                  className="form-control"
                  type={puResetPwdVisible ? "text" : "password"}
                  placeholder="Minimum 8 characters"
                  style={{ paddingRight: 38 }}
                  value={puResetPwdInput}
                  onChange={(e) => setPuResetPwdInput(e.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setPuResetPwdVisible((v) => !v)}
                  style={{
                    position: "absolute",
                    right: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    background: "none",
                    border: "none",
                    color: "var(--text-muted)",
                    cursor: "pointer",
                    padding: 0,
                    fontSize: 13,
                  }}
                  tabIndex={-1}
                >
                  <i className={`fa-solid ${puResetPwdVisible ? "fa-eye-slash" : "fa-eye"}`} />
                </button>
              </div>
            </div>
          </div>
          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={() => setPuResetModalOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={puResetSaving} onClick={handleConfirmReset}>
              <i className="fa-solid fa-key" /> Reset
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ PU: EDIT USER MODAL ═══════════ */}
      <div className={`modal-backdrop${puEditModalOpen ? " open" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 440 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-user-pen" /> Edit User: <span style={{ fontWeight: 500 }}>{puEditUsernameDisplay}</span>
            </div>
            <button className="modal-close" onClick={() => setPuEditModalOpen(false)}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <form autoComplete="off" onSubmit={(e) => e.preventDefault()}>
              <div className="form-group">
                <label className="form-label">Username</label>
                <div style={{ position: "relative" }}>
                  <input
                    className="form-control"
                    type="text"
                    placeholder="Username"
                    autoComplete="off"
                    style={{ paddingRight: 38 }}
                    value={puEditUsernameInput}
                    onChange={(e) => setPuEditUsernameInput(e.target.value)}
                  />
                  <button
                    type="button"
                    title="Generate username"
                    tabIndex={-1}
                    onClick={handleEditGenUsername}
                    style={{
                      position: "absolute",
                      right: 10,
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "none",
                      border: "none",
                      color: "var(--text-muted)",
                      cursor: "pointer",
                      padding: 0,
                      fontSize: 13,
                    }}
                  >
                    <i className={`fa-solid fa-wand-magic-sparkles${puEditGenLoading ? " fa-spin" : ""}`} />
                  </button>
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">Full Name</label>
                <input
                  className="form-control"
                  type="text"
                  placeholder="Full name"
                  value={puEditFullName}
                  onChange={(e) => setPuEditFullName(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Email</label>
                <input
                  className="form-control"
                  type="email"
                  placeholder="user@example.com"
                  value={puEditEmail}
                  onChange={(e) => setPuEditEmail(e.target.value)}
                />
              </div>
            </form>
          </div>
          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={() => setPuEditModalOpen(false)}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={puEditSaving} onClick={handleSaveEditUser}>
              <i className="fa-solid fa-floppy-disk" /> Save Changes
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ PU: MAP ENVIRONMENT MODAL ═══════════ */}
      <div className={`modal-backdrop${puAssignModalOpen ? " open" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 500 }}>
          <div className="modal-header">
            <div className="modal-title">
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 32,
                  height: 32,
                  borderRadius: "50%",
                  background: "var(--accent-soft)",
                  color: "var(--accent)",
                  fontSize: 14,
                  flex: "none",
                }}
              >
                <i className="fa-solid fa-diagram-project" />
              </span>
              <span style={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <span>Map Environment</span>
                <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--text-muted)" }}>
                  <i className="fa-solid fa-user" style={{ marginRight: 5 }} />
                  {puAssignUsername}
                </span>
              </span>
            </div>
            <button className="modal-close" onClick={() => setPuAssignModalOpen(false)} aria-label="Close">
              <i className="fa-solid fa-xmark" />
            </button>
          </div>

          <div className="modal-body" style={{ paddingBottom: 8 }}>
            {/* Mapped environments */}
            <div className="form-section-label no-rule" style={{ marginBottom: 10 }}>
              <i className="fa-solid fa-link" /> Mapped environments
              <span
                style={{
                  marginLeft: 8,
                  background: "var(--bg-surface-2)",
                  color: "var(--text-secondary)",
                  borderRadius: 999,
                  padding: "1px 8px",
                  fontSize: 11,
                  fontWeight: 700,
                  lineHeight: "18px",
                }}
              >
                {puAssignedEnvs === null ? "…" : puAssignedEnvs.length}
              </span>
            </div>

            {puAssignLoadError ? (
              <div
                style={{
                  padding: "12px 14px",
                  background: "var(--danger-soft)",
                  border: "1px solid rgba(239,68,68,0.2)",
                  borderRadius: "var(--radius-sm)",
                  color: "var(--danger)",
                  fontSize: 13,
                  marginBottom: 16,
                }}
              >
                <i className="fa-solid fa-triangle-exclamation" style={{ marginRight: 6 }} />
                Failed to load mapped environments. Please try again.
              </div>
            ) : puAssignedEnvs === null ? (
              <div
                style={{
                  padding: "14px 0",
                  color: "var(--text-muted)",
                  fontSize: 13,
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  marginBottom: 16,
                }}
              >
                <i className="fa-solid fa-spinner fa-spin" /> Loading mapped environments…
              </div>
            ) : puAssignedEnvs.length === 0 ? (
              <div
                style={{
                  padding: "18px 14px",
                  background: "var(--bg-surface)",
                  border: "1px dashed var(--border)",
                  borderRadius: "var(--radius-sm)",
                  color: "var(--text-muted)",
                  fontSize: 13,
                  textAlign: "center",
                  marginBottom: 16,
                }}
              >
                <i
                  className="fa-regular fa-folder-open"
                  style={{ display: "block", fontSize: 18, marginBottom: 6, opacity: 0.5 }}
                />
                No environments mapped yet.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
                {puAssignedEnvs.map((env) => (
                  <div
                    key={env.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "8px 10px 8px 12px",
                      background: "var(--bg-card)",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--radius-sm)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: 26,
                          height: 26,
                          borderRadius: "50%",
                          background: "var(--accent-soft)",
                          color: "var(--accent)",
                          fontSize: 11,
                          flex: "none",
                        }}
                      >
                        <i className="fa-solid fa-layer-group" />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: "var(--text-primary)",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {env.environment_name}
                        </div>
                        <div style={{ fontSize: 11.5, color: "var(--text-muted)" }}>
                          {env.account_id ? env.account_id : "No Wrike account"}
                        </div>
                      </div>
                    </div>
                    <button
                      className="btn btn-ghost"
                      style={{
                        height: 26,
                        padding: "0 10px",
                        fontSize: 12,
                        color: "var(--danger)",
                        borderColor: "rgba(239,68,68,0.3)",
                        flex: "none",
                      }}
                      onClick={() => puAssignId && puRevokeEnv(puAssignId, env.id)}
                    >
                      <i className="fa-solid fa-link-slash" /> Revoke
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Map another environment */}
            <div>
              <div className="form-section-label no-rule" style={{ marginBottom: 10 }}>
                <i className="fa-solid fa-plus-circle" /> Map another environment
              </div>

              <div className="info-banner">
                <i className="fa-solid fa-circle-info" />
                <span>An environment can be mapped to multiple users — each manages it independently.</span>
              </div>

              {puUnassignedEnvs.length ? (
                <div style={{ display: "flex", gap: 8 }}>
                  <select
                    className="form-control"
                    style={{ flex: 1 }}
                    value={puAssignSelectValue}
                    onChange={(e) => setPuAssignSelectValue(e.target.value)}
                  >
                    <option value="">Select an environment…</option>
                    {puUnassignedEnvs.map((env) => (
                      <option key={env.id} value={env.id}>
                        {env.environment_name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn btn-primary"
                    style={{ height: 38, padding: "0 14px", flexShrink: 0 }}
                    disabled={puAssignAdding || !puAssignSelectValue}
                    onClick={handleAddEnvToUser}
                  >
                    {puAssignAdding ? (
                      <i className="fa-solid fa-spinner fa-spin" />
                    ) : (
                      <i className="fa-solid fa-link" />
                    )}
                    Map
                  </button>
                </div>
              ) : (
                <div
                  style={{
                    padding: "10px 12px",
                    background: "var(--bg-surface)",
                    borderRadius: "var(--radius-sm)",
                    color: "var(--text-muted)",
                    fontSize: 12.5,
                  }}
                >
                  This user already has every environment mapped.
                </div>
              )}
            </div>
          </div>

          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={() => setPuAssignModalOpen(false)}>
              Done
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ REDIRECT URL SUCCESS MODAL ═══════════ */}
      <div className={`modal-backdrop${redirectModalOpen ? " show" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 480 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-link" style={{ color: "var(--success)" }} />
              <span>Environment Created Successfully</span>
            </div>
            <button className="modal-close" aria-label="Close" onClick={closeRedirectUrlModal}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>

          <div className="modal-body">
            <div style={{ marginBottom: 16 }}>
              <p style={{ color: "var(--text-secondary)", marginBottom: 8, fontSize: 13 }}>Redirect URL (for Wrike OAuth):</p>
              <div className="redirect-url-box" style={{ position: "relative" }}>
                <div className="redirect-url-text" style={{ marginRight: 36 }}>
                  {redirectModalUrls.redirectUrl}
                </div>
                <CopyIconButton id="copySuccessUrlIcon" title="Copy URL" getText={() => redirectModalUrls.redirectUrl} />
              </div>
            </div>

            <div style={{ marginBottom: 16 }}>
              <p style={{ color: "var(--text-secondary)", marginBottom: 8, fontSize: 13 }}>Login URL (with environment):</p>
              <div className="redirect-url-box" style={{ position: "relative" }}>
                <div className="redirect-url-text" style={{ marginRight: 36 }}>
                  {redirectModalUrls.loginUrl}
                </div>
                <CopyIconButton id="copySuccessLoginUrlIcon" title="Copy URL" getText={() => redirectModalUrls.loginUrl} />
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

      {/* ═══════════ ENVIRONMENT ADD/EDIT/DUPLICATE MODAL ═══════════ */}
      <div className={`modal-backdrop${envModalOpen ? " show" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-layer-group" />
              <span>{modalTitle}</span>
            </div>
            <button className="modal-close" aria-label="Close" onClick={closeEnvModal}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>

          <div className="modal-body" style={{ paddingBottom: 0 }}>
            <form autoComplete="off" onSubmit={(e) => e.preventDefault()}>
              <div className="form-group">
                <label className="form-label" htmlFor="envName">
                  Environment Name <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <input
                  ref={envNameInputRef}
                  className="form-control"
                  type="text"
                  id="envName"
                  placeholder="e.g. Production, Staging, Development"
                  required
                  value={envForm.environment_name}
                  onChange={(e) => setEnvForm((f) => ({ ...f, environment_name: e.target.value }))}
                />
              </div>

              <div className="form-section-label">Credentials</div>

              <div className="form-group">
                <label className="form-label" htmlFor="clientId">
                  Client ID <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <input
                  ref={clientIdInputRef}
                  className="form-control"
                  type="text"
                  id="clientId"
                  placeholder="Enter Client ID"
                  required
                  value={envForm.client_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, client_id: e.target.value }))}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="clientSecret">
                  Client Secret <span style={{ color: "var(--danger)" }}>*</span>
                </label>
                <input
                  className="form-control"
                  type="password"
                  id="clientSecret"
                  placeholder="Enter Client Secret"
                  required
                  value={envForm.client_secret}
                  onChange={(e) => setEnvForm((f) => ({ ...f, client_secret: e.target.value }))}
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="accountId">
                  Account ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="accountId"
                  placeholder="Enter Wrike Account ID"
                  value={envForm.account_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, account_id: e.target.value }))}
                />
              </div>

              <div className="form-section-label">Datahub IDs</div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiApiModulesDatahubId">
                  XPI API Modules Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiApiModulesDatahubId"
                  placeholder="Enter XPI API Modules Datahub ID (optional)"
                  value={envForm.xpi_api_modules_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_api_modules_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiApiServicesDatahubId">
                  XPI API Services Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiApiServicesDatahubId"
                  placeholder="Enter XPI API Services Datahub ID (optional)"
                  value={envForm.xpi_api_services_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_api_services_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiEntityDatahubId">
                  XPI Entity Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiEntityDatahubId"
                  placeholder="Enter XPI Entity Datahub ID (optional)"
                  value={envForm.xpi_entity_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_entity_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiFieldMappingDatahubId">
                  XPI Field Mapping Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiFieldMappingDatahubId"
                  placeholder="Enter XPI Field Mapping Datahub ID (optional)"
                  value={envForm.xpi_field_mapping_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_field_mapping_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiRequestFormFieldMappingDatahubId">
                  XPI Request Form Field Mapping Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiRequestFormFieldMappingDatahubId"
                  placeholder="Enter XPI Request Form Field Mapping Datahub ID (optional)"
                  value={envForm.xpi_request_form_field_mapping_datahub_id}
                  onChange={(e) =>
                    setEnvForm((f) => ({ ...f, xpi_request_form_field_mapping_datahub_id: e.target.value }))
                  }
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiRequestFormMappingDatahubId">
                  XPI Request Form Mapping Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiRequestFormMappingDatahubId"
                  placeholder="Enter XPI Request Form Mapping Datahub ID (optional)"
                  value={envForm.xpi_request_form_mapping_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_request_form_mapping_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="xpiSpaceNameDatahubId">
                  XPI Space Name Datahub ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="xpiSpaceNameDatahubId"
                  placeholder="Enter XPI Space Name Datahub ID (optional)"
                  value={envForm.xpi_space_name_datahub_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, xpi_space_name_datahub_id: e.target.value }))}
                />
              </div>

              <div className="form-section-label">Space IDs</div>

              <div className="form-group">
                <label className="form-label" htmlFor="campaignSpaceId">
                  Campaign Space ID
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="campaignSpaceId"
                  placeholder="Enter Campaign Space ID (optional)"
                  value={envForm.campaign_space_id}
                  onChange={(e) => setEnvForm((f) => ({ ...f, campaign_space_id: e.target.value }))}
                />
              </div>

              <div className="form-section-label">Wrike API</div>

              <div className="form-group">
                <label className="form-label" htmlFor="wrikeApiHost">
                  Wrike API Host
                </label>
                <input
                  className="form-control"
                  type="text"
                  id="wrikeApiHost"
                  placeholder="https://app-us.wrike.com (blank uses app-eu.wrike.com)"
                  value={envForm.wrike_api_host}
                  onChange={(e) => setEnvForm((f) => ({ ...f, wrike_api_host: e.target.value }))}
                />
                <WrikeEndpointPreview host={envForm.wrike_api_host} />
              </div>

              <McpLifetimeFields
                idPrefix="env"
                access={envForm.mcp_access}
                refresh={envForm.mcp_refresh}
                onAccessChange={(next) => setEnvForm((f) => ({ ...f, mcp_access: next }))}
                onRefreshChange={(next) => setEnvForm((f) => ({ ...f, mcp_refresh: next }))}
              />

              <hr className="form-divider" />

              <div className="toggle-row">
                <div className="toggle-row-info">
                  <div className="toggle-row-label">Visibility</div>
                  <div className="toggle-row-desc">Show or hide this environment in dropdowns</div>
                </div>
                <label className="toggle-wrap">
                  <input
                    type="checkbox"
                    checked={envForm.is_visible}
                    onChange={(e) => setEnvForm((f) => ({ ...f, is_visible: e.target.checked }))}
                  />
                  <div className="toggle-track" />
                </label>
              </div>

              <hr className="form-divider" />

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
                    checked={envForm.xtend_tools_enabled && !xtendMissing}
                    disabled={xtendMissing}
                    onChange={(e) => setEnvForm((f) => ({ ...f, xtend_tools_enabled: e.target.checked }))}
                  />
                  <div className="toggle-track" />
                </label>
              </div>

              <hr className="form-divider" />

              <div className="toggle-row">
                <div className="toggle-row-info">
                  <div className="toggle-row-label">Active Status</div>
                  <div className="toggle-row-desc">Enable or disable this environment</div>
                </div>
                <label className="toggle-wrap">
                  <input
                    type="checkbox"
                    checked={envForm.is_active}
                    onChange={(e) => setEnvForm((f) => ({ ...f, is_active: e.target.checked }))}
                  />
                  <div className="toggle-track" />
                </label>
              </div>

              <hr className="form-divider" />

              {envModalMode === "edit" && (
                <div>
                  <div className="form-row-label">URLs</div>
                  <div>
                    <p style={{ color: "var(--text-secondary)", marginBottom: 6, fontSize: 12 }}>Redirect URL:</p>
                    {showRedirectSectionInModal ? (
                      <div className="redirect-url-box">
                        <div className="redirect-url-text">{wrikeRedirectUrl}</div>
                        <CopyIconButton id="copyRedirectUrlIcon" title="Copy URL" getText={() => wrikeRedirectUrl} />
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
                        <em>Save the environment first to generate the redirect URL</em>
                      </div>
                    )}
                  </div>

                  {showRedirectSectionInModal && (
                    <div style={{ marginTop: 12 }}>
                      <p style={{ color: "var(--text-secondary)", marginBottom: 6, fontSize: 12 }}>Login URL:</p>
                      <div className="redirect-url-box">
                        <div className="redirect-url-text">{editModalLoginUrl}</div>
                        <CopyIconButton id="copyLoginUrlIcon" title="Copy URL" getText={() => editModalLoginUrl} />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>

          <div className="modal-footer">
            <button className="btn btn-ghost" onClick={closeEnvModal}>
              Cancel
            </button>
            <button className={`btn btn-primary${envSaving ? " loading" : ""}`} disabled={envSaving} onClick={handleSaveEnvironment}>
              <i className="fa-solid fa-floppy-disk" />
              Save
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════ CACHE DETAIL MODAL ═══════════ */}
      <div className={`modal-backdrop${cacheDetailModalOpen ? " open" : ""}`}>
        <div className="modal" role="dialog" aria-modal="true" style={{ maxWidth: 760 }}>
          <div className="modal-header">
            <div className="modal-title">
              <i className="fa-solid fa-database" />
              <span>Cache Key Details</span>
            </div>
            <button className="modal-close" aria-label="Close" onClick={closeCacheDetailModal}>
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
          <div className="modal-body">
            <div style={{ display: "grid", gap: 10, marginBottom: 14 }}>
              <div>
                <strong>Key:</strong> <span>{cacheDetailKey || "—"}</span>
              </div>
              <div>
                <strong>Type:</strong> <span>{cacheDetailType || "—"}</span>
                <span style={{ marginLeft: 12 }}>
                  <strong>TTL:</strong> <span>{cacheDetailTtl || "—"}</span>
                </span>
              </div>
            </div>
            <div className="cache-value">{cacheDetailValue}</div>
          </div>
          <div className="modal-footer" style={{ justifyContent: "space-between" }}>
            <button className="btn btn-danger" onClick={handleCacheDetailDelete}>
              <i className="fa-solid fa-trash" /> Delete This Key
            </button>
            <button className="btn btn-ghost" onClick={closeCacheDetailModal}>
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
