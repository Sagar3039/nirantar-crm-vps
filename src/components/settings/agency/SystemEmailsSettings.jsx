import { BRAND } from "@/lib/brand";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader, Section, Field, PageTabs, EmptyState, fieldClass } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useState } from "react";
import useAgencyField from "./useAgencyField";
import { TEMPLATE_PLACEHOLDERS, templateWarnings } from "./systemEmailsModel";

const TEMPLATES = [
  {
    key: "invite",
    label: "Team Invite",
    desc: "Sent when you or a sub-account admin invites someone to join.",
    defaults: {
      subject: "You're invited to {{sub_account_name}} on {{agency_name}}",
      html: "<p>Hi {{invitee_name}},</p><p>You have been invited to join <strong>{{sub_account_name}}</strong> as {{role}}.</p><p><a href=\"{{link}}\">Accept the invitation</a></p><p>Questions? Write to {{support_email}}.</p>",
    },
  },
  {
    key: "password_reset",
    label: "Password Reset",
    desc: "Sent when someone asks to reset their password.",
    defaults: {
      subject: "Reset your {{agency_name}} password",
      html: "<p>Hi {{invitee_name}},</p><p>Use the link below to choose a new password. It expires soon.</p><p><a href=\"{{link}}\">Reset password</a></p><p>If you did not ask for this, ignore this email.</p>",
    },
  },
  {
    key: "notification",
    label: "Notification",
    desc: "Wrapper for account notifications (for example a new staff account created for someone).",
    defaults: {
      subject: "An update from {{agency_name}}",
      html: "<p>Hi {{invitee_name}},</p><p>Your {{agency_name}} account is ready.</p><p>— {{agency_name}}</p>",
    },
  },
];

/** Agency.system_emails = { invite|password_reset|notification: { enabled, subject, html } } - used by the invite/auth email senders. */
export default function SystemEmailsSettings({ agencyId }) {
  const f = useAgencyField(agencyId, "system_emails", {});
  const [tab, setTab] = useState("invite");
  const tpl = TEMPLATES.find((t) => t.key === tab);
  const current = { enabled: false, subject: "", html: "", ...(f.draft?.[tab] || {}) };
  const placeholders = TEMPLATE_PLACEHOLDERS[tab].map((k) => `{{${k}}}`).join(" ");
  const warnings = current.enabled ? templateWarnings(tab, current) : [];

  const update = (patch) => f.setDraft({ ...(f.draft || {}), [tab]: { ...current, ...patch } });

  const onSave = async () => {
    if (current.enabled && (!current.subject.trim() || !current.html.trim())) {
      toast.error("Add a subject and a body, or turn the custom template off.");
      return;
    }
    try {
      await f.save();
      toast.success("System emails saved");
    } catch (err) {
      toast.error(err.message || "Could not save. Check you are the agency owner and try again.");
    }
  };

  if (!agencyId) {
    return <Page width="narrow"><EmptyState icon={Mail} title="No agency selected" body="Pick an agency from the agency switcher first." /></Page>;
  }

  return (
    <Page width="narrow">
      <PageHeader title="System Emails" description={`Brand the emails your team and clients receive. When a custom template is off, the default ${BRAND.name} wording is used.`}>
        <PageTabs items={TEMPLATES.map((t) => ({ key: t.key, label: t.label }))} value={tab} onChange={setTab} />
      </PageHeader>

      <Section
        title={tpl.label}
        description={tpl.desc}
        actions={
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <Switch checked={Boolean(current.enabled)} onCheckedChange={(v) => update({ enabled: v, subject: current.subject || tpl.defaults.subject, html: current.html || tpl.defaults.html })} aria-label={`Use custom ${tpl.label} template`} />
            Use custom template
          </label>
        }
      >
        {f.loading ? (
          <p className="text-[13px] text-ink-3">Loading…</p>
        ) : (
          <div className="space-y-4">
            <Field label="Subject">
              <Input value={current.subject} onChange={(e) => update({ subject: e.target.value })} placeholder={tpl.defaults.subject} disabled={!current.enabled} />
            </Field>
            <Field label="Body (HTML)" hint={`Placeholders: ${placeholders}`}>
              <textarea
                rows={10}
                value={current.html}
                onChange={(e) => update({ html: e.target.value })}
                placeholder={tpl.defaults.html}
                disabled={!current.enabled}
                spellCheck={false}
                className={`${fieldClass} min-h-[200px] py-2 font-mono text-[12.5px]`}
              />
            </Field>
            {warnings.length > 0 && (
              <ul role="status" className="space-y-1 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
                {warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            )}
            {current.enabled && current.html && (
              <div>
                <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">Preview</p>
                <iframe title="Email preview" sandbox="" srcDoc={current.html} className="h-[220px] w-full rounded-lg border border-line bg-white" />
              </div>
            )}
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="outline" size="sm" disabled={!f.dirty || f.saving} onClick={f.reset}>Discard</Button>
          <Button type="button" size="sm" disabled={f.saving || f.loading} onClick={onSave}>{f.saving ? "Saving…" : "Save Templates"}</Button>
        </div>
      </Section>
    </Page>
  );
}
