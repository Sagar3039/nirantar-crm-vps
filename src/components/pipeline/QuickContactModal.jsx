import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { FormDialog, Field } from "@/components/app/kit";
import PhoneInput from "@/components/ui/phone-input";
import { useAuth } from "@/lib/AuthContext";
import { createQuickContact, findExistingContact } from "./modal/records";
import { EMAIL_RE, contactDisplayName } from "./modal/opportunityForm";
import { useTranslation } from "@/i18n/react";

const EMPTY = { first_name: "", last_name: "", email: "", phone: "", company: "" };

/**
 * Small "Create Contact" dialog used from the opportunity window. `defaults` prefills it (e.g. the name typed in the
 * contact search). When a contact with the same email or phone already exists, that contact is used instead of
 * creating a duplicate. onContactCreated(contact).
 */
export default function QuickContactModal({
  open,
  onOpenChange,
  accountId,
  agencyId = null,
  defaults = null,
  onContactCreated
}) {
  const { t } = useTranslation("pipeline");
  const { user } = useAuth() || {};
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [emailError, setEmailError] = useState("");

  useEffect(() => {
    if (open) {
      setForm({ ...EMPTY, ...(defaults || {}) });
      setEmailError("");
      setSaving(false);
    }
    // Only when the dialog opens: later changes to `defaults` must not wipe what is being typed.
  }, [open]);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!form.first_name.trim()) {
      toast.error(t("modal.quick_contact.need_first"));
      return;
    }
    if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) {
      setEmailError(t("modal.quick_contact.bad_email"));
      return;
    }

    setSaving(true);
    try {
      const existing = await findExistingContact(accountId, { email: form.email, phone: form.phone });
      if (existing) {
        toast.success(t("modal.quick_contact.existing", { name: contactDisplayName(existing) }), {
          description: t("modal.quick_contact.existing_body"),
        });
        onContactCreated?.(existing);
      } else {
        const created = await createQuickContact({ accountId, agencyId, fields: form, createdBy: user });
        toast.success(t("modal.quick_contact.created", { name: contactDisplayName(created) }));
        onContactCreated?.(created);
      }
      onOpenChange?.(false);
      setForm(EMPTY);
    } catch (err) {
      console.error("Failed to create contact:", err);
      toast.error(err?.code === "permission-denied" ? t("modal.quick_contact.no_permission") : t("modal.quick_contact.failed"));
    } finally {
      setSaving(false);
    }
  };

  const set = (key) => (e) => {
    if (key === "email") setEmailError("");
    setForm((p) => ({ ...p, [key]: e.target.value }));
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange?.(v); }}
      title={t("modal.quick_contact.title")}
      description={t("modal.quick_contact.description")}
      size="sm"
      onSubmit={handleSubmit}
      submitText={saving ? t("modal.quick_contact.creating") : t("modal.quick_contact.save")}
      submitting={saving}
      submitDisabled={!form.first_name.trim()}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("modal.quick_contact.first")} required>
            <Input
              required
              name="given-name"
              autoComplete="off"
              placeholder={t("modal.quick_contact.first_ph")}
              value={form.first_name}
              onChange={set("first_name")}
            />
          </Field>
          <Field label={t("modal.quick_contact.last")}>
            <Input
              name="family-name"
              autoComplete="off"
              placeholder={t("modal.quick_contact.last_ph")}
              value={form.last_name}
              onChange={set("last_name")}
            />
          </Field>
        </div>

        <Field label={t("modal.quick_contact.email")} error={emailError || undefined}>
          <Input
            type="email"
            name="email"
            autoComplete="off"
            spellCheck={false}
            placeholder="jane.doe@company.com"
            value={form.email}
            onChange={set("email")}
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label={t("modal.quick_contact.phone")} id="quick-contact-phone">
            <PhoneInput
              id="quick-contact-phone"
              value={form.phone}
              onChange={set("phone")}
            />
          </Field>
          <Field label={t("modal.quick_contact.company")}>
            <Input
              name="organization"
              autoComplete="off"
              placeholder={t("modal.quick_contact.company_ph")}
              value={form.company}
              onChange={set("company")}
            />
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
