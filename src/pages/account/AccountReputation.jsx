import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Star, Send, Plus, Trash2, Edit2, MessageSquare, Reply, Copy, RefreshCw, Inbox, Percent } from "lucide-react";
import { toast } from "sonner";
import { httpsCallable } from "@/lib/callable";
import { functionsBaseUrl } from "@/lib/functionsBaseUrl";
import { functions } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { SkeletonForm, SkeletonInline, SkeletonList, SkeletonTable } from "@/components/ui/skeleton";
import {
  Page, PageHeader, PageTabs, Section, StatCard, StatGrid, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput, Segmented,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import ContactMultiPicker from "@/components/marketing/reputation/ContactMultiPicker";
import { localDayKey, parseCalendarDay } from "@/lib/localeDefaults";
import { loadReviews, loadReviewRequests, loadReputationSettings, createReview, updateReview, deleteReview } from "@/lib/appsLists";
import { useLiveReload } from "@/lib/liveUpdates";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatDate, formatNumber, formatPercent } from "@/i18n/format";

/** Review writes: the VPS routes (server/src/reputation). */
function reviewWrites(accountId) {
  return {
    update: (id, patch) => updateReview(accountId, id, patch),
    create: (payload) => createReview(accountId, payload),
    remove: (id) => deleteReview(accountId, id),
  };
}

// Default message templates: content the person edits and sends to customers (saved as typed), kept as written.
const DEFAULT_SMS = "Hi {{first_name}}, thanks for choosing {{location.name}}! Would you leave us a quick review? {{review_link}}"; // i18n-ignore
const DEFAULT_SUBJECT = "How did we do, {{first_name}}?"; // i18n-ignore
// i18n-ignore
const DEFAULT_EMAIL = "Hi {{first_name}},\n\nThank you for choosing {{location.name}}. Your feedback helps us and others - would you take a minute to leave a review?\n\n{{review_link}}\n\nThank you!";

/** Review platforms (values saved on the review); brand names stay as they are, "other" is translated. */
const PLATFORMS = ["google", "facebook", "yelp", "other"];
const BRANDS = { google: "Google", facebook: "Facebook", yelp: "Yelp" }; // i18n-ignore
const platformLabel = (p) => BRANDS[p] || (p === "other" ? tr("reputation:reviews.other_platform") : p);
/** Review status -> label key and pill tone (approved and responded both show on the widget). */
const STATUS_META = {
  pending: { key: "pending", tone: "amber" },
  approved: { key: "on_widget", tone: "green" },
  responded: { key: "on_widget", tone: "green" },
  hidden: { key: "hidden", tone: "neutral" },
};
const REQUEST_TONE = { sent: "green", failed: "red", skipped: "amber" };
/** The merge tags the templates understand (typed literally into the templates). */
const MERGE_TAGS = "{{first_name}}, {{name}}, {{location.name}}, {{user.name}}, {{review_link}}"; // i18n-ignore

/** Public embed URL of the review widget: GET /v1/public/reviews/:accountId/:token.js on the VPS API (server/src/reputation). */
function reviewWidgetUrl(accountId, token) {
  return `${functionsBaseUrl()}/v1/public/reviews/${encodeURIComponent(accountId)}/${encodeURIComponent(token)}.js`;
}
const emptyReview = { platform: "google", rating: 5, review_text: "", reviewer_name: "", reviewer_email: "", status: "pending", review_date: localDayKey(new Date()), reply: "" };

// review_date is a calendar day ("YYYY-MM-DD"): shown as that day, not UTC midnight (the day before, west of UTC).
const fmtDate = (v) => {
  const d = parseCalendarDay(v);
  return d ? formatDate(d) : "—";
};

function Stars({ rating }) {
  const { t } = useTranslation("reputation");
  return (
    <span className="flex" role="img" aria-label={t("reviews.stars_label", { rating })}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Star aria-hidden="true" key={i} className={cn("h-3.5 w-3.5", i < rating ? "fill-amber-400 text-amber-400" : "text-ink-4")} />
      ))}
    </span>
  );
}

