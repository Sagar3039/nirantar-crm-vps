/**
 * Social post composer: one post to many accounts, customised per network.
 *   accounts            pick any connected accounts (one network may have several)
 *   caption             shared caption + per-network override, live length counters (Bluesky counts graphemes)
 *   media               from Media Storage (MediaPicker); dimensions / duration read in the browser for the checks
 *   per network         caption, first comment, title, privacy, TikTok options, Business Profile button, link
 *   checks              the same rules the server applies (socialModel.validatePost), errors block, warnings don't
 *   preview             how the post reads on each chosen network
 *   when                Post now, Schedule (date + time in the sub-account's zone, IST by default), Recurring,
 *                       Evergreen queue, or Save as Draft
 *   AI                  write / improve / shorten / hashtags, only when the platform has an AI key
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ImagePlus, Smile, Sparkles, X, Film, TriangleAlert, CircleCheck, Info, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FormDialog, Field, Segmented, NativeSelect } from "@/components/app/kit";
import MediaPicker from "@/components/marketing/MediaPicker";
import { cn } from "@/lib/utils";
import { AccountAvatar, NetworkGlyph } from "./NetworkIcon";
import { callPlanner } from "./socialApi";
import {
  RULES, validatePost, captionCounters, textFor, linkFor, firstCommentFor, mediaKind, mediaFromFile, probeMedia,
  utcToLocal, zoneLabel, normalizeRecurrence, upcomingOccurrences, formatWhen, WEEKDAY_NAMES,
} from "./socialModel";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";

const EMOJI = ["😀", "😍", "🥳", "🔥", "✨", "🎉", "👏", "🙌", "💯", "❤️", "👍", "🙏", "😊", "😎", "🤩", "📣", "📢", "🛍️", "🎁", "💡", "📅", "⏰", "📍", "✅", "🚀", "🌟", "☕", "🍰", "🪔", "🌸", "🎯", "📸", "🎥", "💬", "👉", "➡️", "🏷️", "💰", "🇮🇳", "🤝"];
const TT_PRIVACY = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];
const GBP_CTA = ["", "LEARN_MORE", "BOOK", "ORDER", "SHOP", "SIGN_UP", "CALL"];
const MODES = ["now", "schedule", "recurring", "queue"];
const TT_SWITCHES = ["disable_comment", "disable_duet", "disable_stitch", "brand_organic", "brand_content"];
/** Short weekday name, 0 = Sunday (2023-01-01 was a Sunday). */
const dowShort = (i) => formatDate(Date.UTC(2023, 0, 1 + i), { weekday: "short", timeZone: "UTC" });

