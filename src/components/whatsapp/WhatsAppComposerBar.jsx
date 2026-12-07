import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Clock, FileText } from "lucide-react";
import { FormDialog } from "@/components/app/kit";
import { whatsappCall } from "@/lib/whatsappApi";
import { templateReady, whatsappWindow, windowLabel } from "@/lib/whatsappModel";
import TemplatePicker from "./TemplatePicker";
import { useWhatsAppTemplates } from "./useWhatsApp";
import { useTranslation } from "@/i18n/react";

/**
 * WhatsApp row of the Conversations composer: the 24-hour customer service window and, on the WhatsApp Business
 * Platform, "Send template" (approved templates with their variables). Outside the window free text can't be sent on
 * Meta (the server refuses it too); on Twilio the window is shown for information.
 */
export function SendTemplateDialog({ open, onOpenChange, accountId, contact, onSent }) {
  const { t } = useTranslation("whatsapp");
  const { loading, templates, error } = useWhatsAppTemplates(accountId, open);
  const [value, setValue] = useState({ template_id: "", values: {}, header_media_url: "" });
  const [sending, setSending] = useState(false);
  useEffect(() => { if (open) setValue({ template_id: "", values: {}, header_media_url: "" }); }, [open, contact?.id]);
  const selected = templates.find((tpl) => tpl.id === value.template_id);
  const name = [contact?.first_name, contact?.last_name].filter(Boolean).join(" ") || contact?.phone || t("composer.thisContact");

  const submit = async () => {
    setSending(true);
    try {
      await whatsappCall("send_template", { accountId, contactId: contact.id, templateId: value.template_id, values: value.values, headerMediaUrl: value.header_media_url });
      toast.success(t("composer.sent"));
      onOpenChange(false);
      onSent?.();
    } catch (err) {
      toast.error(err?.message || t("composer.failed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => !sending && onOpenChange(v)}
      title={t("composer.title")}
      description={t("composer.body", { name })}
      onSubmit={submit}
      submitText={t("composer.submit")}
      submitting={sending}
      submitDisabled={!templateReady(selected, value.values, value.header_media_url)}
      size="lg"
    >
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p> : (
        <TemplatePicker accountId={accountId} templates={templates} loading={loading} value={value} onChange={setValue} idPrefix="wa-inbox" />
      )}
    </FormDialog>
  );
}

export default function WhatsAppComposerBar({ accountId, contact, messages, status, now = Date.now() }) {
  const { t } = useTranslation("whatsapp");
  const [open, setOpen] = useState(false);
  const [tick, setTick] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const w = whatsappWindow(messages, tick);
  const meta = status?.provider === "meta";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 text-[12px]" data-whatsapp-window={w.open ? "open" : "closed"}>
      <span className={w.open ? "inline-flex items-center gap-1.5 text-emerald-300" : "inline-flex items-center gap-1.5 text-amber-300"}>
        <Clock aria-hidden="true" className="h-3.5 w-3.5" />
        {windowLabel(w, tick)}
      </span>
      {meta ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          disabled={!contact?.phone}
          className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 text-[12px] font-medium text-ink-2 transition-colors hover:border-line-2 hover:text-ink disabled:opacity-50"
        >
          <FileText aria-hidden="true" className="h-3.5 w-3.5" /> {t("composer.open")}
        </button>
      ) : (
        !w.open && <span className="text-ink-4">{t("composer.twilioHint")}</span>
      )}
      {meta && <SendTemplateDialog open={open} onOpenChange={setOpen} accountId={accountId} contact={contact} />}
    </div>
  );
}
