import { Link } from "react-router-dom";
import TemplatePicker from "@/components/whatsapp/TemplatePicker";
import { useWhatsAppStatus, useWhatsAppTemplates } from "@/components/whatsapp/useWhatsApp";
import { Note, useAccountId } from "./shared";
import { useTranslation, Trans } from "@/i18n/react";
import { SkeletonForm } from "@/components/ui/skeleton";

/**
 * "Send WhatsApp template" step: an approved template from the sub-account's WhatsApp Business Platform number, with
 * its variables (merge tags such as {{first_name}} are filled in for each contact by the backend:
 * functions/src/automation/actions/whatsappTemplate.js).
 */
export default function WhatsAppTemplateFields({ config, setConfig }) {
  const { t } = useTranslation("automation");
  const accountId = useAccountId();
  const { status, loading: statusLoading } = useWhatsAppStatus(accountId);
  const meta = status?.provider === "meta";
  const { templates, loading } = useWhatsAppTemplates(accountId, meta);

  if (statusLoading) return <SkeletonForm fields={1} button={false} label={t("actions.wa.loading")} />;
  if (!meta) {
    return (
      <Note tone="warn">
        <Trans t={t} i18nKey="actions.wa.needsPlatform" components={{ link: <Link className="underline" to={`/account/${accountId}/settings-account?tab=whatsapp`} /> }} />
      </Note>
    );
  }
  const value = { template_id: config.template_id || "", values: config.values || {}, header_media_url: config.header_media_url || "" };
  return (
    <div className="space-y-4">
      <TemplatePicker
        accountId={accountId}
        templates={templates}
        loading={loading}
        value={value}
        idPrefix="wf-wa"
        onChange={(next) => {
          const tpl = templates.find((x) => x.id === next.template_id);
          setConfig({
            template_id: next.template_id,
            template_name: tpl?.name || "",
            template_language: tpl?.language || "",
            values: next.values || {},
            header_media_url: next.header_media_url || "",
            variable_keys: (tpl?.variables || []).map((v) => v.key),
            needs_header_media: Boolean(tpl?.needs_header_media),
          });
        }}
      />
      <Note>{t("actions.wa.note")}</Note>
    </div>
  );
}
