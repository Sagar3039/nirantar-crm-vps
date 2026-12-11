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
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonForm, SkeletonGroup } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect, Segmented } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";
import { loadChatWidgets, createChatWidget, updateChatWidget, deleteChatWidget } from "@/lib/appsLists";
import { useTranslation } from "@/i18n/react";

/** ChatWidget reads and writes: the live chat routes of the VPS (/v1/accounts/:a/chat-widgets). */
function widgetStore(accountId) {
  return {
    list: () => loadChatWidgets(accountId),
    create: async (data) => ({ id: (await createChatWidget(accountId, data)).id }),
    update: (id, patch) => updateChatWidget(accountId, id, patch),
    remove: (id) => deleteChatWidget(accountId, id),
  };
}
import {
  COLLECT_FIELDS, COLLECT_MODES, WEEK, newWidget, normalizeWidget, validateWidget, widgetDocFromForm,
  contrastText, isWithinBusinessHours, embedSnippet, frameUrl, chatEnv,
} from "./chatWidgetModel";

const REQUEST_KEY = "settings:chat-widget";

// What visitors see in the chat window: public/widget/frame.js is English-only, so the preview shows the same words
// (the settings around it are translated).
const VISITOR_TEXT = {
  fields: { name: "Name", email: "Email", phone: "Phone" },
  optional: " (optional)",
  startChat: "Start chat",
  saveDetails: "Save details",
  online: "Online",
  isOnline: (name) => `${name} is online`,
  away: "Away right now",
  beforeTitle: "Before we start",
  beforeLead: "Tell us a little about you so we can help.",
  afterTitle: "Leave your details",
  afterLead: "So we can follow up if you leave this page.",
  typeMessage: "Type your message…",
  poweredBy: (name) => `Powered by ${name}`,
};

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
  const { t } = useTranslation("settings");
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
            {VISITOR_TEXT.fields[f.key]}
            {w.collect[f.key] === "optional" && <span className="font-normal text-[#5b6170]">{VISITOR_TEXT.optional}</span>}
          </p>
          <div className="h-7 rounded-md border border-[#d1d5db] bg-white" />
        </div>
      ))}
      <span className="inline-flex h-7 items-center rounded-md px-3 text-[12px] font-semibold" style={{ background: brand, color: on }}>
        {w.ask_mode === "before" ? VISITOR_TEXT.startChat : VISITOR_TEXT.saveDetails}
      </span>
    </div>
  );

  return (
    <div role="img" aria-label={open ? t(left ? "chatWidget.preview.label_left_open" : "chatWidget.preview.label_right_open", { color: brand }) : t(left ? "chatWidget.preview.label_left" : "chatWidget.preview.label_right", { color: brand })} className="relative h-[560px] overflow-hidden rounded-xl border border-line bg-[#eef0f3]">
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
                {online ? (w.agent_name ? VISITOR_TEXT.isOnline(w.agent_name) : VISITOR_TEXT.online) : VISITOR_TEXT.away}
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
              fields.length ? form(VISITOR_TEXT.beforeTitle, VISITOR_TEXT.beforeLead) : <p className="pt-2 text-center text-[11.5px] text-[#5b6170]">{t("chatWidget.preview.no_details")}</p>
            ) : (
              <>
                <p className={bubbleMe} style={{ background: brand, color: on }}>{t("chatWidget.preview.sample_message")}</p>
                {mode === "form" && (fields.length ? form(VISITOR_TEXT.afterTitle, VISITOR_TEXT.afterLead) : <p className="pt-2 text-center text-[11.5px] text-[#5b6170]">{t("chatWidget.preview.no_details")}</p>)}
              </>
            )}
          </div>
          {!(mode === "form" && w.ask_mode === "before" && fields.length) && (
            <div className="flex items-center gap-2 border-t border-[#e5e7eb] px-2.5 py-2">
              <div className="h-8 flex-1 rounded-lg border border-[#d1d5db] px-2.5 text-[12px] leading-8 text-[#9ca3af]">{VISITOR_TEXT.typeMessage}</div>
              <span className="grid h-8 w-8 place-items-center rounded-lg" style={{ background: brand, color: on }}><SendHorizontal className="h-4 w-4" /></span>
            </div>
          )}
          {w.show_branding && <p className="pb-1.5 text-center text-[10.5px] text-[#5b6170]">{VISITOR_TEXT.poweredBy(BRAND.name)}</p>}
        </div>
      )}
      <span aria-hidden="true" className={cn("absolute bottom-4 grid h-14 w-14 place-items-center rounded-full shadow-lg", left ? "left-4" : "right-4")} style={{ background: brand, color: on }}>
        {open ? <X className="h-6 w-6" /> : <MessageCircle className="h-6 w-6" />}
      </span>
    </div>
  );
}

