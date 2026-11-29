import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { collection, onSnapshot, query, where } from "firebase/firestore";
import { Check, CreditCard, KeyRound, Loader2, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { db, functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { useAuth } from "@/lib/AuthContext";
import { tenancyBackendIsPostgres, tenancyRequest } from "@/lib/tenancyApi";

/** How often the VPS list is re-read (no Firestore listener there), plus on tab focus. */
const VPS_POLL_MS = 30000;
import { MODULE_PERMISSIONS_CONFIG } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { StatusPill } from "@/components/app/kit";
import {
  initialsOf, requestAction, requestLabel, requestWording, sortRequests, toMillis, whenLabel,
} from "./accessRequestUtils";

/** Rows shown before "Show N more". */
const COLLAPSED_ROWS = 4;

const errorCode = (err) => String(err?.code || "").replace(/^functions\//, "");
const serverMessage = (err, fallback) => {
  const msg = String(err?.message || "");
  return msg && !/^internal/i.test(msg) ? msg : fallback;
};
const firstNameOf = (req) => String(req?.requester_name || "").trim().split(/\s+/)[0] || "They";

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
  staffActionLabel = "Open staff settings",
  className,
}) {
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
    if (tenancyBackendIsPostgres()) {
      // Tenancy on the VPS: GET /v1/access-requests (pending ones sent to me), polled.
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
    const filters = [where("recipients", "array-contains", uid)];
    if (accountId) filters.push(where("sub_account_id", "==", accountId));
    filters.push(where("status", "==", "pending"));
    const q = query(collection(db, "AccessRequest"), ...filters);
    return onSnapshot(
      q,
      (snap) => {
        setRows(sortRequests(snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
        setState("ready");
      },
      (err) => {
        setRows([]);
        if (err?.code === "failed-precondition") {
          setState("indexing"); // the composite index is still building
        } else {
          if (err?.code !== "permission-denied") console.warn("[access] requests listener failed:", err?.code || err?.message);
          setState("off");
        }
      }
    );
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
      if (focusIndex < 0 && !rows.some((r) => r.id === focusId)) toast.info("That access request has already been answered.");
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
      const res = await httpsCallable(functions, "resolveAccessRequest")({ id: req.id, status, grant });
      const granted = Boolean(res?.data?.granted);
      if (grant && !granted && res?.data?.reason === "role") {
        // Their role here can't hold permissions (e.g. Viewer) - nothing changed and the request is still open.
        setHidden((h) => {
          const next = new Set(h);
          next.delete(req.id);
          return next;
        });
        const role = String(res.data.role || "").replace(/_/g, " ") || "their current role";
        toast.info(`${firstNameOf(req)} is ${/^[aeiou]/i.test(role) ? "an" : "a"} ${role} here. Change their role to Staff in My Staff first, then grant ${label}.`);
        return;
      }
      if (grant && granted) toast.success(`${firstNameOf(req)} can now use ${label}. We let them know.`);
      else if (grant) toast.info(`Request closed, but ${label} couldn't be switched on automatically. Turn it on in their staff settings.`);
      else if (status === "granted") toast.success("Marked as done.");
      else toast.success("Request declined.");
      forgetFocus(req.id);
      onResolved?.(req, { status, granted });
    } catch (err) {
      const code = errorCode(err);
      if (code === "not-found") {
        toast.info("That request was already answered.");
        forgetFocus(req.id);
        return; // stays hidden
      }
      setHidden((h) => {
        const next = new Set(h);
        next.delete(req.id);
        return next;
      });
      console.warn("[access] resolve failed:", code || err?.message);
      toast.error(code === "permission-denied" ? "You can't answer this request." : serverMessage(err, "Couldn't update the request. Try again."));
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
    return <p className={cn("text-[12px] text-ink-4", className)}>Access requests are being set up. They&rsquo;ll show here shortly.</p>;
  }
  if (state !== "ready" || visible.length === 0) return null;

  const subtitle = compact
    ? "Waiting on you. Turn it on below and save, then mark it done."
    : agencyWide
      ? "People asking for access or an upgrade."
      : "Your team asked to use things that are locked for them.";

  return (
    <section id="access-requests" aria-labelledby={headingId} className={cn("panel overflow-hidden scroll-mt-24", className)}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-4 py-2.5">
        <KeyRound aria-hidden="true" className="h-4 w-4 text-ink-3" />
        <h2 id={headingId} className="text-[13px] font-semibold text-ink">Access requests</h2>
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 text-[11px] font-semibold tabular-nums text-blue-300">
          {visible.length}
          <span className="sr-only"> pending</span>
        </span>
        <p className="ml-auto text-[12px] text-ink-3">{subtitle}</p>
      </div>

      <ul className="divide-y divide-line">
        {shown.map((req) => {
          const action = requestAction(req, MODULE_PERMISSIONS_CONFIG);
          const wording = requestWording(req);
          const label = requestLabel(req, MODULE_PERMISSIONS_CONFIG);
          const name = String(req.requester_name || "").trim() || req.requester_email || "Someone";
          const email = req.requester_email && req.requester_email !== name ? req.requester_email : "";
          const ms = toMillis(req.created_at);
          const isBusy = Boolean(busy[req.id]);
          const highlighted = highlightId === req.id;
          const showGrant = action === "grant" && !compact;
          const showOpenStaff = (action === "staff" || (action === "grant" && compact)) && typeof onOpenStaff === "function";
          const showBilling = action === "billing" && canOpenBilling;
          const hint =
            action === "billing"
              ? canOpenBilling ? "Upgrading the plan unlocks it." : "Your agency owner can upgrade the plan."
              : action === "staff" && !compact
                ? "Change it in their staff settings, then mark this done."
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
                    <span className="font-semibold text-ink">{name}</span> {wording.verb}{" "}
                    <span className="font-medium text-ink">{label}</span>
                    <StatusPill tone={wording.tone} dot={false} className="ml-2 align-[1px] text-[11px]">
                      {wording.badge}
                    </StatusPill>
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-ink-3">
                    {email && <span className="max-w-[260px] truncate">{email}</span>}
                    {email && ms > 0 && <span aria-hidden="true">·</span>}
                    {ms > 0 && (
                      <time dateTime={new Date(ms).toISOString()} title={new Date(ms).toLocaleString()}>
                        {whenLabel(ms)}
                      </time>
                    )}
                    {agencyWide && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="max-w-[220px] truncate">{req.sub_account_id ? req.sub_account_name || "A sub-account" : "Agency"}</span>
                      </>
                    )}
                    {Number(req.count) > 1 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>asked {Number(req.count)} times</span>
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
                    Grant access
                  </Button>
                )}
                {showOpenStaff && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => openStaff(req)}>
                    <Settings2 aria-hidden="true" /> {staffActionLabel}
                  </Button>
                )}
                {showBilling && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => navigate("/settings?tab=billing")}>
                    <CreditCard aria-hidden="true" /> Open billing
                  </Button>
                )}
                {!showGrant && (
                  <Button type="button" size="sm" variant="outline" disabled={isBusy} onClick={() => resolve(req, "granted", false)}>
                    {busy[req.id] === "granted" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Check aria-hidden="true" />}
                    Mark done
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => resolve(req, "dismissed", false)}
                  aria-label={`Decline ${name}'s request for ${label}`}
                >
                  {busy[req.id] === "dismissed" && <Loader2 aria-hidden="true" className="animate-spin" />}
                  Decline
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      {shown.length < visible.length && (
        <div className="border-t border-line px-4 py-2">
          <button type="button" onClick={() => setExpanded(true)} className="text-[12.5px] font-medium text-ink-3 hover:text-ink">
            Show {visible.length - shown.length} more
          </button>
        </div>
      )}
    </section>
  );
}
