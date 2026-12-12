import { useEffect, useRef, useState } from "react";
import { Mail, Pencil, Plus, Tag, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonList } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import { payHub } from "@/lib/billingApi";
import { patchDoc, removeDoc, saveOffer } from "./membershipsApi";
import {
  DEFAULT_WELCOME_BODY, DEFAULT_WELCOME_SUBJECT, WELCOME_BODY_MAX, WELCOME_SUBJECT_MAX, WELCOME_TAGS,
  dq, sq, formatMoney, renderWelcomePreview, welcomeEmailProblem,
} from "./membershipsModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

const TAG_KEYS = { Greeting: "greeting", "First name": "firstName", "Last name": "lastName", "Full name": "fullName", Email: "email", "Offer name": "offerName", "Business name": "businessName", "Business phone": "businessPhone", "Business email": "businessEmail" };

const LOCK = { requestKey: "settings:memberships", label: "Edit memberships" }; // i18n-ignore: permission name sent with the access request
const EMPTY = {
  name: "", description: "", course_ids: [], price_type: "free", pay_link_id: "", status: "active",
  welcome_email_enabled: true, welcome_subject: "", welcome_body: "", grant_on_test_payments: false,
};
const STATUSES = ["active", "inactive", "archived"];
const fromOffer = (o) => ({
  ...EMPTY,
  name: o.name || "",
  description: o.description || "",
  course_ids: Array.isArray(o.course_ids) ? o.course_ids : [],
  price_type: o.price_type === "paid" ? "paid" : "free",
  pay_link_id: o.pay_link_id || "",
  status: STATUSES.includes(o.status) ? o.status : "active",
  welcome_email_enabled: o.welcome_email_enabled !== false,
  welcome_subject: o.welcome_subject || "",
  welcome_body: o.welcome_body || "",
  grant_on_test_payments: o.grant_on_test_payments === true,
});
const linkPrice = (l) => formatMoney(l.total_cents ?? l.amount_cents ?? l.price_cents, l.currency);

/**
 * Offers bundle courses. Free offers can be joined from the member portal; paid offers are tied to a
 * Payment Link of this account and access is granted automatically when that link is paid.
 * Offers are saved through membershipsStaff `saveOffer` (the welcome email fields are server-checked).
 * Legacy "Membership" plans (from the old page) are listed so they can be converted.
 */
