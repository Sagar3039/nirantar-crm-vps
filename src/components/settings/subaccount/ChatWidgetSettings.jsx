/**
 * Settings > Chat Widget (GoHighLevel "Chat Widget"): a chat bubble for the sub-account's websites. Edits ChatWidget
 * docs (model + rules in ./chatWidgetModel.js and firestore.rules), shows a live preview and the embed snippet.
 * Visitors' messages arrive in Conversations as "live_chat" messages (functions/src/conversations/liveChat.js).
 * Without `canEdit` (viewers) everything is read-only: create / save stay visible but locked (LockedButton) and a note
 * offers "Request edit access". Deleting needs `canDelete` (admins); others see the delete button locked.
 */
import { BRAND } from "@/lib/brand";
import { useEffect, useMemo, useState } from "react";
import { MessageCircle, Plus, Trash2, Copy, ExternalLink, X, SendHorizontal, Eye } from "lucide-react";
import { collection, query, where, getDocs, doc, addDoc, updateDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect, Segmented } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";
import { listsOnVps, loadChatWidgets, createChatWidget, updateChatWidget, deleteChatWidget } from "@/lib/appsLists";

/** ChatWidget reads and writes: the VPS routes when the sub-account's chat moved there (VITE_LIVECHAT_BACKEND), else Firestore. */
function widgetStore(accountId) {
  if (listsOnVps("livechat", accountId)) {
    return {
      list: () => loadChatWidgets(accountId),
      create: async (data) => ({ id: (await createChatWidget(accountId, data)).id }),
      update: (id, patch) => updateChatWidget(accountId, id, patch),
      remove: (id) => deleteChatWidget(accountId, id),
    };
  }
  return {
    async list() {
      const snap = await getDocs(query(collection(db, "ChatWidget"), where("sub_account_id", "==", accountId)));
      return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    create: (data) => addDoc(collection(db, "ChatWidget"), data),
    update: (id, patch) => updateDoc(doc(db, "ChatWidget", id), patch),
    remove: (id) => deleteDoc(doc(db, "ChatWidget", id)),
  };
}
import {
  COLLECT_FIELDS, COLLECT_MODES, WEEK, newWidget, normalizeWidget, validateWidget, widgetDocFromForm,
  contrastText, isWithinBusinessHours, embedSnippet, frameUrl, chatEnv,
} from "./chatWidgetModel";

const REQUEST_KEY = "settings:chat-widget";
const VIEWER_REASON = "Viewers can look but not change anything.";

const toForm = (w) => ({ ...normalizeWidget(w), domains_text: (Array.isArray(w?.allowed_domains) ? w.allowed_domains : []).join("\n") });

function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function ToggleRow({ id, label, hint, checked, onChange, disabled }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13.5px] font-medium text-ink">{label}</label>
        {hint && <p id={`${id}-hint`} className="mt-0.5 text-[12.5px] text-ink-3">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} aria-describedby={hint ? `${id}-hint` : undefined} />
    </div>
  );
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
}

function PreviewAvatar({ name, url, size = 36, brand, on }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [url]);
  const style = { width: size, height: size, background: brand, color: on };
  if (url && !broken) {
    return <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="flex-none rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return <span className="grid flex-none place-items-center rounded-full text-[12px] font-semibold" style={style}>{initials(name)}</span>;
}

