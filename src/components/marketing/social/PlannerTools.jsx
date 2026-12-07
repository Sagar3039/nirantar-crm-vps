/**
 * The four "Everything you need to manage social" tools plus the client invite:
 *   BulkCsvDialog     template download, accounts, file, validation report (row by row), import of the valid rows
 *   EvergreenDialog   categories: accounts, time slots per weekday (sub-account time zone), recycle; library posts
 *   RssDialog         feeds: address, accounts, drafts or auto-schedule, caption template, image, check now
 *   InviteDialog      "Send social connect invite": an expiring link for the client, list + revoke
 * (Recurring Post lives in the composer's "Recurring" option.)
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, Upload, Plus, Trash2, Pencil, Copy, Check, RefreshCw, Rss, Layers, Link2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { FormDialog, Field, NativeSelect, EmptyState, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { AccountAvatar, NetworkGlyph } from "./NetworkIcon";
import { callPlanner } from "./socialApi";
import { parseCsv, validateCsvRows, csvTemplate, CSV_MAX_ROWS, normalizeSlots, nextSlotMs, formatWhen, zoneLabel, postTitle } from "./socialModel";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatDateTime } from "@/i18n/format";

const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** Weekday name, 0 = Sunday (2023-01-01 was a Sunday). */
const weekday = (i, weekdayStyle = "long") => formatDate(Date.UTC(2023, 0, 1 + i), { weekday: weekdayStyle, timeZone: "UTC" });

