import { BRAND } from "@/lib/brand";
import { Mail } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader, Section, Field, PageTabs, EmptyState, fieldClass } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useState } from "react";
import useAgencyField from "./useAgencyField";
import { TEMPLATE_PLACEHOLDERS, templateWarnings } from "./systemEmailsModel";
import { useTranslation } from "@/i18n/react";

const TEMPLATES = [
  {
    key: "invite",
    labelKey: "agency.system_emails.templates.invite.label",
    descKey: "agency.system_emails.templates.invite.desc",
    defaults: {
      subject: "You're invited to {{sub_account_name}} on {{agency_name}}",
      html: "<p>Hi {{invitee_name}},</p><p>You have been invited to join <strong>{{sub_account_name}}</strong> as {{role}}.</p><p><a href=\"{{link}}\">Accept the invitation</a></p><p>Questions? Write to {{support_email}}.</p>",
    },
  },
  {
    key: "password_reset",
    labelKey: "agency.system_emails.templates.password_reset.label",
    descKey: "agency.system_emails.templates.password_reset.desc",
    defaults: {
      subject: "Reset your {{agency_name}} password",
      html: "<p>Hi {{invitee_name}},</p><p>Use the link below to choose a new password. It expires soon.</p><p><a href=\"{{link}}\">Reset password</a></p><p>If you did not ask for this, ignore this email.</p>",
    },
  },
  {
    key: "notification",
    labelKey: "agency.system_emails.templates.notification.label",
    descKey: "agency.system_emails.templates.notification.desc",
    defaults: {
      subject: "An update from {{agency_name}}",
      html: "<p>Hi {{invitee_name}},</p><p>Your {{agency_name}} account is ready.</p><p>— {{agency_name}}</p>",
    },
  },
];

/** Agency.system_emails = { invite|password_reset|notification: { enabled, subject, html } } - used by the invite/auth email senders. */
export default function SystemEmailsSettings({ agencyId }) {
  const { t } = useTranslation("settings");
  const f = useAgencyField(agencyId, "system_emails", {});
  const [tab, setTab] = useState("invite");
  const tpl = TEMPLATES.find((x) => x.key === tab);
  const tplLabel = t(tpl.labelKey);
  const current = { enabled: false, subject: "", html: "", ...(f.draft?.[tab] || {}) };
  const placeholders = TEMPLATE_PLACEHOLDERS[tab].map((k) => `{{${k}}}`).join(" ");
  const warnings = current.enabled ? templateWarnings(tab, current) : [];

  const update = (patch) => f.setDraft({ ...(f.draft || {}), [tab]: { ...current, ...patch } });

  const onSave = async () => {
    if (current.enabled && (!current.subject.trim() || !current.html.trim())) {
      toast.error(t("agency.system_emails.missing_fields"));
      return;
    }
    try {
      await f.save();
      toast.success(t("agency.system_emails.saved"));
    } catch (err) {
      toast.error(err.message || t("agency.system_emails.save_failed"));
    }
  };

  if (!agencyId) {
    return <Page width="narrow"><EmptyState icon={Mail} title={t("agency.common.no_agency_title")} body={t("agency.common.no_agency_body")} /></Page>;
  }

  return (
    <Page width="narrow">
      <PageHeader title={t("agency.system_emails.title")} description={t("agency.system_emails.description", { brand: BRAND.name })}>
        <PageTabs items={TEMPLATES.map((x) => ({ key: x.key, label: t(x.labelKey) }))} value={tab} onChange={setTab} />
      </PageHeader>

      <Section
        title={tplLabel}
        description={t(tpl.descKey)}
        actions={
          <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
            <Switch checked={Boolean(current.enabled)} onCheckedChange={(v) => update({ enabled: v, subject: current.subject || tpl.defaults.subject, html: current.html || tpl.defaults.html })} aria-label={t("agency.system_emails.use_custom_aria", { name: tplLabel })} />
            {t("agency.system_emails.use_custom")}
          </label>
        }
      >
        {f.loading ? (
          <SkeletonGroup label={t("common:status.loading")} className="space-y-4">
            <div className="space-y-2"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-9 w-full rounded-lg" /></div>
            <div className="space-y-2"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-[220px] w-full rounded-lg" /></div>
          </SkeletonGroup>
        ) : (
          <div className="space-y-4">
            <Field label={t("agency.system_emails.subject")}>
              <Input value={current.subject} onChange={(e) => update({ subject: e.target.value })} placeholder={tpl.defaults.subject} disabled={!current.enabled} />
            </Field>
            <Field label={t("agency.system_emails.body")} hint={t("agency.system_emails.placeholders", { list: placeholders })}>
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
                <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">{t("agency.system_emails.preview")}</p>
                <iframe title={t("agency.system_emails.preview_title")} sandbox="" srcDoc={current.html} className="h-[220px] w-full rounded-lg border border-line bg-white" />
              </div>
            )}
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" variant="outline" size="sm" disabled={!f.dirty || f.saving} onClick={f.reset}>{t("agency.system_emails.discard")}</Button>
          <Button type="button" size="sm" disabled={f.saving || f.loading} onClick={onSave}>{f.saving ? t("common:status.saving") : t("agency.system_emails.save")}</Button>
        </div>
      </Section>
    </Page>
  );
}