/** A drawing of the widget on a website. Decorative (the settings themselves are the accessible source of truth). */
function WidgetPreview({ w, mode }) {
  const brand = w.color;
  const on = contrastText(brand);
  const online = isWithinBusinessHours(w.business_hours);
  const fields = COLLECT_FIELDS.filter((f) => w.collect[f.key] !== "off");
  const left = w.position === "left";
  const agent = w.agent_name || "Team";
  const open = mode !== "closed";
  const bubbleThem = "max-w-[80%] rounded-2xl rounded-bl-md bg-[#f3f4f6] px-3 py-2 text-[12.5px] leading-snug text-[#111827] whitespace-pre-wrap break-words";
  const bubbleMe = "ml-auto max-w-[80%] rounded-2xl rounded-br-md px-3 py-2 text-[12.5px] leading-snug whitespace-pre-wrap break-words";
  const form = (heading, lead) => (
    <div className="mt-3 rounded-xl border border-[#e5e7eb] p-3">
      <p className="text-[13px] font-semibold text-[#111827]">{heading}</p>
      <p className="mb-2 text-[11.5px] text-[#5b6170]">{lead}</p>
      {fields.map((f) => (
        <div key={f.key} className="mb-2">
          <p className="mb-1 text-[11.5px] font-semibold text-[#374151]">
            {f.label}
            {w.collect[f.key] === "optional" && <span className="font-normal text-[#5b6170]"> (optional)</span>}
          </p>
          <div className="h-7 rounded-md border border-[#d1d5db] bg-white" />
        </div>
      ))}
      <span className="inline-flex h-7 items-center rounded-md px-3 text-[12px] font-semibold" style={{ background: brand, color: on }}>
        {w.ask_mode === "before" ? "Start chat" : "Save details"}
      </span>
    </div>
  );

  return (
    <div role="img" aria-label={`Preview: a ${brand} chat bubble at the bottom ${left ? "left" : "right"} of a website${open ? ", with the chat window open" : ""}.`} className="relative h-[560px] overflow-hidden rounded-xl border border-line bg-[#eef0f3]">
      <div aria-hidden="true" className="space-y-3 p-5">
        <div className="h-3 w-24 rounded bg-[#d6d9df]" />
        <div className="h-24 rounded-lg bg-[#e2e5ea]" />
        <div className="h-2.5 w-3/4 rounded bg-[#d6d9df]" />
        <div className="h-2.5 w-2/3 rounded bg-[#d6d9df]" />
        <div className="h-2.5 w-1/2 rounded bg-[#d6d9df]" />
      </div>
      {open && (
        <div aria-hidden="true" className={cn("absolute bottom-[84px] flex h-[400px] w-[290px] max-w-[calc(100%-32px)] flex-col overflow-hidden rounded-2xl bg-white shadow-xl", left ? "left-4" : "right-4")}>
          <div className="flex items-center gap-2.5 px-3 py-2.5" style={{ background: brand, color: on }}>
            <PreviewAvatar name={w.agent_name || w.title} url={w.agent_avatar_url} brand="rgba(255,255,255,0.22)" on={on} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13.5px] font-semibold">{w.title}</p>
              <p className="flex items-center gap-1.5 truncate text-[11.5px] opacity-90">
                <span className="h-1.5 w-1.5 flex-none rounded-full" style={{ background: online ? "#22c55e" : "#9ca3af" }} />
                {online ? (w.agent_name ? `${w.agent_name} is online` : "Online") : "Away right now"}
              </p>
            </div>
            <X className="h-4 w-4 flex-none" />
          </div>
          <div className="flex-1 space-y-2 overflow-hidden p-3">
            {w.welcome_message && (
              <div className="flex items-end gap-1.5">
                <PreviewAvatar name={agent} url={w.agent_avatar_url} size={22} brand={brand} on={on} />
                <p className={bubbleThem}>{w.welcome_message}</p>
              </div>
            )}
            {!online && w.offline_message && <p className="px-2 text-center text-[11.5px] text-[#5b6170]">{w.offline_message}</p>}
            {mode === "form" && w.ask_mode === "before" ? (
              fields.length ? form("Before we start", "Tell us a little about you so we can help.") : <p className="pt-2 text-center text-[11.5px] text-[#5b6170]">You aren&apos;t asking for any details.</p>
            ) : (
              <>
                <p className={bubbleMe} style={{ background: brand, color: on }}>Hi! Do you have time for a quick question?</p>
                {mode === "form" && (fields.length ? form("Leave your details", "So we can follow up if you leave this page.") : <p className="pt-2 text-center text-[11.5px] text-[#5b6170]">You aren&apos;t asking for any details.</p>)}
              </>
            )}
          </div>
          {!(mode === "form" && w.ask_mode === "before" && fields.length) && (
            <div className="flex items-center gap-2 border-t border-[#e5e7eb] px-2.5 py-2">
              <div className="h-8 flex-1 rounded-lg border border-[#d1d5db] px-2.5 text-[12px] leading-8 text-[#9ca3af]">Type your message…</div>
              <span className="grid h-8 w-8 place-items-center rounded-lg" style={{ background: brand, color: on }}><SendHorizontal className="h-4 w-4" /></span>
            </div>
          )}
          {w.show_branding && <p className="pb-1.5 text-center text-[10.5px] text-[#5b6170]">Powered by {BRAND.name}</p>}
        </div>
      )}
      <span aria-hidden="true" className={cn("absolute bottom-4 grid h-14 w-14 place-items-center rounded-full shadow-lg", left ? "left-4" : "right-4")} style={{ background: brand, color: on }}>
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
      </span>
    </div>
  );
}

