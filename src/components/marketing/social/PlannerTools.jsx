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
import { parseCsv, validateCsvRows, csvTemplate, CSV_MAX_ROWS, normalizeSlots, nextSlotMs, formatWhen, zoneLabel, WEEKDAY_NAMES, postTitle } from "./socialModel";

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

function AccountChecklist({ accounts, value, onChange, label = "Accounts" }) {
  const set = new Set(value);
  const toggle = (id) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    onChange([...n]);
  };
  return (
    <fieldset>
      <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{label}</legend>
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
        <p className="text-[12.5px] text-ink-3">Connect an account first.</p>
      )}
    </fieldset>
  );
}

// ---- Bulk CSV -----------------------------------------------------------------------------------

export function BulkCsvDialog({ open, onOpenChange, accountId, accounts, tz }) {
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
    if (file.size > 2 * 1024 * 1024) return toast.error("That file is larger than 2 MB. Split it into smaller files.");
    const text = await file.text();
    setFileName(file.name);
    setTable(parseCsv(text));
  };

  const submit = async () => {
    setSaving(true);
    try {
      const r = await callPlanner("bulk_import", { accountId, table, accountIds: ids, mode, importValid: true, defaults });
      toast.success(`${mode === "draft" ? "Saved" : "Scheduled"} ${r.created} ${r.created === 1 ? "post" : "posts"}${r.errors.length ? `; ${r.errors.length} ${r.errors.length === 1 ? "row was" : "rows were"} skipped` : ""}.`);
      onOpenChange(false);
      setTable(null);
      setFileName("");
    } catch (err) {
      toast.error(err?.message || "Couldn't import the file.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title="Bulk Scheduling with CSV" description={`Schedule up to ${CSV_MAX_ROWS} posts from one file. Dates and times are in ${zoneLabel(tz)} (${tz}).`} onSubmit={submit} submitText={report?.rows.length ? `Import ${report.rows.length} ${report.rows.length === 1 ? "Post" : "Posts"}` : "Import"} submitting={saving} submitDisabled={!report || !report.rows.length || !ids.length}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <p className="text-[12.5px] text-ink-3">Columns: date, time, content, media_urls (separate several with |), link, first_comment, networks, title.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => download("social-posts-template.csv", csvTemplate(tz))}><Download aria-hidden="true" />Download Template</Button>
        </div>
        <AccountChecklist accounts={usable} value={ids} onChange={setIds} label="Post every row to" />
        <div className="flex flex-wrap gap-4">
          <Field label="Import as">
            <NativeSelect value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="schedule">Scheduled posts</option>
              <option value="draft">Drafts (review first)</option>
            </NativeSelect>
          </Field>
          {networks.includes("tiktok") && (
            <Field label="TikTok: who can see the videos" required>
              <NativeSelect value={ttPrivacy} onChange={(e) => setTtPrivacy(e.target.value)}>
                <option value="">Choose…</option>
                <option value="PUBLIC_TO_EVERYONE">Everyone</option>
                <option value="MUTUAL_FOLLOW_FRIENDS">Friends</option>
                <option value="FOLLOWER_OF_CREATOR">Followers</option>
                <option value="SELF_ONLY">Only me</option>
              </NativeSelect>
            </Field>
          )}
        </div>
        <div>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}><Upload aria-hidden="true" />{fileName ? "Choose Another File" : "Choose CSV File"}</Button>
          {fileName && <span className="ml-3 text-[12.5px] text-ink-3">{fileName}</span>}
        </div>
        {report && (
          <div className="space-y-2" aria-live="polite">
            <p className="text-[13px] text-ink-2">
              <span className="font-semibold text-emerald-300">{report.rows.length} ready</span>
              {report.errors.length > 0 && <span className="font-semibold text-red-300"> · {report.errors.length} with problems</span>}
              {report.warnings.length > 0 && <span className="text-amber-300"> · {report.warnings.length} warnings</span>}
              <span className="text-ink-3"> of {report.total} rows</span>
            </p>
            {(report.errors.length > 0 || report.warnings.length > 0) && (
              <ul className="max-h-56 divide-y divide-line overflow-y-auto rounded-lg border border-line text-[12px]" aria-label="Validation report">
                {report.errors.map((e, i) => <li key={`e${i}`} className="flex gap-2 px-3 py-1.5 text-red-300"><span className="w-14 shrink-0 tabular-nums text-ink-3">Row {e.line}</span>{e.message}</li>)}
                {report.warnings.map((e, i) => <li key={`w${i}`} className="flex gap-2 px-3 py-1.5 text-amber-300"><span className="w-14 shrink-0 tabular-nums text-ink-3">Row {e.line}</span>{e.message}</li>)}
              </ul>
            )}
            {report.errors.length > 0 && report.rows.length > 0 && <p className="text-[12px] text-ink-3">Rows with problems are skipped; fix them in the file and import it again.</p>}
          </div>
        )}
      </div>
    </FormDialog>
  );
}

