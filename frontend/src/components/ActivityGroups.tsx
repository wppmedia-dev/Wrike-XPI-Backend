import { useEffect, useMemo, useState } from "react";
import type {
  ActivityGroup,
  ActivityGroups as ActivityGroupsResult,
  GroupDimension,
} from "../lib/activityLogApi";
import { formatDateTime } from "../lib/format";
import AdminSelect from "./AdminSelect";
import "./ActivityGroups.css";

/**
 * The Activity Log's "Grouped" view: repeated rejections folded into one line
 * per environment, client and IP range, so a single broken connector reads as
 * one problem with a count instead of a screenful of identical rows.
 *
 * Shared by the admin console and the portal: each page passes its own `load`
 * (their APIs differ only in how they authenticate), and a drill-down callback
 * that turns the group back into ordinary list filters. The grouping itself
 * happens on the server (ActivityLog.Groups); this component only chooses the
 * dimensions, orders the result and draws it.
 */

const DIMENSIONS: { value: GroupDimension; label: string; icon: string }[] = [
  { value: "environment", label: "Environment", icon: "fa-layer-group" },
  { value: "client", label: "Client", icon: "fa-robot" },
  { value: "ip_range", label: "IP range", icon: "fa-network-wired" },
  { value: "reason", label: "Reason", icon: "fa-circle-question" },
];

const DEFAULT_DIMENSIONS: GroupDimension[] = ["environment", "client", "ip_range"];

type SortKey = "rejected" | "never" | "recent";

const SORTS: { value: SortKey; label: string }[] = [
  { value: "never", label: "Never signed in first" },
  { value: "rejected", label: "Most rejected" },
  { value: "recent", label: "Most recent" },
];

