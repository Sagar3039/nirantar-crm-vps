import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft, Megaphone, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Section, StatCard, StatGrid, StatusPill, Toolbar } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonTable } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import AiCampaignWizard from "@/components/aiCampaigns/AiCampaignWizard";
import { CONTACT_STATES, STATE_TONES, STATUS_TONES } from "@/lib/aiCampaignModel";
import { campaignContacts, controlCampaign, deleteCampaign, getCampaign, listCampaigns } from "@/lib/aiCampaignsApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const POLL_MS = 15000;
const COLUMNS = ["sent", "replied", "goal", "handed_off", "stopped"];
const when = (iso) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }) : "");

function Status({ campaign }) {
  const { t } = useTranslation("ai");
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <StatusPill tone={STATUS_TONES[campaign.status]}>{t(`campaigns.status.${campaign.status}`)}</StatusPill>
      {campaign.pause_reason && campaign.pause_reason !== "user" ? <span className="text-[12px] text-amber-300">{t(`campaigns.pause.${campaign.pause_reason}`)}</span> : null}
    </span>
  );
}

/** Pause / resume / cancel of one campaign; continue / delete of a draft. */
function Controls({ accountId, campaign, onDone, onEdit, small = false }) {
  const { t } = useTranslation("ai");
  const [busy, setBusy] = useState(false);
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  const ask = async (key, fn) => {
    const ok = await confirmAction({ title: t(`campaigns.${key}.title`, { name: campaign.name }), description: t(`campaigns.${key}.body`), confirmText: t(`campaigns.${key}.confirm`), tone: "danger" });
    if (ok) run(fn);
  };
  const control = (op, extra) => controlCampaign(accountId, campaign.id, op, extra);
  const resume = async () => {
    if (campaign.pause_reason !== "ai_cap") return run(() => control("resume"));
    // the AI limit was reached: a person decides to raise it
    const cap = Math.min(campaign.ai_cap + Math.max(100, Math.round(campaign.ai_cap / 2)), 100000);
    const ok = await confirmAction({ title: t("campaigns.raise.title"), description: t("campaigns.raise.body", { now: formatNumber(campaign.ai_cap), next: formatNumber(cap) }), confirmText: t("campaigns.raise.confirm") });
    return ok ? run(() => control("resume", { ai_cap: cap })) : undefined;
  };
  const button = (key, onClick, variant = "ghost") => {
    const text = t(`campaigns.actions.${key}`);
    return <Button key={key} variant={variant} size="sm" disabled={busy} aria-label={small ? t("campaigns.actions.aria", { action: text, name: campaign.name }) : undefined} onClick={onClick}>{text}</Button>;
  };
  return (
    <div className="flex flex-wrap gap-1.5">
      {campaign.status === "draft" ? [button("edit", () => onEdit(campaign)), button("delete", () => ask("delete", () => deleteCampaign(accountId, campaign.id)))] : null}
      {["scheduled", "running"].includes(campaign.status) ? button("pause", () => run(() => control("pause"))) : null}
      {campaign.status === "paused" ? button("resume", resume, "outline") : null}
      {["scheduled", "running", "paused"].includes(campaign.status) ? button("cancel", () => ask("cancel", () => control("cancel"))) : null}
    </div>
  );
}

