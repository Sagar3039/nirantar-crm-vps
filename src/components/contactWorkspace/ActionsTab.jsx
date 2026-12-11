/**
 * The Actions tab of the contact panel (GHL): Opportunities (the contact page's list with Add), Workflows (the runs of
 * this contact: add to a workflow, remove from one, retry a failed one) and Client portal (the member account of this
 * contact's email: its status, an invite with an offer, a new login link). Everything is read for this contact only.
 */
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Plus, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import ContactOpportunities from "@/components/pipeline/modal/ContactOpportunities";
import { vpsList, vpsRequest } from "@/lib/vpsRecords";
import { callFn, findMemberByEmail, grantsForMembers, listDocs, portalUrl, staffCall } from "@/components/marketing/memberships/membershipsApi";
import { useTranslation } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import { confirmAction } from "@/components/app/confirm";
import { Skeleton, SkeletonGroup, SkeletonList } from "@/components/ui/skeleton";
import { PanelSection } from "./AllFieldsTab";

const enc = encodeURIComponent;
const ACTIVE_RUN = new Set(["active", "running", "waiting", "queued", "scheduled", "paused"]);

const pill = (tone) => ({
  green: "bg-emerald-500/10 text-emerald-300",
  red: "bg-red-500/10 text-red-300",
  blue: "bg-blue-500/10 text-blue-300",
  neutral: "bg-surface-3 text-ink-3",
}[tone] || "bg-surface-3 text-ink-3");

const smallBtn = "inline-flex h-7 items-center gap-1 rounded-md border border-line-2 px-2 text-[12px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30";

