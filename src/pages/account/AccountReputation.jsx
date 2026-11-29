import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { Star, Send, Plus, Trash2, Edit2, MessageSquare, Reply, Copy, RefreshCw, Inbox, Percent } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { httpsCallable, regionFor } from "@/lib/callable";
import app, { db, functions } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Page, PageHeader, PageTabs, Section, StatCard, StatGrid, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput, Segmented,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import ContactMultiPicker from "@/components/marketing/reputation/ContactMultiPicker";
import { localDayKey, parseCalendarDay } from "@/lib/localeDefaults";
import { listsOnVps, loadReviews, loadReviewRequests, loadReputationSettings, createReview, updateReview, deleteReview } from "@/lib/appsLists";
import { useLiveReload } from "@/lib/liveUpdates";

/** Review writes: the VPS routes when this sub-account's reputation moved there (VITE_REPUTATION_BACKEND), else Firestore. */
function reviewWrites(accountId) {
  if (listsOnVps("reputation", accountId)) {
    return {
      update: (id, patch) => updateReview(accountId, id, patch),
      create: (payload) => createReview(accountId, payload),
      remove: (id) => deleteReview(accountId, id),
    };
  }
  return {
    update: (id, patch) => updateDoc(doc(db, "Review", id), patch),
    create: async (payload) => {
      const sub = await getDoc(doc(db, "SubAccount", accountId)).catch(() => null);
      await addDoc(collection(db, "Review"), { ...payload, sub_account_id: accountId, agency_id: sub?.data()?.agency_id || null });
    },
    remove: (id) => deleteDoc(doc(db, "Review", id)),
  };
}

const DEFAULT_SMS = "Hi {{first_name}}, thanks for choosing {{location.name}}! Would you leave us a quick review? {{review_link}}";
const DEFAULT_SUBJECT = "How did we do, {{first_name}}?";
const DEFAULT_EMAIL = "Hi {{first_name}},\n\nThank you for choosing {{location.name}}. Your feedback helps us and others - would you take a minute to leave a review?\n\n{{review_link}}\n\nThank you!";

const PLATFORMS = [
  { value: "google", label: "Google" },
  { value: "facebook", label: "Facebook" },
  { value: "yelp", label: "Yelp" },
  { value: "other", label: "Other" },
];
const STATUS_META = {
  pending: { label: "Needs review", tone: "amber" },
  approved: { label: "On widget", tone: "green" },
  responded: { label: "On widget", tone: "green" },
  hidden: { label: "Hidden", tone: "neutral" },
};
const REQUEST_TONE = { sent: "green", failed: "red", skipped: "amber" };

/**
 * Public embed URL of the review widget. reviewWidget is an onRequest function, so it is served from its own
 * deploy region (us-central1 per functions/src/functionRegions.json; there is no hosting rewrite for it) and
 * must not follow VITE_FUNCTIONS_REGION, which is the default region for callables.
 */
function reviewWidgetUrl(accountId, token) {
  const projectId = app.options.projectId;
  const region = regionFor("reviewWidget");
  const base = import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true"
    ? `http://127.0.0.1:5001/${projectId}/${region}`
    : `https://${region}-${projectId}.cloudfunctions.net`;
  return `${base}/reviewWidget/${encodeURIComponent(accountId)}/${encodeURIComponent(token)}.js`;
}
const emptyReview = { platform: "google", rating: 5, review_text: "", reviewer_name: "", reviewer_email: "", status: "pending", review_date: localDayKey(new Date()), reply: "" };

// review_date is a calendar day ("YYYY-MM-DD"): shown as that day, not UTC midnight (the day before, west of UTC).
const fmtDate = (v) => {
  const d = parseCalendarDay(v);
  return d ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
};

function Stars({ rating }) {
  return (
    <span className="flex" role="img" aria-label={`${rating} out of 5 stars`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Star aria-hidden="true" key={i} className={cn("h-3.5 w-3.5", i < rating ? "fill-amber-400 text-amber-400" : "text-ink-4")} />
      ))}
    </span>
  );
}

