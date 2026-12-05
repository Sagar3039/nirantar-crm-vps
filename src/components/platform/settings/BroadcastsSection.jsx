import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, Megaphone, Pencil, Plus, Send, Trash2, Users, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, Field, FormDialog, NativeSelect, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { LoadError, LoadingRows } from "./parts";
import {
  BROADCAST_STATUS, BROADCAST_TYPES, CHANNEL_LABELS, CHANNEL_ORDER, PLAN_STATUS_OPTIONS, ROLE_OPTIONS, STATUS_LABELS, audienceLabel, broadcastErrors,
  broadcastPayload, broadcastToForm, emptyBroadcast, fromLocalInput, idList, statsLine, toLocalInput,
} from "@/lib/platformEventsModel";
import {
  broadcastStats, cancelBroadcast, createBroadcast, deleteBroadcast, listBroadcasts, previewAudience, sendBroadcast, testBroadcast, updateBroadcast,
} from "@/lib/platformEventsApi";

const errText = (err) => err?.details?.errors?.join(" ") || err?.message || "Something went wrong. Try again.";
const typeLabel = (id) => BROADCAST_TYPES.find((t) => t.id === id)?.label || id;
const fmt = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/**
 * Platform Settings > Broadcasts: announcements from the platform to its users (maintenance notice, offer, new
 * feature, newsletter). The composer picks the audience (everyone, agencies, sub-accounts, roles, plan status), the
 * channels, now or a scheduled time; shows a preview and how many people it reaches; sends a test to you first.
 */
