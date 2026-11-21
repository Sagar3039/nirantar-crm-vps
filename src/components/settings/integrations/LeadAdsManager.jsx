import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, ExternalLink, Loader2, Power, RefreshCw, RotateCcw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormDialog, StatusPill } from "@/components/app/kit";
import { callLeadAds } from "./leadAdsApi";
import { TESTING_TOOL_URL, formStatusLabel, leadStatusView, pageFix, pageStateView, timeAgo } from "./leadAdsModel";
import LeadAdsFormDialog from "./LeadAdsFormDialog";

/**
 * "Lead forms & leads": the connected Pages and what they need, every lead form on them (live from Facebook) with its
 * settings, the latest leads (with why one wasn't saved), Retry, and how to send a test lead.
 * Admins change things; everyone else in the sub-account can look.
 */

const h3 = "text-[13px] font-semibold text-ink";

function PageRow({ page, canManage, onEnable, onReconnect, busy }) {
  const v = pageStateView(page.lead_state);
  const fix = canManage ? pageFix(page.lead_state) : null;
  return (
    <li className="flex flex-wrap items-start gap-2 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13.5px] font-medium text-ink">{page.page_name}</p>
        <p className="text-[12px] text-ink-3">{page.last_lead_at ? `Last lead ${timeAgo(page.last_lead_at)}` : "No leads yet"}</p>
        {page.lead_message && (
          <p className="mt-1 flex items-start gap-1 text-[12px] text-amber-300">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{page.lead_message}</span>
          </p>
        )}
      </div>
      <StatusPill tone={v.tone}>{v.label}</StatusPill>
      {fix === "enable" && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onEnable(page)}>
          {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Power aria-hidden="true" />}
          Turn on leads
        </Button>
      )}
      {fix === "reconnect" && (
        <Button type="button" size="sm" variant="outline" onClick={onReconnect}>
          <RefreshCw aria-hidden="true" />
          Reconnect
        </Button>
      )}
    </li>
  );
}

