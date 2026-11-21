import { Link } from "react-router-dom";
import TemplatePicker from "@/components/whatsapp/TemplatePicker";
import { useWhatsAppStatus, useWhatsAppTemplates } from "@/components/whatsapp/useWhatsApp";
import { Note, useAccountId } from "./shared";

/**
 * "Send WhatsApp template" step: an approved template from the sub-account's WhatsApp Business Platform number, with
 * its variables (merge tags such as {{first_name}} are filled in for each contact by the backend:
 * functions/src/automation/actions/whatsappTemplate.js).
 */
export default function WhatsAppTemplateFields({ config, setConfig }) {
  const accountId = useAccountId();
  const { status, loading: statusLoading } = useWhatsAppStatus(accountId);
  const meta = status?.provider === "meta";
  const { templates, loading } = useWhatsAppTemplates(accountId, meta);

  if (statusLoading) return <p className="text-sm text-ink-3">Loading WhatsApp settings…</p>;
  if (!meta) {
    return (
      <Note tone="warn">
        This step needs the WhatsApp Business Platform. Connect a WhatsApp Business number and choose it as the provider in{" "}
        <Link className="underline" to={`/account/${accountId}/settings-account?tab=whatsapp`}>Settings → WhatsApp</Link>. Until then the step fails for every contact.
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
          const t = templates.find((x) => x.id === next.template_id);
          setConfig({
            template_id: next.template_id,
            template_name: t?.name || "",
            template_language: t?.language || "",
            values: next.values || {},
            header_media_url: next.header_media_url || "",
            variable_keys: (t?.variables || []).map((v) => v.key),
            needs_header_media: Boolean(t?.needs_header_media),
          });
        }}
      />
      <Note>Skipped for contacts with WhatsApp Do Not Disturb. Templates can be sent at any time; Meta charges your WhatsApp Business account per its pricing.</Note>
    </div>
  );
}
