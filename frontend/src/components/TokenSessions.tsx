import { useEffect, useState } from "react";
import type { TokenSession, TokenSessionDetails } from "../lib/tokenPermissionsApi";
import { EMPTY, formatDateTime } from "../lib/format";
import { CopyButton } from "./ui/CopyButton";
import "../pages/TokenPermissions.css";
import "./TokenSessions.css";

/**
 * The Sessions page's "Sign-in details" popup: everything that is known about
 * a token's access token and refresh token, in plain words.
 *
 * Shared by the admin console and the portal; each passes its own `load`. It
 * borrows the permissions popup's shell (tkp-*) so both read as one family.
 *
 * What it never shows is a token. An access token is a signed value that is
 * not stored at all, and a refresh token is stored only as a hash; this page is
 * about the facts around them (when issued, how long they live, when they stop,
 * how often rotated, why one ended), which is also what answers "why was I
 * asked to sign in again?".
 */

/** 3600 -> "1 hour", 604800 -> "7 days". */
const duration = (seconds: number | null): string => {
  if (!seconds || seconds <= 0) return EMPTY;
  const units: [number, string][] = [
    [86400, "day"],
    [3600, "hour"],
    [60, "minute"],
  ];
  for (const [size, name] of units) {
    if (seconds >= size) {
      const n = Math.round((seconds / size) * 10) / 10;
      return `${n} ${name}${n === 1 ? "" : "s"}`;
    }
  }
  return `${seconds} seconds`;
};

/** "in 40 minutes" / "3 hours ago" for a point in time. */
const relative = (value: string | null): string => {
  if (!value) return "";
  const diff = new Date(value).getTime() - Date.now();
  if (!Number.isFinite(diff)) return "";
  const abs = Math.abs(diff) / 1000;
  const text = duration(Math.max(60, Math.round(abs / 60) * 60));
  if (abs < 60) return "just now";
  return diff >= 0 ? `in ${text}` : `${text} ago`;
};

/** Why a sign-in was ended, as a person would say it. */
const REVOKED_REASONS: Record<string, string> = {
  client_revoked: "The app signed out (it asked us to end the sign-in).",
  admin_revoked: "An administrator revoked it.",
  admin_disconnected: "An administrator disconnected this connector.",
  client_registration_revoked:
    "The connector's registration was revoked, which ended its sign-ins.",
  refresh_token_reuse:
    "A refresh token that had already been used was presented again. That looks like a copied token, so the whole sign-in was ended.",
};

/** What the person looking at this should do, given where the sign-in stands. */
const advice = (s: TokenSession): { tone: "ok" | "warn" | "bad"; text: string } => {
  if (s.status === "revoked") {
    return {
      tone: "bad",
      text: "This sign-in has ended and cannot be revived. The user has to connect again (remove and re-add the connector).",
    };
  }
  if (s.status === "expired") {
    return {
      tone: "bad",
      text: "The refresh token has expired, so the app can no longer renew its access. The user has to sign in again.",
    };
  }
  if (s.access_token.state === "expired") {
    return {
      tone: "ok",
      text: "The access token has run out, which is normal. The app swaps its refresh token for a new one on its next call.",
    };
  }
  return {
    tone: "ok",
    text: "Working. The app renews its access automatically until the refresh token expires.",
  };
};

const STATUS_LABEL: Record<TokenSession["status"], string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
};

const STATE_LABEL = {
  valid: "Valid",
  expired: "Expired",
  invalid: "Invalid",
  revoked: "Revoked",
} as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="tks-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** A date with how far away it is, and the exact time on hover. */
function When({ value, estimated = false }: { value: string | null; estimated?: boolean }) {
  if (!value) return <span className="tks-muted">{EMPTY}</span>;
  return (
    <span title={formatDateTime(value)}>
      {formatDateTime(value)}
      <span className="tks-muted">
        {" "}
        · {relative(value)}
        {estimated ? " (estimated)" : ""}
      </span>
    </span>
  );
}