function download(name, text, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function AccountChecklist({ accounts, value, onChange, label }) {
  const { t } = useTranslation("marketing");
  const set = new Set(value);
  const toggle = (id) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onChange([...n]);
  };
  return (
    <fieldset>
      <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{label || t("social.detail.accounts")}</legend>
      {accounts.length ? (
        <div className="flex flex-wrap gap-2">
          {accounts.map((a) => (
            <button key={a.id} type="button" aria-pressed={set.has(a.id)} onClick={() => toggle(a.id)} className={cn("flex h-8 items-center gap-2 rounded-full border pl-1 pr-3 text-[12px] transition-colors", set.has(a.id) ? "border-primary bg-primary/10 text-ink" : "border-line bg-surface-2 text-ink-3 hover:text-ink")}>
              <AccountAvatar account={a} size={22} />
              <span className="max-w-[160px] truncate">{a.name}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-ink-3">{t("social.tools.connectFirst")}</p>
      )}
    </fieldset>
  );
}

// ---- Bulk CSV -----------------------------------------------------------------------------------

export function BulkCsvDialog({ open, onOpenChange, accountId, accounts, tz }) {
  const { t } = useTranslation("marketing");
  const [ids, setIds] = useState([]);
  const [table, setTable] = useState(null);
  const [fileName, setFileName] = useState("");
  const [mode, setMode] = useState("schedule");
  const [ttPrivacy, setTtPrivacy] = useState("");
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);
  const usable = accounts.filter((a) => a.status !== "needs_reconnect");
  const networks = [...new Set(usable.filter((a) => ids.includes(a.id)).map((a) => a.network))];
  const defaults = ttPrivacy ? { tiktok: { privacy: ttPrivacy } } : {};
  const report = useMemo(() => (table ? validateCsvRows(table, { tz, networks, defaults }) : null), [table, tz, networks.join(","), ttPrivacy]);

  const pick = async (file) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return toast.error(t("memberships.import.tooBig"));
    const text = await file.text();
    setFileName(file.name);
    setTable(parseCsv(text));
  };

  const submit = async () => {
    setSaving(true);
    try {
      const r = await callPlanner("bulk_import", { accountId, table, accountIds: ids, mode, importValid: true, defaults });
      toast.success(`${t(mode === "draft" ? "social.tools.bulk.savedN" : "social.tools.bulk.scheduledN", { count: r.created })}${r.errors.length ? t("social.tools.bulk.skipped", { count: r.errors.length }) : ""}.`);
      onOpenChange(false);
      setTable(null);
      setFileName("");
    } catch (err) {
      toast.error(err?.message || t("social.tools.bulk.failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title={t("social.features.bulk.title")} description={t("social.tools.bulk.body", { max: CSV_MAX_ROWS, zone: zoneLabel(tz), tz })} onSubmit={submit} submitText={report?.rows.length ? t("social.tools.bulk.importN", { count: report.rows.length }) : t("media.importUrl.confirm")} submitting={saving} submitDisabled={!report || !report.rows.length || !ids.length}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <p className="text-[12.5px] text-ink-3">{t("social.tools.bulk.columns")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => download("social-posts-template.csv", csvTemplate(tz))}><Download aria-hidden="true" />{t("social.tools.bulk.template")}</Button>
        </div>
        <AccountChecklist accounts={usable} value={ids} onChange={setIds} label={t("social.tools.bulk.everyRow")} />
        <div className="flex flex-wrap gap-4">
          <Field label={t("media.sourcesUi.importAs")}>
            <NativeSelect value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="schedule">{t("social.tools.scheduledPosts")}</option>
              <option value="draft">{t("social.tools.bulk.drafts")}</option>
            </NativeSelect>
          </Field>
          {networks.includes("tiktok") && (
            <Field label={t("social.tools.bulk.tiktok")} required>
              <NativeSelect value={ttPrivacy} onChange={(e) => setTtPrivacy(e.target.value)}>
                <option value="">{t("social.composer.choose")}</option>
                <option value="PUBLIC_TO_EVERYONE">{t("social.composer.ttPrivacy.PUBLIC_TO_EVERYONE")}</option>
                <option value="MUTUAL_FOLLOW_FRIENDS">{t("social.composer.ttPrivacy.MUTUAL_FOLLOW_FRIENDS")}</option>
                <option value="FOLLOWER_OF_CREATOR">{t("social.composer.ttPrivacy.FOLLOWER_OF_CREATOR")}</option>
                <option value="SELF_ONLY">{t("social.composer.ttPrivacy.SELF_ONLY")}</option>
              </NativeSelect>
            </Field>
          )}
        </div>
        <div>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}><Upload aria-hidden="true" />{fileName ? t("memberships.import.chooseAnother") : t("social.tools.bulk.chooseCsv")}</Button>
          {fileName && <span className="ml-3 text-[12.5px] text-ink-3">{fileName}</span>}
        </div>
        {report && (
          <div className="space-y-2" aria-live="polite">
            <p className="text-[13px] text-ink-2">
              <span className="font-semibold text-emerald-300">{t("social.tools.bulk.ready", { count: report.rows.length })}</span>
              {report.errors.length > 0 && <span className="font-semibold text-red-300"> · {t("social.tools.bulk.problems", { count: report.errors.length })}</span>}
              {report.warnings.length > 0 && <span className="text-amber-300"> · {t("social.tools.bulk.warnings", { count: report.warnings.length })}</span>}
              <span className="text-ink-3"> {t("social.tools.bulk.ofRows", { count: report.total })}</span>
            </p>
            {(report.errors.length > 0 || report.warnings.length > 0) && (
              <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line text-[12px]" aria-label={t("social.tools.bulk.report")}>
                {report.errors.map((e, i) => <li key={`e${i}`} className="flex gap-2 px-3 py-1.5 text-red-300"><span className="w-14 shrink-0 tabular-nums text-ink-3">{t("memberships.import.row", { line: e.line })}</span>{e.message}</li>)}
                {report.warnings.map((e, i) => <li key={`w${i}`} className="flex gap-2 px-3 py-1.5 text-amber-300"><span className="w-14 shrink-0 tabular-nums text-ink-3">{t("memberships.import.row", { line: e.line })}</span>{e.message}</li>)}
              </ul>
            )}
            {report.errors.length > 0 && report.rows.length > 0 && <p className="text-[12px] text-ink-3">{t("social.tools.bulk.skipHint")}</p>}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

// ---- Evergreen ----------------------------------------------------------------------------------

const blankCategory = () => ({ id: null, name: "", account_ids: [], slots: [{ day: 1, time: "10:00" }], recycle: true, active: true });

export function EvergreenDialog({ open, onOpenChange, accountId, accounts, categories, posts, tz, onAddPost }) {
  const { t } = useTranslation("marketing");
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const library = (cid) => posts.filter((p) => p.category_id === cid && ["queued", "used"].includes(p.status));

  const save = async () => {
    setSaving(true);
    try {
      await callPlanner("save_category", { accountId, category: { ...editing, slots: normalizeSlots(editing.slots) } });
      toast.success(t("social.tools.evergreen.saved"));
      setEditing(null);
    } catch (err) {
      toast.error(err?.message || t("social.tools.evergreen.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (c) => {
    if (!(await confirmAction({ title: t("social.tools.evergreen.deleteTitle", { name: c.name }), description: t("social.tools.evergreen.deleteBody"), confirmText: t("social.tools.evergreen.delete"), tone: "danger" }))) return;
    try {
      const r = await callPlanner("delete_category", { accountId, id: c.id });
      toast.success(t("social.tools.evergreen.deleted", { count: r.moved }));
    } catch (err) {
      toast.error(err?.message || t("social.tools.evergreen.deleteFailed"));
    }
  };

  if (editing) {
    const slots = editing.slots;
    const preview = nextSlotMs(normalizeSlots(slots), Date.now(), tz);
    return (
      <FormDialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o); }} size="lg" title={editing.id ? t("social.tools.evergreen.edit") : t("social.tools.evergreen.new")} description={t("social.tools.evergreen.editBody")} onSubmit={save} submitText={t("social.tools.evergreen.save")} submitting={saving} submitDisabled={!editing.name.trim() || !editing.account_ids.length || !slots.length} footerStart={<Button type="button" variant="ghost" onClick={() => setEditing(null)}>{t("common:actions.back")}</Button>}>
        <div className="space-y-4">
          <Field label={t("memberships.import.name")} required><Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t("social.tools.evergreen.namePlaceholder")} /></Field>
          <AccountChecklist accounts={accounts} value={editing.account_ids} onChange={(v) => setEditing({ ...editing, account_ids: v })} label={t("social.tools.evergreen.publishTo")} />
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("social.tools.evergreen.slots", { zone: zoneLabel(tz) })}</legend>
            <ul className="space-y-2">
              {slots.map((s, i) => (
                <li key={i} className="flex items-center gap-2">
                  <NativeSelect aria-label={t("social.tools.evergreen.weekday")} value={s.day} onChange={(e) => setEditing({ ...editing, slots: slots.map((x, j) => (j === i ? { ...x, day: Number(e.target.value) } : x)) })} className="w-40">
                    {DAYS.map((k) => <option key={k} value={k}>{weekday(k)}</option>)}
                  </NativeSelect>
                  <Input aria-label={t("social.composer.time")} type="time" value={s.time} onChange={(e) => setEditing({ ...editing, slots: slots.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)) })} className="w-32" />
                  <Button type="button" variant="ghost" size="icon" aria-label={t("social.tools.evergreen.removeSlot")} onClick={() => setEditing({ ...editing, slots: slots.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button>
                </li>
              ))}
            </ul>
            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setEditing({ ...editing, slots: [...slots, { day: 3, time: "18:00" }] })}><Plus aria-hidden="true" />{t("social.tools.evergreen.addSlot")}</Button>
            {preview && <p className="mt-2 text-[12px] text-ink-3">{t("social.tools.evergreen.nextSlot", { when: `${formatWhen(preview, tz)} ${zoneLabel(tz)}` })}</p>}
          </fieldset>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("social.tools.evergreen.recycle")}<Switch checked={editing.recycle} onCheckedChange={(v) => setEditing({ ...editing, recycle: v })} /></label>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("memberships.status.active")}<Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} /></label>
        </div>
      </FormDialog>
    );
  }

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title={t("social.planner.evergreen")} description={t("social.tools.evergreen.body")} hideFooter>
      <div className="space-y-3">
        <div className="flex justify-end"><Button type="button" size="sm" onClick={() => setEditing(blankCategory())}><Plus aria-hidden="true" />{t("social.tools.evergreen.newShort")}</Button></div>
        {categories.length ? (
          <ul className="space-y-2">
            {categories.map((c) => {
              const lib = library(c.id);
              return (
                <li key={c.id} className="rounded-lg border border-line bg-surface-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Layers aria-hidden="true" className="h-4 w-4 text-ink-3" />
                    <p className="text-[13.5px] font-semibold text-ink">{c.name}</p>
                    <StatusPill tone={c.active === false ? "neutral" : "green"}>{c.active === false ? t("social.tools.paused") : t("memberships.status.active")}</StatusPill>
                    <span className="flex items-center gap-1">{(c.networks || []).map((n) => <NetworkGlyph key={n} network={n} className="h-3.5 w-3.5" />)}</span>
                    <div className="ml-auto flex gap-1">
                      <Button type="button" size="sm" variant="outline" onClick={() => onAddPost(c.id)}><Plus aria-hidden="true" />{t("social.tools.evergreen.addPost")}</Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={t("social.tools.editOne", { name: c.name })} onClick={() => setEditing({ id: c.id, name: c.name, account_ids: c.account_ids || [], slots: c.slots || [], recycle: c.recycle !== false, active: c.active !== false })}><Pencil aria-hidden="true" /></Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={t("social.tools.deleteOne", { name: c.name })} onClick={() => remove(c)}><Trash2 aria-hidden="true" /></Button>
                    </div>
                  </div>
                  <p className="mt-1 text-[12px] text-ink-3">
                    {(c.slots || []).map((s) => `${weekday(s.day, "short")} ${s.time}`).join(", ")} ({zoneLabel(tz)}) · {t("social.tools.evergreen.inQueue", { count: lib.filter((p) => p.status === "queued").length })}
                    {c.next_slot_ms ? ` · ${t("social.tools.evergreen.next", { when: formatWhen(c.next_slot_ms, tz, { year: false }) })}` : ""}
                  </p>
                  {c.last_error && <p className="mt-1 flex items-center gap-1 text-[12px] text-amber-300"><TriangleAlert aria-hidden="true" className="h-3 w-3" />{c.last_error}</p>}
                  {lib.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {lib.slice(0, 6).map((p) => <li key={p.id} className="truncate text-[12px] text-ink-2">• {postTitle(p)}{p.publish_count ? <span className="text-ink-4"> {t("social.tools.evergreen.sent", { count: p.publish_count })}</span> : null}</li>)}
                      {lib.length > 6 && <li className="text-[12px] text-ink-3">{t("social.landing.more", { count: lib.length - 6 })}</li>}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState compact icon={Layers} title={t("social.tools.evergreen.none")} body={t("social.tools.evergreen.noneBody")} />
        )}
      </div>
    </FormDialog>
  );
}

// ---- RSS ----------------------------------------------------------------------------------------

const blankFeed = () => ({ id: null, name: "", url: "", account_ids: [], mode: "draft", template: "{{title}}\n\n{{link}}", include_image: true, delay_minutes: 15, max_per_poll: 3, active: true });

export function RssDialog({ open, onOpenChange, accountId, accounts, feeds, tz }) {
  const { t } = useTranslation("marketing");
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [polling, setPolling] = useState(null);

  const save = async () => {
    setSaving(true);
    try {
      await callPlanner("save_feed", { accountId, feed: editing });
      toast.success(t("social.tools.rss.saved"));
      setEditing(null);
    } catch (err) {
      toast.error(err?.message || t("social.tools.rss.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const poll = async (f) => {
    setPolling(f.id);
    try {
      const r = await callPlanner("poll_feed", { accountId, id: f.id });
      if (r.error) toast.error(r.error);
      else toast.success(r.created.length ? t("social.tools.rss.newPosts", { count: r.created.length }) : t("social.tools.rss.noNew"));
    } catch (err) {
      toast.error(err?.message || t("social.tools.rss.readFailed"));
    } finally {
      setPolling(null);
    }
  };
  const remove = async (f) => {
    if (!(await confirmAction({ title: t("social.tools.rss.deleteTitle", { name: f.name }), description: t("social.tools.rss.deleteBody"), confirmText: t("social.tools.rss.delete"), tone: "danger" }))) return;
    try {
      await callPlanner("delete_feed", { accountId, id: f.id });
      toast.success(t("social.tools.rss.deleted"));
    } catch (err) {
      toast.error(err?.message || t("social.tools.rss.deleteFailed"));
    }
  };

  if (editing) {
    return (
      <FormDialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o); }} size="lg" title={editing.id ? t("social.tools.rss.edit") : t("social.tools.rss.new")} description={t("social.tools.rss.editBody")} onSubmit={save} submitText={t("social.tools.rss.save")} submitting={saving} submitDisabled={!editing.url.trim() || !editing.account_ids.length} footerStart={<Button type="button" variant="ghost" onClick={() => setEditing(null)}>{t("common:actions.back")}</Button>}>
        <div className="space-y-4">
          <Field label={t("social.tools.rss.address")} required hint={t("social.tools.rss.addressHint")}><Input value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://" inputMode="url" /></Field>
          <Field label={t("memberships.import.name")}><Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t("social.tools.rss.namePlaceholder")} /></Field>
          <AccountChecklist accounts={accounts} value={editing.account_ids} onChange={(v) => setEditing({ ...editing, account_ids: v })} label={t("social.composer.postTo")} />
          <div className="flex flex-wrap gap-4">
            <Field label={t("social.tools.rss.become")}>
              <NativeSelect value={editing.mode} onChange={(e) => setEditing({ ...editing, mode: e.target.value })}>
                <option value="draft">{t("social.tools.rss.drafts")}</option>
                <option value="schedule">{t("social.tools.scheduledPosts")}</option>
              </NativeSelect>
            </Field>
            {editing.mode === "schedule" && (
              <Field label={t("social.tools.rss.after")}><Input type="number" min={0} max={10080} value={editing.delay_minutes} onChange={(e) => setEditing({ ...editing, delay_minutes: e.target.value })} className="w-28" /></Field>
            )}
            <Field label={t("social.tools.rss.most")}><Input type="number" min={1} max={10} value={editing.max_per_poll} onChange={(e) => setEditing({ ...editing, max_per_poll: e.target.value })} className="w-24" /></Field>
          </div>
          <Field label={t("social.tools.rss.template")} hint={t("social.tools.rss.templateHint", { title: "{{title}}", link: "{{link}}", description: "{{description}}" })}><Textarea rows={3} value={editing.template} onChange={(e) => setEditing({ ...editing, template: e.target.value })} /></Field>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("social.tools.rss.image")}<Switch checked={editing.include_image} onCheckedChange={(v) => setEditing({ ...editing, include_image: v })} /></label>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">{t("memberships.status.active")}<Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} /></label>
        </div>
      </FormDialog>
    );
  }

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title={t("social.planner.rss")} description={t("social.tools.rss.body")} hideFooter>
      <div className="space-y-3">
        <div className="flex justify-end"><Button type="button" size="sm" onClick={() => setEditing(blankFeed())}><Plus aria-hidden="true" />{t("social.tools.rss.add")}</Button></div>
        {feeds.length ? (
          <ul className="space-y-2">
            {feeds.map((f) => (
              <li key={f.id} className="rounded-lg border border-line bg-surface-2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Rss aria-hidden="true" className="h-4 w-4 text-ink-3" />
                  <p className="min-w-0 truncate text-[13.5px] font-semibold text-ink">{f.name}</p>
                  <StatusPill tone={f.active === false ? "neutral" : f.last_error ? "amber" : "green"}>{f.active === false ? t("social.tools.paused") : f.last_error ? t("social.tools.rss.problem") : f.mode === "schedule" ? t("social.tools.rss.auto") : t("social.tabs.drafts")}</StatusPill>
                  <div className="ml-auto flex gap-1">
                    <Button type="button" size="sm" variant="outline" disabled={polling === f.id} onClick={() => poll(f)}><RefreshCw aria-hidden="true" className={polling === f.id ? "animate-spin" : undefined} />{t("social.tools.rss.check")}</Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={t("social.tools.editOne", { name: f.name })} onClick={() => setEditing({ ...blankFeed(), ...f })}><Pencil aria-hidden="true" /></Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={t("social.tools.deleteOne", { name: f.name })} onClick={() => remove(f)}><Trash2 aria-hidden="true" /></Button>
                  </div>
                </div>
                <p className="mt-1 truncate text-[12px] text-ink-3">{f.url}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{t("social.tools.rss.created", { count: f.items_created || 0 })}{f.last_polled_at ? ` · ${t("social.tools.rss.lastChecked", { when: formatWhen(Date.parse(f.last_polled_at), tz, { year: false }) })}` : ` · ${t("social.tools.rss.notChecked")}`}</p>
                {f.last_error && <p className="mt-1 flex items-center gap-1 text-[12px] text-amber-300"><TriangleAlert aria-hidden="true" className="h-3 w-3" />{f.last_error}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact icon={Rss} title={t("social.tools.rss.none")} body={t("social.tools.rss.noneBody")} />
        )}
      </div>
    </FormDialog>
  );
}

// ---- Invite -------------------------------------------------------------------------------------

export function InviteDialog({ open, onOpenChange, accountId }) {
  const { t } = useTranslation("marketing");
  const [email, setEmail] = useState("");
  const [days, setDays] = useState(7);
  const [link, setLink] = useState(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [invites, setInvites] = useState(null);

  const load = () => callPlanner("list_invites", { accountId }).then((r) => setInvites(r.invites)).catch(() => setInvites([]));
  useEffect(() => {
    if (open) load();
  }, [open, accountId]);
  const onOpen = (o) => {
    onOpenChange(o);
    if (!o) {
      setLink(null);
      setCopied(false);
    }
  };

  const create = async () => {
    setSaving(true);
    try {
      const r = await callPlanner("create_invite", { accountId, email: email.trim(), days: Number(days) });
      setLink(r);
      load();
    } catch (err) {
      toast.error(err?.message || t("social.tools.invite.createFailed"));
    } finally {
      setSaving(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(t("social.tools.invite.copyFailed"));
    }
  };
  const revoke = async (id) => {
    try {
      await callPlanner("revoke_invite", { accountId, id });
      toast.success(t("social.tools.invite.cancelled"));
      load();
    } catch (err) {
      toast.error(err?.message || t("social.tools.invite.cancelFailed"));
    }
  };
  const mailto = link ? `mailto:${encodeURIComponent(email.trim())}?subject=${encodeURIComponent(t("social.tools.invite.mailSubject"))}&body=${encodeURIComponent(t("social.tools.invite.mailBody", { date: formatDate(link.expires_ms), url: link.url }))}` : null;

  return (
    <FormDialog open={open} onOpenChange={onOpen} title={t("social.planner.invite")} description={t("social.tools.invite.body")} onSubmit={link ? undefined : create} submitText={t("social.tools.invite.create")} submitting={saving} hideFooter={Boolean(link)}>
      <div className="space-y-4">
        {link ? (
          <div className="space-y-3">
            <Field label={t("social.tools.invite.link")} hint={t("social.tools.invite.linkHint", { when: formatDateTime(link.expires_ms) })}>
              <Input readOnly value={link.url} onFocus={(e) => e.target.select()} className="font-mono text-[12px]" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={copy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? t("social.tools.invite.copied") : t("media.item.copyLink")}</Button>
              {email.trim() && <Button type="button" variant="outline" asChild><a href={mailto}>{t("social.tools.invite.openEmail")}</a></Button>}
              <Button type="button" variant="ghost" onClick={() => { setLink(null); setEmail(""); }}>{t("social.tools.invite.another")}</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-3">
            <Field label={t("social.tools.invite.email")} className="min-w-[220px] flex-1"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@business.com" autoComplete="off" /></Field>
            <Field label={t("social.tools.invite.valid")}>
              <NativeSelect value={days} onChange={(e) => setDays(e.target.value)}>
                {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{t("social.tools.invite.days", { count: d })}</option>)}
              </NativeSelect>
            </Field>
          </div>
        )}
        {invites && invites.length > 0 && (
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("social.tools.invite.invites")}</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {invites.slice(0, 10).map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                  <Link2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate text-ink-2">{i.email || t("social.tools.invite.noEmail")} <span className="text-ink-4">· {t("social.tools.invite.connected", { count: i.connections })}</span></span>
                  <StatusPill tone={i.active ? "green" : "neutral"}>{i.revoked ? t("social.tools.invite.statusCancelled") : i.active ? t("memberships.status.active") : t("social.tools.invite.expired")}</StatusPill>
                  {i.active && <Button type="button" size="sm" variant="ghost" onClick={() => revoke(i.id)}>{t("common:actions.cancel")}</Button>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