export default function AccountReputation() {
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = ["reviews", "requests", "settings"].includes(params.get("tab")) ? params.get("tab") : "reviews";
  const setTab = (t) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", t); return n; }, { replace: true });

  const [reviews, setReviews] = useState([]);
  const [requests, setRequests] = useState([]);
  const [settings, setSettings] = useState(null);
  const [loading, setLoading] = useState(true);

  const writes = useMemo(() => reviewWrites(accountId), [accountId]);

  const load = useCallback(async () => {
    try {
      if (listsOnVps("reputation", accountId)) {
        // VPS: GET /v1/accounts/:a/reviews | review-requests | reputation-settings (already sorted newest first).
        const [rv, rq, st] = await Promise.all([loadReviews(accountId), loadReviewRequests(accountId), loadReputationSettings(accountId).catch(() => ({}))]);
        setReviews(rv);
        setRequests(rq);
        setSettings(st);
        return;
      }
      const [rv, rq, st] = await Promise.all([
        getDocs(query(collection(db, "Review"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "ReviewRequest"), where("sub_account_id", "==", accountId))),
        getDoc(doc(db, "ReputationSettings", accountId)).catch(() => null),
      ]);
      setReviews(rv.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.review_date || b.created_at || "").localeCompare(String(a.review_date || a.created_at || ""))));
      setRequests(rq.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))));
      setSettings(st?.exists() ? st.data() : {});
    } catch (err) {
      console.warn("Reputation load failed:", err);
      toast.error("Could not load reputation data. Check your connection and reload.");
      setSettings((s) => s || {});
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { load(); }, [load]);
  // VPS: new reviews, request status changes and settings show up through the live-update stream.
  useLiveReload(accountId, "reputation", load, { enabled: listsOnVps("reputation", accountId) });

  const stats = useMemo(() => {
    const rated = reviews.filter((r) => Number(r.rating) > 0);
    const avg = rated.length ? (rated.reduce((s, r) => s + Number(r.rating), 0) / rated.length).toFixed(1) : "—";
    const replied = reviews.filter((r) => r.reply || r.status === "responded").length;
    return {
      avg,
      count: reviews.length,
      sent: requests.filter((r) => r.status === "sent").length,
      failed: requests.filter((r) => r.status !== "sent").length,
      responseRate: reviews.length ? `${Math.round((replied / reviews.length) * 100)}%` : "—",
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
    if (!form.reviewer_name.trim() || !form.review_text.trim()) { setFormError("Enter the reviewer's name and the review text."); return; }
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
      toast.success(editing ? "Review updated" : "Review added");
      setReviewOpen(false);
      load();
    } catch (err) {
      setFormError(err?.code === "permission-denied" ? "You don't have permission to edit reviews here." : "Could not save the review. Try again.");
    } finally {
      setSavingReview(false);
    }
  };
  const setStatus = async (r, status) => {
    try {
      await writes.update(r.id, { status, updated_at: new Date().toISOString() });
      setReviews((list) => list.map((x) => (x.id === r.id ? { ...x, status } : x)));
    } catch {
      toast.error("Could not update the review.");
    }
  };
  const removeReview = async (r) => {
    if (!(await confirmAction({ title: `Delete the review from ${r.reviewer_name}?`, description: "The review is removed from this account and from your review widget. This cannot be undone.", confirmText: "Delete Review", tone: "danger" }))) return;
    try {
      await writes.remove(r.id);
      toast.success("Review deleted");
      load();
    } catch {
      toast.error("Could not delete the review.");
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
      toast.success(reply ? "Reply saved" : "Reply removed");
      setReplyFor(null);
      load();
    } catch {
      toast.error("Could not save the reply.");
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
    if (!picked.length) { toast.error("Select at least one contact."); return; }
    setSending(true);
    try {
      const { data } = await httpsCallable(functions, "sendReviewRequest")({ accountId, contactIds: picked.map((c) => c.id), channel });
      const parts = [`${data.sent} sent`];
      if (data.skipped) parts.push(`${data.skipped} skipped`);
      if (data.failed) parts.push(`${data.failed} failed`);
      (data.sent ? toast.success : toast.error)(`Review requests: ${parts.join(", ")}.`, {
        description: data.failed || data.skipped ? (data.results || []).find((r) => !r.ok)?.reason : undefined,
      });
      setSendOpen(false);
      setPicked([]);
      load();
    } catch (err) {
      toast.error(err?.message || "Could not send review requests.");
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
    { key: "reviews", label: "Reviews", count: reviews.length },
    { key: "requests", label: "Requests", count: requests.length },
    { key: "settings", label: "Settings & Widget" },
  ];

  return (
    <Page>
      <PageHeader
        title="Reputation"
        description="Ask customers for reviews, record the reviews you get and show the best ones on your website."
        actions={
          <>
            <Button size="sm" variant="outline" onClick={openAdd}><Plus aria-hidden="true" />Add Review</Button>
            <Button size="sm" onClick={() => setSendOpen(true)}><Send aria-hidden="true" />Send Review Request</Button>
          </>
        }
      >
        <PageTabs items={tabs} value={tab} onChange={setTab} />
      </PageHeader>

      <StatGrid>
        <StatCard label="Average Rating" icon={Star} value={stats.avg} hint={stats.count ? "out of 5" : "No reviews yet"} />
        <StatCard label="Reviews" icon={MessageSquare} value={stats.count.toLocaleString()} hint={`${stats.replied} replied`} />
        <StatCard label="Requests Sent" icon={Send} value={stats.sent.toLocaleString()} hint={stats.failed ? `${stats.failed} not sent` : "All delivered to provider"} />
        <StatCard label="Response Rate" icon={Percent} value={stats.responseRate} hint="Reviews you replied to" />
      </StatGrid>

      {!loading && !reviewLink && tab !== "settings" ? (
        <Section title="Add your review link" description="Review requests need a link where customers can leave their review, such as your Google review URL.">
          <Button size="sm" variant="outline" onClick={() => setTab("settings")}>Open Settings</Button>
        </Section>
      ) : null}

      {tab === "reviews" ? (
        <Section flush title="Reviews" description={loading ? "Loading…" : `${visibleReviews.length} of ${reviews.length}`}>
          <Toolbar className="border-b border-line px-5 py-3">
            <SearchInput size="sm" value={search} onChange={setSearch} placeholder="Search reviews…" className="max-w-xs" />
            <NativeSelect size="sm" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-40">
              <option value="all">All statuses</option>
              <option value="pending">Needs review</option>
              <option value="approved">On widget</option>
              <option value="hidden">Hidden</option>
            </NativeSelect>
          </Toolbar>
          {loading ? (
            <ul className="divide-y divide-line">
              {[0, 1, 2].map((i) => (
                <li key={i} className="flex items-center gap-3 px-5 py-4">
                  <div className="h-8 w-8 animate-pulse rounded-full bg-surface-3" />
                  <div className="h-3 w-48 animate-pulse rounded bg-surface-3" />
                </li>
              ))}
            </ul>
          ) : visibleReviews.length === 0 ? (
            <EmptyState
              icon={Star}
              title={reviews.length ? "No reviews match" : "No reviews yet"}
              body={reviews.length ? "Change the search or status filter." : "Send a review request, or add a review you received on another platform."}
              action={reviews.length ? null : <Button variant="outline" size="sm" onClick={openAdd}><Plus aria-hidden="true" />Add Review</Button>}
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
                        <span className="text-[12px] capitalize text-ink-3">{review.platform}</span>
                        <span className="text-[12px] text-ink-4">{fmtDate(review.review_date || review.created_at)}</span>
                        <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                      </div>
                      <p className="mt-1.5 text-[13.5px] leading-6 text-ink-2">{review.review_text}</p>
                      {review.reply ? (
                        <p className="mt-2 border-l-2 border-line-2 pl-3 text-[13px] leading-6 text-ink-3">
                          <span className="font-medium text-ink-2">Your reply: </span>{review.reply}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-start gap-1">
                      <Button variant="outline" size="sm" onClick={() => setStatus(review, onWidget ? "hidden" : "approved")}>
                        {onWidget ? "Hide" : "Approve"}
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Reply to review" onClick={() => { setReplyFor(review); setReplyText(review.reply || ""); }}>
                        <Reply aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Edit review" onClick={() => openEdit(review)}>
                        <Edit2 aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label="Delete review" onClick={() => removeReview(review)}>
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
        <Section flush title="Review Requests" description="Every request sent from this page or by a workflow.">
          {loading ? (
            <p className="border-t border-line px-5 py-4 text-[13px] text-ink-3">Loading…</p>
          ) : requests.length === 0 ? (
            <EmptyState className="border-t border-line" icon={Inbox} title="No review requests yet" body="Send one to a happy customer, or add the “Send review request” action to a workflow."
              action={<Button size="sm" variant="outline" onClick={() => setSendOpen(true)}><Send aria-hidden="true" />Send Review Request</Button>} />
          ) : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full text-left text-[13px]">
                <thead className="text-[12px] text-ink-3">
                  <tr className="border-b border-line">
                    <th className="px-5 py-2.5 font-medium">Contact</th>
                    <th className="px-3 py-2.5 font-medium">Channel</th>
                    <th className="px-3 py-2.5 font-medium">Status</th>
                    <th className="px-3 py-2.5 font-medium">Source</th>
                    <th className="px-5 py-2.5 font-medium">Sent</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {requests.slice(0, 200).map((r) => (
                    <tr key={r.id} className="hover:bg-surface-2">
                      <td className="px-5 py-2.5 text-ink">{r.contact_name || "Contact"}</td>
                      <td className="px-3 py-2.5 uppercase text-ink-3">{r.channel}</td>
                      <td className="px-3 py-2.5">
                        <StatusPill tone={REQUEST_TONE[r.status] || "neutral"} className="capitalize">{r.status}</StatusPill>
                        {r.reason ? <span className="ml-2 text-[12px] text-ink-3">{r.reason}</span> : null}
                      </td>
                      <td className="px-3 py-2.5 capitalize text-ink-3">{r.source || "manual"}</td>
                      <td className="px-5 py-2.5 tabular-nums text-ink-3">{fmtDate(r.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      ) : null}

      {tab === "settings" && settings ? <SettingsPanel accountId={accountId} settings={settings} onSaved={(s) => setSettings(s)} /> : null}

      <FormDialog
        open={reviewOpen} onOpenChange={setReviewOpen} title={editing ? "Edit Review" : "Add Review"}
        description="Record a review you received on Google, Facebook, Yelp or elsewhere." onSubmit={saveReview}
        submitText="Save Review" submitting={savingReview}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Reviewer Name" required>
            <Input type="text" autoComplete="off" value={form.reviewer_name} onChange={(e) => setForm({ ...form, reviewer_name: e.target.value })} placeholder="Jane Doe" />
          </Field>
          <Field label="Reviewer Email" hint="Optional. Links the review to the contact so review workflows can run.">
            <Input type="email" autoComplete="off" value={form.reviewer_email || ""} onChange={(e) => setForm({ ...form, reviewer_email: e.target.value })} placeholder="jane@example.com" />
          </Field>
          <Field label="Platform">
            <NativeSelect value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
              {PLATFORMS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Rating (1–5)">
            <Input type="number" inputMode="numeric" min="1" max="5" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })} />
          </Field>
          <Field label="Review Date">
            <Input type="date" value={form.review_date} onChange={(e) => setForm({ ...form, review_date: e.target.value })} />
          </Field>
          <Field label="Status" className="sm:col-span-2" hint="Only approved reviews at or above the widget's minimum rating appear on your website.">
            <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              <option value="pending">Needs review</option>
              <option value="approved">Approved (show on widget)</option>
              <option value="hidden">Hidden</option>
            </NativeSelect>
          </Field>
        </div>
        <Field label="Review" required className="mt-3" error={formError || undefined}>
          <Textarea value={form.review_text} onChange={(e) => setForm({ ...form, review_text: e.target.value })} className="min-h-[100px]" placeholder="Paste the review text…" />
        </Field>
        <Field label="Your Reply" className="mt-3" hint="Optional. Shown under the review on your widget.">
          <div className="space-y-1">
            <div className="flex justify-end"><AiAssistMenu value={form.reply || ""} onChange={(v) => setForm((f) => ({ ...f, reply: v }))} surface="reputation" channel="general" label="AI" draftAction={reviewDraft(form)} /></div>
            <Textarea value={form.reply} onChange={(e) => setForm({ ...form, reply: e.target.value })} className="min-h-[72px]" />
          </div>
        </Field>
      </FormDialog>

      <FormDialog
        open={Boolean(replyFor)} onOpenChange={(o) => !o && setReplyFor(null)} title={`Reply to ${replyFor?.reviewer_name || "review"}`}
        description="Saved with the review and shown on your widget. Post the same reply on the review platform yourself; this app cannot post to Google or Facebook."
        onSubmit={saveReply} submitText="Save Reply" submitting={savingReply}
      >
        <Field label="Reply">
          <div className="space-y-1">
            <div className="flex justify-end"><AiAssistMenu value={replyText} onChange={setReplyText} surface="reputation" channel="general" label="AI" draftAction={reviewDraft(replyFor)} /></div>
            <Textarea value={replyText} onChange={(e) => setReplyText(e.target.value)} className="min-h-[120px]" />
          </div>
        </Field>
      </FormDialog>

      <FormDialog
        open={sendOpen} onOpenChange={setSendOpen} title="Send Review Request"
        description={reviewLink ? `Contacts get your template with the link ${reviewLink}.` : "Add your review link in Settings before sending."}
        onSubmit={sendRequests} submitText={picked.length ? `Send to ${picked.length} Contact${picked.length === 1 ? "" : "s"}` : "Send Requests"}
        submitting={sending} submitDisabled={!reviewLink || !picked.length}
      >
        <div className="space-y-4">
          <Field label="Channel">
            <Segmented items={[{ key: "sms", label: "SMS" }, { key: "email", label: "Email" }]} value={channel} onChange={setChannel} aria-label="Channel" />
          </Field>
          <Field label="Contacts" hint="Contacts with Do Not Disturb on for this channel, or without a phone / email, are skipped.">
            <ContactMultiPicker accountId={accountId} value={picked} onChange={setPicked} channel={channel} />
          </Field>
        </div>
      </FormDialog>
    </Page>
  );
}

function SettingsPanel({ accountId, settings, onSaved }) {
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
      if (s[k] && !/^https?:\/\//i.test(s[k].trim())) { setError("Review links must start with https://."); return; }
    }
    setSaving(true);
    try {
      const { data } = await httpsCallable(functions, "saveReputationSettings")({ accountId, settings: s, rotateToken });
      onSaved(data.settings);
      toast.success(rotateToken ? "Widget link rotated. Update the snippet on your website." : "Settings saved");
    } catch (err) {
      setError(err?.message || "Could not save settings.");
    } finally {
      setSaving(false);
    }
  };
  const rotate = async () => {
    if (!(await confirmAction({ title: "Rotate the widget link?", description: "The current embed snippet stops working. You will need to paste the new snippet on your website.", confirmText: "Rotate Link" }))) return;
    save(true);
  };

  const scriptUrl = token ? reviewWidgetUrl(accountId, token) : "";
  const snippet = scriptUrl ? `<div data-nirantar-reviews></div>\n<script src="${scriptUrl}" async></script>` : "";
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text); toast.success("Copied"); } catch { toast.error("Copy failed. Select the text and copy it manually."); }
  };

  return (
    <>
      <Section title="Review Link" description="Where customers go to leave a review. {{review_link}} in your templates becomes this link.">
        <div className="space-y-3">
          <Field label="Google Review URL" layout="row" hint="In Google Business Profile: Ask for reviews → copy the link.">
            <Input type="url" value={s.google_review_url} onChange={(e) => setS({ ...s, google_review_url: e.target.value })} placeholder="https://g.page/r/…/review" />
          </Field>
          <Field label="Custom Review Link" layout="row" hint="Optional. Used instead of the Google link, e.g. a Facebook or Yelp page.">
            <Input type="url" value={s.review_link} onChange={(e) => setS({ ...s, review_link: e.target.value })} placeholder="https://" />
          </Field>
        </div>
      </Section>

      <Section title="Message Templates" description="Merge tags: {{first_name}}, {{name}}, {{location.name}}, {{user.name}}, {{review_link}}.">
        <div className="space-y-3">
          <Field label="SMS Message" layout="row">
            <Textarea value={s.sms_template} onChange={(e) => setS({ ...s, sms_template: e.target.value })} className="min-h-[80px]" maxLength={1000} />
          </Field>
          <Field label="Email Subject" layout="row">
            <Input value={s.email_subject} onChange={(e) => setS({ ...s, email_subject: e.target.value })} maxLength={200} />
          </Field>
          <Field label="Email Message" layout="row">
            <Textarea value={s.email_template} onChange={(e) => setS({ ...s, email_template: e.target.value })} className="min-h-[160px]" maxLength={5000} />
          </Field>
        </div>
      </Section>

      <Section title="Review Widget" description="Show your approved reviews on any website with a small embed snippet.">
        <div className="space-y-3">
          <Field label="Widget" layout="row" hint="When off, the embed shows nothing.">
            <div className="flex h-9 items-center gap-2">
              <Switch checked={s.widget_enabled} onCheckedChange={(v) => setS({ ...s, widget_enabled: v })} aria-label="Enable review widget" />
              <span className="text-[13px] text-ink-2">{s.widget_enabled ? "On" : "Off"}</span>
            </div>
          </Field>
          <Field label="Minimum Rating" layout="row">
            <NativeSelect value={s.widget_min_rating} onChange={(e) => setS({ ...s, widget_min_rating: Number(e.target.value) })} className="w-40">
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} star{n > 1 ? "s" : ""} and up</option>)}
            </NativeSelect>
          </Field>
          <Field label="Embed Snippet" layout="row" hint={snippet ? "Paste this where the reviews should appear. Save after changes; the widget refreshes within 5 minutes." : "Save settings once to create your widget link."}>
            {snippet ? (
              <div className="space-y-2">
                <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-surface-3 p-3 font-mono text-[12px] text-ink-2">{snippet}</pre>
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => copy(snippet)}><Copy aria-hidden="true" />Copy Snippet</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={rotate} disabled={saving}><RefreshCw aria-hidden="true" />Rotate Link</Button>
                </div>
              </div>
            ) : <p className="pt-2 text-[13px] text-ink-3">No widget link yet.</p>}
          </Field>
        </div>
      </Section>

      <Section title="Google Business Profile" description="Import Google reviews and reply to them from here.">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-xl text-[13px] leading-6 text-ink-3">
            Not connected. Importing and replying to Google reviews needs a Google Cloud OAuth app approved for the Business Profile API, which this workspace does not have yet. Until then, add Google reviews with Add Review and reply on Google directly.
          </p>
          <Button type="button" variant="outline" size="sm" disabled title="Needs Google Business Profile API access">Connect Google Business Profile</Button>
        </div>
      </Section>

      <div className="flex items-center justify-end gap-3">
        {error ? <p role="alert" className="text-[12.5px] text-red-300">{error}</p> : null}
        <Button onClick={() => save(false)} disabled={saving}>{saving ? "Saving…" : "Save Settings"}</Button>
      </div>
    </>
  );
}

/** "Write a Reply" for AI assist: the review itself is the context (docs/vps/AI_ASSIST.md, action review_reply). */
function reviewDraft(review) {
  const text = String(review?.review_text || review?.text || "").trim();
  if (!review || (!text && !review.rating)) return null;
  return { action: "review_reply", label: "Write a Reply", records: { review: { reviewer: review.reviewer_name || "", rating: review.rating ?? null, platform: review.platform || review.source || "", text: text.slice(0, 4000) } } };
}
