import { useState } from "react";
import { toast } from "sonner";
import { Textarea } from "@/components/ui/textarea";
import { Field, FormDialog } from "@/components/app/kit";
import { startBulkMessage } from "@/lib/bulkMessagingApi";
import { templateReady } from "@/lib/whatsappModel";
import TemplatePicker from "./TemplatePicker";
import { useWhatsAppStatus, useWhatsAppTemplates } from "./useWhatsApp";

/**
 * Contacts → "Send WhatsApp" (bulk). On the WhatsApp Business Platform it sends an approved template (variables may
 * hold merge tags, filled in per contact); on Twilio a free-form message, as before. The job runs on the server
 * (bulkMessaging.js), which skips contacts with WhatsApp Do Not Disturb or no number.
 */
export default function BulkWhatsAppModal({ accountId, contactIds, onClose, onStarted }) {
  const { status, loading: statusLoading, error: statusError } = useWhatsAppStatus(accountId);
  const meta = status?.provider === "meta";
  const { templates, loading } = useWhatsAppTemplates(accountId, meta);
  const [text, setText] = useState("");
  const [value, setValue] = useState({ template_id: "", values: {}, header_media_url: "" });
  const [busy, setBusy] = useState(false);
  const selected = templates.find((t) => t.id === value.template_id);
  const n = contactIds.length;
  const ready = statusLoading || statusError ? false : meta ? templateReady(selected, value.values, value.header_media_url) : Boolean(text.trim());

  const submit = async () => {
    setBusy(true);
    try {
      const res = await startBulkMessage({
        accountId,
        channel: "whatsapp",
        action_name: `WhatsApp - ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
        ...(meta ? { wa_template: { template_id: value.template_id, values: value.values, header_media_url: value.header_media_url } } : { message: text.trim() }),
        contactIds,
        delivery: { mode: "now" },
      });
      onStarted?.(res);
    } catch (e) {
      toast.error(e?.message || "Could not start the WhatsApp broadcast.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v && !busy) onClose(); }}
      title={meta ? "Send a WhatsApp template" : "Send WhatsApp Message"}
      description={`${meta ? "Send an approved template" : "Send one WhatsApp message"} to ${n} selected contact${n === 1 ? "" : "s"}. Contacts with WhatsApp Do Not Disturb or no number are skipped.`}
      onSubmit={submit}
      submitText={meta ? "Send Template" : "Send Message"}
      submitting={busy}
      submitDisabled={!ready}
      size={meta ? "lg" : "md"}
    >
      {statusLoading ? (
        <p className="text-[13px] text-ink-3">Loading WhatsApp settings…</p>
      ) : statusError ? (
        <p role="alert" className="text-[13px] text-red-300">{statusError}</p>
      ) : meta ? (
        <TemplatePicker accountId={accountId} templates={templates} loading={loading} value={value} onChange={setValue} idPrefix="wa-bulk" />
      ) : (
        <Field label="Message" hint="Twilio delivers free-form WhatsApp only to contacts who wrote to you in the last 24 hours." id="bulk-whatsapp">
          <Textarea id="bulk-whatsapp" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder="Type your message…" />
        </Field>
      )}
    </FormDialog>
  );
}