/** "just now", "5 min ago", "3 h ago", "2 d ago" — the exact time is the tooltip. */
const ago = (value: string): string => {
  const ms = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const min = Math.floor(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
};

/** The wording for a reason code, so the card says what to do about it. */
const REASON_LABELS: Record<string, string> = {
  no_token: "No token sent",
  expired: "Token expired",
  revoked: "Sign-in revoked",
  wrong_token_type: "Wrong token type",
  token_not_found: "Token not found",
  invalid_token: "Invalid token",
  unspecified: "No reason recorded",
};
const reasonLabel = (reason: string) =>
  REASON_LABELS[reason] || reason.replace(/_/g, " ");

interface Props {
  /** Fetch the groups for the chosen dimensions, under the page's own filters. */
  load: (groupBy: GroupDimension[]) => Promise<ActivityGroupsResult>;
  /** Changes whenever the page's filters do, so the groups follow them. */
  filtersKey: string;
  /** Whether the page is the visible one (the admin shell keeps pages mounted). */
  active: boolean;
  /** Bumped by the top-bar Refresh. */
  refreshKey?: number;
  /** Open the calls behind a group in the ordinary list. */
  onViewCalls: (group: ActivityGroup, groupBy: GroupDimension[]) => void;
  onError: (message: string) => void;
}

export default function ActivityGroups({
  load,
  filtersKey,
  active,
  refreshKey = 0,
  onViewCalls,
  onError,
}: Props) {
  const [groupBy, setGroupBy] = useState<GroupDimension[]>(DEFAULT_DIMENSIONS);
  const [sort, setSort] = useState<SortKey>("never");
  const [onlyNever, setOnlyNever] = useState(false);
  const [result, setResult] = useState<ActivityGroupsResult | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    load(groupBy)
      .then((data) => {
        if (!cancelled) setResult(data);
      })
      .catch((err: any) => {
        if (!cancelled) onError(err?.message || "Could not load the groups");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `load` is a fresh closure every render; the filters it closes over are
    // what filtersKey stands for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, groupBy, filtersKey, refreshKey]);

  // At least one dimension stays on: with none, "group by" would be one line.
  const toggle = (dim: GroupDimension) =>
    setGroupBy((current) => {
      if (!current.includes(dim)) return [...current, dim];
      return current.length === 1 ? current : current.filter((d) => d !== dim);
    });

  const groups = useMemo(() => {
    const all = result?.groups ?? [];
    const shown = onlyNever ? all.filter((g) => g.never_signed_in) : all;
    return [...shown].sort((a, b) => {
      if (sort === "recent") {
        return new Date(b.last_seen).getTime() - new Date(a.last_seen).getTime();
      }
      if (sort === "never" && a.never_signed_in !== b.never_signed_in) {
        return a.never_signed_in ? -1 : 1;
      }
      return b.rejected - a.rejected;
    });
  }, [result, sort, onlyNever]);

  const biggest = useMemo(
    () => Math.max(1, ...(result?.groups ?? []).map((g) => g.rejected)),
    [result],
  );

  const showing = result?.group_by ?? groupBy;
  const has = (dim: GroupDimension) => showing.includes(dim);

  return (
    <div className="ag-wrap">
      <div className="ag-stats">
        <div className="ag-stat">
          <span className="ag-stat-value">{result ? result.totals.groups : "—"}</span>
          <span className="ag-stat-label">Groups</span>
        </div>
        <div className="ag-stat">
          <span className="ag-stat-value">{result ? result.totals.rejected : "—"}</span>
          <span className="ag-stat-label">Rejected calls</span>
        </div>
        <div className="ag-stat ag-stat-danger">
          <span className="ag-stat-value">
            {result ? result.totals.never_signed_in_groups : "—"}
          </span>
          <span className="ag-stat-label">Never signed in</span>
        </div>
      </div>

      <div className="ag-controls">
        <div className="ag-control">
          <span className="ag-control-label" id="ag-groupby-label">
            Group by
          </span>
          <div className="ag-chips" role="group" aria-labelledby="ag-groupby-label">
            {DIMENSIONS.map((dim) => (
              <button
                key={dim.value}
                type="button"
                className="ag-chip"
                aria-pressed={groupBy.includes(dim.value)}
                onClick={() => toggle(dim.value)}
              >
                <i className={`fa-solid ${dim.icon}`} aria-hidden="true" />
                {dim.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className="ag-chip ag-chip-danger"
          aria-pressed={onlyNever}
          onClick={() => setOnlyNever((v) => !v)}
          title="Only groups that were refused and never once signed in from the same place"
        >
          <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
          Never signed in only
        </button>

        <div className="ag-sort">
          <AdminSelect
            id="ag-sort"
            icon="fa-arrow-down-wide-short"
            ariaLabel="Sort groups"
            value={sort}
            onChange={(v) => setSort(v as SortKey)}
            options={SORTS}
            searchable={false}
          />
        </div>
      </div>

      <p className="ag-hint">
        Calls refused before sign-in, folded by what you choose. A group that
        never signed in from the same place is a broken connector; one that also
        signs in is usually a stale token being retried.
      </p>

      {loading && !result && (
        <div className="ag-list" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div className="ag-skeleton" key={i} />
          ))}
        </div>
      )}

      {!loading && result && groups.length === 0 && (
        <div className="ag-empty">
          <i className="fa-regular fa-circle-check" aria-hidden="true" />
          <strong>
            {onlyNever && result.groups.length
              ? "Every group here has also signed in"
              : "No rejected calls match these filters"}
          </strong>
          <span>
            {onlyNever && result.groups.length
              ? "Turn off “Never signed in only” to see them."
              : "Widen the dates or clear a filter to look further back."}
          </span>
        </div>
      )}

      {groups.length > 0 && (
        <ul className={`ag-list${loading ? " ag-list-loading" : ""}`}>
          {groups.map((g, i) => {
            const topReasons = Object.entries(g.reasons)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3);
            return (
              <li
                key={`${g.environment_id}|${g.client}|${g.ip_range}|${g.reason}|${i}`}
                className={`ag-card${g.never_signed_in ? " ag-card-never" : ""}`}
              >
                <div className="ag-card-main">
                  <div className="ag-card-head">
                    {g.never_signed_in ? (
                      <span
                        className="ag-flag ag-flag-danger"
                        title="Refused from here and never once signed in"
                      >
                        <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
                        Never signed in
                      </span>
                    ) : (
                      <span
                        className="ag-flag ag-flag-ok"
                        title="Also signed in successfully from the same place"
                      >
                        <i className="fa-solid fa-circle-check" aria-hidden="true" />
                        {g.signed_in} signed in
                      </span>
                    )}
                    {has("environment") && (
                      <span className="ag-dim">
                        <i className="fa-solid fa-layer-group" aria-hidden="true" />
                        {g.environment_name || (
                          <em title="Sent to the general MCP address, with no environment in the URL">
                            No environment
                          </em>
                        )}
                      </span>
                    )}
                    {has("client") && (
                      <span className="ag-dim">
                        <i className="fa-solid fa-robot" aria-hidden="true" />
                        {g.client}
                      </span>
                    )}
                    {has("ip_range") && (
                      <span className="ag-dim">
                        <i className="fa-solid fa-network-wired" aria-hidden="true" />
                        <code>{g.ip_range}</code>
                        {g.distinct_ips > 1 && (
                          <span className="ag-muted"> · {g.distinct_ips} addresses</span>
                        )}
                      </span>
                    )}
                  </div>

                  <div className="ag-reasons">
                    {(has("reason") && g.reason
                      ? [[g.reason, g.rejected] as [string, number]]
                      : topReasons
                    ).map(([reason, n]) => (
                      <span className="ag-reason" key={reason} title={reason}>
                        {reasonLabel(reason)}
                        {!has("reason") && <b>{n}</b>}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="ag-card-side">
                  <div className="ag-count" title={`${g.rejected} rejected calls`}>
                    <strong>{g.rejected}</strong>
                    <span>rejected</span>
                  </div>
                  <div className="ag-bar" aria-hidden="true">
                    <span style={{ width: `${Math.max(4, (g.rejected / biggest) * 100)}%` }} />
                  </div>
                  <div
                    className="ag-seen"
                    title={`First ${formatDateTime(g.first_seen)} · last ${formatDateTime(g.last_seen)}`}
                  >
                    last {ago(g.last_seen)}
                  </div>
                  <button
                    type="button"
                    className="ag-view"
                    onClick={() => onViewCalls(g, showing)}
                  >
                    View calls
                    <i className="fa-solid fa-arrow-right" aria-hidden="true" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {result?.truncated && (
        <p className="ag-note">
          Very large log: these are the biggest groups, not all of them. Narrow
          the dates to see the rest.
        </p>
      )}
    </div>
  );
}
