import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ExternalLink, Loader2, Mail, Plus, UserX } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { callFn, staffCall } from "./membershipsApi";
import { coursePct, dq, sq, plural, isActiveGrant } from "./membershipsModel";

const LOCK = { requestKey: "settings:memberships", label: "Edit memberships" };
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const SOURCE = { purchase: "Purchased", free: "Joined free offer", manual: "Granted by staff", import: "Imported" };

function CourseProgress({ title, done, total, pct }) {
  const value = coursePct({ done, total, pct });
  return (
    <li className="flex flex-col gap-1.5 py-2.5">
      <div className="flex items-baseline gap-2 text-[13px]">
        <span className="mr-auto min-w-0 break-words text-ink-2">{title}</span>
        <span className="shrink-0 tabular-nums text-ink-3">
          {Number.isFinite(Number(total)) && Number(total) > 0 ? `${Math.min(Number(done) || 0, Number(total))} of ${plural(Number(total), "lesson")} · ` : ""}{value}%
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${title} progress`}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${value}% complete`}
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3"
      >
        <div className="h-full rounded-full bg-primary" style={{ width: `${value}%` }} />
      </div>
    </li>
  );
}

/**
 * Member detail: offers (revoke one at a time), course progress, last login, resend the sign-in link,
 * open the linked contact. Data comes from membershipsStaff `memberDetail`; if that isn't available the
 * sheet falls back to what the list already loaded.
 */