function FormsList({ accountId, canManage, onEdit, version }) {
  const [state, setState] = useState({ loading: true, error: null, pages: [] });
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    callLeadAds("forms", { accountId })
      .then((res) => alive && setState({ loading: false, error: null, pages: res?.pages || [] }))
      .catch((err) => alive && setState({ loading: false, error: err?.message || "Couldn't load your lead forms.", pages: [] }));
    return () => { alive = false; };
  }, [accountId, version]);

  if (state.loading) {
    return <p className="flex items-center gap-2 text-[13px] text-ink-3" role="status"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading lead forms from Facebook…</p>;
  }
  if (state.error) return <p role="alert" className="text-[13px] text-red-300">{state.error}</p>;
  return (
    <div className="space-y-4">
      {state.pages.map((p) => (
        <div key={p.page_id}>
          <p className="mb-1 text-[12px] font-medium uppercase tracking-[0.06em] text-ink-4">{p.page_name}</p>
          {p.error ? (
            <p className="text-[12.5px] text-amber-300">{p.error}</p>
          ) : !p.forms.length ? (
            <p className="text-[12.5px] text-ink-3">No lead forms on this Page yet. Create one in Meta Ads Manager or Meta Business Suite → Instant forms.</p>
          ) : (
            <ul className="divide-y divide-line rounded-lg border border-line">
              {p.forms.map((f) => {
                const s = f.settings;
                return (
                  <li key={f.form_id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium text-ink" title={f.form_name}>{f.form_name}</p>
                      <p className="text-[12px] text-ink-3">
                        {[formStatusLabel(f.status), f.leads_count != null ? `${f.leads_count} lead${f.leads_count === 1 ? "" : "s"} on Facebook` : null, s?.last_lead_at ? `last ${timeAgo(s.last_lead_at)}` : null].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    {s && s.enabled === false ? <StatusPill tone="neutral" dot={false}>Turned off</StatusPill> : s?.configured ? <StatusPill tone="green" dot={false}>Set up</StatusPill> : <StatusPill tone="neutral" dot={false}>Default mapping</StatusPill>}
                    {canManage && (
                      <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-[12px]" onClick={() => onEdit(p, f)} aria-label={`Set up ${f.form_name}`}>
                        <Settings2 aria-hidden="true" />
                        Set up
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function RecentLeads({ accountId, recent }) {
  if (!recent.length) return <p className="text-[12.5px] text-ink-3">No leads yet. Send a test lead (below) to check everything works.</p>;
  return (
    <ul className="divide-y divide-line rounded-lg border border-line">
      {recent.map((l) => {
        const v = leadStatusView(l);
        const name = l.contact_name || (l.status === "error" ? "Lead not saved" : "New lead");
        return (
          <li key={l.leadgen_id} className="px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                {l.contact_id ? (
                  <Link to={`/account/${accountId}/contacts/${l.contact_id}`} className="truncate text-[13px] font-medium text-ink hover:underline">{name}</Link>
                ) : (
                  <span className="truncate text-[13px] font-medium text-ink">{name}</span>
                )}
                <p className="truncate text-[12px] text-ink-3">
                  {[l.form_name || "Lead form", l.platform === "instagram" ? "Instagram" : "Facebook", l.source === "import" ? "imported" : null, timeAgo(l.received_at)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <StatusPill tone={v.tone}>{v.label}</StatusPill>
            </div>
            {l.error && <p className="mt-1 text-[12px] text-amber-300">{l.error}</p>}
          </li>
        );
      })}
    </ul>
  );
}

export default function LeadAdsManager({ open, accountId, leads, meta, onClose }) {
  const [busyPage, setBusyPage] = useState(null);
  const [retrying, setRetrying] = useState(false);
  const [editing, setEditing] = useState(null); // { page, form }
  const [formsVersion, setFormsVersion] = useState(0);
  const canManage = Boolean(leads.canManage);

  const enable = useCallback(async (page) => {
    setBusyPage(page.page_id);
    try {
      await callLeadAds("enablePage", { accountId, pageId: page.page_id });
      toast.success(`Leads turned on for ${page.page_name}.`);
      await leads.reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't turn on leads for this Page.");
      await leads.reload();
    } finally {
      setBusyPage(null);
    }
  }, [accountId, leads]);

  const retry = async () => {
    setRetrying(true);
    try {
      const r = await callLeadAds("retry", { accountId });
      if (r.saved && !r.failed) toast.success(`${r.saved} lead${r.saved === 1 ? "" : "s"} saved.`);
      else if (r.saved) toast.warning(`${r.saved} saved, ${r.failed} still couldn't be saved.`);
      else if (r.failed) toast.error("The leads still couldn't be saved. Check the reason next to each one.");
      if (r.remaining) toast.message(`${r.remaining} more will be tried in the next few minutes.`);
      await leads.reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't retry the leads.");
    } finally {
      setRetrying(false);
    }
  };

  return (
    <>
      <FormDialog
        open={open}
        onOpenChange={(v) => { if (!v) onClose?.(); }}
        title="Facebook & Instagram Lead Ads"
        description="Leads from your Pages' instant forms become contacts here, with their answers, tags and the ad they came from."
        size="xl"
        cancelText="Close"
      >
        <div className="space-y-6">
          <section aria-labelledby="la-pages" className="space-y-1">
            <h3 id="la-pages" className={h3}>Facebook Pages</h3>
            <ul className="divide-y divide-line">
              {(leads.pages || []).map((p) => (
                <PageRow key={p.page_id} page={p} canManage={canManage} busy={busyPage === p.page_id} onEnable={enable} onReconnect={meta.connect} />
              ))}
            </ul>
            {canManage && (
              <p className="text-[12px] text-ink-3">To add another Page, use Reconnect or add Pages on the Facebook Messenger card.</p>
            )}
          </section>

          <section aria-labelledby="la-forms" className="space-y-2">
            <h3 id="la-forms" className={h3}>Lead forms</h3>
            <p className="text-[12.5px] text-ink-3">
              Every form works straight away: name, email, phone and address questions fill the contact, and the form name is added as a tag.
              {canManage ? " Use Set up to save other answers to custom fields, add tags or create an opportunity, or to import past leads." : ""}
            </p>
            <FormsList accountId={accountId} canManage={canManage} version={formsVersion} onEdit={(page, form) => setEditing({ page, form })} />
          </section>

          <section aria-labelledby="la-recent" className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="la-recent" className={`${h3} mr-auto`}>Latest leads</h3>
              {canManage && leads.failed_count > 0 && (
                <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={retry}>
                  {retrying ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
                  Retry {leads.failed_count} failed
                </Button>
              )}
              <Button type="button" size="sm" variant="ghost" onClick={() => leads.reload()}>
                <RefreshCw aria-hidden="true" />
                Refresh
              </Button>
            </div>
            <RecentLeads accountId={accountId} recent={leads.recent || []} />
          </section>

          <section aria-labelledby="la-test" className="space-y-2 rounded-lg border border-line bg-surface-2 p-3">
            <h3 id="la-test" className={h3}>Send a test lead</h3>
            <ol className="list-decimal space-y-1 pl-5 text-[12.5px] leading-5 text-ink-2">
              <li>
                Open Meta's{" "}
                <a href={TESTING_TOOL_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-blue-300 underline-offset-2 hover:underline">
                  Lead Ads Testing Tool <ExternalLink aria-hidden="true" className="h-3 w-3" />
                </a>{" "}
                (you need to be an admin of the Page).
              </li>
              <li>Pick your Page and the form, then click <b>Create lead</b>.</li>
              <li>Within a minute it shows up under Latest leads as a <b>Test lead</b>, with a contact and an activity, and starts your "Facebook lead form submitted" workflows.</li>
              <li>To send another test lead for the same form, first click <b>Delete lead</b> in the tool.</li>
            </ol>
            <p className="text-[12px] text-ink-3">
              Leads not arriving? In Meta Business Suite go to Business settings → Integrations → Leads access and make sure this app can access your Page's leads.
            </p>
          </section>
        </div>
      </FormDialog>
      {editing && (
        <LeadAdsFormDialog
          open
          accountId={accountId}
          page={editing.page}
          form={editing.form}
          onClose={() => setEditing(null)}
          onSaved={() => { setFormsVersion((v) => v + 1); leads.reload(); }}
        />
      )}
    </>
  );
}