function SessionCard({ session, latest }: { session: TokenSession; latest: boolean }) {
  const a = session.access_token;
  const r = session.refresh_token;
  const next = advice(session);

  return (
    <section className={`tks-session${latest ? "" : " tks-session-old"}`}>
      <header className="tks-session-head">
        <span className={`tks-status tks-status-${session.status}`}>
          {STATUS_LABEL[session.status]}
        </span>
        <span className="tks-session-title">
          {latest ? "Current sign-in" : "Earlier sign-in"}
          {session.oauth_client?.name ? ` · ${session.oauth_client.name}` : ""}
        </span>
        <span className="tks-muted tks-session-when">
          signed in {formatDateTime(session.signed_in_at)}
        </span>
      </header>

      <p className={`tks-advice tks-advice-${next.tone}`}>
        <i
          className={`fa-solid ${next.tone === "ok" ? "fa-circle-check" : "fa-circle-exclamation"}`}
          aria-hidden="true"
        />
        {next.text}
      </p>

      <div className="tks-cols">
        <div className="tks-col">
          <h4>
            <i className="fa-solid fa-bolt" aria-hidden="true" /> Access token
          </h4>
          <dl>
            <Row label="State">
              <span className={`tks-pill tks-pill-${a.state}`}>{STATE_LABEL[a.state]}</span>
              {a.state === "expired" && a.renews_with_refresh && (
                <span className="tks-muted"> · renews on next use</span>
              )}
            </Row>
            <Row label="Type">{a.kind}</Row>
            <Row label="Lifetime">{duration(a.lifetime_seconds)}</Row>
            <Row label="Issued">
              <When value={a.issued_at} />
            </Row>
            <Row label="Expires">
              <When value={a.expires_at} estimated={a.estimated} />
            </Row>
          </dl>
        </div>

        <div className="tks-col">
          <h4>
            <i className="fa-solid fa-rotate" aria-hidden="true" /> Refresh token
          </h4>
          <dl>
            <Row label="State">
              <span className={`tks-pill tks-pill-${r.state}`}>{STATE_LABEL[r.state]}</span>
            </Row>
            <Row label="Lifetime">{duration(r.lifetime_seconds)}</Row>
            <Row label="Issued">
              {r.cleaned_up ? (
                <span className="tks-muted">cleared after it expired</span>
              ) : (
                <When value={r.issued_at} />
              )}
            </Row>
            <Row label="Expires">
              {r.cleaned_up ? (
                <span className="tks-muted">cleared after it expired</span>
              ) : (
                <When value={r.expires_at} />
              )}
            </Row>
            <Row label="Rotated">
              {r.rotations === 0 ? "Never" : `${r.rotations} time${r.rotations === 1 ? "" : "s"}`}
              <span className="tks-muted"> · a new one replaces it each refresh</span>
            </Row>
            <Row label="Reuse guard">
              <span className="tks-muted">
                a used one shown again after {r.reuse_grace_seconds}s ends the sign-in
              </span>
            </Row>
          </dl>
        </div>
      </div>

      <dl className="tks-foot">
        <Row label="Last used">
          <When value={session.last_used_at} />
        </Row>
        {session.status === "revoked" && (
          <Row label="Ended">
            <When value={session.revoked_at} />
            <div className="tks-reason">
              {(session.revoked_reason && REVOKED_REASONS[session.revoked_reason]) ||
                session.revoked_reason ||
                "No reason recorded."}
            </div>
          </Row>
        )}
      </dl>

      {r.reuse_detected && (
        <p className="tks-advice tks-advice-bad">
          <i className="fa-solid fa-triangle-exclamation" aria-hidden="true" />
          A refresh token was used twice. If the user did not do this, treat the connector as
          compromised.
        </p>
      )}
    </section>
  );
}

interface Props {
  tokenId: string | null;
  tokenLabel: string;
  open: boolean;
  onClose: () => void;
  /** The console's own fetch (admin or portal). */
  load: (tokenId: string) => Promise<TokenSessionDetails>;
  onError: (message: string) => void;
}

export default function TokenSessions({
  tokenId,
  tokenLabel,
  open,
  onClose,
  load,
  onError,
}: Props) {
  const [details, setDetails] = useState<TokenSessionDetails | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !tokenId) return;
    let cancelled = false;
    setDetails(null);
    setLoading(true);
    load(tokenId)
      .then((data) => {
        if (!cancelled) setDetails(data);
      })
      .catch((err: any) => {
        if (!cancelled) {
          onError(err?.message || "Could not load the sign-in details");
          onClose();
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tokenId]);

  return (
    <div
      className={`tkp-backdrop${open ? " open" : ""}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="tkp-modal tks-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Sign-in details"
      >
        <div className="tkp-head">
          <div className="tkp-head-title">
            <span className="tkp-head-icon" aria-hidden="true">
              <i className="fa-solid fa-id-card-clip" />
            </span>
            <div>
              <div className="tkp-head-name">Sign-in details</div>
              <div className="tkp-head-token">{tokenLabel || tokenId || EMPTY}</div>
            </div>
          </div>
          <button type="button" className="tkp-close" aria-label="Close" onClick={onClose}>
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="tkp-body">
          {loading && (
            <div className="tkp-skeleton-stack">
              {Array.from({ length: 3 }).map((_, i) => (
                <div className="tkp-skeleton" key={i} />
              ))}
            </div>
          )}

          {!loading && details && (
            <>
              <dl className="tks-summary">
                <Row label="Environment">{details.environment_name || EMPTY}</Row>
                <Row label="Issued to">{details.client_name || EMPTY}</Row>
                <Row label="Token ID">
                  <span className="tks-id">
                    <code>{details.token_id}</code>
                    <CopyButton value={details.token_id} title="Copy token ID" />
                  </span>
                </Row>
                {details.kind === "mcp" && (
                  <Row label="Lifetimes now">
                    access {duration(details.lifetimes.access_seconds)} · refresh{" "}
                    {duration(details.lifetimes.refresh_seconds)}
                    <span className="tks-muted"> (this environment's settings)</span>
                  </Row>
                )}
              </dl>

              {details.kind === "api" && (
                <div className="tks-api">
                  <i className="fa-solid fa-circle-info" aria-hidden="true" />
                  <div>
                    <strong>This is a long-lived Xtend API token, not an MCP sign-in.</strong>
                    <p>
                      It has no refresh token and no separate access token: it is one signed
                      credential that stays valid until{" "}
                      {details.token_expires_at ? (
                        <b>
                          {formatDateTime(details.token_expires_at)}{" "}
                          <span className="tks-muted">({relative(details.token_expires_at)})</span>
                        </b>
                      ) : (
                        "it is switched off"
                      )}
                      {details.is_active ? "" : ". It is currently switched off"}.
                    </p>
                  </div>
                </div>
              )}

              {details.sessions.map((session, i) => (
                <SessionCard key={i} session={session} latest={i === 0} />
              ))}

              <p className="tks-note">
                Tokens themselves are never stored or shown. The access token is a signed
                value Xtend does not keep, so its expiry is estimated from when it was last issued.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