export default function MemberDetailSheet({ open, onOpenChange, accountId, memberId, fallbackMember, fallbackGrants, offers, courses, canEdit, onChanged, onGrant }) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    // membershipsStaff needs edit rights; read-only staff see what the list already loaded.
    if (!memberId || !canEdit) return;
    setLoading(true);
    setError("");
    try {
      setDetail(await staffCall(accountId, "memberDetail", { memberId }));
    } catch (e) {
      setDetail(null);
      setError(e.message || "Could not load this member.");
    } finally { setLoading(false); }
  }, [accountId, memberId, canEdit]);

  useEffect(() => { if (open) load(); else { setDetail(null); setError(""); } }, [open, load]);

  const member = { ...(fallbackMember || {}), ...(detail?.member || {}) };
  const grants = detail?.grants || (fallbackGrants || []).map((g) => ({ offer_id: g.offer_id, offer_name: g.offer_name, granted_at: g.created_at, source: g.source, status: isActiveGrant(g) ? "active" : "revoked" }));
  const activeGrants = grants.filter((g) => g.status !== "revoked");
  const pastGrants = grants.filter((g) => g.status === "revoked");
  const progress = detail?.progress || member.progress || {};
  const courseTitle = (id) => progress[id]?.title || courses.find((c) => c.id === id)?.title || "Course";
  const offerName = (g) => g.offer_name || offers.find((o) => o.id === g.offer_id)?.name || "Offer";
  const last = detail?.last_lesson || null;
  const who = member.email || "this member";
  const active = member.status === "active";

  const revokeOffer = async (g) => {
    const name = offerName(g);
    const ok = await confirmAction({
      title: `Revoke ${dq(name)} from ${who}?`,
      description: "They lose the courses in this offer right away (unless another offer includes them). Their progress is kept, and you can grant it again later.",
      confirmText: "Revoke Offer",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(`offer:${g.offer_id}`);
    try {
      await callFn("memberRevokeAccess", { accountId, memberId, offerId: g.offer_id });
      toast.success(`Revoked ${dq(name)} from ${who}`);
      await load();
      onChanged?.();
    } catch (e) { toast.error(e.message || "Could not revoke the offer."); } finally { setBusy(""); }
  };

  const revokeAll = async () => {
    const ok = await confirmAction({
      title: `Revoke all access for ${who}?`,
      description: "They can no longer sign in to the member portal. Their progress is kept, and you can grant access again later.",
      confirmText: "Revoke All Access",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("all");
    try {
      await callFn("memberRevokeAccess", { accountId, memberId });
      toast.success(`Revoked all access for ${who}`);
      await load();
      onChanged?.();
    } catch (e) { toast.error(e.message || "Could not revoke access."); } finally { setBusy(""); }
  };

  const resend = async () => {
    setBusy("resend");
    try {
      const res = await staffCall(accountId, "resendLogin", { memberId });
      if (res && res.ok === false) throw new Error(res.email?.error ? `The email could not be sent: ${res.email.error}` : "The email could not be sent.");
      toast.success(res?.email?.link === "portal" ? `Portal link sent to ${who}` : `Sign-in link sent to ${who}`);
    } catch (e) { toast.error(e.message || "Could not send the sign-in link."); } finally { setBusy(""); }
  };

  const progressIds = Object.keys(progress);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-y-auto border-line bg-surface-1 p-0 text-ink sm:max-w-lg">
        <div className="border-b border-line px-5 py-4 pr-12">
          <SheetTitle className="break-words text-[17px] font-semibold leading-6 text-ink">{member.name || member.email || "Member"}</SheetTitle>
          <SheetDescription className="mt-0.5 break-all text-[12.5px] text-ink-3">{member.name ? member.email : "Member details"}</SheetDescription>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {member.status && <StatusPill tone={active ? "green" : "red"}>{active ? "Active" : "Revoked"}</StatusPill>}
            {loading && <span role="status" className="inline-flex items-center gap-1 text-[12px] text-ink-3"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Loading…</span>}
          </div>
        </div>

        {error && (
          <div role="alert" className="mx-5 mt-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            <p className="mr-auto">{error} Showing what the list already has.</p>
            <Button size="sm" variant="ghost" className="h-7" onClick={load}>Retry</Button>
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-5 py-4 text-[13px]">
          <div><dt className="text-[12px] text-ink-4">Joined</dt><dd className="text-ink-2">{fmtDate(member.created_at) || "—"}</dd></div>
          <div><dt className="text-[12px] text-ink-4">Last sign-in</dt><dd className="text-ink-2">{member.last_login_at ? fmtDateTime(member.last_login_at) : "Never"}</dd></div>
          {last && (
            <div className="col-span-2">
              <dt className="text-[12px] text-ink-4">Last lesson</dt>
              <dd className="break-words text-ink-2">
                {last.title || last.lesson_title || "Lesson"}
                {last.course_title || last.course_id ? <span className="text-ink-3"> in {last.course_title || courseTitle(last.course_id)}</span> : null}
                {last.at || last.completed_at ? <span className="text-ink-4"> · {fmtDate(last.at || last.completed_at)}</span> : null}
              </dd>
            </div>
          )}
        </dl>

        <div className="flex flex-wrap gap-2 border-y border-line px-5 py-3">
          {canEdit ? (
            <Button size="sm" variant="outline" className="h-9" onClick={resend} disabled={busy === "resend" || !active}>
              {busy === "resend" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Mail aria-hidden="true" />}Resend Login Link
            </Button>
          ) : (
            <LockedButton size="sm" icon={Mail} accountId={accountId} {...LOCK}>Resend Login Link</LockedButton>
          )}
          {member.contact_id ? (
            <Button asChild size="sm" variant="outline" className="h-9">
              <Link to={`/account/${accountId}/contacts/${member.contact_id}`}><ExternalLink aria-hidden="true" />Open Contact</Link>
            </Button>
          ) : null}
          {canEdit && onGrant ? (
            <Button size="sm" variant="ghost" className="h-9" onClick={() => onGrant(member)}><Plus aria-hidden="true" />Grant Offer</Button>
          ) : null}
        </div>

        <section className="px-5 py-4" aria-labelledby="member-offers-h">
          <h3 id="member-offers-h" className="text-[13.5px] font-semibold text-ink">Offers</h3>
          {activeGrants.length === 0 ? (
            <p className="mt-1 text-[12.5px] text-ink-3">{loading ? "Loading…" : "No active offers."}</p>
          ) : (
            <ul className="mt-1 divide-y divide-line">
              {activeGrants.map((g) => (
                <li key={g.offer_id} className="flex flex-wrap items-center gap-2 py-2.5">
                  <div className="mr-auto min-w-0">
                    <p className="break-words text-[13px] text-ink">{offerName(g)}</p>
                    <p className="text-[12px] text-ink-3">{SOURCE[g.source] || "Granted"}{g.granted_at ? ` · ${fmtDate(g.granted_at)}` : ""}</p>
                  </div>
                  {canEdit ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-9 hover:text-red-300"
                      disabled={busy === `offer:${g.offer_id}`}
                      aria-label={`Revoke ${sq(offerName(g))} from ${who}`}
                      onClick={() => revokeOffer(g)}
                    >
                      {busy === `offer:${g.offer_id}` ? "Revoking…" : "Revoke"}
                    </Button>
                  ) : (
                    <LockedButton size="sm" variant="ghost" accountId={accountId} requestKey={LOCK.requestKey} label={`Revoke ${sq(offerName(g))} from ${who}`}>Revoke</LockedButton>
                  )}
                </li>
              ))}
            </ul>
          )}
          {pastGrants.length > 0 && (
            <p className="mt-2 text-[12px] text-ink-4">Revoked earlier: {pastGrants.map(offerName).join(", ")}</p>
          )}
        </section>

        <section className="border-t border-line px-5 py-4" aria-labelledby="member-progress-h">
          <h3 id="member-progress-h" className="text-[13.5px] font-semibold text-ink">Course Progress</h3>
          {progressIds.length === 0 ? (
            <p className="mt-1 text-[12.5px] text-ink-3">{loading ? "Loading…" : "No progress yet."}</p>
          ) : (
            <ul className="mt-1 divide-y divide-line">
              {progressIds.map((id) => <CourseProgress key={id} title={courseTitle(id)} {...progress[id]} />)}
            </ul>
          )}
        </section>

        {active && (
          <div className="mt-auto border-t border-line px-5 py-4">
            {canEdit ? (
              <Button variant="outline" size="sm" className="h-9 text-red-300 hover:text-red-200" onClick={revokeAll} disabled={busy === "all"}>
                {busy === "all" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <UserX aria-hidden="true" />}Revoke All Access
              </Button>
            ) : (
              <LockedButton size="sm" icon={UserX} accountId={accountId} {...LOCK}>Revoke All Access</LockedButton>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