export default function AccountReputation() {
  const { t } = useTranslation("reputation");
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = ["reviews", "requests", "settings"].includes(params.get("tab")) ? params.get("tab") : "reviews";
  const setTab = (key) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", key); return n; }, { replace: true });

  const [reviews, setReviews] = useState([]);
  const [requests, setRequests] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);

  const writes = useMemo(() => reviewWrites(accountId), [accountId]);

  const load = useCallback(async () => {
    try {
      // GET /v1/accounts/:a/reviews | review-requests | reputation-settings (already sorted newest first).
      const [rv, rq, st] = await Promise.all([loadReviews(accountId), loadReviewRequests(accountId), loadReputationSettings(accountId).catch(() => ({}))]);
      setReviews(rv);
      setRequests(rq);
      setSettings(st);
    } catch (err) {
      console.warn("Reputation load failed:", err);
      toast.error(t("page.load_failed"));
      setSettings((s) => s || {});
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { load(); }, [load]);
  // new reviews, request status changes and settings show up through the live-update stream.
  useLiveReload(accountId, "reputation", load);

  const stats = useMemo(() => {
    const rated = reviews.filter((r) => Number(r.rating) > 0);
    const avg = rated.length ? formatNumber(rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "—";
    const replied = reviews.filter((r) => r.reply || r.status === "responded").length;
    return {
      avg,
      count: reviews.length,
      sent: requests.filter((r) => r.status === "sent").length,
      failed: requests.filter((r) => r.status !== "sent").length,
      responseRate: reviews.length ? formatPercent(replied / reviews.length, { maximumFractionDigits: 0 }) : "—",
      replied,
    };
  }, [reviews, requests]);

  const reviewLink = settings?.review_link || settings?.google_review_url || "";

  // ---- review dialog ----
  const [reviewOpen, setReviewOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(emptyReview);
  const [savingReview, setSavingReview] = useState(false);
  const [formError, setFormError] = useState("");
  const openAdd = () => { setEditing(null); setForm(emptyReview); setFormError(""); setReviewOpen(true); };
  const openEdit = (r) => {
    setEditing(r);
    setForm({ ...emptyReview, ...r, rating: r.rating || 5, reply: r.reply || "", status: r.status === "responded" ? "approved" : r.status || "pending" });
    setFormError("");
    setReviewOpen(true);
  };
  const saveReview = async () => {
    if (!form.reviewer_name.trim() || !form.review_text.trim()) { setFormError(t("reviews.form.required")); return; }
    const rating = Math.min(Math.max(Math.round(Number(form.rating) || 0), 1), 5);
    const now = new Date().toISOString();
    const replyChanged = (form.reply || "").trim() !== (editing?.reply || "");
    const payload = {
      platform: form.platform, rating, review_text: form.review_text.trim(), reviewer_name: form.reviewer_name.trim(),
      // Lets "Review received" workflows find the contact (matched by email).
      reviewer_email: String(form.reviewer_email || "").trim().toLowerCase() || null,
      status: form.status, review_date: form.review_date || now.slice(0, 10), reply: (form.reply || "").trim(),
      ...(replyChanged && form.reply.trim() ? { replied_at: now } : {}), updated_at: now, source: editing?.source || "manual",
    };
    setSavingReview(true);
    try {
      if (editing) await writes.update(editing.id, payload);
      else await writes.create({ ...payload, created_at: now });
      toast.success(editing ? t("reviews.toasts.updated") : t("reviews.toasts.added"));
      setReviewOpen(false);
      load();
    } catch (err) {
      setFormError(err?.code === "permission-denied" ? t("reviews.form.no_permission") : t("reviews.form.save_failed"));
    } finally {
      setSavingReview(false);
    }
  };
  const setStatus = async (r, status) => {
    try {
      await writes.update(r.id, { status, updated_at: new Date().toISOString() });
      setReviews((list) => list.map((x) => (x.id === r.id ? { ...x, status } : x)));
    } catch {
      toast.error(t("reviews.toasts.update_failed"));
    }
  };
  const removeReview = async (r) => {
    if (!(await confirmAction({ title: t("reviews.delete.title", { name: r.reviewer_name }), description: t("reviews.delete.desc"), confirmText: t("reviews.delete.confirm"), tone: "danger" }))) return;
    try {
      await writes.remove(r.id);
      toast.success(t("reviews.toasts.deleted"));
      load();
    } catch {
      toast.error(t("reviews.toasts.delete_failed"));
    }
  };

  // ---- reply dialog ----
  const [replyFor, setReplyFor] = useState(null);
  const [replyText, setReplyText] = useState("");
  const [savingReply, setSavingReply] = useState(false);
  const saveReply = async () => {
    setSavingReply(true);
    try {
      const reply = replyText.trim();
      await writes.update(replyFor.id, { reply, replied_at: reply ? new Date().toISOString() : null, updated_at: new Date().toISOString() });
      toast.success(reply ? t("reviews.reply.saved") : t("reviews.reply.removed"));
      setReplyFor(null);
      load();
    } catch {
      toast.error(t("reviews.reply.save_failed"));
    } finally {
      setSavingReply(false);
    }
  };

  // ---- send request dialog ----
  const [sendOpen, setSendOpen] = useState(false);
  const [channel, setChannel] = useState("sms");
  const [picked, setPicked] = useState([]);
  const [sending, setSending] = useState(false);
  const sendRequests = async () => {
    if (!picked.length) { toast.error(t("requests.send.need_contact")); return; }
    setSending(true);
    try {
      const { data } = await httpsCallable(functions, "sendReviewRequest")({ accountId, contactIds: picked.map((c) => c.id), channel });
      const parts = [t("requests.send.result_sent", { n: data.sent })];
      if (data.skipped) parts.push(t("requests.send.result_skipped", { n: data.skipped }));
      if (data.failed) parts.push(t("requests.send.result_failed", { n: data.failed }));
      (data.sent ? toast.success : toast.error)(t("requests.send.result", { parts: parts.join(", ") }), {
        description: data.failed || data.skipped ? (data.results || []).find((r) => !r.ok)?.reason : undefined,
      });
      setSendOpen(false);
      setPicked([]);
      load();
    } catch (err) {
      toast.error(err?.message || t("requests.send.failed"));
    } finally {
      setSending(false);
    }
  };

  // ---- filters ----
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const visibleReviews = reviews.filter((r) => {
    const st = r.status === "responded" ? "approved" : r.status || "pending";
    if (statusFilter !== "all" && st !== statusFilter) return false;
    const n = search.trim().toLowerCase();
    return !n || `${r.reviewer_name} ${r.review_text}`.toLowerCase().includes(n);
  });

  const tabs = [
    { key: "reviews", label: t("page.tabs.reviews"), count: loading ? null : reviews.length },
    { key: "requests", label: t("page.tabs.requests"), count: loading ? null : requests.length },
    { key: "settings", label: t("page.tabs.settings") },
  ];

  return (
    <Page>
      <PageHeader
        title={t("page.title")}
        description={t("page.desc")}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={openAdd}><Plus aria-hidden="true" />{t("reviews.add")}</Button>
            <Button size="sm" onClick={() => setSendOpen(true)}><Send aria-hidden="true" />{t("requests.send.title")}</Button>
          </>
        }
      >
        <PageTabs items={tabs} value={tab} onChange={setTab} />
      </PageHeader>

      <StatGrid>
        <StatCard label={t("page.stats.average")} icon={Star} value={loading ? <SkeletonInline className="w-14" /> : stats.avg} hint={loading ? <SkeletonInline className="w-24 opacity-60" /> : stats.count ? t("page.stats.out_of_5") : t("reviews.empty.none")} />
        <StatCard label={t("page.stats.reviews")} icon={MessageSquare} value={loading ? <SkeletonInline className="w-14" /> : formatNumber(stats.count)} hint={loading ? <SkeletonInline className="w-24 opacity-60" /> : t("page.stats.replied", { n: formatNumber(stats.replied) })} />
        <StatCard label={t("page.stats.sent")} icon={Send} value={loading ? <SkeletonInline className="w-14" /> : formatNumber(stats.sent)} hint={loading ? <SkeletonInline className="w-24 opacity-60" /> : stats.failed ? t("page.stats.not_sent", { n: formatNumber(stats.failed) }) : t("page.stats.all_delivered")} />
        <StatCard label={t("page.stats.response_rate")} icon={Percent} value={loading ? <SkeletonInline className="w-14" /> : stats.responseRate} hint={t("page.stats.response_rate_hint")} />
      </StatGrid>

      {!loading && !reviewLink && tab !== "settings" ? (
        <Section title={t("page.link_banner.title")} description={t("page.link_banner.desc")}>
          <Button size="sm" variant="outline" onClick={() => setTab("settings")}>{t("page.link_banner.open")}</Button>
        </Section>
      ) : null}

      {tab === "reviews" ? (
        <Section flush title={t("page.tabs.reviews")} description={loading ? <SkeletonInline className="w-32" /> : t("reviews.shown", { shown: formatNumber(visibleReviews.length), total: formatNumber(reviews.length) })}>
          <Toolbar className="border-b border-line px-5 py-3">
            <SearchInput size="sm" value={search} onChange={setSearch} placeholder={t("reviews.search")} className="max-w-xs" />
            <NativeSelect size="sm" aria-label={t("reviews.filter_label")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-40">
              <option value="all">{t("reviews.filter_all")}</option>
              <option value="pending">{t("reviews.status.pending")}</option>
              <option value="approved">{t("reviews.status.on_widget")}</option>
              <option value="hidden">{t("reviews.status.hidden")}</option>
            </NativeSelect>
          </Toolbar>
          {loading ? (
            <SkeletonList rows={4} label={t("page.loading")} />
          ) : visibleReviews.length === 0 ? (
            <EmptyState
              icon={Star}
              title={reviews.length ? t("reviews.empty.no_match") : t("reviews.empty.none")}
              body={reviews.length ? t("reviews.empty.no_match_body") : t("reviews.empty.none_body")}
              action={reviews.length ? null : <Button variant="outline" size="sm" onClick={openAdd}><Plus aria-hidden="true" />{t("reviews.add")}</Button>}
            />
          ) : (
            <ul className="divide-y divide-line">
              {visibleReviews.map((review) => {
                const meta = STATUS_META[review.status] || STATUS_META.pending;
                const onWidget = review.status === "approved" || review.status === "responded";
                return (
                  <li key={review.id} className="group flex gap-3.5 px-5 py-4 transition-colors hover:bg-surface-2">
                    <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-line bg-surface-3 text-[12.5px] font-semibold text-ink-2">
                      {review.reviewer_name?.[0]?.toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <h3 className="text-[13.5px] font-medium text-ink">{review.reviewer_name}</h3>
                        <Stars rating={Number(review.rating) || 0} />
                        <span className="text-[12px] capitalize text-ink-3">{platformLabel(review.platform)}</span>
                        <span className="text-[12px] text-ink-4">{fmtDate(review.review_date || review.created_at)}</span>
                        <StatusPill tone={meta.tone}>{t(`reviews.status.${meta.key}`)}</StatusPill>
                      </div>
                      <p className="mt-1.5 text-[13.5px] leading-6 text-ink-2">{review.review_text}</p>
                      {review.reply ? (
                        <p className="mt-2 border-l-2 border-line-2 pl-3 text-[13px] leading-6 text-ink-3">
                          <span className="font-medium text-ink-2">{t("reviews.your_reply_prefix")}</span>{review.reply}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-start gap-1">
                      <Button variant="outline" size="sm" onClick={() => setStatus(review, onWidget ? "hidden" : "approved")}>
                        {onWidget ? t("reviews.actions.hide") : t("reviews.actions.approve")}
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("reviews.actions.reply")} onClick={() => { setReplyFor(review); setReplyText(review.reply || ""); }}>
                        <Reply aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("reviews.actions.edit")} onClick={() => openEdit(review)}>
                        <Edit2 aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("reviews.actions.delete")} onClick={() => removeReview(review)}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      ) : null}

      {tab === "requests" ? (
        <Section flush title={t("requests.title")} description={t("requests.desc")}>
          {loading ? (
            <SkeletonTable rows={5} cols={5} label={t("page.loading")} className="border-t border-line" />
          ) : requests.length === 0 ? (
            <EmptyState className="border-t border-line" icon={Inbox} title={t("requests.empty.none")} body={t("requests.empty.none_body")}
              action={<Button size="sm" variant="outline" onClick={() => setSendOpen(true)}><Send aria-hidden="true" />{t("requests.send.title")}</Button>} />
          ) : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full text-left text-[13px]">
                <thead className="text-[12px] text-ink-3">
                  <tr className="border-b border-line">
                    <th className="px-5 py-2.5 font-medium">{t("requests.table.contact")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("requests.table.channel")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("requests.table.status")}</th>
                    <th className="px-3 py-2.5 font-medium">{t("requests.table.source")}</th>
                    <th className="px-5 py-2.5 font-medium">{t("requests.table.sent")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {requests.slice(0, 200).map((r) => (
                    <tr key={r.id} className="hover:bg-surface-2">
                      <td className="px-5 py-2.5 text-ink">{r.contact_name || t("requests.table.contact")}</td>
                      <td className="px-3 py-2.5 uppercase text-ink-3">{r.channel}</td>
                      <td className="px-3 py-2.5">
                        <StatusPill tone={REQUEST_TONE[r.status] || "neutral"} className="capitalize">{t(`requests.status.${r.status}`, { defaultValue: r.status })}</StatusPill>
                        {r.reason ? <span className="ml-2 text-[12px] text-ink-3">{r.reason}</span> : null}
                      </td>
                      <td className="px-3 py-2.5 capitalize text-ink-3">{t(`requests.source.${r.source || "manual"}`, { defaultValue: r.source || "manual" })}</td>
                      <td className="px-5 py-2.5 tabular-nums text-ink-3">{fmtDate(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      ) : null}

      {tab === "settings" && settings ? <SettingsPanel accountId={accountId} settings={settings} onSaved={(s) => setSettings(s)} /> : tab === "settings" && loading ? <Section><SkeletonForm fields={4} label={t("page.loading")} /></Section> : null}

      <FormDialog
        open={reviewOpen} onOpenChange={setReviewOpen} title={editing ? t("reviews.form.edit_title") : t("reviews.add")}
        description={t("reviews.form.desc")} onSubmit={saveReview}
        submitText={t("reviews.form.save")} submitting={savingReview}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("reviews.form.name")} required>
            <Input type="text" autoComplete="off" value={form.reviewer_name} onChange={(e) => setForm({ ...form, reviewer_name: e.target.value })} placeholder={t("reviews.form.name_placeholder")} />
          </Field>
          <Field label={t("reviews.form.email")} hint={t("reviews.form.email_hint")}>
            <Input type="email" autoComplete="off" value={form.reviewer_email || ""} onChange={(e) => setForm({ ...form, reviewer_email: e.target.value })} placeholder="jane@example.com" />
          </Field>
          <Field label={t("reviews.form.platform")}>
            <NativeSelect value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
              {PLATFORMS.map((p) => <option key={p} value={p}>{platformLabel(p)}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("reviews.form.rating")}>
            <Input type="number" inputMode="numeric" min="1" max="5" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })} />
          </Field>
          <Field label={t("reviews.form.date")}>
            <Input type="date" value={form.review_date} onChange={(e) => setForm({ ...form, review_date: e.target.value })} />
          </Field>
          <Field label={t("requests.table.status")} className="sm:col-span-2" hint={t("reviews.form.status_hint")}>
            <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="pending">{t("reviews.status.pending")}</option>
              <option value="approved">{t("reviews.form.status_approved")}</option>
              <option value="hidden">{t("reviews.status.hidden")}</option>
            </NativeSelect>
          </Field>
        </div>
        <Field label={t("reviews.form.text")} required className="mt-3" error={formError || undefined}>
          <Textarea value={form.review_text} onChange={(e) => setForm({ ...form, review_text: e.target.value })} className="min-h-[100px]" placeholder={t("reviews.form.text_placeholder")} />
        </Field>
        <Field label={t("reviews.form.reply")} className="mt-3" hint={t("reviews.form.reply_hint")}>
          <div className="space-y-1">
            <div className="flex justify-end"><AiAssistMenu value={form.reply || ""} onChange={(v) => setForm((f) => ({ ...f, reply: v }))} surface="reputation" channel="general" label={t("reviews.ai")} draftAction={reviewDraft(form)} /></div>
            <Textarea value={form.reply} onChange={(e) => setForm({ ...form, reply: e.target.value })} className="min-h-[72px]" />
          </div>
        </Field>
      </FormDialog>

      <FormDialog
        open={Boolean(replyFor)} onOpenChange={(o) => !o && setReplyFor(null)} title={replyFor?.reviewer_name ? t("reviews.reply.title", { name: replyFor.reviewer_name }) : t("reviews.reply.title_generic")}
        description={t("reviews.reply.desc")}
        onSubmit={saveReply} submitText={t("reviews.reply.save")} submitting={savingReply}
      >
        <Field label={t("reviews.reply.label")}>
          <div className="space-y-1">
            <div className="flex justify-end"><AiAssistMenu value={replyText} onChange={setReplyText} surface="reputation" channel="general" label={t("reviews.ai")} draftAction={reviewDraft(replyFor)} /></div>
            <Textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} className="min-h-[120px]" />
          </div>
        </Field>
      </FormDialog>

      <FormDialog
        open={sendOpen} onOpenChange={setSendOpen} title={t("requests.send.title")}
        description={reviewLink ? t("requests.send.desc", { link: reviewLink }) : t("requests.send.desc_no_link")}
        onSubmit={sendRequests} submitText={picked.length ? t("requests.send.submit_to", { count: picked.length }) : t("requests.send.submit")}
        submitting={sending} submitDisabled={!reviewLink || !picked.length}
      >
        <div className="space-y-4">
          <Field label={t("requests.table.channel")}>
            <Segmented items={[{ key: "sms", label: "SMS" }, { key: "email", label: t("requests.send.email") }]} value={channel} onChange={setChannel} aria-label={t("requests.table.channel")} />
          </Field>
          <Field label={t("requests.send.contacts")} hint={t("requests.send.contacts_hint")}>
            <ContactMultiPicker accountId={accountId} value={picked} onChange={setPicked} channel={channel} />
          </Field>
        </div>
      </FormDialog>
    </Page>
  );
}

function SettingsPanel({ accountId, settings, onSaved }) {
  const { t } = useTranslation("reputation");
  const [s, setS] = useState(() => ({
    google_review_url: settings.google_review_url || "",
    review_link: settings.review_link || "",
    sms_template: settings.sms_template || DEFAULT_SMS,
    email_subject: settings.email_subject || DEFAULT_SUBJECT,
    email_template: settings.email_template || DEFAULT_EMAIL,
    widget_enabled: Boolean(settings.widget_enabled),
    widget_min_rating: settings.widget_min_rating || 4,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const token = settings.widget_token;

  const save = async (rotateToken = false) => {
    setError("");
    for (const k of ["google_review_url", "review_link"]) {
      if (s[k] && !/^https?:\/\//i.test(s[k].trim())) { setError(t("settings.errors.https")); return; }
    }
    setSaving(true);
    try {
      const { data } = await httpsCallable(functions, "saveReputationSettings")({ accountId, settings: s, rotateToken });
      onSaved(data.settings);
      toast.success(rotateToken ? t("settings.toasts.rotated") : t("settings.toasts.saved"));
    } catch (err) {
      setError(err?.message || t("settings.errors.save_failed"));
    } finally {
      setSaving(false);
    }
  };
  const rotate = async () => {
    if (!(await confirmAction({ title: t("settings.rotate.title"), description: t("settings.rotate.desc"), confirmText: t("settings.rotate.confirm") }))) return;
    save(true);
  };

  const scriptUrl = token ? reviewWidgetUrl(accountId, token) : "";
  const snippet = scriptUrl ? `<div data-nirantar-reviews></div>\n<script src="${scriptUrl}" async></script>` : "";
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast.success(t("settings.toasts.copied")); } catch { toast.error(t("settings.toasts.copy_failed")); }
  };

  return (
    <>
      <Section title={t("settings.link.title")} description={t("settings.link.desc", { tag: "{{review_link}}" })}>
        <div className="space-y-3">
          <Field label={t("settings.link.google")} layout="row" hint={t("settings.link.google_hint")}>
            <Input type="url" value={s.google_review_url} onChange={(e) => setS({ ...s, google_review_url: e.target.value })} placeholder="https://g.page/r/…/review" />
          </Field>
          <Field label={t("settings.link.custom")} layout="row" hint={t("settings.link.custom_hint")}>
            <Input type="url" value={s.review_link} onChange={(e) => setS({ ...s, review_link: e.target.value })} placeholder="https://" />
          </Field>
        </div>
      </Section>

      <Section title={t("settings.templates.title")} description={t("settings.templates.desc", { tags: MERGE_TAGS })}>
        <div className="space-y-3">
          <Field label={t("settings.templates.sms")} layout="row">
            <Textarea value={s.sms_template} onChange={(e) => setS({ ...s, sms_template: e.target.value })} className="min-h-[80px]" maxLength={1000} />
          </Field>
          <Field label={t("settings.templates.subject")} layout="row">
            <Input value={s.email_subject} onChange={(e) => setS({ ...s, email_subject: e.target.value })} maxLength={200} />
          </Field>
          <Field label={t("settings.templates.email")} layout="row">
            <Textarea value={s.email_template} onChange={(e) => setS({ ...s, email_template: e.target.value })} className="min-h-[160px]" maxLength={5000} />
          </Field>
        </div>
      </Section>

      <Section title={t("settings.widget.title")} description={t("settings.widget.desc")}>
        <div className="space-y-3">
          <Field label={t("settings.widget.label")} layout="row" hint={t("settings.widget.hint")}>
            <div className="flex h-9 items-center gap-2">
              <Switch checked={s.widget_enabled} onCheckedChange={(v) => setS({ ...s, widget_enabled: v })} aria-label={t("settings.widget.enable")} />
              <span className="text-[13px] text-ink-2">{s.widget_enabled ? t("settings.widget.on") : t("settings.widget.off")}</span>
            </div>
          </Field>
          <Field label={t("settings.widget.min_rating")} layout="row">
            <NativeSelect value={s.widget_min_rating} onChange={(e) => setS({ ...s, widget_min_rating: Number(e.target.value) })} className="w-40">
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{t("settings.widget.stars_and_up", { count: n })}</option>)}
            </NativeSelect>
          </Field>
          <Field label={t("settings.widget.snippet")} layout="row" hint={snippet ? t("settings.widget.snippet_hint") : t("settings.widget.snippet_hint_none")}>
            {snippet ? (
              <div className="space-y-2">
                <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface-3 p-3 font-mono text-[12px] text-ink-2">{snippet}</pre>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => copy(snippet)}><Copy aria-hidden="true" />{t("settings.widget.copy")}</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={rotate} disabled={saving}><RefreshCw aria-hidden="true" />{t("settings.rotate.confirm")}</Button>
                </div>
              </div>
            ) : <p className="pt-2 text-[13px] text-ink-3">{t("settings.widget.none")}</p>}
          </Field>
        </div>
      </Section>

      {/* i18n-ignore: product name */}
      <Section title="Google Business Profile" description={t("settings.gbp.desc")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-[13px] leading-6 text-ink-3">
            {t("settings.gbp.body")}
          </p>
          <Button type="button" variant="outline" size="sm" disabled title={t("settings.gbp.needs_access")}>{t("settings.gbp.connect")}</Button>
        </div>
      </Section>

      <div className="flex items-center justify-end gap-3">
        {error ? <p role="alert" className="text-[12.5px] text-red-300">{error}</p> : null}
        <Button onClick={() => save(false)} disabled={saving}>{saving ? t("settings.saving") : t("settings.save")}</Button>
      </div>
    </>
  );
}

/** "Write a Reply" for AI assist: the review itself is the context (docs/vps/AI_ASSIST.md, action review_reply). */
function reviewDraft(review) {
  const text = String(review?.review_text || review?.text || "").trim();
  if (!review || (!text && !review.rating)) return null;
  return { action: "review_reply", label: tr("reputation:reviews.write_reply"), records: { review: { reviewer: review.reviewer_name || "", rating: review.rating ?? null, platform: review.platform || review.source || "", text: text.slice(0, 4000) } } };
}
