import { useEffect, useState } from "react";
import { Plus, Tag, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { pay } from "@/lib/billingApi";
import { createDoc, patchDoc, removeDoc } from "./membershipsApi";

const EMPTY = { name: "", description: "", course_ids: [], price_type: "free", pay_link_id: "", status: "active" };
const money = (cents) => `$${(Number(cents || 0) / 100).toFixed(2)}`;

/**
 * Offers bundle courses. Free offers can be joined from the member portal; paid offers are tied to a
 * Payment Link of this account and access is granted automatically when that link is paid.
 * Legacy "Membership" plans (from the old page) are listed so they can be converted.
 */
export default function OffersPanel({ accountId, agencyId, offers, courses, legacyPlans, onChanged }) {
  const [links, setLinks] = useState([]);
  const [linksError, setLinksError] = useState("");
  const [editing, setEditing] = useState(null); // offer or {} for new
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    pay(accountId, "list", { type: "link" })
      .then((r) => setLinks(r?.items || []))
      .catch((e) => setLinksError(e.message || "Could not load payment links."));
  }, [accountId]);

  const open = (offer = null, seed = null, legacyId = null) => {
    setEditing(offer || (legacyId ? { legacyId } : {}));
    setForm(offer ? { ...EMPTY, ...offer } : { ...EMPTY, ...(seed || {}) });
  };

  const save = async () => {
    if (!form.name.trim()) { toast.error("Give the offer a name."); return; }
    if (!form.course_ids.length) { toast.error("Choose at least one course."); return; }
    if (form.price_type === "paid" && !form.pay_link_id) { toast.error("Choose the payment link buyers pay through."); return; }
    const data = {
      name: form.name.trim(), description: form.description || "", course_ids: form.course_ids, price_type: form.price_type,
      pay_link_id: form.price_type === "paid" ? form.pay_link_id : null, status: form.status,
    };
    setSaving(true);
    try {
      if (editing.id) await patchDoc("Offer", editing.id, data);
      else {
        await createDoc("Offer", { ...data, sub_account_id: accountId, agency_id: agencyId || null });
        if (editing.legacyId) await patchDoc("Membership", editing.legacyId, { status: "inactive", converted_to_offer: true });
      }
      setEditing(null);
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setSaving(false); }
  };

  const remove = async (offer) => {
    const ok = await confirmAction({ title: `Delete offer "${offer.name}"?`, description: "Members who already have it keep their access until you revoke it. This cannot be undone.", confirmText: "Delete Offer", tone: "danger" });
    if (!ok) return;
    await removeDoc("Offer", offer.id);
    onChanged?.();
  };

  const toggleCourse = (id) => setForm((f) => ({ ...f, course_ids: f.course_ids.includes(id) ? f.course_ids.filter((x) => x !== id) : [...f.course_ids, id] }));
  const linkName = (id) => { const l = links.find((x) => x.id === id); return l ? `${l.name} · ${money(l.total_cents)}` : "Payment link"; };
  const pendingLegacy = (legacyPlans || []).filter((p) => !p.converted_to_offer);

  return (
    <div className="flex flex-col gap-6">
      <Section
        title="Offers"
        description="What members get access to. Free offers can be joined from the portal; paid offers unlock when their payment link is paid."
        actions={<Button size="sm" onClick={() => open()} disabled={!courses.length}><Plus aria-hidden="true" />Create Offer</Button>}
        flush
      >
        {offers.length === 0 ? (
          <EmptyState compact icon={Tag} title="No offers yet" body={courses.length ? "Create an offer to give people access to one or more courses." : "Create a course first, then bundle it into an offer."} />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {offers.map((o) => (
              <li key={o.id} className="flex min-h-11 items-center gap-3 px-5 py-2.5">
                <div className="mr-auto min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-ink">{o.name}</p>
                  <p className="truncate text-[12px] text-ink-3">
                    {(o.course_ids || []).map((id) => courses.find((c) => c.id === id)?.title).filter(Boolean).join(", ") || "No courses"}
                  </p>
                </div>
                <StatusPill tone={o.price_type === "paid" ? "blue" : "neutral"}>{o.price_type === "paid" ? linkName(o.pay_link_id) : "Free"}</StatusPill>
                <StatusPill tone={o.status === "active" ? "green" : "neutral"}>{o.status === "active" ? "Active" : "Inactive"}</StatusPill>
                <Button variant="ghost" size="icon" aria-label={`Edit ${o.name}`} onClick={() => open(o)}><Pencil aria-hidden="true" /></Button>
                <Button variant="ghost" size="icon" aria-label={`Delete ${o.name}`} className="hover:text-red-300" onClick={() => remove(o)}><Trash2 aria-hidden="true" /></Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {pendingLegacy.length > 0 && (
        <Section title="Earlier Plans" description="Plans created before courses existed. Convert each into an offer so it grants real access." flush>
          <ul className="divide-y divide-line border-t border-line">
            {pendingLegacy.map((p) => (
              <li key={p.id} className="flex min-h-11 items-center gap-3 px-5 py-2.5">
                <div className="mr-auto min-w-0">
                  <p className="truncate text-[13.5px] font-medium text-ink">{p.name}</p>
                  <p className="text-[12px] tabular-nums text-ink-3">{p.currency || "USD"} {Number(p.price || 0).toFixed(2)} / {p.interval === "yearly" ? "year" : p.interval === "one_time" ? "one time" : "month"}</p>
                </div>
                <Button variant="outline" size="sm" disabled={!courses.length} onClick={() => open(null, { name: p.name, description: p.description || "", price_type: Number(p.price) > 0 ? "paid" : "free" }, p.id)}>
                  Convert to Offer
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <FormDialog
        open={Boolean(editing)}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.id ? "Edit Offer" : "Create Offer"}
        onSubmit={save}
        submitting={saving}
        submitText={editing?.id ? "Save Offer" : "Create Offer"}
      >
        <div className="flex flex-col gap-4">
          <Field label="Offer Name" required>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="off" placeholder="All-access pass" />
          </Field>
          <Field label="Description">
            <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <fieldset>
            <legend className="mb-1.5 text-[12.5px] font-medium text-ink-2">Courses Included</legend>
            <div className="flex flex-col gap-1">
              {courses.map((c) => (
                <label key={c.id} className="flex h-9 items-center gap-2 rounded-lg px-2 text-[13px] text-ink-2 hover:bg-surface-2">
                  <input type="checkbox" checked={form.course_ids.includes(c.id)} onChange={() => toggleCourse(c.id)} className="h-4 w-4 accent-blue-600" />
                  <span className="mr-auto">{c.title}</span>
                  {c.status !== "published" && <StatusPill>Draft</StatusPill>}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Price">
              <NativeSelect value={form.price_type} onChange={(e) => setForm({ ...form, price_type: e.target.value })}>
                <option value="free">Free</option>
                <option value="paid">Paid (payment link)</option>
              </NativeSelect>
            </Field>
            <Field label="Status">
              <NativeSelect value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </NativeSelect>
            </Field>
          </div>
          {form.price_type === "paid" && (
            <Field
              label="Payment Link"
              required
              error={linksError || undefined}
              hint={!linksError && !links.length ? undefined : "Buyers who pay this link get the offer automatically, using the email they pay with."}
            >
              {links.length ? (
                <NativeSelect value={form.pay_link_id || ""} onChange={(e) => setForm({ ...form, pay_link_id: e.target.value })}>
                  <option value="">Choose a payment link</option>
                  {links.map((l) => <option key={l.id} value={l.id}>{l.name} · {money(l.total_cents)}{l.is_active === false ? " (inactive)" : ""}</option>)}
                </NativeSelect>
              ) : (
                <p className="text-[13px] text-ink-3">
                  No payment links yet. <Link className="text-blue-300 hover:underline" to={`/account/${accountId}/payments`}>Create one in Payments</Link>, then come back.
                </p>
              )}
            </Field>
          )}
        </div>
      </FormDialog>
    </div>
  );
}
