import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, Megaphone, Pencil, Plus, Send, Trash2, Users, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, FormDialog, NativeSelect, Section, StatusPill } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { LoadError } from "./parts";
import {
  BROADCAST_STATUS, BROADCAST_TYPES, CHANNEL_LABELS, CHANNEL_ORDER, PLAN_STATUS_OPTIONS, ROLE_OPTIONS, STATUS_LABELS, broadcastErrors,
  broadcastPayload, broadcastToForm, emptyBroadcast, fromLocalInput, idList, toLocalInput,
} from "@/lib/platformEventsModel";
import {
  broadcastStats, cancelBroadcast, createBroadcast, deleteBroadcast, listBroadcasts, previewAudience, sendBroadcast, testBroadcast, updateBroadcast,
} from "@/lib/platformEventsApi";

const errText = (err, t) => err?.details?.errors?.join(" ") || err?.message || t("broadcasts.error_generic");
// The model's English labels (src/lib/platformEventsModel.js) are the fallback; the screen shows them by id in the person's language.
const typeLabel = (t, id) => t(`broadcasts.types.${id}.label`, { defaultValue: BROADCAST_TYPES.find((x) => x.id === id)?.label || id });
const channelLabel = (t, c) => t(`broadcasts.channels.${c}`, { defaultValue: CHANNEL_LABELS[c] || c });
const channelList = (t, channels) => channels.map((c) => channelLabel(t, c)).join(", ");
const fmt = (iso) => (iso ? formatDateTime(iso, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** Same as the model's audienceLabel, in the person's language: "Everyone", "Agency owners & admins · 2 agencies · On a free trial". */
function audienceText(t, a = {}) {
  const parts = [];
  parts.push(a.roles?.length ? a.roles.map((r) => t(`broadcasts.roles.${r}`, { defaultValue: ROLE_OPTIONS.find((x) => x.id === r)?.label || r })).join(", ") : t("broadcasts.audience_label.everyone"));
  if (a.agency_ids?.length) parts.push(t("broadcasts.audience_label.agencies", { count: a.agency_ids.length }));
  if (a.sub_account_ids?.length) parts.push(t("broadcasts.audience_label.sub_accounts", { count: a.sub_account_ids.length }));
  if (a.trial_status && a.trial_status !== "any") parts.push(t(`broadcasts.plan_status.${a.trial_status}`, { defaultValue: PLAN_STATUS_OPTIONS.find((x) => x.id === a.trial_status)?.label || a.trial_status }));
  return parts.join(" · ");
}

/** Same as the model's statsLine, in the person's language: "12 sent · 5 read (42%) · 1 failed". */
function statsText(t, s = {}) {
  const sent = Number(s.sent) || 0;
  const read = Number(s.read) || 0;
  const failed = Number(s.failed) || 0;
  if (!sent && !failed && !s.total) return t("broadcasts.stats_line.nothing");
  const head = sent ? t("broadcasts.stats_line.summary_pct", { sent, read, pct: Math.round((read / sent) * 100) }) : t("broadcasts.stats_line.summary", { sent, read });
  return `${head}${failed ? t("broadcasts.stats_line.failed", { failed }) : ""}`;
}

/**
 * Platform Settings > Broadcasts: announcements from the platform to its users (maintenance notice, offer, new
 * feature, newsletter). The composer picks the audience (everyone, agencies, sub-accounts, roles, plan status), the
 * channels, now or a scheduled time; shows a preview and how many people it reaches; sends a test to you first.
 */
export default function BroadcastsSection({ api = null }) {
  const { t } = useTranslation("platform");
  const io = useMemo(() => api || { listBroadcasts, createBroadcast, updateBroadcast, previewAudience, testBroadcast, sendBroadcast, cancelBroadcast, broadcastStats, deleteBroadcast }, [api]);
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [composer, setComposer] = useState(null); // { id?, form }
  const [stats, setStats] = useState(null);

  const load = useCallback(async () => {
    setError("");
    try { setList((await io.listBroadcasts()).broadcasts || []); } catch (err) { setError(errText(err, t)); }
  }, [io, t]);
  useEffect(() => { load(); }, [load]);

  const cancel = async (b) => {
    const live = b.type === "maintenance" && b.status === "sent";
    if (!(await confirmAction({ title: live ? t("broadcasts.cancel_confirm.end_title") : t("broadcasts.cancel_confirm.cancel_title"), description: live ? t("broadcasts.cancel_confirm.end_description") : t("broadcasts.cancel_confirm.cancel_description"), confirmText: live ? t("broadcasts.cancel_confirm.end_confirm") : t("broadcasts.cancel_confirm.cancel_confirm"), tone: "danger" }))) return;
    try { await io.cancelBroadcast(b.id); toast.success(live ? t("broadcasts.cancel_confirm.ended") : t("broadcasts.cancel_confirm.cancelled")); load(); } catch (err) { toast.error(errText(err, t)); }
  };
  const remove = async (b) => {
    if (!(await confirmAction({ title: t("broadcasts.delete_confirm.title"), description: t("broadcasts.delete_confirm.description", { title: b.title }), confirmText: t("broadcasts.delete_confirm.confirm"), tone: "danger" }))) return;
    try { await io.deleteBroadcast(b.id); setList((l) => l.filter((x) => x.id !== b.id)); } catch (err) { toast.error(errText(err, t)); }
  };
  const openStats = async (b) => {
    try { setStats(await io.broadcastStats(b.id)); } catch (err) { toast.error(errText(err, t)); }
  };

  if (error) return <div className="panel"><LoadError message={error} onRetry={load} /></div>;
  if (!list) return (
    <Section title={t("broadcasts.title")} description={t("broadcasts.description")} flush>
      <SkeletonList rows={4} avatar={false} className="border-t border-line" label={t("common:status.loading")} />
    </Section>
  );

  return (
    <div className="space-y-4">
      <Section
        title={t("broadcasts.title")}
        description={t("broadcasts.description")}
        actions={<Button type="button" onClick={() => setComposer({ form: emptyBroadcast() })}><Plus aria-hidden="true" /> {t("broadcasts.new")}</Button>}
        flush
      >
        {list.length === 0 ? (
          <EmptyState icon={Megaphone} title={t("broadcasts.empty.title")} body={t("broadcasts.empty.body")} compact />
        ) : (
          <ul className="divide-y divide-line border-t border-line" aria-label={t("broadcasts.list_label")}>
            {list.map((b) => {
              const st = BROADCAST_STATUS[b.status] || { label: b.status, tone: "neutral" };
              const stLabel = t(`broadcasts.status.${b.status}`, { defaultValue: st.label });
              return (
                <li key={b.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
                      {b.title}
                      <StatusPill tone={st.tone}>{stLabel}</StatusPill>
                      <StatusPill tone="neutral" dot={false}>{typeLabel(t, b.type)}</StatusPill>
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">
                      {audienceText(t, b.audience)} · {channelList(t, b.channels) || t("broadcasts.banner_only")}
                      {b.status === "scheduled" && b.send_at ? t("broadcasts.sends_at", { date: fmt(b.send_at) }) : ""}
                      {b.sent_at ? t("broadcasts.sent_at", { date: fmt(b.sent_at), stats: statsText(t, b.stats) }) : ""}
                      {b.type === "maintenance" && b.starts_at ? t("broadcasts.window", { start: fmt(b.starts_at), end: fmt(b.ends_at) }) : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {["draft", "scheduled"].includes(b.status) && <Button type="button" size="sm" variant="ghost" onClick={() => setComposer({ id: b.id, form: broadcastToForm(b) })}><Pencil aria-hidden="true" /> {t("broadcasts.actions.edit")}</Button>}
                    {b.status === "sent" && <Button type="button" size="sm" variant="ghost" onClick={() => openStats(b)}><BarChart3 aria-hidden="true" /> {t("broadcasts.actions.statistics")}</Button>}
                    {(b.status === "scheduled" || (b.type === "maintenance" && b.status === "sent" && Date.parse(b.ends_at) > Date.now())) && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => cancel(b)}><XCircle aria-hidden="true" /> {b.status === "sent" ? t("broadcasts.actions.end") : t("broadcasts.actions.cancel")}</Button>
                    )}
                    {b.status === "draft" && <Button type="button" size="sm" variant="ghost" aria-label={t("broadcasts.actions.delete_label", { title: b.title })} onClick={() => remove(b)}><Trash2 aria-hidden="true" /></Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      {composer && <Composer key={composer.id || "new"} io={io} initial={composer} onClose={() => setComposer(null)} onDone={() => { setComposer(null); load(); }} />}
      {stats && <StatsDialog stats={stats} onClose={() => setStats(null)} />}
    </div>
  );
}

function Composer({ io, initial, onClose, onDone }) {
  const { t } = useTranslation("platform");
  const [form, setForm] = useState(initial.form);
  const [id, setId] = useState(initial.id || null);
  const [errors, setErrors] = useState([]);
  const [busy, setBusy] = useState("");
  const [reach, setReach] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setAud = (patch) => { setReach(null); setForm((f) => ({ ...f, audience: { ...f.audience, ...patch } })); };
  const setOpt = (patch) => setForm((f) => ({ ...f, options: { ...f.options, ...patch } }));
  const maintenance = form.type === "maintenance";

  const check = () => {
    const found = broadcastErrors(form);
    setErrors(found);
    return !found.length;
  };
  const save = async () => {
    const payload = broadcastPayload(form);
    const r = id ? await io.updateBroadcast(id, payload) : await io.createBroadcast(payload);
    setId(r.broadcast.id);
    return r.broadcast;
  };
  const run = async (what, fn) => {
    if (!check()) return;
    setBusy(what);
    try { await fn(); } catch (err) { setErrors(err?.details?.errors || [errText(err, t)]); } finally { setBusy(""); }
  };

  const countAudience = () => run("audience", async () => setReach(await io.previewAudience(broadcastPayload(form).audience)));
  const saveDraft = () => run("save", async () => { await save(); toast.success(t("broadcasts.toasts.draft_saved")); onDone(); });
  const sendTest = () => run("test", async () => {
    const b = await save();
    const r = await io.testBroadcast(b.id);
    const bad = (r.sent || []).filter((x) => x.status !== "sent");
    const item = (x) => {
      const vals = { channel: channelLabel(t, x.channel), status: t(`broadcasts.toasts.test_status.${x.status}`, { defaultValue: x.status }), error: x.error };
      return x.error ? t("broadcasts.toasts.test_item_error", vals) : t("broadcasts.toasts.test_item", vals);
    };
    if (bad.length) toast.error(t("broadcasts.toasts.test_failed", { details: bad.map(item).join("; ") }));
    else toast.success(t("broadcasts.toasts.test_sent"));
  });
  const send = () => run("send", async () => {
    const later = form.schedule === "later";
    const n = reach?.count ?? (await io.previewAudience(broadcastPayload(form).audience)).count;
    const ok = await confirmAction({
      title: later ? t("broadcasts.send_confirm.schedule_title") : t("broadcasts.send_confirm.send_title"),
      description: t(later ? "broadcasts.send_confirm.later" : "broadcasts.send_confirm.now", { count: n, date: later ? fmt(form.send_at) : undefined, audience: audienceText(t, form.audience), channels: channelList(t, form.channels) || t("broadcasts.banner_only_lower") }),
      confirmText: later ? t("broadcasts.send_confirm.schedule") : t("broadcasts.send_confirm.send_now"),
    });
    if (!ok) return;
    const b = await save();
    const r = await io.sendBroadcast(b.id);
    toast.success(r.scheduled ? t("broadcasts.toasts.scheduled") : t("broadcasts.toasts.sent", { count: r.recipients }));
    onDone();
  });

  const channelBox = (c) => (
    <label key={c} className="flex items-center gap-1.5 text-[13px] text-ink-2">
      <input type="checkbox" checked={form.channels.includes(c)} onChange={(e) => set({ channels: e.target.checked ? [...form.channels, c] : form.channels.filter((x) => x !== c) })} />
      {channelLabel(t, c)}
    </label>
  );

  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="xl" title={id ? t("broadcasts.composer.edit_title") : t("broadcasts.composer.new_title")} hideFooter
      description={t("broadcasts.composer.description")}>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          {errors.length > 0 && (
            <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
              <ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("broadcasts.composer.type")}</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {BROADCAST_TYPES.map((bt) => (
                <label key={bt.id} className={`cursor-pointer rounded-md border px-3 py-2 text-[13px] ${form.type === bt.id ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-2"}`}>
                  <input type="radio" name="bc-type" className="sr-only" checked={form.type === bt.id} onChange={() => set({ type: bt.id })} />
                  <span className="font-medium">{t(`broadcasts.types.${bt.id}.label`, { defaultValue: bt.label })}</span>
                  <span className="mt-0.5 block text-[12px] text-ink-3">{t(`broadcasts.types.${bt.id}.hint`, { defaultValue: bt.hint })}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label={t("broadcasts.composer.title")} required><Input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={150} /></Field>
          <Field label={t("broadcasts.composer.message")} required><Textarea rows={5} value={form.body} onChange={(e) => set({ body: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("broadcasts.composer.button_text")}><Input value={form.cta_label} onChange={(e) => set({ cta_label: e.target.value })} placeholder={t("broadcasts.composer.button_text_placeholder")} /></Field>
            <Field label={t("broadcasts.composer.button_link")} hint={t("broadcasts.composer.button_link_hint")}><Input value={form.cta_url} onChange={(e) => set({ cta_url: e.target.value })} /></Field>
          </div>
          {maintenance && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("broadcasts.composer.maintenance_starts")} required><Input type="datetime-local" value={toLocalInput(form.starts_at)} onChange={(e) => set({ starts_at: fromLocalInput(e.target.value) })} /></Field>
              <Field label={t("broadcasts.composer.maintenance_ends")} required><Input type="datetime-local" value={toLocalInput(form.ends_at)} onChange={(e) => set({ ends_at: fromLocalInput(e.target.value) })} /></Field>
              <p className="text-[12px] text-ink-3 sm:col-span-2">{t("broadcasts.composer.maintenance_note")}</p>
            </div>
          )}

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">{t("broadcasts.composer.audience")}</legend>
            <div className="flex flex-wrap gap-3">
              {ROLE_OPTIONS.map((r) => (
                <label key={r.id} className="flex items-center gap-1.5 text-[13px] text-ink-2">
                  <input type="checkbox" checked={form.audience.roles.includes(r.id)} onChange={(e) => setAud({ roles: e.target.checked ? [...form.audience.roles, r.id] : form.audience.roles.filter((x) => x !== r.id) })} />
                  {t(`broadcasts.roles.${r.id}`, { defaultValue: r.label })}
                </label>
              ))}
            </div>
            <p className="-mt-1 text-[12px] text-ink-3">{t("broadcasts.composer.no_role")}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("broadcasts.composer.agencies")} hint={t("broadcasts.composer.agencies_hint")}><Input value={form.audience.agency_ids.join(", ")} onChange={(e) => setAud({ agency_ids: idList(e.target.value) })} /></Field>
              <Field label={t("broadcasts.composer.sub_accounts")} hint={t("broadcasts.composer.sub_accounts_hint")}><Input value={form.audience.sub_account_ids.join(", ")} onChange={(e) => setAud({ sub_account_ids: idList(e.target.value) })} /></Field>
            </div>
            <Field label={t("broadcasts.composer.plan_status")}>
              <NativeSelect value={form.audience.trial_status} onChange={(e) => setAud({ trial_status: e.target.value })}>
                {PLAN_STATUS_OPTIONS.map((o) => <option key={o.id} value={o.id}>{t(`broadcasts.plan_status.${o.id}`, { defaultValue: o.label })}</option>)}
              </NativeSelect>
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" disabled={busy === "audience"} onClick={countAudience}><Users aria-hidden="true" /> {t("broadcasts.composer.check_audience")}</Button>
              {reach && <span className="text-[13px] text-ink-2" data-testid="audience-count">{reach.sample?.length ? t("broadcasts.composer.reach_sample", { count: reach.count, sample: reach.sample.slice(0, 3).map((p) => p.name || p.email).join(", ") }) : t("broadcasts.composer.reach", { count: reach.count })}</span>}
            </div>
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">{t("broadcasts.composer.channels")}</legend>
            <div className="flex flex-wrap gap-4">{CHANNEL_ORDER.map(channelBox)}</div>
            {form.channels.includes("email") && <Field label={t("broadcasts.composer.email_subject")}><Input value={form.options.email_subject} onChange={(e) => setOpt({ email_subject: e.target.value })} placeholder={t("broadcasts.composer.email_subject_placeholder")} /></Field>}
            {form.channels.includes("popup") && (
              <Field label={t("broadcasts.composer.popup_mode")}>
                <NativeSelect value={form.options.popup_mode} onChange={(e) => setOpt({ popup_mode: e.target.value })}>
                  <option value="once">{t("broadcasts.composer.popup_once")}</option><option value="until_dismissed">{t("broadcasts.composer.popup_until_dismissed")}</option>
                </NativeSelect>
              </Field>
            )}
            {form.channels.includes("highlight") && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("broadcasts.composer.highlight_as")}>
                  <NativeSelect value={form.options.highlight_style} onChange={(e) => setOpt({ highlight_style: e.target.value })}>
                    <option value="banner">{t("broadcasts.composer.highlight_banner")}</option><option value="menu">{t("broadcasts.composer.highlight_menu")}</option>
                  </NativeSelect>
                </Field>
                {form.options.highlight_style === "menu" && <Field label={t("broadcasts.composer.menu_path")} hint={t("broadcasts.composer.menu_path_hint")}><Input value={form.options.menu_path} onChange={(e) => setOpt({ menu_path: e.target.value })} /></Field>}
              </div>
            )}
            {form.type !== "maintenance" && form.channels.includes("email") && <p className="text-[12px] text-ink-3">{t(`broadcasts.unsubscribe_note.${form.type}`)}</p>}
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("broadcasts.composer.when")}</legend>
            <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
              <label className="flex items-center gap-1.5"><input type="radio" name="bc-when" checked={form.schedule === "now"} onChange={() => set({ schedule: "now" })} /> {t("broadcasts.composer.send_now")}</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="bc-when" checked={form.schedule === "later"} onChange={() => set({ schedule: "later" })} /> {t("broadcasts.composer.schedule_later")}</label>
            </div>
            {form.schedule === "later" && <Field label={t("broadcasts.composer.send_at")}><Input type="datetime-local" value={toLocalInput(form.send_at)} onChange={(e) => set({ send_at: fromLocalInput(e.target.value) })} /></Field>}
          </fieldset>
        </div>

        <Preview form={form} />
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button type="button" variant="outline" onClick={onClose}>{t("broadcasts.composer.close")}</Button>
        <Button type="button" variant="outline" className="ml-auto" disabled={Boolean(busy)} onClick={saveDraft}>{t("broadcasts.composer.save_draft")}</Button>
        <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={sendTest}><Send aria-hidden="true" /> {t("broadcasts.composer.send_test")}</Button>
        <Button type="button" disabled={Boolean(busy)} onClick={send}>{form.schedule === "later" ? t("broadcasts.composer.schedule") : t("broadcasts.composer.send_now_button")}</Button>
      </div>
    </FormDialog>
  );
}

function Preview({ form }) {
  const { t } = useTranslation("platform");
  const title = form.title || t("broadcasts.preview.title");
  const body = form.body || t("broadcasts.preview.message");
  const shown = form.channels.length ? form.channels : form.type === "maintenance" ? [] : ["in_app"];
  return (
    <aside aria-label={t("broadcasts.preview.label")} className="space-y-3">
      <p className="text-[12.5px] font-medium text-ink-2">{t("broadcasts.preview.label")}</p>
      {form.type === "maintenance" && (
        <div className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">{t("broadcasts.preview.maintenance", { title })}</div>
      )}
      {shown.includes("highlight") && (
        <div className="rounded-md border border-primary/25 bg-primary/10 px-3 py-2 text-[12px] text-blue-200">
          <span className="font-medium text-ink">{title}</span> {form.cta_label ? <span className="ml-1 text-blue-300">{form.cta_label}</span> : null}
        </div>
      )}
      {(shown.includes("popup") || shown.includes("in_app")) && (
        <div className="rounded-lg border border-line bg-surface-2 p-3">
          <p className="text-[13px] font-semibold text-ink">{title}</p>
          <p className="mt-1 whitespace-pre-line text-[12.5px] text-ink-3">{body}</p>
          {form.cta_label && <span className="mt-2 inline-block rounded-md bg-primary px-2.5 py-1 text-[12px] text-white">{form.cta_label}</span>}
        </div>
      )}
      {shown.includes("email") && (
        <div className="rounded-lg border border-line bg-white p-3 text-[12px] text-gray-700">
          <p className="font-semibold text-gray-900">{form.options.email_subject || form.title || t("broadcasts.preview.subject")}</p>
          <p className="mt-1 whitespace-pre-line">{body}</p>
          {form.type !== "maintenance" && <p className="mt-2 text-[11px] text-gray-500 underline">{t("broadcasts.preview.unsubscribe")}</p>}
        </div>
      )}
    </aside>
  );
}

function StatsDialog({ stats, onClose }) {
  const { t } = useTranslation("platform");
  const cols = ["total", "queued", "sent", "read", "failed", "skipped", "clicked"];
  const label = (c) => t(`broadcasts.stats.cols.${c}`, { defaultValue: STATUS_LABELS[c] || c });
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title={t("broadcasts.stats.title", { title: stats.broadcast.title })} hideFooter description={statsText(t, stats.total)}>
      <table className="w-full text-[12.5px]">
        <thead><tr className="text-left text-ink-3"><th className="py-1.5 font-medium">{t("broadcasts.stats.channel")}</th>{cols.map((c) => <th key={c} className="py-1.5 text-right font-medium">{label(c)}</th>)}</tr></thead>
        <tbody>
          {stats.channels.map((r) => (
            <tr key={r.channel} className="border-t border-line text-ink-2"><td className="py-1.5">{channelLabel(t, r.channel)}</td>{cols.map((c) => <td key={c} className="py-1.5 text-right tabular-nums">{r[c]}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-[12px] text-ink-3">{t("broadcasts.stats.note")}</p>
    </FormDialog>
  );
}