function Details({ accountId, id, agentName, onBack }) {
  const { t } = useTranslation("ai");
  const [c, setCampaign] = useState(null);
  const [state, setState] = useState("");
  const [rows, setRows] = useState(null);
  const [more, setMore] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const [campaign, page] = await Promise.all([getCampaign(accountId, id), campaignContacts(accountId, id, { state })]);
      setCampaign(campaign); setRows(page.contacts); setMore(page.next); setError("");
    } catch (err) {
      setError(err.message);
    }
  }, [accountId, id, state]);
  useEffect(() => { load(); }, [load]);
  const live = c && ["scheduled", "running", "paused"].includes(c.status);
  // only the counts: the list keeps the pages that were loaded
  useEffect(() => {
    if (!live) return undefined;
    const timer = setInterval(() => getCampaign(accountId, id).then(setCampaign).catch(() => {}), POLL_MS);
    return () => clearInterval(timer);
  }, [accountId, id, live]);
  const loadMore = async () => {
    try {
      const page = await campaignContacts(accountId, id, { state, after: more });
      setRows((r) => [...r, ...page.contacts]); setMore(page.next);
    } catch (err) {
      toast.error(err.message);
    }
  };
  const reasonText = (r) => (r.reason ? t(`campaigns.reasons.${r.reason}`, { defaultValue: r.reason_text || "" }) : "");

  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft aria-hidden="true" />{t("campaigns.details.back")}</Button>
      {error ? <p role="alert" className="text-[13px] text-red-400">{error}</p> : null}
      {c ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[17px] font-semibold text-ink">{c.name}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3"><Status campaign={c} /> {agentName(c.agent_id)} · {t("campaigns.details.ai_used", { used: formatNumber(c.ai_messages), cap: formatNumber(c.ai_cap) })}</div>
            </div>
            <Controls accountId={accountId} campaign={c} onDone={load} />
          </div>
          <StatGrid className="lg:grid-cols-6">
            <StatCard label={t("campaigns.columns.audience")} value={formatNumber(c.audience_size)} />
            {COLUMNS.map((k) => <StatCard key={k} label={t(`campaigns.columns.${k}`)} value={formatNumber(c.stats?.[k] || 0)} />)}
          </StatGrid>
          <Section flush title={t("campaigns.details.contacts")}>
            <Toolbar className="border-y border-line px-5 py-3">
              <div className="ml-auto w-52">
                <NativeSelect size="sm" aria-label={t("campaigns.details.filter")} value={state} onChange={(e) => setState(e.target.value)}>
                  <option value="">{t("campaigns.details.all")}</option>
                  {CONTACT_STATES.map((s) => <option key={s} value={s}>{t(`campaigns.states.${s}`)}</option>)}
                </NativeSelect>
              </div>
            </Toolbar>
            {rows?.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-left text-[12px] text-ink-3">
                      {["contact", "state", "messages", "last"].map((k) => <th key={k} scope="col" className="px-5 py-2 font-medium">{t(`campaigns.details.${k}`)}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line border-t border-line">
                    {rows.map((r) => (
                      <tr key={r.contact_id} className="text-ink-2">
                        <td className="px-5 py-2"><Link className="font-medium text-ink hover:underline" to={`/account/${accountId}/contacts/${r.contact_id}`}>{r.contact_name || t("campaigns.details.no_name")}</Link></td>
                        <td className="px-5 py-2"><StatusPill tone={STATE_TONES[r.state]}>{t(`campaigns.states.${r.state}`)}</StatusPill> <span className="text-[12px] text-ink-3">{reasonText(r)}</span></td>
                        <td className="px-5 py-2 tabular-nums">{formatNumber(r.messages)}</td>
                        <td className="px-5 py-2">{when(r.last_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {more ? <div className="border-t border-line p-3 text-center"><Button variant="ghost" size="sm" onClick={loadMore}>{t("campaigns.details.more")}</Button></div> : null}
              </div>
            ) : (rows ? <EmptyState compact title={t("campaigns.details.empty")} /> : error ? null : <SkeletonTable rows={5} cols={4} label={t("common:status.loading")} />)}
          </Section>
        </>
      ) : error ? null : (
        <SkeletonGroup className="flex flex-col gap-4">
          <div className="space-y-2.5"><Skeleton className="h-5 w-56" /><Skeleton className="h-2.5 w-72 max-w-full opacity-60" /></div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
            {["audience", ...COLUMNS].map((k) => <div key={k} className="panel space-y-3 p-4"><Skeleton className="h-3 w-16" /><Skeleton className="h-6 w-12" /></div>)}
          </div>
          <div className="panel space-y-4 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-3 w-full" />)}</div>
        </SkeletonGroup>
      )}
    </div>
  );
}

/** AI Agents > AI campaigns: the list (?tab=campaigns), one campaign (&campaign=<id>). */
export default function AiCampaignsTab({ accountId, agents = [] }) {
  const { t } = useTranslation("ai");
  const [params, setParams] = useSearchParams();
  const openId = params.get("campaign");
  const [list, setList] = useState(null);
  const [next, setNext] = useState(null);
  const [error, setError] = useState("");
  const [wizard, setWizard] = useState(null); // null closed | {} new | a draft
  const agentName = (id) => agents.find((a) => a.id === id)?.name || t("campaigns.deleted_agent");
  const openCampaign = (id) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set("campaign", id); else n.delete("campaign"); return n; });

  const load = useCallback(async () => {
    try {
      const r = await listCampaigns(accountId);
      setList(r.campaigns); setNext(r.next); setError("");
    } catch (err) {
      setError(err.message);
    }
  }, [accountId]);
  useEffect(() => {
    if (openId) return undefined;
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load, openId]);

  const edit = (c) => getCampaign(accountId, c.id).then(setWizard).catch((err) => toast.error(err.message));
  const loadMore = () => listCampaigns(accountId, next).then((r) => { setList((l) => [...l, ...r.campaigns]); setNext(r.next); }).catch((err) => toast.error(err.message));
  const newButton = <Button size="sm" onClick={() => setWizard({})}><Plus aria-hidden="true" />{t("campaigns.new")}</Button>;

  if (openId) return <Details key={openId} accountId={accountId} id={openId} agentName={agentName} onBack={() => openCampaign(null)} />;
  return (
    <>
      <Section flush title={t("campaigns.title")} description={t("campaigns.description")} actions={newButton}>
        {error ? <p role="alert" className="border-t border-line px-5 py-4 text-[13px] text-red-400">{error}</p> : null}
        {list?.length ? (
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-[12px] text-ink-3">
                  {["name", "agent", "status"].map((k) => <th key={k} scope="col" className="px-5 py-2 font-medium">{t(`campaigns.columns.${k}`)}</th>)}
                  {["audience", ...COLUMNS].map((k) => <th key={k} scope="col" className="px-3 py-2 text-right font-medium">{t(`campaigns.columns.${k}`)}</th>)}
                  <th scope="col" className="px-5 py-2"><span className="sr-only">{t("campaigns.columns.actions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {list.map((c) => (
                  <tr key={c.id} className="text-ink-2">
                    <td className="px-5 py-2">
                      {c.status === "draft" ? <span className="font-medium text-ink">{c.name}</span> : <button type="button" className="text-left font-medium text-ink hover:underline" onClick={() => openCampaign(c.id)}>{c.name}</button>}
                      <p className="text-[12px] text-ink-3">{when(c.started_at || c.created_at)}</p>
                    </td>
                    <td className="px-5 py-2">{agentName(c.agent_id)}</td>
                    <td className="px-5 py-2"><Status campaign={c} /></td>
                    <td className="px-3 py-2 text-right tabular-nums">{c.status === "draft" ? "" : formatNumber(c.audience_size)}</td>
                    {COLUMNS.map((k) => <td key={k} className="px-3 py-2 text-right tabular-nums">{c.status === "draft" ? "" : formatNumber(c.stats?.[k] || 0)}</td>)}
                    <td className="px-5 py-2"><Controls small accountId={accountId} campaign={c} onDone={load} onEdit={edit} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {next ? <div className="border-t border-line p-3 text-center"><Button variant="ghost" size="sm" onClick={loadMore}>{t("campaigns.details.more")}</Button></div> : null}
          </div>
        ) : list ? <EmptyState className="border-t border-line" icon={Megaphone} title={t("campaigns.empty_title")} body={t("campaigns.empty_body")} action={newButton} /> : error ? null : <SkeletonTable rows={5} cols={6} className="border-t border-line" />}
      </Section>
      <AiCampaignWizard
        open={Boolean(wizard)}
        onOpenChange={(o) => { if (!o) setWizard(null); }}
        accountId={accountId}
        campaign={wizard?.id ? wizard : null}
        onStarted={(c) => openCampaign(c.id)}
        onSaved={load}
      />
    </>
  );
}