export default function ChatWidgetSettings({ accountId, agencyId, canEdit, canDelete }) {
  const [widgets, setWidgets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [form, setForm] = useState(null);
  const [baseline, setBaseline] = useState("");
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [previewMode, setPreviewMode] = useState("chat");

  const env = useMemo(() => chatEnv(), []);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const timezones = useMemo(() => {
    let list = [];
    try { list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []; } catch { list = []; }
    return list.includes("UTC") ? list : ["UTC", ...list];
  }, []);

  const select = (w) => {
    const f = w ? toForm(w) : null;
    setSelectedId(w?.id || null);
    setForm(f);
    setBaseline(f ? JSON.stringify(f) : "");
    setErrors({});
  };

  const load = async (keepId) => {
    setLoading(true);
    try {
      // the VPS routes for a sub-account on the VPS, else Firestore (widgetStore)
      const list = [...(await widgetStore(accountId).list())];
      list.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
      setWidgets(list);
      select(list.find((w) => w.id === keepId) || list[0] || null);
    } catch (err) {
      toast.error(errorText(err, "Could not load your chat widgets."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { if (accountId) load(); }, [accountId]);

  const dirty = Boolean(form) && JSON.stringify(form) !== baseline;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setCollect = (key, value) => setForm((f) => ({ ...f, collect: { ...f.collect, [key]: value } }));
  const setHours = (patch) => setForm((f) => ({ ...f, business_hours: { ...f.business_hours, ...patch } }));
  const setDay = (key, patch) => setForm((f) => ({ ...f, business_hours: { ...f.business_hours, days: { ...f.business_hours.days, [key]: { ...f.business_hours.days[key], ...patch } } } }));

  const discardOk = async () =>
    !dirty || confirmAction({ title: "Discard your changes?", description: "The changes you made to this widget haven't been saved.", confirmText: "Discard Changes", tone: "danger" });

  const create = async () => {
    if (!(await discardOk())) return;
    setCreating(true);
    const now = new Date().toISOString();
    try {
      const data = { ...newWidget(accountId, agencyId, { timezone: browserTimezone() }), created_at: now, updated_at: now };
      if (widgets.length) data.name = `Website chat ${widgets.length + 1}`;
      const ref = await widgetStore(accountId).create(data);
      toast.success("Chat widget created. Adjust it, then copy the code onto your website.");
      await load(ref.id);
    } catch (err) {
      toast.error(errorText(err, "Could not create the chat widget."));
    } finally {
      setCreating(false);
    }
  };

  const save = async () => {
    const errs = validateWidget(form);
    setErrors(errs);
    if (Object.keys(errs).length) {
      toast.error("Some settings need attention.");
      return;
    }
    setSaving(true);
    try {
      await widgetStore(accountId).update(selectedId, { ...widgetDocFromForm(form), updated_at: new Date().toISOString() });
      toast.success("Chat widget saved");
      await load(selectedId);
    } catch (err) {
      toast.error(errorText(err, "Could not save the chat widget."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: `Delete "${form.name}"?`,
      description: "The chat bubble disappears from every website using this code. Past conversations stay in Conversations. This cannot be undone.",
      confirmText: "Delete Widget",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await widgetStore(accountId).remove(selectedId);
      toast.success("Chat widget deleted");
      await load();
    } catch (err) {
      toast.error(errorText(err, "Could not delete the chat widget."));
    }
  };

  const pick = async (id) => {
    if (id === selectedId || !(await discardOk())) return;
    select(widgets.find((w) => w.id === id) || null);
  };

  const snippet = selectedId ? embedSnippet(origin, selectedId, env) : "";
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(snippet);
      toast.success("Embed code copied");
    } catch {
      toast.error("Couldn't copy. Select the code and copy it yourself.");
    }
  };

  if (loading && !form) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: VIEWER_REASON };

  if (!form) {
    return (
      <Section>
        <EmptyState
          icon={MessageCircle}
          title="No chat widget yet"
          body="Add a chat bubble to your website. Visitors' messages arrive in Conversations, and you reply from there."
          action={canEdit
            ? <Button size="sm" onClick={create} disabled={creating}><Plus aria-hidden="true" />{creating ? "Creating…" : "Create Chat Widget"}</Button>
            : <LockedButton variant="default" size="sm" icon={Plus} label="Create chat widgets" {...lockProps}>Create Chat Widget</LockedButton>}
        />
      </Section>
    );
  }

  const hours = form.business_hours;
  const askOptions = [
    { key: "before", label: "Before the chat" },
    { key: "after", label: "After the first message" },
  ];

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-6">
        {!canEdit && (
          <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
            <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
            <span className="min-w-0 flex-1">View only. You can see the widget and copy its code, but not change it.</span>
            <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Edit chat widgets">
              Request edit access
            </RequestAccessButton>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {widgets.length > 1 ? (
              <NativeSelect aria-label="Widget" value={selectedId} onChange={(e) => pick(e.target.value)} className="w-64">
                {widgets.map((w) => <option key={w.id} value={w.id}>{w.name || "Website chat"}</option>)}
              </NativeSelect>
            ) : (
              <p className="truncate text-[14px] font-semibold text-ink">{form.name}</p>
            )}
            <StatusPill tone={form.enabled ? "green" : "neutral"}>{form.enabled ? "On" : "Off"}</StatusPill>
            {dirty && <StatusPill tone="amber" dot={false}>Unsaved changes</StatusPill>}
          </div>
          {canEdit ? (
            <Button variant="outline" size="sm" onClick={create} disabled={creating}>
              <Plus aria-hidden="true" />New Widget
            </Button>
          ) : (
            <LockedButton size="sm" icon={Plus} label="Create chat widgets" {...lockProps}>New Widget</LockedButton>
          )}
        </div>

        <fieldset disabled={!canEdit} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <legend className="sr-only">Chat widget settings</legend>
          <Section title="Status" description="Turn the chat on or off without removing the code from your website." bodyClassName="divide-y divide-line">
            <ToggleRow id="cw-enabled" label="Chat is on" hint="When off, the bubble disappears from every website using this code." checked={form.enabled} onChange={(v) => set({ enabled: v })} disabled={!canEdit} />
            <ToggleRow id="cw-sites" label="Show on my sites and funnels" hint="Adds this chat to every published site and funnel of this sub-account, no code needed." checked={form.show_on_sites} onChange={(v) => set({ show_on_sites: v })} disabled={!canEdit} />
          </Section>

          <Section title="Appearance" description="How the bubble and the chat window look to visitors.">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Widget name" required hint="Only your team sees this." error={errors.name}>
                <Input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} />
              </Field>
              <Field label="Window title" required error={errors.title}>
                <Input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={60} placeholder="Chat with us" />
              </Field>
              <div className="space-y-1.5">
                <label htmlFor="cw-color" className="block text-[12.5px] font-medium text-ink-2">Colour</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label="Pick a colour"
                    value={/^#[0-9a-fA-F]{6}$/.test(form.color) ? form.color : "#2563eb"}
                    onChange={(e) => set({ color: e.target.value })}
                    className="h-9 w-11 flex-none cursor-pointer rounded-lg border border-line-2 bg-surface-1 p-1"
                  />
                  <Input
                    id="cw-color"
                    value={form.color}
                    onChange={(e) => set({ color: e.target.value.trim() })}
                    maxLength={7}
                    spellCheck={false}
                    className="font-mono"
                    aria-invalid={errors.color ? true : undefined}
                    aria-describedby={errors.color ? "cw-color-hint cw-color-err" : "cw-color-hint"}
                  />
                </div>
                <p id="cw-color-hint" className="text-[12px] text-ink-3">Text on it switches between light and dark so it stays readable.</p>
                {errors.color && <p id="cw-color-err" role="alert" className="text-[12px] text-red-400">{errors.color}</p>}
              </div>
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">Position</p>
                <Segmented
                  aria-label="Position"
                  items={[{ key: "left", label: "Bottom left" }, { key: "right", label: "Bottom right" }]}
                  value={form.position}
                  onChange={(v) => canEdit && set({ position: v })}
                />
              </div>
              <Field label="Agent name" hint="Shown next to replies. Leave empty to use each team member's own name." className="sm:col-span-1">
                <Input value={form.agent_name} onChange={(e) => set({ agent_name: e.target.value })} maxLength={60} placeholder="e.g. Priya from Support" />
              </Field>
              <Field label="Agent photo" hint="An image address starting with https://." error={errors.agent_avatar_url}>
                <Input type="url" value={form.agent_avatar_url} onChange={(e) => set({ agent_avatar_url: e.target.value.trim() })} placeholder="https://…" />
              </Field>
              <Field label="Welcome message" hint="The first message visitors see." className="sm:col-span-2">
                <Textarea rows={3} value={form.welcome_message} onChange={(e) => set({ welcome_message: e.target.value })} maxLength={500} />
              </Field>
            </div>
            <div className="mt-2 border-t border-line">
              <ToggleRow id="cw-brand" label={`Show "Powered by ${BRAND.name}"`} checked={form.show_branding} onChange={(v) => set({ show_branding: v })} disabled={!canEdit} />
            </div>
          </Section>

          <Section title="Visitor details" description="What to ask visitors so you can follow up. Matching contacts are found by email or phone; new visitors become contacts with the source “Website chat”.">
            <div className="grid gap-4 sm:grid-cols-3">
              {COLLECT_FIELDS.map((f) => (
                <Field key={f.key} label={f.label}>
                  <NativeSelect value={form.collect[f.key]} onChange={(e) => setCollect(f.key, e.target.value)}>
                    {COLLECT_MODES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </NativeSelect>
                </Field>
              ))}
            </div>
            <div className="mt-4 space-y-1.5">
              <p className="text-[12.5px] font-medium text-ink-2">When to ask</p>
              <Segmented aria-label="When to ask for details" items={askOptions} value={form.ask_mode} onChange={(v) => canEdit && set({ ask_mode: v })} />
              <p className="text-[12px] text-ink-3">
                {form.ask_mode === "before"
                  ? "Visitors fill in a short form before they can type."
                  : "Visitors can type straight away; the form appears after their first message."}
              </p>
            </div>
          </Section>

          <Section title="Availability" description="Outside these hours the chat shows as away. Visitors can still leave a message, and replies reach them by email if they have left.">
            <div className="divide-y divide-line">
              <ToggleRow id="cw-hours" label="Set business hours" hint="When off, the chat always shows as online." checked={hours.enabled} onChange={(v) => setHours({ enabled: v })} disabled={!canEdit} />
              {hours.enabled && (
                <div className="space-y-4 py-4">
                  <Field label="Time zone" error={errors.timezone} className="max-w-sm">
                    <NativeSelect value={hours.timezone} onChange={(e) => setHours({ timezone: e.target.value })}>
                      {(timezones.includes(hours.timezone) ? timezones : [hours.timezone, ...timezones]).map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>)}
                    </NativeSelect>
                  </Field>
                  <div role="group" aria-label="Opening hours" className="space-y-2">
                    {WEEK.map(({ key, label }) => {
                      const d = hours.days[key];
                      return (
                        <div key={key} className="grid grid-cols-[130px_minmax(0,1fr)] items-center gap-3">
                          <label className="flex items-center gap-2 text-[13px] text-ink">
                            <input type="checkbox" checked={d.open} onChange={(e) => setDay(key, { open: e.target.checked })} className="h-4 w-4 accent-[#3b76f6]" />
                            {label}
                          </label>
                          {d.open ? (
                            <div className="flex items-center gap-2">
                              <Input type="time" value={d.start} onChange={(e) => setDay(key, { start: e.target.value })} aria-label={`${label} opens at`} className="w-32" />
                              <span className="text-[12.5px] text-ink-3">to</span>
                              <Input type="time" value={d.end} onChange={(e) => setDay(key, { end: e.target.value })} aria-label={`${label} closes at`} className="w-32" />
                            </div>
                          ) : (
                            <span className="text-[12.5px] text-ink-3">Closed</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {errors.hours && <p role="alert" className="text-[12px] text-red-400">{errors.hours}</p>}
                </div>
              )}
              <div className="pt-4">
                <Field label="Away message" hint="Shown while you're away.">
                  <Textarea rows={2} value={form.offline_message} onChange={(e) => set({ offline_message: e.target.value })} maxLength={500} />
                </Field>
              </div>
            </div>
          </Section>

          <Section title="Allowed websites" description="Limit where this chat can appear, so nobody else can put it on their site.">
            <Field label="Websites" hint="One per line, like example.com (its subdomains are included). Leave empty to allow any website." error={errors.domains}>
              <Textarea rows={3} value={form.domains_text} onChange={(e) => set({ domains_text: e.target.value })} placeholder={"example.com\nshop.example.org"} spellCheck={false} className="font-mono text-[13px]" />
            </Field>
          </Section>
        </fieldset>

        <Section title="Add it to your website" description="Paste this code just before the closing </body> tag on every page where the chat should appear.">
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface-2 p-3 font-mono text-[12.5px] text-ink-2"><code>{snippet}</code></pre>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={copy}><Copy aria-hidden="true" />Copy Code</Button>
            <Button size="sm" variant="outline" asChild>
              <a href={frameUrl(origin, selectedId, env)} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden="true" />Open Test Chat<span className="sr-only"> (opens in a new tab)</span>
              </a>
            </Button>
          </div>
          <p className="mt-2 text-[12px] text-ink-3">The test chat works like a real visitor&apos;s: messages you send there create a contact and show in Conversations. Save your changes first.</p>
        </Section>

        <Section title="Delete widget" description="Removes the chat from every website using this code. Past conversations stay in Conversations.">
          {canDelete ? (
            <Button variant="destructive" size="sm" onClick={remove}><Trash2 aria-hidden="true" />Delete Widget</Button>
          ) : (
            // Viewers get the viewer explanation; other staff can edit but only admins can delete.
            <LockedButton
              variant="destructive"
              size="sm"
              icon={Trash2}
              label="Delete chat widgets"
              accountId={accountId}
              requestKey={REQUEST_KEY}
              reason={canEdit ? undefined : VIEWER_REASON}
              help={canEdit ? "Only account admins can delete chat widgets." : undefined}
            >
              Delete Widget
            </LockedButton>
          )}
        </Section>

        {canEdit ? (
          <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-2 border-t border-line bg-canvas/95 px-1 py-3 backdrop-blur">
            {dirty && <p className="mr-auto text-[12.5px] text-ink-3">You have unsaved changes.</p>}
            <Button variant="ghost" size="sm" disabled={!dirty || saving} onClick={() => select(widgets.find((w) => w.id === selectedId))}>Discard</Button>
            <Button size="sm" disabled={!dirty || saving} onClick={save}>{saving ? "Saving…" : "Save Changes"}</Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <LockedButton variant="default" size="sm" label="Edit chat widgets" {...lockProps}>Save Changes</LockedButton>
          </div>
        )}
      </div>

      <div className="min-w-0 xl:sticky xl:top-6 xl:self-start">
        <Section title="Live preview" actions={<Segmented aria-label="Preview" items={[{ key: "chat", label: "Chat" }, { key: "form", label: "Details" }, { key: "closed", label: "Closed" }]} value={previewMode} onChange={setPreviewMode} />}>
          <WidgetPreview w={normalizeWidget(form)} mode={previewMode} />
        </Section>
      </div>
    </div>
  );
}
