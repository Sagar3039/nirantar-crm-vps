import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { FormDialog, Field } from "@/components/app/kit";
import PhoneInput from "@/components/ui/phone-input";
import { _addDoc } from "@/lib/firestoreCrud";

export default function QuickContactModal({
  open,
  onOpenChange,
  accountId,
  onContactCreated
}) {
  const [form, setForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    company: ""
  });
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!form.first_name.trim()) {
      toast.error("Please enter a first name");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
        company: form.company.trim() || undefined,
        status: "lead",
        source: "other",
        tags: ["Pipeline Lead"],
        sub_account_id: accountId || undefined
      };

      const created = await _addDoc("Contact", payload);
      toast.success(`Contact created: ${created.first_name} ${created.last_name || ""}`);
      onContactCreated?.(created);
      onOpenChange?.(false);
      setForm({ first_name: "", last_name: "", email: "", phone: "", company: "" });
    } catch (err) {
      console.error("Failed to create contact:", err);
      toast.error("Failed to create contact");
    } finally {
      setSaving(false);
    }
  };

  const set = (key) => (e) => setForm((p) => ({ ...p, [key]: e.target.value }));

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create Contact"
      description="Add a contact and attach it to this opportunity."
      size="sm"
      onSubmit={handleSubmit}
      submitText={saving ? "Creating…" : "Save Contact"}
      submitting={saving}
      submitDisabled={!form.first_name.trim()}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="First Name" required>
            <Input
              required
              name="given-name"
              autoComplete="off"
              placeholder="Jane"
              value={form.first_name}
              onChange={set("first_name")}
            />
          </Field>
          <Field label="Last Name">
            <Input
              name="family-name"
              autoComplete="off"
              placeholder="Doe"
              value={form.last_name}
              onChange={set("last_name")}
            />
          </Field>
        </div>

        <Field label="Email">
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
          <Field label="Phone" id="quick-contact-phone">
            <PhoneInput
              id="quick-contact-phone"
              placeholder="555 000-0000"
              value={form.phone}
              onChange={set("phone")}
            />
          </Field>
          <Field label="Company">
            <Input
              name="organization"
              autoComplete="off"
              placeholder="Acme Inc."
              value={form.company}
              onChange={set("company")}
            />
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