export default function OffersPanel({ accountId, accountName, offers, courses, legacyPlans, loading, canEdit, canDelete, onChanged }) {
  const { t } = useTranslation("marketing");
  const [links, setLinks] = useState([]);
  const [linksState, setLinksState] = useState("loading"); // loading | ready | error
  const [linksError, setLinksError] = useState("");
  const [editing, setEditing] = useState(null); // offer, {} for new, or { legacyId }
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState("");
  const bodyRef = useRef(null);

  const loadLinks = () => {
    setLinksState("loading");
    setLinksError("");
    payHub(accountId, "list", { type: "link" })
      .then((r) => { setLinks(r?.items || []); setLinksState("ready"); })
      .catch((e) => { setLinksError(e.message || "Could not load payment links."); setLinksState("error"); });
  };
  useEffect(loadLinks, [accountId]);

  const open = (offer = null, seed = null, legacyId = null) => {
    setEditing(offer || (legacyId ? { legacyId } : {}));
    setForm(offer ? fromOffer(offer) : { ...EMPTY, ...(seed || {}) });
  };

  // Checked even when the email is off: the server validates the saved text either way.
  const welcomeProblem = () => welcomeEmailProblem({ subject: form.welcome_subject, body: form.welcome_body });

  const save = async () => {
    if (!form.name.trim()) { toast.error(t("memberships.offers.needName")); return; }
    if (!form.course_ids.length) { toast.error(t("memberships.offers.needCourse")); return; }
    if (form.price_type === "paid" && !form.pay_link_id) { toast.error(t("memberships.offers.needLink")); return; }
    const problem = welcomeProblem();
    if (problem) { toast.error(problem); return; }
    const offer = {
      ...(editing?.id ? { id: editing.id } : {}),
      name: form.name.trim(),
      description: form.description.trim(),
      course_ids: form.course_ids.filter((id) => courses.some((c) => c.id === id)),
      price_type: form.price_type,
      pay_link_id: form.price_type === "paid" ? form.pay_link_id : null,
      status: form.status,
      welcome_email_enabled: form.welcome_email_enabled,
      welcome_subject: form.welcome_subject.trim(),
      welcome_body: form.welcome_body.trim(),
      grant_on_test_payments: form.price_type === "paid" && form.grant_on_test_payments,
    };
    setSaving(true);
    try {
      await saveOffer(accountId, offer);
      if (!editing?.id && editing?.legacyId) {
        await patchDoc("Membership", editing.legacyId, { status: "inactive", converted_to_offer: true }).catch((e) => {
          toast.error(t("memberships.offers.convertFailed", { error: e.message }));
        });
      }
      toast.success(editing?.id ? t("memberships.offers.saved", { name: dq(offer.name) }) : t("memberships.offers.created", { name: dq(offer.name) }));
      setEditing(null);
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.offers.saveFailed")); } finally { setSaving(false); }
  };

  const remove = async (offer) => {
    const ok = await confirmAction({
      title: t("memberships.offers.deleteTitle", { name: dq(offer.name) }),
      description: t("memberships.offers.deleteBody"),
      confirmText: t("memberships.offers.delete"),
      tone: "danger",
    });
    if (!ok) return;
    setBusyId(offer.id);
    try {
      await removeDoc("Offer", offer.id);
      toast.success(t("memberships.offers.deleted", { name: dq(offer.name) }));
      onChanged?.();
    } catch (e) { toast.error(e.message || t("memberships.offers.deleteFailed")); } finally { setBusyId(""); }
  };

  const insertTag = (tag) => {
    const el = bodyRef.current;
    setForm((f) => {
      const text = f.welcome_body;
      const start = el && typeof el.selectionStart === "number" ? el.selectionStart : text.length;
      const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : text.length;
      const next = text.slice(0, start) + tag + text.slice(end);
      requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(start + tag.length, start + tag.length); } });
      return { ...f, welcome_body: next };
    });
  };

  const toggleCourse = (id) => setForm((f) => ({ ...f, course_ids: f.course_ids.includes(id) ? f.course_ids.filter((x) => x !== id) : [...f.course_ids, id] }));
  const linkById = (id) => links.find((x) => x.id === id);
  const linkLabel = (id) => {
    const l = linkById(id);
    if (l) return `${l.name} · ${linkPrice(l)}`;
    return linksState === "loading" ? "Paid" : "Payment link missing";
  };
  const pendingLegacy = (legacyPlans || []).filter((p) => !p.converted_to_offer);
  const selectedLink = form.price_type === "paid" ? linkById(form.pay_link_id) : null;
  const linkInactive = Boolean(selectedLink && selectedLink.is_active === false);
  const courseCount = (o) => (o.course_ids || []).filter((id) => courses.some((c) => c.id === id)).length;

  const subjectPreview = renderWelcomePreview(form.welcome_subject.trim() || DEFAULT_WELCOME_SUBJECT, { offerName: form.name.trim(), accountName });
  const bodyPreview = renderWelcomePreview(form.welcome_body.trim() || DEFAULT_WELCOME_BODY, { offerName: form.name.trim(), accountName });
  const welcomeIssue = welcomeProblem();

  const createButton = canEdit
    ? <Button size="sm" onClick={() => open()} disabled={!courses.length}><Plus aria-hidden="true" />{t("memberships.offers.create")}</Button>
    : <LockedButton size="sm" icon={Plus} accountId={accountId} {...LOCK}>{t("memberships.offers.create")}</LockedButton>;

  return (
    <div className="flex flex-col gap-6">
      <Section
        title={t("memberships.detail.offers")}
        description={t("memberships.offers.body")}
        actions={createButton}
        flush
      >
        {loading ? (
          <SkeletonList rows={4} avatar={false} label={t("memberships.offers.loading")} className="border-t border-line" />
        ) : offers.length === 0 ? (
          <EmptyState compact icon={Tag} title={t("memberships.offers.none")} body={courses.length ? t("memberships.offers.noneBody") : t("memberships.offers.noneNoCourse")} />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {offers.map((o) => {
              const n = courseCount(o);
              const link = o.price_type === "paid" ? linkById(o.pay_link_id) : null;
              return (
                <li key={o.id} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-2.5">
                  <div className="mr-auto min-w-0 flex-1 basis-48">
                    <p className="truncate text-[13.5px] font-medium text-ink">{o.name}</p>
                    <p className="truncate text-[12px] text-ink-3">
                      {n ? `${t("memberships.members.courses", { count: n, n: formatNumber(n) })}: ${(o.course_ids || []).map((id) => courses.find((c) => c.id === id)?.title).filter(Boolean).join(", ")}` : t("memberships.offers.noCourses")}
                      {o.welcome_email_enabled === false ? ` · ${t("memberships.offers.noWelcome")}` : ""}
                    </p>
                  </div>
                  <StatusPill tone={o.price_type === "paid" ? (link && link.is_active === false ? "amber" : "blue") : "neutral"}>
                    {o.price_type === "paid" ? linkLabel(o.pay_link_id) : t("memberships.offers.free")}{link && link.is_active === false ? ` ${t("memberships.offers.linkInactive")}` : ""}
                  </StatusPill>
                  <StatusPill tone={o.status === "active" ? "green" : "neutral"}>{o.status === "active" ? t("memberships.status.active") : o.status === "archived" ? t("memberships.status.archived") : t("memberships.status.inactive")}</StatusPill>
                  <div className="flex items-center">
                    {canEdit
                      ? <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={t("memberships.offers.editOne", { name: sq(o.name) })} onClick={() => open(o)}><Pencil aria-hidden="true" /></Button>
                      : <LockedButton variant="ghost" size="icon" iconOnly className="h-9 w-9" accountId={accountId} requestKey={LOCK.requestKey} label={t("memberships.offers.editOne", { name: sq(o.name) })} />}
                    {canDelete
                      ? <Button variant="ghost" size="icon" className="h-9 w-9 hover:text-red-300" aria-label={t("memberships.offers.deleteOne", { name: sq(o.name) })} disabled={busyId === o.id} onClick={() => remove(o)}><Trash2 aria-hidden="true" /></Button>
                      : <LockedButton variant="ghost" size="icon" iconOnly className="h-9 w-9" accountId={accountId} requestKey={LOCK.requestKey} label={t("memberships.offers.deleteOne", { name: sq(o.name) })} />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {pendingLegacy.length > 0 && (
        <Section title={t("memberships.offers.legacy")} description={t("memberships.offers.legacyBody")} flush>
          <ul className="divide-y divide-line border-t border-line">
            {pendingLegacy.map((p) => (
              <li key={p.id} className="flex min-h-11 flex-wrap items-center gap-3 px-5 py-2.5">
                <div className="mr-auto min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-ink">{p.name}</p>
                  <p className="text-[12px] tabular-nums text-ink-3">
                    {formatMoney(Math.round(Number(p.price || 0) * 100), p.currency || "usd")} / {p.interval === "yearly" ? t("memberships.offers.year") : p.interval === "one_time" ? t("memberships.offers.oneTime") : t("memberships.offers.month")}
                  </p>
                </div>
                {canEdit ? (
                  <Button variant="outline" size="sm" className="h-9" disabled={!courses.length} onClick={() => open(null, { name: p.name, description: p.description || "", price_type: Number(p.price) > 0 ? "paid" : "free" }, p.id)}>
                    {t("memberships.offers.convert")}
                  </Button>
                ) : (
                  <LockedButton size="sm" accountId={accountId} {...LOCK}>{t("memberships.offers.convert")}</LockedButton>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <FormDialog
        open={Boolean(editing)}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? t("memberships.offers.editTitle", { name: dq(editing.name) }) : t("memberships.offers.create")}
        onSubmit={save}
        submitting={saving}
        submitText={editing?.id ? t("memberships.offers.save") : t("memberships.offers.create")}
        size="lg"
      >
        <div className="flex flex-col gap-4">
          <Field label={t("memberships.offers.name")} required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" placeholder={t("memberships.offers.namePlaceholder")} />
          </Field>
          <Field label={t("memberships.offers.description")}>
            <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("memberships.offers.included")} <span aria-hidden="true" className="text-red-400">*</span></legend>
            <div className="flex flex-col gap-1">
              {courses.map((c) => (
                <label key={c.id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-ink-2 hover:bg-surface-2">
                  <input type="checkbox" checked={form.course_ids.includes(c.id)} onChange={() => toggleCourse(c.id)} className="h-4 w-4 accent-blue-600" />
                  <span className="mr-auto">{c.title}</span>
                  {c.status !== "published" && <StatusPill>{t("memberships.status.draft")}</StatusPill>}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("memberships.offers.price")}>
              <NativeSelect value={form.price_type} onChange={(e) => setForm({ ...form, price_type: e.target.value })}>
                <option value="free">{t("memberships.offers.free")}</option>
                <option value="paid">{t("memberships.offers.paid")}</option>
              </NativeSelect>
            </Field>
            <Field label={t("memberships.offers.status")}>
              <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="active">{t("memberships.status.active")}</option>
                <option value="inactive">{t("memberships.status.inactive")}</option>
                {form.status === "archived" && <option value="archived">{t("memberships.status.archived")}</option>}
              </NativeSelect>
            </Field>
          </div>
          {form.price_type === "paid" && (
            linksState === "loading" ? (
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">{t("memberships.offers.payLink")}</p>
                <SkeletonGroup label={t("memberships.offers.loadingLinks")}><Skeleton className="h-9 w-full rounded-lg" /></SkeletonGroup>
              </div>
            ) : linksState === "error" ? (
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">{t("memberships.offers.payLink")}</p>
                <p role="alert" className="text-[13px] text-red-300">{linksError} <button type="button" className="text-blue-300 underline" onClick={loadLinks}>{t("common:actions.try_again")}</button></p>
              </div>
            ) : links.length ? (
              <Field
                label={t("memberships.offers.payLink")}
                required
                error={linkInactive ? "This payment link is inactive, so nobody can pay it. You can still save; turn it on in Payments or pick another." : undefined}
                hint={t("memberships.offers.payLinkHint")}
              >
                <NativeSelect value={form.pay_link_id || ""} onChange={(e) => setForm({ ...form, pay_link_id: e.target.value })}>
                  <option value="">{t("memberships.offers.chooseLink")}</option>
                  {links.map((l) => <option key={l.id} value={l.id}>{l.name} · {linkPrice(l)}{l.is_active === false ? ` ${t("memberships.members.inactive")}` : ""}</option>)}
                </NativeSelect>
              </Field>
            ) : (
              <div className="space-y-1.5">
                <p className="text-[12.5px] font-medium text-ink-2">{t("memberships.offers.payLink")}</p>
                <p className="text-[13px] text-ink-3">
                  {t("memberships.offers.noLinks")} <Link className="text-blue-300 hover:underline" to={`/account/${accountId}/payments`}>{t("memberships.offers.createInPayments")}</Link>{t("memberships.offers.comeBack")}
                </p>
              </div>
            )
          )}

          {form.price_type === "paid" && (
            <label className="flex items-start gap-2 text-[13px] text-ink-2">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-600" checked={form.grant_on_test_payments} onChange={(e) => setForm({ ...form, grant_on_test_payments: e.target.checked })} />
              <span>
                {t("memberships.offers.testMode")}
                <span className="block text-[12px] text-ink-3">{t("memberships.offers.testModeHint")}</span>
              </span>
            </label>
          )}

          <fieldset className="rounded-xl border border-line p-4">
            <legend className="px-1 text-[12.5px] font-medium text-ink-2"><Mail aria-hidden="true" className="mr-1 inline h-3.5 w-3.5" />{t("memberships.offers.welcome")}</legend>
            <label className="flex items-start gap-3 text-[13px] text-ink-2">
              <Switch
                checked={form.welcome_email_enabled}
                onCheckedChange={(v) => setForm({ ...form, welcome_email_enabled: Boolean(v) })}
                aria-describedby="welcome-toggle-hint"
              />
              <span>
                {t("memberships.offers.welcomeToggle")}
<span id="welcome-toggle-hint" className="block text-[12px] text-ink-3">{t("memberships.offers.welcomeHint")}</span>
              </span>
            </label>
            {form.welcome_email_enabled && (
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                <div className="flex flex-col gap-3">
                  <Field label={t("memberships.offers.subject")} hint={t("memberships.offers.default", { value: DEFAULT_WELCOME_SUBJECT })}>
                    <Input value={form.welcome_subject} maxLength={WELCOME_SUBJECT_MAX} onChange={(e) => setForm({ ...form, welcome_subject: e.target.value })} placeholder={DEFAULT_WELCOME_SUBJECT} autoComplete="off" />
                  </Field>
                  <Field label={t("memberships.offers.message")} hint={t("memberships.offers.messageHint")} error={welcomeIssue || undefined}>
                    <Textarea ref={bodyRef} rows={6} maxLength={WELCOME_BODY_MAX} value={form.welcome_body} onChange={(e) => setForm({ ...form, welcome_body: e.target.value })} placeholder={DEFAULT_WELCOME_BODY} />
                  </Field>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[12px] text-ink-3">{t("memberships.offers.insert")}</span>
                    {WELCOME_TAGS.filter((tag) => !tag.hidden).map((tag) => (
                      <Button key={tag.tag} type="button" size="sm" variant="outline" className="h-8 text-[12px]" onClick={() => insertTag(tag.tag)} aria-label={t("memberships.offers.insertTag", { label: t(`memberships.offers.tags.${TAG_KEYS[tag.label]}`, { defaultValue: tag.label }) })}>
                        {t(`memberships.offers.tags.${TAG_KEYS[tag.label]}`, { defaultValue: tag.label })}
                      </Button>
                    ))}
                  </div>
                </div>
                <div aria-live="polite">
                  <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("memberships.offers.preview")}</p>
                  <div className="rounded-lg border border-line bg-surface-2 p-3 text-[13px]">
                    <p className="text-[12px] text-ink-4">{t("memberships.offers.subject")}</p>
                    <p className="mb-3 break-words font-medium text-ink">{subjectPreview}</p>
                    <p className="whitespace-pre-wrap break-words leading-6 text-ink-2">{bodyPreview}</p>
                    <p className="mt-3 rounded-md border border-dashed border-line-2 px-2 py-1.5 text-[12px] text-ink-3">
                      {t("memberships.offers.signInAdded")}
                    </p>
                  </div>
                  {!form.welcome_subject.trim() && !form.welcome_body.trim() && <p className="mt-1.5 text-[12px] text-ink-4">{t("memberships.offers.showingDefault")}</p>}
                </div>
              </div>
            )}
          </fieldset>
        </div>
      </FormDialog>
    </div>
  );
}
