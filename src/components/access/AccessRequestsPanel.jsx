import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Check, CreditCard, KeyRound, Loader2, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { callVps } from "@/lib/vpsCallable";
import { useAuth } from "@/lib/AuthContext";
import { tenancyRequest } from "@/lib/tenancyApi";

/** How often the VPS list is re-read (no Firestore listener there), plus on tab focus. */
const VPS_POLL_MS = 30000;
import { MODULE_PERMISSIONS_CONFIG } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import {
  initialsOf, requestAction, requestLabel, requestWording, sortRequests, toMillis, whenLabel,
} from "./accessRequestUtils";
import { Trans, useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/** Rows shown before "Show N more". */
const COLLAPSED_ROWS = 4;

const errorCode = (err) => String(err?.code || "").replace(/^functions\//, "");
const serverMessage = (err, fallback) => {
  const msg = String(err?.message || "");
  return msg && !/^internal/i.test(msg) ? msg : fallback;
};
const firstNameOf = (req) => String(req?.requester_name || "").trim().split(/\s+/)[0];

/**
 * Pending "Request access" / "Ask to upgrade" requests sent to the signed-in person (src/lib/accessRequests.js),
 * with one-click answers. Renders nothing when there is nothing pending - no empty state.
 *
 * props:
 *   accountId     - sub-account id: only that account's requests. Omit / null for every request sent to me
 *                   (agency-wide; each row then names its sub-account).
 *   requesterUid  - only this person's requests (the staff editor shows the ones for the person being edited).
 *   onOpenStaff   - (req) => boolean. Opens that person's staff settings at the right permission. Return false when
 *                   it couldn't (the row is highlighted instead). Without it, hand-change requests get no open button.
 *   staffReady    - the data onOpenStaff needs has loaded (gates the `?open=staff` deep link).
 *   onResolved    - (req, { status, granted }) after the server accepted an answer.
 *   compact       - inside the staff editor: "Grant access" is replaced by "Show setting" (the open form would
 *                   overwrite a server-side grant on save), and the "being set up" line is skipped.
 *   staffActionLabel - text of the open-staff button ("Open staff settings").
 *
 * URL: `?request=<id>` (the bell notification's link) scrolls to and highlights that row; `&open=staff` also opens
 * the person's staff settings once (then drops `open` from the URL).
 */
export default function AccessRequestsPanel({
  accountId = null,
  requesterUid = null,
  onOpenStaff,
  staffReady = true,
  onResolved,
  compact = false,
  staffActionLabel,
  className,
}) {
  const { t } = useTranslation("access");
  const { user } = useAuth();
  const uid = user?.uid || null;
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const focusId = searchParams.get("request");
  const wantsOpen = searchParams.get("open") === "staff";
  const headingId = useId();
  const agencyWide = !accountId;
  const canOpenBilling = Boolean(user?.isPlatformAdmin || user?.isAgencyOwner || user?.role === "agency_owner");

  const [rows, setRows] = useState([]);
  const [state, setState] = useState("loading"); // loading | ready | indexing | off
  const [hidden, setHidden] = useState(() => new Set()); // answered here, waiting for the snapshot to drop them
  const [busy, setBusy] = useState({}); // id -> "grant" | "granted" | "dismissed"
  const [flashId, setFlashId] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const scrolledRef = useRef(false);
  const checkedFocusRef = useRef(false);
  const autoOpenedRef = useRef(false);

  // A new deep link (another bell entry clicked while this panel stays mounted) gets the scroll / check / open again.
  useEffect(() => {
    scrolledRef.current = false;
    checkedFocusRef.current = false;
    autoOpenedRef.current = false;
  }, [focusId]);

  // Live list. Index: (recipients CONTAINS, [sub_account_id ASC,] status ASC); sorted by created_at here.
  useEffect(() => {
    if (!uid) {
      setState("off");
      setRows([]);
      return undefined;
    }
    setState("loading");
    {
      // GET /v1/access-requests (pending ones sent to me), polled.
      let stopped = false;
      const load = async () => {
        try {
          const r = await tenancyRequest("GET", `/v1/access-requests${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ""}`);
          if (!stopped) { setRows(sortRequests(r.requests || [])); setState("ready"); }
        } catch (err) {
          if (!stopped) { setRows([]); setState("off"); if (err?.status !== 403) console.warn("[access] requests not loaded:", err?.message); }
        }
      };
      load();
      const timer = setInterval(load, VPS_POLL_MS);
      window.addEventListener("focus", load);
      return () => { stopped = true; clearInterval(timer); window.removeEventListener("focus", load); };
    }
  }, [uid, accountId]);

  const visible = useMemo(
    () => rows.filter((r) =>
      !hidden.has(r.id)
      && (!requesterUid || r.requester_uid === requesterUid)
      && (!compact || r.kind !== "plan")), // the staff editor can't help with a plan upgrade
    [rows, hidden, requesterUid, compact]
  );
  const highlightId = flashId || focusId;
  const focusIndex = focusId ? visible.findIndex((r) => r.id === focusId) : -1;
  const shown = expanded || focusIndex >= COLLAPSED_ROWS ? visible : visible.slice(0, COLLAPSED_ROWS);

  // Deep link: scroll the linked row into view once; say so if it was already answered.
  useEffect(() => {
    if (state !== "ready" || !focusId) return;
    if (focusIndex >= 0 && !scrolledRef.current) {
      scrolledRef.current = true;
      requestAnimationFrame(() => {
        document.getElementById(`access-request-${focusId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
    if (!checkedFocusRef.current && !compact && !requesterUid) {
      checkedFocusRef.current = true;
      if (focusIndex < 0 && !rows.some((r) => r.id === focusId)) toast.info(t("panel.toasts.already_answered_link"));
    }
  }, [state, focusId, focusIndex, rows, compact, requesterUid]);

  // `&open=staff` (from the agency Team page): open the person's staff settings once the staff list is in.
  useEffect(() => {
    if (!wantsOpen || compact || autoOpenedRef.current || state !== "ready" || !staffReady || !onOpenStaff) return;
    const req = visible.find((r) => r.id === focusId);
    if (!req) return;
    autoOpenedRef.current = true;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("open");
      return next;
    }, { replace: true });
    if (requestAction(req, MODULE_PERMISSIONS_CONFIG) !== "billing") onOpenStaff(req);
  }, [wantsOpen, compact, state, staffReady, onOpenStaff, visible, focusId, setSearchParams]);

  // A flash highlight (from a failed open) fades after a few seconds.
  useEffect(() => {
    if (!flashId) return undefined;
    const t = setTimeout(() => setFlashId(null), 4000);
    return () => clearTimeout(t);
  }, [flashId]);

  // Once the linked request is answered, drop it from the URL so a remount doesn't report it as "already answered".
  const forgetFocus = (id) => {
    if (id !== focusId) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("request");
      next.delete("open");
      return next;
    }, { replace: true });
  };

  const resolve = async (req, status, grant = false) => {
    if (busy[req.id]) return;
    const label = requestLabel(req, MODULE_PERMISSIONS_CONFIG);
    setBusy((b) => ({ ...b, [req.id]: grant ? "grant" : status }));
    setHidden((h) => new Set(h).add(req.id)); // optimistic: the row goes now; the snapshot confirms it
    try {
      const res = { data: await callVps("resolveAccessRequest", { id: req.id, status, grant }) };
      const granted = Boolean(res?.data?.granted);
      if (grant && !granted && res?.data?.reason === "role") {
        // Their role here can't hold permissions (e.g. Viewer) - nothing changed and the request is still open.
        setHidden((h) => {
          const next = new Set(h);
          next.delete(req.id);
          return next;
        });
        const role = String(res.data.role || "").replace(/_/g, " ") || t("panel.toasts.current_role");
        const values = { name: firstNameOf(req) || t("panel.they"), role, label };
        toast.info(/^[aeiou]/i.test(role) ? t("panel.toasts.role_blocked_an", values) : t("panel.toasts.role_blocked_a", values));
        return;
      }
      if (grant && granted) toast.success(t("panel.toasts.granted", { name: firstNameOf(req) || t("panel.they"), label }));
      else if (grant) toast.info(t("panel.toasts.grant_failed", { label }));
      else if (status === "granted") toast.success(t("panel.toasts.marked_done"));
      else toast.success(t("panel.toasts.declined"));
      forgetFocus(req.id);
      onResolved?.(req, { status, granted });
    } catch (err) {
      const code = errorCode(err);
      if (code === "not-found") {
        toast.info(t("panel.toasts.already_answered"));
        forgetFocus(req.id);
        return; // stays hidden
      }
      setHidden((h) => {
        const next = new Set(h);
        next.delete(req.id);
        return next;
      });
      console.warn("[access] resolve failed:", code || err?.message);
      toast.error(code === "permission-denied" ? t("panel.toasts.not_allowed") : serverMessage(err, t("panel.toasts.update_failed")));
    } finally {
      setBusy((b) => {
        const next = { ...b };
        delete next[req.id];
        return next;
      });
    }
  };

  const openStaff = (req) => {
    const ok = onOpenStaff?.(req);
    if (ok === false) setFlashId(req.id);
  };

  if (state === "indexing") {
    if (compact) return null;
    return <p className={cn("text-[12px] text-ink-4", className)}>{t("panel.indexing")}</p>;
  }
  if (state !== "ready" || visible.length === 0) return null;

  const subtitle = compact
    ? t("panel.subtitle_compact")
    : agencyWide
      ? t("panel.subtitle_agency")
      : t("panel.subtitle");

  return (
    <section id="access-requests" aria-labelledby={headingId} className={cn("panel overflow-hidden scroll-mt-24", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-4 py-2.5">
        <KeyRound aria-hidden="true" className="h-4 w-4 text-ink-3" />
        <h2 id={headingId} className="text-[13px] font-semibold text-ink">{t("panel.title")}</h2>
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold tabular-nums text-blue-300">
          {visible.length}
          <span className="sr-only">{t("panel.pending_sr")}</span>
        </span>
        <p className="ml-auto text-[12px] text-ink-3">{subtitle}</p>
      </div>

      <ul className="divide-y divide-line">
        {shown.map((req) => {
          const action = requestAction(req, MODULE_PERMISSIONS_CONFIG);
          const wording = requestWording(req);
          const label = requestLabel(req, MODULE_PERMISSIONS_CONFIG);
          const name = String(req.requester_name || "").trim() || req.requester_email || t("panel.someone");
          const email = req.requester_email && req.requester_email !== name ? req.requester_email : "";
          const ms = toMillis(req.created_at);
          const isBusy = Boolean(busy[req.id]);
          const highlighted = highlightId === req.id;
          const showGrant = action === "grant" && !compact;
          const showOpenStaff = (action === "staff" || (action === "grant" && compact)) && typeof onOpenStaff === "function";
          const showBilling = action === "billing" && canOpenBilling;
          const hint =
            action === "billing"
              ? canOpenBilling ? t("panel.hints.billing") : t("panel.hints.billing_owner")
              : action === "staff" && !compact
                ? t("panel.hints.staff")
                : "";

          return (
            <li
              key={req.id}
              id={`access-request-${req.id}`}
              aria-current={highlighted ? "true" : undefined}
              className={cn(
                "flex flex-col gap-2.5 px-4 py-3 transition-colors sm:flex-row sm:items-start",
                highlighted && "bg-primary/[0.06] ring-1 ring-inset ring-primary/40"
              )}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <div aria-hidden="true" className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3 text-[11px] font-semibold text-ink-2">
                  {initialsOf(name)}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] leading-5 text-ink-2">
                    <Trans
                      t={t}
                      i18nKey={req?.kind === "plan" ? "panel.asked_upgrade" : "panel.asked_access"}
                      values={{ name, label }}
                      components={{ b: <span className="font-semibold text-ink" />, l: <span className="font-medium text-ink" /> }}
                    />
                    <StatusPill tone={wording.tone} dot={false} className="ml-2 align-[1px] text-[11px]">
                      {wording.badge}
                    </StatusPill>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
                    {email && <span className="max-w-[260px] truncate">{email}</span>}
                    {email && ms > 0 && <span aria-hidden="true">·</span>}
                    {ms > 0 && (
                      <time dateTime={new Date(ms).toISOString()} title={formatDateTime(ms)}>
                        {whenLabel(ms)}
                      </time>
                    )}
                    {agencyWide && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="max-w-[220px] truncate">{req.sub_account_id ? req.sub_account_name || t("panel.a_sub_account") : t("panel.agency")}</span>
                      </>
                    )}
                    {Number(req.count) > 1 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{t("panel.asked_times", { count: Number(req.count) })}</span>
                      </>
                    )}
                  </p>
                  {req.note && String(req.note).trim() && (
                    <p className="mt-1.5 max-w-[70ch] whitespace-pre-line break-words rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[12.5px] leading-5 text-ink-2">
                      {String(req.note).trim()}
                    </p>
                  )}
                  {hint && <p className="mt-1 text-[12px] text-ink-4">{hint}</p>}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5 pl-10 sm:pl-0">
                {showGrant && (
                  <Button type="button" size="sm" disabled={isBusy} onClick={() => resolve(req, "granted", true)}>
                    {busy[req.id] === "grant" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
                    {t("panel.grant")}
                  </Button>
                )}
                {showOpenStaff && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => openStaff(req)}>
                    <Settings2 aria-hidden="true" /> {staffActionLabel || t("panel.open_staff")}
                  </Button>
                )}
                {showBilling && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => navigate("/settings?tab=billing")}>
                    <CreditCard aria-hidden="true" /> {t("panel.open_billing")}
                  </Button>
                )}
                {!showGrant && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => resolve(req, "granted", false)}>
                    {busy[req.id] === "granted" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
                    {t("panel.mark_done")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => resolve(req, "dismissed", false)}
                  aria-label={t("panel.decline_label", { name, label })}
                >
                  {busy[req.id] === "dismissed" && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {t("panel.decline")}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {shown.length < visible.length && (
        <div className="border-t border-line px-4 py-2">
          <button type="button" onClick={() => setExpanded(true)} className="text-[12.5px] font-medium text-ink-3 hover:text-ink">
            {t("panel.show_more", { count: visible.length - shown.length })}
          </button>
        </div>
      )}
    </section>
  );
}