const fmtBytes = (n) => (!n ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.round(n / 1e3)} KB`);

function defaultWhen(tz) {
  const t = Math.ceil((Date.now() + 60 * 60 * 1000) / (15 * 60 * 1000)) * 15 * 60 * 1000;
  return utcToLocal(t, tz);
}

function initialState(initial, tz, accounts) {
  const p = initial?.post || {};
  const when = Number.isFinite(p.scheduled_ms) && p.scheduled_ms > Date.now() ? utcToLocal(p.scheduled_ms, tz) : defaultWhen(tz);
  const today = utcToLocal(Date.now(), tz);
  const usable = accounts.filter((a) => a.status !== "needs_reconnect");
  const rec = p.recurrence || { freq: "weekly", interval: 1, weekdays: [new Date().getDay()], time: when.time, start_date: today.date, until: null, count: null };
  return {
    selected: new Set(p.account_ids?.length ? p.account_ids : usable.length === 1 ? [usable[0].id] : []),
    text: p.text || "",
    link: p.link || "",
    media: p.media || [],
    overrides: p.overrides || {},
    mode: initial?.mode || (p.status === "recurring" ? "recurring" : p.status === "queued" ? "queue" : "schedule"),
    date: when.date,
    time: when.time,
    categoryId: p.category_id || "",
    recurrence: { ...rec, endMode: rec.until ? "until" : rec.count ? "count" : "never" },
  };
}

function PreviewCard({ network, account, content }) {
  const { t } = useTranslation("marketing");
  const text = textFor(content, network);
  const link = linkFor(content, network);
  const media = content.media || [];
  const comment = firstCommentFor(content, network);
  const r = RULES[network];
  return (
    <div className="rounded-xl border border-line bg-surface-1 p-3">
      <div className="flex items-center gap-2">
        <AccountAvatar account={account || { network, name: r.label }} size={30} />
        <div className="min-w-0">
          <p className="truncate text-[12.5px] font-semibold text-ink">{account?.name || r.label}</p>
          <p className="text-[11px] text-ink-3">{t("social.composer.previewOf", { network: r.label })}</p>
        </div>
      </div>
      {network === "youtube" && content.overrides?.youtube?.title && <p className="mt-2 text-[13px] font-semibold text-ink">{content.overrides.youtube.title}</p>}
      {text && <p className="mt-2 whitespace-pre-wrap break-words text-[13px] leading-5 text-ink-2">{text.length > 600 ? `${text.slice(0, 600)}…` : text}</p>}
      {media.length > 0 && (
        <div className={cn("mt-2 grid gap-1 overflow-hidden rounded-lg", media.length === 1 ? "grid-cols-1" : "grid-cols-2")}>
          {media.slice(0, 4).map((m, i) => (
            <div key={`${m.url}-${i}`} className="relative aspect-square bg-surface-3">
              {mediaKind(m) === "video" ? (
                <video src={m.url} muted playsInline preload="metadata" className="h-full w-full object-cover" />
              ) : (
                <img src={m.url} alt={m.alt || ""} className="h-full w-full object-cover" />
              )}
              {i === 3 && media.length > 4 && <span className="absolute inset-0 grid place-items-center bg-black/60 text-[14px] font-semibold text-white">+{media.length - 4}</span>}
            </div>
          ))}
        </div>
      )}
      {link && !media.length && r.link_preview && (
        <div className="mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2">
          <p className="truncate text-[12px] text-ink-3">{(() => { try { return new URL(link).hostname; } catch { return link; } })()}</p>
          <p className="truncate text-[12.5px] text-blue-300">{link}</p>
        </div>
      )}
      {comment && r.first_comment && (
        <p className="mt-2 border-t border-line pt-2 text-[12px] text-ink-3"><span className="font-medium text-ink-2">{t("social.composer.firstCommentLabel")}</span> {comment}</p>
      )}
    </div>
  );
}

export default function SocialComposer({ open, onOpenChange, accountId, accounts, status, categories = [], initial, onSaved, onCreateCategory }) {
  const { t } = useTranslation("marketing");
  const tz = status?.timezone || "Asia/Kolkata";
  const [s, setS] = useState(() => initialState(initial, tz, accounts));
  const [tab, setTab] = useState("all");
  const [previewNet, setPreviewNet] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(null); // "draft" | "submit"
  const [aiOpen, setAiOpen] = useState(false);
  const [ai, setAi] = useState({ prompt: "", tone: "friendly", busy: false });
  const textRef = useRef(null);
  const editingId = initial?.post?.id && !initial?.duplicate ? initial.post.id : null;

  useEffect(() => {
    if (open) {
      setS(initialState(initial, tz, accounts));
      setTab("all");
    }
  }, [open]);

  const set = (patch) => setS((cur) => ({ ...cur, ...patch }));
  const chosen = accounts.filter((a) => s.selected.has(a.id));
  const category = categories.find((c) => c.id === s.categoryId) || null;
  const targetAccounts = s.mode === "queue" ? accounts.filter((a) => (category?.account_ids || []).includes(a.id)) : chosen;
  const networks = useMemo(() => [...new Set(targetAccounts.map((a) => a.network))], [targetAccounts]);
  const content = useMemo(() => ({ text: s.text, link: s.link, media: s.media, overrides: s.overrides }), [s.text, s.link, s.media, s.overrides]);
  const check = useMemo(() => validatePost(content, networks), [content, networks]);
  const counters = captionCounters(content, networks);
  const activeNet = tab !== "all" && networks.includes(tab) ? tab : null;
  const previewNetwork = networks.includes(previewNet) ? previewNet : networks[0] || null;

  const setOverride = (network, patch) => setS((cur) => {
    const next = { ...(cur.overrides[network] || {}), ...patch };
    for (const k of Object.keys(next)) if (next[k] === "" || next[k] === false || next[k] === undefined) delete next[k];
    const overrides = { ...cur.overrides };
    if (Object.keys(next).length) overrides[network] = next;
    else delete overrides[network];
    return { ...cur, overrides };
  });

  const captionValue = activeNet ? s.overrides[activeNet]?.text ?? "" : s.text;
  const setCaption = (v) => (activeNet ? setOverride(activeNet, { text: v }) : set({ text: v }));

  const insertAtCursor = (str) => {
    const el = textRef.current;
    const v = captionValue;
    if (!el) return setCaption(`${v}${str}`);
    const start = el.selectionStart ?? v.length;
    const end = el.selectionEnd ?? v.length;
    setCaption(`${v.slice(0, start)}${str}${v.slice(end)}`);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + str.length, start + str.length);
    });
  };

  const toggleAccount = (id) => setS((cur) => {
    const n = new Set(cur.selected);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return { ...cur, selected: n };
  });

  const addMedia = async (file) => {
    const item = mediaFromFile(file);
    setS((cur) => ({ ...cur, media: [...cur.media, item] }));
    const probe = await probeMedia(item);
    if (Object.keys(probe).length) setS((cur) => ({ ...cur, media: cur.media.map((m) => (m.url === item.url ? { ...m, ...probe } : m)) }));
  };

  const runAi = async (action) => {
    setAi((a) => ({ ...a, busy: action }));
    try {
      const r = await callPlanner("ai_caption", { accountId, action, prompt: ai.prompt, text: captionValue || s.text, network: activeNet || networks[0] || null, tone: ai.tone });
      if (action === "hashtags") setCaption(`${captionValue}${captionValue ? "\n\n" : ""}${r.text}`);
      else setCaption(r.text);
      setAiOpen(false);
    } catch (err) {
      toast.error(err?.message || t("social.composer.aiFailed"));
    } finally {
      setAi((a) => ({ ...a, busy: false }));
    }
  };

  const recurrenceRule = useMemo(() => {
    if (s.mode !== "recurring") return null;
    const r = s.recurrence;
    try {
      return { rule: normalizeRecurrence({ ...r, until: r.endMode === "until" ? r.until : null, count: r.endMode === "count" ? r.count : null }), error: null };
    } catch (err) {
      return { rule: null, error: err.message };
    }
  }, [s.mode, s.recurrence]);

  const save = async (mode) => {
    setSaving(mode === "draft" ? "draft" : "submit");
    try {
      const payload = {
        accountId,
        id: editingId || undefined,
        mode,
        post: content,
        account_ids: [...s.selected],
        date: s.date,
        time: s.time,
        category_id: s.categoryId || undefined,
        recurrence: recurrenceRule?.rule || undefined,
      };
      const r = await callPlanner("save_post", payload);
      const msg = {
        draft: t("social.composer.saved.draft"),
        now: r.status === "published" ? t("social.planner.published") : r.status === "failed" ? t("social.composer.saved.failed") : r.status === "partial" ? t("social.composer.saved.partial") : t("social.composer.saved.publishing"),
        schedule: t("social.composer.saved.scheduled", { when: `${formatWhen(r.scheduled_ms, tz)} ${zoneLabel(tz)}` }),
        queue: t("social.composer.saved.queued", { name: category?.name || "Evergreen" }),
        recurring: t("social.composer.saved.recurring", { when: `${formatWhen(r.scheduled_ms, tz)} ${zoneLabel(tz)}` }),
      }[mode];
      if (mode === "now" && r.status === "failed") toast.error(msg);
      else toast.success(msg);
      onSaved?.(r);
      onOpenChange(false);
    } catch (err) {
      toast.error(err?.message || t("social.composer.saveFailed"));
    } finally {
      setSaving(null);
    }
  };

  const blocking = check.blocking;
  const needsAccounts = s.mode !== "queue" && !s.selected.size;
  const submitDisabled = needsAccounts || blocking || (s.mode === "queue" && !category) || (s.mode === "recurring" && !recurrenceRule?.rule);
  const submitText = { now: t("social.composer.submit.now"), schedule: editingId ? t("social.composer.submit.update") : t("social.composer.submit.schedule"), recurring: t("social.composer.submit.recurring"), queue: t("social.composer.submit.queue") }[s.mode];
  const r = s.recurrence;
  const errorCount = Object.values(check.byNetwork).flat().filter((i) => i.level === "error").length;

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={editingId ? t("social.composer.edit") : t("social.planner.create")}
      description={t("social.composer.body")}
      onSubmit={() => save(s.mode)}
      submitText={submitText}
      submitting={saving === "submit"}
      submitDisabled={submitDisabled || Boolean(saving)}
      footerStart={
        <Button type="button" variant="outline" disabled={Boolean(saving) || (!s.text.trim() && !s.media.length && !s.link.trim())} onClick={() => save("draft")}>
          {saving === "draft" ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          {t("social.composer.saveDraft")}
        </Button>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-5">
          {/* accounts */}
          <fieldset>
            <legend className="mb-2 text-[12.5px] font-medium text-ink-2">{t("social.composer.postTo")}</legend>
            {s.mode === "queue" ? (
              <p className="text-[12.5px] text-ink-3">{category ? t("social.composer.evergreenTo", { list: targetAccounts.map((a) => a.name).join(", ") || t("social.composer.noneConnected") }) : t("social.composer.evergreenGoes")}</p>
            ) : accounts.length ? (
              <div className="flex flex-wrap gap-2">
                {accounts.map((a) => {
                  const on = s.selected.has(a.id);
                  const off = a.status === "needs_reconnect";
                  return (
                    <button
                      key={a.id}
                      type="button"
                      aria-pressed={on}
                      disabled={off}
                      title={off ? t("social.composer.reconnectFirst") : `${RULES[a.network]?.label}: ${a.name}`}
                      onClick={() => toggleAccount(a.id)}
                      className={cn("flex h-9 max-w-[220px] items-center gap-2 rounded-full border pl-1 pr-3 text-[12.5px] transition-colors", on ? "border-primary bg-primary/10 text-ink" : "border-line bg-surface-2 text-ink-3 hover:text-ink", off && "opacity-50")}
                    >
                      <AccountAvatar account={a} size={26} />
                      <span className="truncate">{a.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-[12.5px] text-ink-3">{t("social.composer.connectFirst")}</p>
            )}
          </fieldset>

          {/* per-network customise */}
          {networks.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-ink-3">{t("social.composer.customize")}</span>
              <Segmented
                aria-label={t("social.composer.customizeLabel")}
                items={[{ key: "all", label: t("social.composer.allNetworks") }, ...networks.map((n) => ({ key: n, label: <span className="inline-flex items-center gap-1.5"><NetworkGlyph network={n} className="h-3.5 w-3.5" />{RULES[n].short_label || RULES[n].label}{s.overrides[n] ? " •" : ""}</span> }))]}
                value={activeNet || "all"}
                onChange={setTab}
              />
            </div>
          )}

          {/* caption */}
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label htmlFor="social-caption" className="text-[12.5px] font-medium text-ink-2">{activeNet ? t("social.composer.captionOf", { network: RULES[activeNet].label }) : t("social.composer.caption")}</label>
              <div className="flex items-center gap-1">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" aria-label={t("social.composer.insertEmoji")}><Smile aria-hidden="true" /></Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-64 p-2">
                    <div className="grid grid-cols-8 gap-1">
                      {EMOJI.map((e) => (
                        <button key={e} type="button" onClick={() => insertAtCursor(e)} className="grid h-7 w-7 place-items-center rounded-md text-[16px] hover:bg-surface-3" aria-label={t("social.composer.insert", { value: e })}>{e}</button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
                {status?.ai && (
                  <Popover open={aiOpen} onOpenChange={setAiOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="ghost" size="sm"><Sparkles aria-hidden="true" />AI</Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-80 space-y-3 p-3">
                      <Field label={t("social.composer.aiAbout")}>
                        <Textarea rows={3} value={ai.prompt} onChange={(e) => setAi((a) => ({ ...a, prompt: e.target.value }))} placeholder={t("social.composer.aiPlaceholder")} />
                      </Field>
                      <Field label={t("social.composer.tone")}>
                        <NativeSelect value={ai.tone} onChange={(e) => setAi((a) => ({ ...a, tone: e.target.value }))}>
                          {["friendly", "professional", "playful", "bold", "informative"].map((tone) => <option key={tone} value={tone}>{t(`social.composer.tones.${tone}`)}</option>)}
                        </NativeSelect>
                      </Field>
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" disabled={!ai.prompt.trim() || Boolean(ai.busy)} onClick={() => runAi("write")}>{ai.busy === "write" ? t("social.composer.writing") : t("social.composer.write")}</Button>
                        <Button type="button" size="sm" variant="outline" disabled={!captionValue.trim() || Boolean(ai.busy)} onClick={() => runAi("rewrite")}>{t("social.composer.improve")}</Button>
                        <Button type="button" size="sm" variant="outline" disabled={!captionValue.trim() || Boolean(ai.busy)} onClick={() => runAi("shorten")}>{t("social.composer.shorten")}</Button>
                        <Button type="button" size="sm" variant="outline" disabled={!captionValue.trim() || Boolean(ai.busy)} onClick={() => runAi("hashtags")}>{t("social.composer.hashtags")}</Button>
                      </div>
                      <p className="text-[11.5px] text-ink-3">{t("social.composer.aiCost")}</p>
                    </PopoverContent>
                  </Popover>
                )}
              </div>
            </div>
            <Textarea
              id="social-caption"
              ref={textRef}
              rows={6}
              value={captionValue}
              onChange={(e) => setCaption(e.target.value)}
              placeholder={activeNet ? t("social.composer.overridePlaceholder", { network: RULES[activeNet].label }) : t("social.composer.captionPlaceholder")}
            />
            {counters.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1" aria-label={t("social.composer.lengthPer")}>
                {counters.map((c) => (
                  <span key={c.network} className={cn("inline-flex items-center gap-1 text-[11.5px] tabular-nums", c.over ? "text-red-300" : "text-ink-3")}>
                    <NetworkGlyph network={c.network} className="h-3 w-3" />
                    {formatNumber(c.used)}/{formatNumber(c.max)}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* network-specific options */}
          {activeNet && (
            <div className="grid gap-3 rounded-lg border border-line bg-surface-2 p-3 sm:grid-cols-2">
              {RULES[activeNet].first_comment && (
                <Field label={t("social.composer.firstComment")} hint={t("social.composer.firstCommentHint")} className="sm:col-span-2">
                  <Input value={s.overrides[activeNet]?.first_comment || ""} onChange={(e) => setOverride(activeNet, { first_comment: e.target.value })} placeholder={t("social.composer.firstCommentPlaceholder")} />
                </Field>
              )}
              {RULES[activeNet].title_max && (
                <Field label={activeNet === "youtube" ? t("social.composer.videoTitle") : t("social.composer.pinTitle")} required={Boolean(RULES[activeNet].title_required)}>
                  <Input value={s.overrides[activeNet]?.title || ""} maxLength={RULES[activeNet].title_max} onChange={(e) => setOverride(activeNet, { title: e.target.value })} />
                </Field>
              )}
              {activeNet === "youtube" && (
                <Field label={t("social.composer.visibility")}>
                  <NativeSelect value={s.overrides.youtube?.privacy || "public"} onChange={(e) => setOverride("youtube", { privacy: e.target.value === "public" ? "" : e.target.value })}>
                    <option value="public">{t("social.composer.public")}</option>
                    <option value="unlisted">{t("social.composer.unlisted")}</option>
                    <option value="private">{t("social.composer.private")}</option>
                  </NativeSelect>
                </Field>
              )}
              {activeNet === "tiktok" && (
                <>
                  <Field label={t("social.composer.whoCanSee")} required>
                    <NativeSelect value={s.overrides.tiktok?.privacy || ""} onChange={(e) => setOverride("tiktok", { privacy: e.target.value })}>
                      <option value="">{t("social.composer.choose")}</option>
                      {TT_PRIVACY.map((v) => <option key={v} value={v}>{t(`social.composer.ttPrivacy.${v}`)}</option>)}
                    </NativeSelect>
                  </Field>
                  <div className="space-y-2 sm:col-span-2">
                    {TT_SWITCHES.map((k) => (
                      <label key={k} className="flex items-center justify-between gap-3 text-[12.5px] text-ink-2">
                        {t(`social.composer.ttSwitch.${k}`)}
                        <Switch checked={s.overrides.tiktok?.[k] === true} onCheckedChange={(v) => setOverride("tiktok", { [k]: v })} />
                      </label>
                    ))}
                  </div>
                </>
              )}
              {activeNet === "gbp" && (
                <Field label={t("social.composer.button")}>
                  <NativeSelect value={s.overrides.gbp?.cta || ""} onChange={(e) => setOverride("gbp", { cta: e.target.value })}>
                    {GBP_CTA.map((v) => <option key={v} value={v}>{t(`social.composer.cta.${v || "NONE"}`)}</option>)}
                  </NativeSelect>
                </Field>
              )}
              {RULES[activeNet].link_preview && (
                <Field label={t("social.composer.linkFor")} hint={t("social.composer.linkForHint")}>
                  <Input value={s.overrides[activeNet]?.link || ""} onChange={(e) => setOverride(activeNet, { link: e.target.value })} placeholder="https://" inputMode="url" />
                </Field>
              )}
            </div>
          )}

          {/* media + link */}
          {!activeNet && (
            <>
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[12.5px] font-medium text-ink-2">{t("social.composer.media")}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen(true)}><ImagePlus aria-hidden="true" />{t("social.composer.addMedia")}</Button>
                </div>
                {s.media.length ? (
                  <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label={t("social.composer.attached")}>
                    {s.media.map((m, i) => (
                      <li key={`${m.url}-${i}`} className="overflow-hidden rounded-lg border border-line bg-surface-2">
                        <div className="relative aspect-video bg-surface-3">
                          {mediaKind(m) === "video" ? <video src={m.url} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={m.url} alt={m.alt || ""} className="h-full w-full object-cover" />}
                          <button type="button" aria-label={t("social.composer.remove", { name: m.name || t("social.composer.mediaWord") })} onClick={() => set({ media: s.media.filter((_, j) => j !== i) })} className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-md bg-black/60 text-white hover:bg-black/80">
                            <X aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                          {mediaKind(m) === "video" && <Film aria-hidden="true" className="absolute bottom-1 left-1 h-4 w-4 text-white" />}
                        </div>
                        <div className="px-2 py-1.5">
                          <p className="truncate text-[11.5px] text-ink-2" title={m.name}>{m.name || t("social.composer.fileWord")}</p>
                          <p className="truncate text-[11px] text-ink-4">{[fmtBytes(m.size), m.width && m.height ? `${m.width}×${m.height}` : "", m.duration_s ? `${Math.round(m.duration_s)}s` : ""].filter(Boolean).join(" · ")}</p>
                          {mediaKind(m) === "image" && (
                            <input aria-label={t("social.composer.altFor", { name: m.name || t("social.composer.imageWord") })} value={m.alt || ""} onChange={(e) => set({ media: s.media.map((x, j) => (j === i ? { ...x, alt: e.target.value } : x)) })} placeholder={t("social.composer.alt")} className="mt-1 h-6 w-full rounded border border-line bg-surface-1 px-1.5 text-[11px] text-ink-2 placeholder:text-ink-4 focus-visible:ring-1 focus-visible:ring-primary/50" />
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12px] text-ink-3">{t("social.composer.mediaHint")}</p>
                )}
              </div>
              <Field label={t("social.composer.link")} hint={t("social.composer.linkHint")}>
                <Input value={s.link} onChange={(e) => set({ link: e.target.value })} placeholder="https://" inputMode="url" />
              </Field>
            </>
          )}

          {/* when */}
          <div className="space-y-3 rounded-lg border border-line p-3">
            <Segmented aria-label={t("social.composer.when")} items={MODES.map((key) => ({ key, label: t(`social.composer.modes.${key}`) }))} value={s.mode} onChange={(mode) => set({ mode })} />
            {s.mode === "schedule" && (
              <div className="flex flex-wrap items-end gap-3">
                <Field label={t("social.composer.date")}><Input type="date" value={s.date} onChange={(e) => set({ date: e.target.value })} /></Field>
                <Field label={t("social.composer.time")}><Input type="time" value={s.time} onChange={(e) => set({ time: e.target.value })} /></Field>
                <p className="pb-2 text-[12px] text-ink-3">{zoneLabel(tz)} ({tz})</p>
              </div>
            )}
            {s.mode === "now" && <p className="text-[12.5px] text-ink-3">{t("social.composer.nowHint")}</p>}
            {s.mode === "queue" && (
              categories.length ? (
                <Field label={t("social.composer.category")} hint={category ? (category.recycle === false ? t("social.composer.categoryOnce") : t("social.composer.categoryRecycle")) : undefined}>
                  <NativeSelect value={s.categoryId} onChange={(e) => set({ categoryId: e.target.value })}>
                    <option value="">{t("social.composer.chooseCategory")}</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </NativeSelect>
                </Field>
              ) : (
                <p className="text-[12.5px] text-ink-3">{t("social.composer.noCategories")} <button type="button" className="text-blue-300 underline-offset-2 hover:underline" onClick={onCreateCategory}>{t("social.composer.createOne")}</button> {t("social.composer.noCategoriesTail")}</p>
              )
            )}
            {s.mode === "recurring" && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-end gap-3">
                  <Field label={t("social.composer.repeat")}>
                    <NativeSelect value={r.freq} onChange={(e) => set({ recurrence: { ...r, freq: e.target.value } })}>
                      <option value="daily">{t("social.composer.daily")}</option>
                      <option value="weekly">{t("social.landing.mini.weekly")}</option>
                      <option value="monthly">{t("social.composer.monthly")}</option>
                    </NativeSelect>
                  </Field>
                  <Field label={t("social.composer.every")}>
                    <Input type="number" min={1} max={30} value={r.interval} onChange={(e) => set({ recurrence: { ...r, interval: e.target.value } })} className="w-20" />
                  </Field>
                  <Field label={t("social.composer.at")}><Input type="time" value={r.time} onChange={(e) => set({ recurrence: { ...r, time: e.target.value } })} /></Field>
                  <Field label={t("social.composer.starting")}><Input type="date" value={r.start_date} onChange={(e) => set({ recurrence: { ...r, start_date: e.target.value } })} /></Field>
                </div>
                {r.freq === "weekly" && (
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("social.composer.weekdays")}>
                    {WEEKDAY_NAMES.map((d, i) => {
                      const on = (r.weekdays || []).includes(i);
                      return (
                        <button key={d} type="button" aria-pressed={on} onClick={() => set({ recurrence: { ...r, weekdays: on ? r.weekdays.filter((x) => x !== i) : [...(r.weekdays || []), i] } })} className={cn("h-8 w-11 rounded-lg border text-[12px] transition-colors", on ? "border-primary bg-primary text-white" : "border-line bg-surface-2 text-ink-3 hover:text-ink")}>
                          {dowShort(i)}
                        </button>
                      );
                    })}
                  </div>
                )}
                <div className="flex flex-wrap items-end gap-3">
                  <Field label={t("social.composer.ends")}>
                    <NativeSelect value={r.endMode} onChange={(e) => set({ recurrence: { ...r, endMode: e.target.value } })}>
                      <option value="never">{t("memberships.detail.never")}</option>
                      <option value="until">{t("social.composer.onDate")}</option>
                      <option value="count">{t("social.composer.afterCount")}</option>
                    </NativeSelect>
                  </Field>
                  {r.endMode === "until" && <Field label={t("social.composer.endDate")}><Input type="date" value={r.until || ""} onChange={(e) => set({ recurrence: { ...r, until: e.target.value } })} /></Field>}
                  {r.endMode === "count" && <Field label={t("social.calendar.posts")}><Input type="number" min={1} max={365} value={r.count || ""} onChange={(e) => set({ recurrence: { ...r, count: e.target.value } })} className="w-24" /></Field>}
                </div>
                {recurrenceRule?.error ? (
                  <p className="text-[12px] text-red-300">{recurrenceRule.error}</p>
                ) : recurrenceRule?.rule ? (
                  <p className="text-[12px] text-ink-3">
                    {t("social.composer.next", { list: upcomingOccurrences(recurrenceRule.rule, Date.now(), tz, 3).map((ms) => formatWhen(ms, tz, { year: false })).join(" · ") || t("social.composer.noDates"), zone: zoneLabel(tz) })}
                  </p>
                ) : null}
              </div>
            )}
          </div>
        </div>

        {/* preview + checks */}
        <aside className="min-w-0 space-y-3" aria-label={t("social.composer.previewChecks")}>
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("memberships.offers.preview")}</p>
            {previewNetwork ? (
              <>
                {networks.length > 1 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {networks.map((n) => (
                      <button key={n} type="button" aria-pressed={n === previewNetwork} aria-label={t("social.composer.previewOn", { network: RULES[n].label })} onClick={() => setPreviewNet(n)} className={cn("grid h-7 w-7 place-items-center rounded-md border transition-colors", n === previewNetwork ? "border-primary bg-primary/10" : "border-line bg-surface-2 hover:bg-surface-3")}>
                        <NetworkGlyph network={n} className="h-3.5 w-3.5" />
                      </button>
                    ))}
                  </div>
                )}
                <PreviewCard network={previewNetwork} account={targetAccounts.find((a) => a.network === previewNetwork)} content={content} />
              </>
            ) : (
              <p className="rounded-lg border border-dashed border-line p-4 text-center text-[12px] text-ink-3">{t("social.composer.chooseToPreview")}</p>
            )}
          </div>
          <div>
            <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("social.composer.checks")} {errorCount ? <span className="text-red-300">{t("social.composer.toFix", { count: errorCount })}</span> : null}</p>
            {networks.length ? (
              <ul className="space-y-1.5" aria-label={t("social.composer.checksPer")}>
                {networks.map((n) => {
                  const list = check.byNetwork[n] || [];
                  return (
                    <li key={n} className="rounded-lg border border-line bg-surface-2 px-2.5 py-2">
                      <p className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
                        <NetworkGlyph network={n} className="h-3.5 w-3.5" />{RULES[n].label}
                        {!list.length && <CircleCheck aria-hidden="true" className="ml-auto h-3.5 w-3.5 text-emerald-400" />}
                      </p>
                      {list.map((i, k) => (
                        <p key={k} className={cn("mt-1 flex items-start gap-1.5 text-[11.5px] leading-4", i.level === "error" ? "text-red-300" : "text-amber-300")}>
                          {i.level === "error" ? <TriangleAlert aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" /> : <Info aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0" />}
                          {i.message}
                        </p>
                      ))}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-[12px] text-ink-3">{t("social.composer.checksHint")}</p>
            )}
          </div>
        </aside>
      </div>
      <MediaPicker open={pickerOpen} onOpenChange={setPickerOpen} accountId={accountId} accept="any" onSelect={addMedia} />
    </FormDialog>
  );
}