/* ------------------------------------------------------------------------------------------------- workflows -- */
export function WorkflowsBlock({ accountId, contactId }) {
  const { t } = useTranslation("conversations");
  const [runs, setRuns] = useState(null);
  const [workflows, setWorkflows] = useState([]);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    try {
      const [runList, autList] = await Promise.all([
        vpsList(accountId, "AutomationRun", { contact_id: contactId }),
        vpsList(accountId, "Automation"),
      ]);
      const byId = Object.fromEntries((autList || []).map((a) => [a.id, a]));
      setWorkflows((autList || []).filter((a) => !a.deleted_at && a.status === "active"));
      setRuns((runList || [])
        .map((r) => ({ ...r, name: byId[r.automation_id]?.name || byId[r.automation_id]?.title || t("panel.actions.workflow") }))
        .sort((a, b) => new Date(b.created_at || b.created_date || 0) - new Date(a.created_at || a.created_date || 0)));
    } catch {
      setRuns([]);
      toast.error(t("panel.actions.workflows_failed"));
    }
  }, [accountId, contactId, t]);

  useEffect(() => { load(); }, [load]);

  const enroll = async () => {
    if (!picked) return;
    setBusy("enroll");
    try {
      const res = await vpsRequest("POST", `/v1/accounts/${enc(accountId)}/workflows/${enc(picked)}/enroll`, { body: { contactIds: [contactId], source: "conversations" } });
      if (Number(res?.enrolled ?? res?.queued ?? 0) > 0) {
        toast.success(t("panel.actions.enrolled"));
        setAdding(false);
        setPicked("");
        load();
      } else {
        toast.error(res?.message || t("panel.actions.enroll_refused"));
      }
    } catch (e) {
      toast.error(e?.message || t("panel.actions.enroll_failed"));
    } finally {
      setBusy("");
    }
  };

  const runAction = async (run, action) => {
    if (action === "stop" && !(await confirmAction({ title: t("panel.actions.remove_title"), description: t("panel.actions.remove_body", { name: run.name }), confirmText: t("panel.actions.remove") }))) return;
    setBusy(run.id);
    try {
      await vpsRequest("POST", `/v1/accounts/${enc(accountId)}/workflow-runs/${enc(run.id)}/${action}`, { body: {} });
      toast.success(action === "stop" ? t("panel.actions.removed") : t("panel.actions.retried"));
      load();
    } catch (e) {
      toast.error(e?.message || t("panel.actions.run_failed"));
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-2" data-testid="panel-workflows">
      {runs === null ? (
        <SkeletonList rows={2} avatar={false} trailing={false} dense label={t("panel.loading")} className="rounded-lg border border-line" />
      ) : runs.length === 0 ? (
        <p className="text-[12px] text-ink-4">{t("panel.actions.no_workflows")}</p>
      ) : (
        <ul className="space-y-1.5">
          {runs.map((run) => {
            const active = ACTIVE_RUN.has(run.status);
            const tone = active ? "blue" : run.status === "completed" ? "green" : run.status === "failed" || run.status === "partial" ? "red" : "neutral";
            return (
              <li key={run.id} className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-ink">{run.name}</p>
                  <p className="text-[11.5px] text-ink-4">
                    <span className={`mr-1.5 inline-flex rounded px-1.5 py-px font-medium ${pill(tone)}`}>{t(`panel.actions.run_status.${run.status}`, { defaultValue: run.status || "—" })}</span>
                    {(run.created_at || run.created_date) && formatDate(run.created_at || run.created_date, { dateStyle: "medium" })}
                  </p>
                </div>
                {(run.status === "failed" || run.status === "partial") && (
                  <button type="button" onClick={() => runAction(run, "retry")} disabled={busy === run.id} aria-label={t("panel.actions.retry_named", { name: run.name })} title={t("panel.actions.retry")} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink">
                    <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
                {active && (
                  <button type="button" onClick={() => runAction(run, "stop")} disabled={busy === run.id} aria-label={t("panel.actions.remove_named", { name: run.name })} title={t("panel.actions.remove")} className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-red-500/10 hover:text-red-300">
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {adding ? (
        <div className="flex items-center gap-1.5">
          <select
            autoFocus
            aria-label={t("panel.actions.pick_workflow")}
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { setAdding(false); setPicked(""); } }}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <option value="">{t("panel.actions.pick_workflow")}</option>
            {workflows.map((w) => <option key={w.id} value={w.id}>{w.name || w.title || w.id}</option>)}
          </select>
          <button type="button" className={smallBtn} onClick={enroll} disabled={!picked || busy === "enroll"}>{t("panel.actions.add")}</button>
          <button type="button" className={smallBtn} onClick={() => { setAdding(false); setPicked(""); }}>{t("common:actions.cancel")}</button>
        </div>
      ) : (
        <button type="button" className={smallBtn} onClick={() => setAdding(true)} disabled={runs === null}>
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />{t("panel.actions.add_workflow")}
        </button>
      )}
    </div>
  );
}

/* --------------------------------------------------------------------------------------------- client portal -- */
export function PortalBlock({ accountId, contact }) {
  const { t } = useTranslation("conversations");
  const email = String(contact?.email || "").trim();
  const [state, setState] = useState({ loading: true, member: null, grants: [] });
  const [offers, setOffers] = useState(null);
  const [offerId, setOfferId] = useState("");
  const [inviting, setInviting] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!email) { setState({ loading: false, member: null, grants: [] }); return; }
    setState((s) => ({ ...s, loading: true }));
    try {
      const members = await findMemberByEmail(accountId, email);
      const member = members?.[0] || null;
      const grants = member ? await grantsForMembers(accountId, [member.id]).catch(() => []) : [];
      setState({ loading: false, member, grants: grants || [] });
    } catch {
      setState({ loading: false, member: null, grants: [], error: true });
    }
  }, [accountId, email]);

  useEffect(() => { load(); }, [load]);

  const openInvite = async () => {
    setInviting(true);
    if (offers === null) {
      try { setOffers((await listDocs("Offer", { sub_account_id: accountId })).filter((o) => !o.deleted_at && o.status !== "archived")); } catch { setOffers([]); }
    }
  };

  const invite = async () => {
    if (!offerId) return;
    setBusy(true);
    try {
      const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim();
      await callFn("memberGrantAccess", { accountId, email, name, offerId, sendWelcomeEmail: true });
      toast.success(t("panel.portal.invited"));
      setInviting(false);
      setOfferId("");
      load();
    } catch (e) {
      toast.error(e?.message || t("panel.portal.invite_failed"));
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setBusy(true);
    try {
      await staffCall(accountId, "resendLogin", { memberId: state.member.id });
      toast.success(t("panel.portal.resent"));
    } catch (e) {
      toast.error(e?.message || t("panel.portal.resend_failed"));
    } finally {
      setBusy(false);
    }
  };

  if (!email) return <p className="text-[12px] text-ink-4" data-testid="panel-portal">{t("panel.portal.needs_email")}</p>;
  if (state.loading) return (
    <SkeletonGroup label={t("panel.loading")} className="space-y-2" data-testid="panel-portal">
      <Skeleton className="h-3 w-40" />
      <Skeleton className="h-7 w-28 rounded-lg" />
    </SkeletonGroup>
  );

  const { member, grants } = state;
  const activeGrants = (grants || []).filter((g) => !g.revoked_at && g.status !== "revoked");
  const status = !member ? "none" : member.status !== "active" ? "revoked" : member.last_login_at ? "active" : "invited";
  const tone = { none: "neutral", revoked: "red", active: "green", invited: "blue" }[status];

  return (
    <div className="space-y-2" data-testid="panel-portal">
      <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="text-ink-3">{t("panel.portal.status")}</span>
        <span className={`inline-flex rounded px-1.5 py-px text-[11.5px] font-medium ${pill(tone)}`} data-portal-status={status}>{t(`panel.portal.statuses.${status}`)}</span>
        {member && <span className="text-ink-4">{t("panel.portal.offers", { count: activeGrants.length })}</span>}
        {member?.last_login_at && <span className="text-ink-4">{t("panel.portal.last_login", { date: formatDate(member.last_login_at, { dateStyle: "medium" }) })}</span>}
      </div>
      {inviting ? (
        <div className="flex items-center gap-1.5">
          <select
            autoFocus
            aria-label={t("panel.portal.pick_offer")}
            value={offerId}
            onChange={(e) => setOfferId(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setInviting(false); }}
            className="h-8 min-w-0 flex-1 rounded-lg border border-line-2 bg-surface-1 px-2 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <option value="">{offers === null ? t("panel.loading") : offers.length ? t("panel.portal.pick_offer") : t("panel.portal.no_offers")}</option>
            {(offers || []).map((o) => <option key={o.id} value={o.id}>{o.title || o.name || o.id}</option>)}
          </select>
          <button type="button" className={smallBtn} onClick={invite} disabled={!offerId || busy}>{t("panel.portal.send_invite")}</button>
          <button type="button" className={smallBtn} onClick={() => setInviting(false)}>{t("common:actions.cancel")}</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={smallBtn} onClick={openInvite}>
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />{member ? t("panel.portal.grant") : t("panel.portal.invite")}
          </button>
          {member && status !== "revoked" && (
            <button type="button" className={smallBtn} onClick={resend} disabled={busy}>{t("panel.portal.resend")}</button>
          )}
          <a href={portalUrl(accountId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] font-medium text-primary hover:underline">
            {t("panel.portal.open")}<ExternalLink aria-hidden="true" className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  );
}

export default function ActionsTab({ accountId, record, members = [] }) {
  const { t } = useTranslation("conversations");
  const { contact, subAccount } = record;
  const [closed, setClosed] = useState({});
  const toggle = (id) => setClosed((c) => ({ ...c, [id]: !c[id] }));
  if (!contact?.id) return null;
  return (
    <div className="space-y-3" data-testid="panel-actions">
      <PanelSection id="opportunities" title={t("panel.actions.opportunities")} open={!closed.opportunities} onToggle={() => toggle("opportunities")}>
        <ContactOpportunities accountId={accountId} contact={contact} subAccount={subAccount} assignees={members} hideHeading />
      </PanelSection>
      <PanelSection id="workflows" title={t("panel.actions.workflows")} open={!closed.workflows} onToggle={() => toggle("workflows")}>
        <WorkflowsBlock accountId={accountId} contactId={contact.id} />
      </PanelSection>
      <PanelSection id="portal" title={t("panel.actions.portal")} open={!closed.portal} onToggle={() => toggle("portal")}>
        <PortalBlock accountId={accountId} contact={contact} />
      </PanelSection>
    </div>
  );
}