export default function BroadcastsSection({ api = null }) {
  const io = useMemo(() => api || { listBroadcasts, createBroadcast, updateBroadcast, previewAudience, testBroadcast, sendBroadcast, cancelBroadcast, broadcastStats, deleteBroadcast }, [api]);
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  const [composer, setComposer] = useState(null); // { id?, form }
  const [stats, setStats] = useState(null);

  const load = useCallback(async () => {
    setError("");
    try { setList((await io.listBroadcasts()).broadcasts || []); } catch (err) { setError(errText(err)); }
  }, [io]);
  useEffect(() => { load(); }, [load]);

  const cancel = async (b) => {
    const live = b.type === "maintenance" && b.status === "sent";
    if (!(await confirmAction({ title: live ? "End this maintenance notice?" : "Cancel this broadcast?", description: live ? "The banner disappears for everyone, and pop-ups / banners not seen yet are withdrawn." : "Nothing is sent. You can't undo this.", confirmText: live ? "End Notice" : "Cancel Broadcast", tone: "danger" }))) return;
    try { await io.cancelBroadcast(b.id); toast.success(live ? "Maintenance notice ended." : "Broadcast cancelled."); load(); } catch (err) { toast.error(errText(err)); }
  };
  const remove = async (b) => {
    if (!(await confirmAction({ title: "Delete this draft?", description: `"${b.title}" is deleted.`, confirmText: "Delete Draft", tone: "danger" }))) return;
    try { await io.deleteBroadcast(b.id); setList((l) => l.filter((x) => x.id !== b.id)); } catch (err) { toast.error(errText(err)); }
  };
  const openStats = async (b) => {
    try { setStats(await io.broadcastStats(b.id)); } catch (err) { toast.error(errText(err)); }
  };

  if (error) return <div className="panel"><LoadError message={error} onRetry={load} /></div>;
  if (!list) return <div className="panel"><LoadingRows /></div>;

  return (
    <div className="space-y-4">
      <Section
        title="Broadcasts"
        description="Announce maintenance, offers, new features and newsletters to your users by email, in-app notification, pop-up or banner."
        actions={<Button type="button" onClick={() => setComposer({ form: emptyBroadcast() })}><Plus aria-hidden="true" /> New Broadcast</Button>}
        flush
      >
        {list.length === 0 ? (
          <EmptyState icon={Megaphone} title="No broadcasts yet" body="Create one to tell your users about maintenance, an offer or a new feature." compact />
        ) : (
          <ul className="divide-y divide-line border-t border-line" aria-label="Broadcasts">
            {list.map((b) => {
              const st = BROADCAST_STATUS[b.status] || { label: b.status, tone: "neutral" };
              return (
                <li key={b.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
                      {b.title}
                      <StatusPill tone={st.tone}>{st.label}</StatusPill>
                      <StatusPill tone="neutral" dot={false}>{typeLabel(b.type)}</StatusPill>
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">
                      {audienceLabel(b.audience)} · {b.channels.map((c) => CHANNEL_LABELS[c]).join(", ") || "Banner only"}
                      {b.status === "scheduled" && b.send_at ? ` · Sends ${fmt(b.send_at)}` : ""}
                      {b.sent_at ? ` · Sent ${fmt(b.sent_at)} · ${statsLine(b.stats)}` : ""}
                      {b.type === "maintenance" && b.starts_at ? ` · Window ${fmt(b.starts_at)} – ${fmt(b.ends_at)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    {["draft", "scheduled"].includes(b.status) && <Button type="button" size="sm" variant="ghost" onClick={() => setComposer({ id: b.id, form: broadcastToForm(b) })}><Pencil aria-hidden="true" /> Edit</Button>}
                    {b.status === "sent" && <Button type="button" size="sm" variant="ghost" onClick={() => openStats(b)}><BarChart3 aria-hidden="true" /> Statistics</Button>}
                    {(b.status === "scheduled" || (b.type === "maintenance" && b.status === "sent" && Date.parse(b.ends_at) > Date.now())) && (
                      <Button type="button" size="sm" variant="ghost" onClick={() => cancel(b)}><XCircle aria-hidden="true" /> {b.status === "sent" ? "End" : "Cancel"}</Button>
                    )}
                    {b.status === "draft" && <Button type="button" size="sm" variant="ghost" aria-label={`Delete ${b.title}`} onClick={() => remove(b)}><Trash2 aria-hidden="true" /></Button>}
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
    try { await fn(); } catch (err) { setErrors(err?.details?.errors || [errText(err)]); } finally { setBusy(""); }
  };

  const countAudience = () => run("audience", async () => setReach(await io.previewAudience(broadcastPayload(form).audience)));
  const saveDraft = () => run("save", async () => { await save(); toast.success("Draft saved."); onDone(); });
  const sendTest = () => run("test", async () => {
    const b = await save();
    const r = await io.testBroadcast(b.id);
    const bad = (r.sent || []).filter((x) => x.status !== "sent");
    if (bad.length) toast.error(`Test: ${bad.map((x) => `${CHANNEL_LABELS[x.channel]} ${x.status}${x.error ? ` (${x.error})` : ""}`).join("; ")}`);
    else toast.success("Test sent to you. Pop-ups and banners show on your next page load.");
  });
  const send = () => run("send", async () => {
    const later = form.schedule === "later";
    const n = reach?.count ?? (await io.previewAudience(broadcastPayload(form).audience)).count;
    const ok = await confirmAction({
      title: later ? "Schedule this broadcast?" : "Send this broadcast now?",
      description: `${later ? `On ${fmt(form.send_at)}, it` : "It"} goes to ${n} ${n === 1 ? "person" : "people"} (${audienceLabel(form.audience)}) by ${form.channels.map((c) => CHANNEL_LABELS[c]).join(", ") || "banner only"}.`,
      confirmText: later ? "Schedule" : "Send Now",
    });
    if (!ok) return;
    const b = await save();
    const r = await io.sendBroadcast(b.id);
    toast.success(r.scheduled ? "Broadcast scheduled." : `Broadcast sent to ${r.recipients} ${r.recipients === 1 ? "person" : "people"}.`);
    onDone();
  });

  const channelBox = (c) => (
    <label key={c} className="flex items-center gap-1.5 text-[13px] text-ink-2">
      <input type="checkbox" checked={form.channels.includes(c)} onChange={(e) => set({ channels: e.target.checked ? [...form.channels, c] : form.channels.filter((x) => x !== c) })} />
      {CHANNEL_LABELS[c]}
    </label>
  );

  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="xl" title={id ? "Edit Broadcast" : "New Broadcast"} hideFooter
      description="Write it, choose who gets it and how, then send a test to yourself before you send it.">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4">
          {errors.length > 0 && (
            <div role="alert" className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
              <ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
            </div>
          )}
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">Type</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {BROADCAST_TYPES.map((t) => (
                <label key={t.id} className={`cursor-pointer rounded-md border px-3 py-2 text-[13px] ${form.type === t.id ? "border-primary/50 bg-primary/10 text-ink" : "border-line text-ink-2"}`}>
                  <input type="radio" name="bc-type" className="sr-only" checked={form.type === t.id} onChange={() => set({ type: t.id })} />
                  <span className="font-medium">{t.label}</span>
                  <span className="mt-0.5 block text-[12px] text-ink-3">{t.hint}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field label="Title" required><Input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={150} /></Field>
          <Field label="Message" required><Textarea rows={5} value={form.body} onChange={(e) => set({ body: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Button text"><Input value={form.cta_label} onChange={(e) => set({ cta_label: e.target.value })} placeholder="Learn more" /></Field>
            <Field label="Button link" hint="An app path (/...) or an https:// address."><Input value={form.cta_url} onChange={(e) => set({ cta_url: e.target.value })} /></Field>
          </div>
          {maintenance && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Maintenance starts" required><Input type="datetime-local" value={toLocalInput(form.starts_at)} onChange={(e) => set({ starts_at: fromLocalInput(e.target.value) })} /></Field>
              <Field label="Maintenance ends" required><Input type="datetime-local" value={toLocalInput(form.ends_at)} onChange={(e) => set({ ends_at: fromLocalInput(e.target.value) })} /></Field>
              <p className="text-[12px] text-ink-3 sm:col-span-2">Everyone sees a banner from the moment it is sent until the maintenance ends, including on the sign-in page.</p>
            </div>
          )}

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">Audience</legend>
            <div className="flex flex-wrap gap-3">
              {ROLE_OPTIONS.map((r) => (
                <label key={r.id} className="flex items-center gap-1.5 text-[13px] text-ink-2">
                  <input type="checkbox" checked={form.audience.roles.includes(r.id)} onChange={(e) => setAud({ roles: e.target.checked ? [...form.audience.roles, r.id] : form.audience.roles.filter((x) => x !== r.id) })} />
                  {r.label}
                </label>
              ))}
            </div>
            <p className="-mt-1 text-[12px] text-ink-3">No role ticked = everyone.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Agencies" hint="Agency IDs, comma separated. Empty = all."><Input value={form.audience.agency_ids.join(", ")} onChange={(e) => setAud({ agency_ids: idList(e.target.value) })} /></Field>
              <Field label="Sub-accounts" hint="Sub-account IDs, comma separated. Empty = all."><Input value={form.audience.sub_account_ids.join(", ")} onChange={(e) => setAud({ sub_account_ids: idList(e.target.value) })} /></Field>
            </div>
            <Field label="Plan status">
              <NativeSelect value={form.audience.trial_status} onChange={(e) => setAud({ trial_status: e.target.value })}>
                {PLAN_STATUS_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </NativeSelect>
            </Field>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="outline" size="sm" disabled={busy === "audience"} onClick={countAudience}><Users aria-hidden="true" /> Check Audience</Button>
              {reach && <span className="text-[13px] text-ink-2" data-testid="audience-count">{reach.count} {reach.count === 1 ? "person" : "people"} will get it{reach.sample?.length ? `, e.g. ${reach.sample.slice(0, 3).map((p) => p.name || p.email).join(", ")}` : ""}.</span>}
            </div>
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2">Channels</legend>
            <div className="flex flex-wrap gap-4">{CHANNEL_ORDER.map(channelBox)}</div>
            {form.channels.includes("email") && <Field label="Email subject"><Input value={form.options.email_subject} onChange={(e) => setOpt({ email_subject: e.target.value })} placeholder="Same as the title" /></Field>}
            {form.channels.includes("popup") && (
              <Field label="Show the pop-up">
                <NativeSelect value={form.options.popup_mode} onChange={(e) => setOpt({ popup_mode: e.target.value })}>
                  <option value="once">Once</option><option value="until_dismissed">On every page load until dismissed</option>
                </NativeSelect>
              </Field>
            )}
            {form.channels.includes("highlight") && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Highlight as">
                  <NativeSelect value={form.options.highlight_style} onChange={(e) => setOpt({ highlight_style: e.target.value })}>
                    <option value="banner">A banner at the top of the app</option><option value="menu">A highlighted menu item</option>
                  </NativeSelect>
                </Field>
                {form.options.highlight_style === "menu" && <Field label="Menu path" hint="e.g. /conversations"><Input value={form.options.menu_path} onChange={(e) => setOpt({ menu_path: e.target.value })} /></Field>}
              </div>
            )}
            {form.type !== "maintenance" && form.channels.includes("email") && <p className="text-[12px] text-ink-3">Every email has an unsubscribe link for {typeLabel(form.type).toLowerCase()}s.</p>}
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">When</legend>
            <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
              <label className="flex items-center gap-1.5"><input type="radio" name="bc-when" checked={form.schedule === "now"} onChange={() => set({ schedule: "now" })} /> Send now</label>
              <label className="flex items-center gap-1.5"><input type="radio" name="bc-when" checked={form.schedule === "later"} onChange={() => set({ schedule: "later" })} /> Schedule for later</label>
            </div>
            {form.schedule === "later" && <Field label="Send at"><Input type="datetime-local" value={toLocalInput(form.send_at)} onChange={(e) => set({ send_at: fromLocalInput(e.target.value) })} /></Field>}
          </fieldset>
        </div>

        <Preview form={form} />
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button type="button" variant="outline" onClick={onClose}>Close</Button>
        <Button type="button" variant="outline" className="ml-auto" disabled={Boolean(busy)} onClick={saveDraft}>Save Draft</Button>
        <Button type="button" variant="outline" disabled={Boolean(busy)} onClick={sendTest}><Send aria-hidden="true" /> Send Test to Me</Button>
        <Button type="button" disabled={Boolean(busy)} onClick={send}>{form.schedule === "later" ? "Schedule" : "Send Now"}</Button>
      </div>
    </FormDialog>
  );
}

function Preview({ form }) {
  const shown = form.channels.length ? form.channels : form.type === "maintenance" ? [] : ["in_app"];
  return (
    <aside aria-label="Preview" className="space-y-3">
      <p className="text-[12.5px] font-medium text-ink-2">Preview</p>
      {form.type === "maintenance" && (
        <div className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-200">Scheduled maintenance: {form.title || "Title"}.</div>
      )}
      {shown.includes("highlight") && (
        <div className="rounded-md border border-primary/25 bg-primary/10 px-3 py-2 text-[12px] text-blue-200">
          <span className="font-medium text-ink">{form.title || "Title"}</span> {form.cta_label ? <span className="ml-1 text-blue-300">{form.cta_label}</span> : null}
        </div>
      )}
      {(shown.includes("popup") || shown.includes("in_app")) && (
        <div className="rounded-lg border border-line bg-surface-2 p-3">
          <p className="text-[13px] font-semibold text-ink">{form.title || "Title"}</p>
          <p className="mt-1 whitespace-pre-line text-[12.5px] text-ink-3">{form.body || "Your message"}</p>
          {form.cta_label && <span className="mt-2 inline-block rounded-md bg-primary px-2.5 py-1 text-[12px] text-white">{form.cta_label}</span>}
        </div>
      )}
      {shown.includes("email") && (
        <div className="rounded-lg border border-line bg-white p-3 text-[12px] text-gray-700">
          <p className="font-semibold text-gray-900">{form.options.email_subject || form.title || "Subject"}</p>
          <p className="mt-1 whitespace-pre-line">{form.body || "Your message"}</p>
          {form.type !== "maintenance" && <p className="mt-2 text-[11px] text-gray-500 underline">Unsubscribe</p>}
        </div>
      )}
    </aside>
  );
}

function StatsDialog({ stats, onClose }) {
  const cols = ["total", "queued", "sent", "read", "failed", "skipped", "clicked"];
  const label = { total: "People", queued: STATUS_LABELS.queued, sent: STATUS_LABELS.sent, read: STATUS_LABELS.read, failed: STATUS_LABELS.failed, skipped: STATUS_LABELS.skipped, clicked: "Clicked" };
  return (
    <FormDialog open onOpenChange={(o) => { if (!o) onClose(); }} size="lg" title={`Statistics: ${stats.broadcast.title}`} hideFooter description={statsLine(stats.total)}>
      <table className="w-full text-[12.5px]">
        <thead><tr className="text-left text-ink-3"><th className="py-1.5 font-medium">Channel</th>{cols.map((c) => <th key={c} className="py-1.5 text-right font-medium">{label[c]}</th>)}</tr></thead>
        <tbody>
          {stats.channels.map((r) => (
            <tr key={r.channel} className="border-t border-line text-ink-2"><td className="py-1.5">{CHANNEL_LABELS[r.channel]}</td>{cols.map((c) => <td key={c} className="py-1.5 text-right tabular-nums">{r[c]}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <p className="mt-3 text-[12px] text-ink-3">Read: emails opened, bell items read, pop-ups and banners seen. Skipped: turned off in the person's preferences, unsubscribed, or cancelled.</p>
    </FormDialog>
  );
}