// ---- Evergreen ----------------------------------------------------------------------------------

const blankCategory = () => ({ id: null, name: "", account_ids: [], slots: [{ day: 1, time: "10:00" }], recycle: true, active: true });

export function EvergreenDialog({ open, onOpenChange, accountId, accounts, categories, posts, tz, onAddPost }) {
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const library = (cid) => posts.filter((p) => p.category_id === cid && ["queued", "used"].includes(p.status));

  const save = async () => {
    setSaving(true);
    try {
      await callPlanner("save_category", { accountId, category: { ...editing, slots: normalizeSlots(editing.slots) } });
      toast.success("Category saved.");
      setEditing(null);
    } catch (err) {
      toast.error(err?.message || "Couldn't save the category.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (c) => {
    if (!(await confirmAction({ title: `Delete the "${c.name}" category?`, description: "Its posts move to Drafts. Nothing is deleted from the networks.", confirmText: "Delete Category", tone: "danger" }))) return;
    try {
      const r = await callPlanner("delete_category", { accountId, id: c.id });
      toast.success(`Category deleted; ${r.moved} ${r.moved === 1 ? "post moved" : "posts moved"} to Drafts.`);
    } catch (err) {
      toast.error(err?.message || "Couldn't delete the category.");
    }
  };

  if (editing) {
    const slots = editing.slots;
    const preview = nextSlotMs(normalizeSlots(slots), Date.now(), tz);
    return (
      <FormDialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o); }} size="lg" title={editing.id ? "Edit Category" : "New Evergreen Category"} description="Posts in a category go out at its time slots, one per slot, oldest first, and start over when all have been sent." onSubmit={save} submitText="Save Category" submitting={saving} submitDisabled={!editing.name.trim() || !editing.account_ids.length || !slots.length} footerStart={<Button type="button" variant="ghost" onClick={() => setEditing(null)}>Back</Button>}>
        <div className="space-y-4">
          <Field label="Name" required><Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Tips and how-tos" /></Field>
          <AccountChecklist accounts={accounts} value={editing.account_ids} onChange={(v) => setEditing({ ...editing, account_ids: v })} label="Publish to" />
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">Time slots ({zoneLabel(tz)})</legend>
            <ul className="space-y-2">
              {slots.map((s, i) => (
                <li key={i} className="flex items-center gap-2">
                  <NativeSelect aria-label="Weekday" value={s.day} onChange={(e) => setEditing({ ...editing, slots: slots.map((x, j) => (j === i ? { ...x, day: Number(e.target.value) } : x)) })} className="w-40">
                    {WEEKDAY_NAMES.map((d, k) => <option key={d} value={k}>{d}</option>)}
                  </NativeSelect>
                  <Input aria-label="Time" type="time" value={s.time} onChange={(e) => setEditing({ ...editing, slots: slots.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)) })} className="w-32" />
                  <Button type="button" variant="ghost" size="icon" aria-label="Remove time slot" onClick={() => setEditing({ ...editing, slots: slots.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button>
                </li>
              ))}
            </ul>
            <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setEditing({ ...editing, slots: [...slots, { day: 3, time: "18:00" }] })}><Plus aria-hidden="true" />Add Time Slot</Button>
            {preview && <p className="mt-2 text-[12px] text-ink-3">Next slot: {formatWhen(preview, tz)} {zoneLabel(tz)}</p>}
          </fieldset>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">Recycle posts when the queue has been sent<Switch checked={editing.recycle} onCheckedChange={(v) => setEditing({ ...editing, recycle: v })} /></label>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">Active<Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} /></label>
        </div>
      </FormDialog>
    );
  }

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title="Evergreen Queue" description="A library of timeless posts that go out at fixed time slots and recycle to keep your feed fresh." hideFooter>
      <div className="space-y-3">
        <div className="flex justify-end"><Button type="button" size="sm" onClick={() => setEditing(blankCategory())}><Plus aria-hidden="true" />New Category</Button></div>
        {categories.length ? (
          <ul className="space-y-2">
            {categories.map((c) => {
              const lib = library(c.id);
              return (
                <li key={c.id} className="rounded-lg border border-line bg-surface-2 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Layers aria-hidden="true" className="h-4 w-4 text-ink-3" />
                    <p className="text-[13.5px] font-semibold text-ink">{c.name}</p>
                    <StatusPill tone={c.active === false ? "neutral" : "green"}>{c.active === false ? "Paused" : "Active"}</StatusPill>
                    <span className="flex items-center gap-1">{(c.networks || []).map((n) => <NetworkGlyph key={n} network={n} className="h-3.5 w-3.5" />)}</span>
                    <div className="ml-auto flex gap-1">
                      <Button type="button" size="sm" variant="outline" onClick={() => onAddPost(c.id)}><Plus aria-hidden="true" />Add Post</Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing({ id: c.id, name: c.name, account_ids: c.account_ids || [], slots: c.slots || [], recycle: c.recycle !== false, active: c.active !== false })}><Pencil aria-hidden="true" /></Button>
                      <Button type="button" size="icon" variant="ghost" aria-label={`Delete ${c.name}`} onClick={() => remove(c)}><Trash2 aria-hidden="true" /></Button>
                    </div>
                  </div>
                  <p className="mt-1 text-[12px] text-ink-3">
                    {(c.slots || []).map((s) => `${WEEKDAY_NAMES[s.day].slice(0, 3)} ${s.time}`).join(", ")} ({zoneLabel(tz)}) · {lib.filter((p) => p.status === "queued").length} in queue
                    {c.next_slot_ms ? ` · next ${formatWhen(c.next_slot_ms, tz, { year: false })}` : ""}
                  </p>
                  {c.last_error && <p className="mt-1 flex items-center gap-1 text-[12px] text-amber-300"><TriangleAlert aria-hidden="true" className="h-3 w-3" />{c.last_error}</p>}
                  {lib.length > 0 && (
                    <ul className="mt-2 space-y-1">
                      {lib.slice(0, 6).map((p) => <li key={p.id} className="truncate text-[12px] text-ink-2">• {postTitle(p)}{p.publish_count ? <span className="text-ink-4"> (sent {p.publish_count}×)</span> : null}</li>)}
                      {lib.length > 6 && <li className="text-[12px] text-ink-3">+{lib.length - 6} more</li>}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState compact icon={Layers} title="No categories yet" body="Create a category with its accounts and weekly time slots, then add posts to it." />
        )}
      </div>
    </FormDialog>
  );
}

// ---- RSS ----------------------------------------------------------------------------------------

const blankFeed = () => ({ id: null, name: "", url: "", account_ids: [], mode: "draft", template: "{{title}}\n\n{{link}}", include_image: true, delay_minutes: 15, max_per_poll: 3, active: true });

export function RssDialog({ open, onOpenChange, accountId, accounts, feeds, tz }) {
  const [editing, setEditing] = useState(null);
  const [saving, setSaving] = useState(false);
  const [polling, setPolling] = useState(null);

  const save = async () => {
    setSaving(true);
    try {
      await callPlanner("save_feed", { accountId, feed: editing });
      toast.success("Feed saved. New items are checked every 15 minutes.");
      setEditing(null);
    } catch (err) {
      toast.error(err?.message || "Couldn't save the feed.");
    } finally {
      setSaving(false);
    }
  };
  const poll = async (f) => {
    setPolling(f.id);
    try {
      const r = await callPlanner("poll_feed", { accountId, id: f.id });
      if (r.error) toast.error(r.error);
      else toast.success(r.created.length ? `${r.created.length} new ${r.created.length === 1 ? "post" : "posts"} from the feed.` : "No new items.");
    } catch (err) {
      toast.error(err?.message || "Couldn't read the feed.");
    } finally {
      setPolling(null);
    }
  };
  const remove = async (f) => {
    if (!(await confirmAction({ title: `Delete the feed "${f.name}"?`, description: "Posts already created from it stay in the planner.", confirmText: "Delete Feed", tone: "danger" }))) return;
    try {
      await callPlanner("delete_feed", { accountId, id: f.id });
      toast.success("Feed deleted.");
    } catch (err) {
      toast.error(err?.message || "Couldn't delete the feed.");
    }
  };

  if (editing) {
    return (
      <FormDialog open={open} onOpenChange={(o) => { if (!o) setEditing(null); onOpenChange(o); }} size="lg" title={editing.id ? "Edit Feed" : "New RSS Feed"} description="New items in the feed become posts. On the first check only the newest item is used; older ones are skipped." onSubmit={save} submitText="Save Feed" submitting={saving} submitDisabled={!editing.url.trim() || !editing.account_ids.length} footerStart={<Button type="button" variant="ghost" onClick={() => setEditing(null)}>Back</Button>}>
        <div className="space-y-4">
          <Field label="Feed address" required hint="An RSS or Atom feed, e.g. https://yourblog.com/feed"><Input value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://" inputMode="url" /></Field>
          <Field label="Name"><Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Company blog" /></Field>
          <AccountChecklist accounts={accounts} value={editing.account_ids} onChange={(v) => setEditing({ ...editing, account_ids: v })} label="Post to" />
          <div className="flex flex-wrap gap-4">
            <Field label="New items become">
              <NativeSelect value={editing.mode} onChange={(e) => setEditing({ ...editing, mode: e.target.value })}>
                <option value="draft">Drafts to review</option>
                <option value="schedule">Scheduled posts</option>
              </NativeSelect>
            </Field>
            {editing.mode === "schedule" && (
              <Field label="Post after (minutes)"><Input type="number" min={0} max={10080} value={editing.delay_minutes} onChange={(e) => setEditing({ ...editing, delay_minutes: e.target.value })} className="w-28" /></Field>
            )}
            <Field label="Most per check"><Input type="number" min={1} max={10} value={editing.max_per_poll} onChange={(e) => setEditing({ ...editing, max_per_poll: e.target.value })} className="w-24" /></Field>
          </div>
          <Field label="Caption template" hint="Use {{title}}, {{link}} and {{description}}."><Textarea rows={3} value={editing.template} onChange={(e) => setEditing({ ...editing, template: e.target.value })} /></Field>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">Use the item’s image when it has one<Switch checked={editing.include_image} onCheckedChange={(v) => setEditing({ ...editing, include_image: v })} /></label>
          <label className="flex items-center justify-between gap-3 text-[13px] text-ink-2">Active<Switch checked={editing.active} onCheckedChange={(v) => setEditing({ ...editing, active: v })} /></label>
        </div>
      </FormDialog>
    );
  }

  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="lg" title="RSS Feeds" description="Turn new articles from your favourite feeds into posts automatically." hideFooter>
      <div className="space-y-3">
        <div className="flex justify-end"><Button type="button" size="sm" onClick={() => setEditing(blankFeed())}><Plus aria-hidden="true" />Add Feed</Button></div>
        {feeds.length ? (
          <ul className="space-y-2">
            {feeds.map((f) => (
              <li key={f.id} className="rounded-lg border border-line bg-surface-2 p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Rss aria-hidden="true" className="h-4 w-4 text-ink-3" />
                  <p className="min-w-0 truncate text-[13.5px] font-semibold text-ink">{f.name}</p>
                  <StatusPill tone={f.active === false ? "neutral" : f.last_error ? "amber" : "green"}>{f.active === false ? "Paused" : f.last_error ? "Problem" : f.mode === "schedule" ? "Auto-schedule" : "Drafts"}</StatusPill>
                  <div className="ml-auto flex gap-1">
                    <Button type="button" size="sm" variant="outline" disabled={polling === f.id} onClick={() => poll(f)}><RefreshCw aria-hidden="true" className={polling === f.id ? "animate-spin" : undefined} />Check Now</Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`Edit ${f.name}`} onClick={() => setEditing({ ...blankFeed(), ...f })}><Pencil aria-hidden="true" /></Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`Delete ${f.name}`} onClick={() => remove(f)}><Trash2 aria-hidden="true" /></Button>
                  </div>
                </div>
                <p className="mt-1 truncate text-[12px] text-ink-3">{f.url}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{f.items_created || 0} posts created{f.last_polled_at ? ` · last checked ${formatWhen(Date.parse(f.last_polled_at), tz, { year: false })}` : " · not checked yet"}</p>
                {f.last_error && <p className="mt-1 flex items-center gap-1 text-[12px] text-amber-300"><TriangleAlert aria-hidden="true" className="h-3 w-3" />{f.last_error}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState compact icon={Rss} title="No feeds yet" body="Add a blog or news feed; each new item becomes a draft or a scheduled post." />
        )}
      </div>
    </FormDialog>
  );
}

// ---- Invite -------------------------------------------------------------------------------------

export function InviteDialog({ open, onOpenChange, accountId }) {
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
      toast.error(err?.message || "Couldn't create the invite.");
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
      toast.error("Couldn't copy. Select the link and copy it instead.");
    }
  };
  const revoke = async (id) => {
    try {
      await callPlanner("revoke_invite", { accountId, id });
      toast.success("Invite cancelled.");
      load();
    } catch (err) {
      toast.error(err?.message || "Couldn't cancel the invite.");
    }
  };
  const mailto = link ? `mailto:${encodeURIComponent(email.trim())}?subject=${encodeURIComponent("Connect your social accounts")}&body=${encodeURIComponent(`Hi,\n\nPlease use this secure link to connect the social media accounts you'd like us to post to. It works until ${new Date(link.expires_ms).toLocaleDateString()} and only lets you connect or disconnect accounts:\n\n${link.url}\n\nThank you!`)}` : null;

  return (
    <FormDialog open={open} onOpenChange={onOpen} title="Send social connect invite" description="Your client opens the link and connects their accounts themselves, without a login to this CRM. The link can only connect or disconnect social accounts." onSubmit={link ? undefined : create} submitText="Create Link" submitting={saving} hideFooter={Boolean(link)}>
      <div className="space-y-4">
        {link ? (
          <div className="space-y-3">
            <Field label="Invite link" hint={`Works until ${new Date(link.expires_ms).toLocaleString()}. Anyone with the link can connect accounts to this sub-account, so send it only to your client.`}>
              <Input readOnly value={link.url} onFocus={(e) => e.target.select()} className="font-mono text-[12px]" />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={copy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copied" : "Copy Link"}</Button>
              {email.trim() && <Button type="button" variant="outline" asChild><a href={mailto}>Open in Email</a></Button>}
              <Button type="button" variant="ghost" onClick={() => { setLink(null); setEmail(""); }}>Create Another</Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-3">
            <Field label="Client's email (optional)" className="min-w-[220px] flex-1"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@business.com" autoComplete="off" /></Field>
            <Field label="Valid for">
              <NativeSelect value={days} onChange={(e) => setDays(e.target.value)}>
                {[1, 3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} {d === 1 ? "day" : "days"}</option>)}
              </NativeSelect>
            </Field>
          </div>
        )}
        {invites && invites.length > 0 && (
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">Invites</p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {invites.slice(0, 10).map((i) => (
                <li key={i.id} className="flex items-center gap-3 px-3 py-2 text-[12.5px]">
                  <Link2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                  <span className="min-w-0 flex-1 truncate text-ink-2">{i.email || "No email"} <span className="text-ink-4">· {i.connections} connected</span></span>
                  <StatusPill tone={i.active ? "green" : "neutral"}>{i.revoked ? "Cancelled" : i.active ? "Active" : "Expired"}</StatusPill>
                  {i.active && <Button type="button" size="sm" variant="ghost" onClick={() => revoke(i.id)}>Cancel</Button>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </FormDialog>
  );
}