export default function ChatWidgetSettings({ accountId, agencyId, canEdit, canDelete }) {
  const { t } = useTranslation("settings");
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
      toast.error(errorText(err, t("chatWidget.load_failed")));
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
    !dirty || confirmAction({ title: t("chatWidget.discard_title"), description: t("chatWidget.discard_body"), confirmText: t("chatWidget.discard_confirm"), tone: "danger" });

  const create = async () => {
    if (!(await discardOk())) return;
    setCreating(true);
    const now = new Date().toISOString();
    try {
      const data = { ...newWidget(accountId, agencyId, { timezone: browserTimezone() }), created_at: now, updated_at: now };
      if (widgets.length) data.name = `Website chat ${widgets.length + 1}`;
      const ref = await widgetStore(accountId).create(data);
      toast.success(t("chatWidget.created"));
      await load(ref.id);
    } catch (err) {
      toast.error(errorText(err, t("chatWidget.create_failed")));
    } finally {
      setCreating(false);
    }
  };

  const save = async () => {
    const errs = validateWidget(form, t);
    setErrors(errs);
    if (Object.keys(errs).length) {
      toast.error(t("chatWidget.needs_attention"));
      return;
    }
    setSaving(true);
    try {
      await widgetStore(accountId).update(selectedId, { ...widgetDocFromForm(form), updated_at: new Date().toISOString() });
      toast.success(t("chatWidget.saved"));
      await load(selectedId);
    } catch (err) {
      toast.error(errorText(err, t("chatWidget.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: t("chatWidget.delete_title", { name: form.name }),
      description: t("chatWidget.delete_body"),
      confirmText: t("chatWidget.delete"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await widgetStore(accountId).remove(selectedId);
      toast.success(t("chatWidget.deleted"));
      await load();
    } catch (err) {
      toast.error(errorText(err, t("chatWidget.delete_failed")));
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
      toast.success(t("chatWidget.copied"));
    } catch {
      toast.error(t("chatWidget.copy_failed"));
    }
  };

  if (loading && !form) {
    return (
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Section><SkeletonForm fields={6} label={t("common:status.loading")} /></Section>
        <Section><SkeletonGroup label={t("common:status.loading")}><Skeleton className="h-[420px] w-full rounded-xl" /></SkeletonGroup></Section>
      </div>
    );
  }

  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: t("chatWidget.viewer_reason") };

  if (!form) {
    return (
      <Section>
        <EmptyState
          icon={MessageCircle}
          title={t("chatWidget.empty_title")}
          body={t("chatWidget.empty_body")}
          action={canEdit
            ? <Button size="sm" onClick={create} disabled={creating}><Plus aria-hidden="true" />{creating ? t("chatWidget.creating") : t("chatWidget.create")}</Button>
            : <LockedButton variant="default" size="sm" icon={Plus} label={t("chatWidget.create_label")} {...lockProps}>{t("chatWidget.create")}</LockedButton>}
        />
      </Section>
    );
  }

  const hours = form.business_hours;
  const askOptions = [
    { key: "before", label: t("chatWidget.ask.before") },
    { key: "after", label: t("chatWidget.ask.after") },
  ];

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-w-0 flex-col gap-6">
        {!canEdit && (
          <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
            <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
            <span className="min-w-0 flex-1">{t("chatWidget.view_only")}</span>
            <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("chatWidget.edit_label")}>
              {t("chatWidget.request_edit_access")}
            </RequestAccessButton>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {widgets.length > 1 ? (
              <NativeSelect aria-label={t("chatWidget.widget")} value={selectedId} onChange={(e) => pick(e.target.value)} className="w-64">
                {widgets.map((w) => <option key={w.id} value={w.id}>{w.name || t("chatWidget.default_name")}</option>)}
              </NativeSelect>
            ) : (
              <p className="truncate text-[14px] font-semibold text-ink">{form.name}</p>
            )}
            <StatusPill tone={form.enabled ? "green" : "neutral"}>{form.enabled ? t("chatWidget.on") : t("chatWidget.off")}</StatusPill>
            {dirty && <StatusPill tone="amber" dot={false}>{t("chatWidget.unsaved")}</StatusPill>}
          </div>
          {canEdit ? (
            <Button variant="outline" size="sm" onClick={create} disabled={creating}>
              <Plus aria-hidden="true" />{t("chatWidget.new")}
            </Button>
          ) : (
            <LockedButton size="sm" icon={Plus} label={t("chatWidget.create_label")} {...lockProps}>{t("chatWidget.new")}</LockedButton>
          )}
        </div>

        <fieldset disabled={!canEdit} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
          <legend className="sr-only">{t("chatWidget.legend")}</legend>
          <Section title={t("chatWidget.status_title")} description={t("chatWidget.status_description")} bodyClassName="divide-y divide-line">
            <ToggleRow id="cw-enabled" label={t("chatWidget.enabled")} hint={t("chatWidget.enabled_hint")} checked={form.enabled} onChange={(v) => set({ enabled: v })} disabled={!canEdit} />
            <ToggleRow id="cw-sites" label={t("chatWidget.on_sites")} hint={t("chatWidget.on_sites_hint")} checked={form.show_on_sites} onChange={(v) => set({ show_on_sites: v })} disabled={!canEdit} />
          </Section>

          <Section title={t("chatWidget.appearance_title")} description={t("chatWidget.appearance_description")}>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("chatWidget.name")} required hint={t("chatWidget.name_hint")} error={errors.name}>
                <Input value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} />
              </Field>
              <Field label={t("chatWidget.window_title")} required error={errors.title}>
                <Input value={form.title} onChange={(e) => set({ title: e.target.value })} maxLength={60} placeholder={t("chatWidget.window_title_placeholder")} />
              </Field>
              <div className="space-y-1.5">
                <label htmlFor="cw-color" className="block text-[12.5px] font-medium text-ink-2">{t("chatWidget.colour")}</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    aria-label={t("chatWidget.pick_colour")}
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
                <p id="cw-color-hint" className="text-[12px] text-ink-3">{t("chatWidget.colour_hint")}</p>
                {errors.color && <p id="cw-color-err" role="alert" className="text-[12px] text-red-400">{errors.color}</p>}
              </div>
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">{t("chatWidget.position")}</p>
                <Segmented
                  aria-label={t("chatWidget.position")}
                  items={[{ key: "left", label: t("chatWidget.bottom_left") }, { key: "right", label: t("chatWidget.bottom_right") }]}
                  value={form.position}
                  onChange={(v) => canEdit && set({ position: v })}
                />
              </div>
              <Field label={t("chatWidget.agent_name")} hint={t("chatWidget.agent_name_hint")} className="sm:col-span-1">
                <Input value={form.agent_name} onChange={(e) => set({ agent_name: e.target.value })} maxLength={60} placeholder={t("chatWidget.agent_name_placeholder")} />
              </Field>
              <Field label={t("chatWidget.agent_photo")} hint={t("chatWidget.agent_photo_hint")} error={errors.agent_avatar_url}>
                <Input type="url" value={form.agent_avatar_url} onChange={(e) => set({ agent_avatar_url: e.target.value.trim() })} placeholder="https://…" />
              </Field>
              <Field label={t("chatWidget.welcome")} hint={t("chatWidget.welcome_hint")} className="sm:col-span-2">
                <Textarea rows={3} value={form.welcome_message} onChange={(e) => set({ welcome_message: e.target.value })} maxLength={500} />
              </Field>
            </div>
            <div className="mt-2 border-t border-line">
              <ToggleRow id="cw-brand" label={t("chatWidget.show_branding", { name: BRAND.name })} checked={form.show_branding} onChange={(v) => set({ show_branding: v })} disabled={!canEdit} />
            </div>
          </Section>

          <Section title={t("chatWidget.visitor_title")} description={t("chatWidget.visitor_description")}>
            <div className="grid gap-4 sm:grid-cols-3">
              {COLLECT_FIELDS.map((f) => (
                <Field key={f.key} label={t(f.labelKey)}>
                  <NativeSelect value={form.collect[f.key]} onChange={(e) => setCollect(f.key, e.target.value)}>
                    {COLLECT_MODES.map((m) => <option key={m.value} value={m.value}>{t(m.labelKey)}</option>)}
                  </NativeSelect>
                </Field>
              ))}
            </div>
            <div className="mt-4 space-y-1.5">
              <p className="text-[12.5px] font-medium text-ink-2">{t("chatWidget.when_to_ask")}</p>
              <Segmented aria-label={t("chatWidget.when_to_ask_label")} items={askOptions} value={form.ask_mode} onChange={(v) => canEdit && set({ ask_mode: v })} />
              <p className="text-[12px] text-ink-3">
                {form.ask_mode === "before"
                  ? t("chatWidget.ask.before_hint")
                  : t("chatWidget.ask.after_hint")}
              </p>
            </div>
          </Section>

          <Section title={t("chatWidget.availability_title")} description={t("chatWidget.availability_description")}>
            <div className="divide-y divide-line">
              <ToggleRow id="cw-hours" label={t("chatWidget.hours")} hint={t("chatWidget.hours_hint")} checked={hours.enabled} onChange={(v) => setHours({ enabled: v })} disabled={!canEdit} />
              {hours.enabled && (
                <div className="space-y-4 py-4">
                  <Field label={t("chatWidget.timezone")} error={errors.timezone} className="max-w-sm">
                    <NativeSelect value={hours.timezone} onChange={(e) => setHours({ timezone: e.target.value })}>
                      {(timezones.includes(hours.timezone) ? timezones : [hours.timezone, ...timezones]).map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>)}
                    </NativeSelect>
                  </Field>
                  <div role="group" aria-label={t("chatWidget.opening_hours")} className="space-y-2">
                    {WEEK.map(({ key, labelKey }) => {
                      const d = hours.days[key];
                      const label = t(labelKey);
                      return (
                        <div key={key} className="grid grid-cols-[130px_minmax(0,1fr)] items-center gap-3">
                          <label className="flex items-center gap-2 text-[13px] text-ink">
                            <input type="checkbox" checked={d.open} onChange={(e) => setDay(key, { open: e.target.checked })} className="h-4 w-4 accent-[#3b76f6]" />
                            {label}
                          </label>
                          {d.open ? (
                            <div className="flex items-center gap-2">
                              <Input type="time" value={d.start} onChange={(e) => setDay(key, { start: e.target.value })} aria-label={t("chatWidget.opens_at", { day: label })} className="w-32" />
                              <span className="text-[12.5px] text-ink-3">{t("chatWidget.to")}</span>
                              <Input type="time" value={d.end} onChange={(e) => setDay(key, { end: e.target.value })} aria-label={t("chatWidget.closes_at", { day: label })} className="w-32" />
                            </div>
                          ) : (
                            <span className="text-[12.5px] text-ink-3">{t("chatWidget.closed")}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {errors.hours && <p role="alert" className="text-[12px] text-red-400">{errors.hours}</p>}
                </div>
              )}
              <div className="pt-4">
                <Field label={t("chatWidget.away_message")} hint={t("chatWidget.away_message_hint")}>
                  <Textarea rows={2} value={form.offline_message} onChange={(e) => set({ offline_message: e.target.value })} maxLength={500} />
                </Field>
              </div>
            </div>
          </Section>

          <Section title={t("chatWidget.domains_title")} description={t("chatWidget.domains_description")}>
            <Field label={t("chatWidget.websites")} hint={t("chatWidget.websites_hint")} error={errors.domains}>
              {/* i18n-ignore */}
              <Textarea rows={3} value={form.domains_text} onChange={(e) => set({ domains_text: e.target.value })} placeholder={"example.com\nshop.example.org"} spellCheck={false} className="font-mono text-[13px]" />
            </Field>
          </Section>
        </fieldset>

        <Section title={t("chatWidget.embed_title")} description={t("chatWidget.embed_description")}>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface-2 p-3 font-mono text-[12.5px] text-ink-2"><code>{snippet}</code></pre>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={copy}><Copy aria-hidden="true" />{t("chatWidget.copy_code")}</Button>
            <Button size="sm" variant="outline" asChild>
              <a href={frameUrl(origin, selectedId, env)} target="_blank" rel="noopener noreferrer">
                <ExternalLink aria-hidden="true" />{t("chatWidget.open_test")}<span className="sr-only">{t("common:legal.new_tab")}</span>
              </a>
            </Button>
          </div>
          <p className="mt-2 text-[12px] text-ink-3">{t("chatWidget.test_note")}</p>
        </Section>

        <Section title={t("chatWidget.delete_section")} description={t("chatWidget.delete_section_description")}>
          {canDelete ? (
            <Button variant="destructive" size="sm" onClick={remove}><Trash2 aria-hidden="true" />{t("chatWidget.delete")}</Button>
          ) : (
            // Viewers get the viewer explanation; other staff can edit but only admins can delete.
            <LockedButton
              variant="destructive"
              size="sm"
              icon={Trash2}
              label={t("chatWidget.delete_label")}
              accountId={accountId}
              requestKey={REQUEST_KEY}
              reason={canEdit ? undefined : t("chatWidget.viewer_reason")}
              help={canEdit ? t("chatWidget.delete_admin_only") : undefined}
            >
              {t("chatWidget.delete")}
            </LockedButton>
          )}
        </Section>

        {canEdit ? (
          <div className="sticky bottom-0 z-10 -mx-1 flex items-center justify-end gap-2 border-t border-line bg-canvas/95 px-1 py-3 backdrop-blur">
            {dirty && <p className="mr-auto text-[12.5px] text-ink-3">{t("chatWidget.unsaved_note")}</p>}
            <Button variant="ghost" size="sm" disabled={!dirty || saving} onClick={() => select(widgets.find((w) => w.id === selectedId))}>{t("chatWidget.discard")}</Button>
            <Button size="sm" disabled={!dirty || saving} onClick={save}>{saving ? t("common:status.saving") : t("common:actions.save_changes")}</Button>
          </div>
        ) : (
          <div className="flex justify-end">
            <LockedButton variant="default" size="sm" label={t("chatWidget.edit_label")} {...lockProps}>{t("common:actions.save_changes")}</LockedButton>
          </div>
        )}
      </div>

      <div className="min-w-0 xl:sticky xl:top-6 xl:self-start">
        <Section title={t("chatWidget.preview.title")} actions={<Segmented aria-label={t("chatWidget.preview.label")} items={[{ key: "chat", label: t("chatWidget.preview.chat") }, { key: "form", label: t("chatWidget.preview.details") }, { key: "closed", label: t("chatWidget.closed") }]} value={previewMode} onChange={setPreviewMode} />}>
          <WidgetPreview w={normalizeWidget(form)} mode={previewMode} />
        </Section>
      </div>
    </div>
  );
}
