import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, MessageCircle, Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonForm } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Section, EmptyState, StatusPill, Field, NativeSelect } from "@/components/app/kit";
import { getTwilioStatus, saveTwilioCredentials } from "@/lib/twilioCredentialsService";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";
import { useTranslation, Trans } from "@/i18n/react";

const E164 = /^\+[1-9]\d{6,14}$/;
const REQUEST_KEY = "settings:whatsapp";

/**
 * WhatsApp sender for this sub-account. Messages to "whatsapp:+..." go through Twilio
 * (sendSms) and use TwilioCredentials.whatsapp_number of this sub-account as the From number.
 * Saving sends only whatsapp_number; the saved Account SID / Auth Token are kept server-side.
 * Admins only (`canEdit`): everyone else sees the sender read-only, "Save Sender" locked and a "Request edit access" note.
 */
export default function WhatsAppSettings({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [number, setNumber] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await getTwilioStatus(accountId));
    } catch (err) {
      setError(errorText(err, t("whatsapp.sender.load_failed")));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  const numbers = Array.from(new Set([...(status?.assigned_numbers || []), ...((status?.cached_numbers || []).map((n) => (typeof n === "string" ? n : n?.phone_number)).filter(Boolean))]));
  const trimmed = number.replace(/[\s()-]/g, "");
  const invalid = trimmed && !E164.test(trimmed) ? t("whatsapp.sender.invalid_number") : null;

  const save = async (value) => {
    setSaving(true);
    try {
      await saveTwilioCredentials({ accountId, whatsapp_number: value });
      toast.success(value ? t("whatsapp.sender.saved") : t("whatsapp.sender.removed"));
      setNumber("");
      await load();
    } catch (err) {
      toast.error(errorText(err, t("whatsapp.sender.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    const ok = await confirmAction({
      title: t("whatsapp.sender.remove_title"),
      description: t("whatsapp.sender.remove_body"),
      confirmText: t("whatsapp.sender.remove"),
      tone: "danger",
    });
    if (ok) save("");
  };

  const readOnlyNote = !canEdit && (
    <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
      <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
      <span className="min-w-0 flex-1">{t("whatsapp.sender.view_only")}</span>
      <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("whatsapp.sender.change_label")}>
        {t("whatsapp.request_edit_access")}
      </RequestAccessButton>
    </div>
  );

  if (loading) return <Section><SkeletonForm fields={2} label={t("common:status.loading")} /></Section>;
  if (error) {
    return (
      <Section>
        <div className="flex items-center justify-between gap-4">
          <p role="alert" className="text-[13px] text-red-300">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>{t("whatsapp.try_again")}</Button>
        </div>
      </Section>
    );
  }

  if (!status?.connected) {
    return (
      <>
        {readOnlyNote}
        <Section>
          <EmptyState
            icon={MessageCircle}
            title={t("whatsapp.sender.connect_title")}
            body={t("whatsapp.sender.connect_body")}
            action={<Button size="sm" variant="outline" asChild><Link to={`/account/${accountId}/settings-account?tab=phone`}>{t("whatsapp.sender.open_phone")}</Link></Button>}
          />
        </Section>
      </>
    );
  }

  return (
    <>
      {readOnlyNote}
      <Section
        title={t("whatsapp.sender.title")}
        description={t("whatsapp.sender.description")}
        actions={status.whatsapp_configured ? <StatusPill tone="green">{t("whatsapp.sender.configured")}</StatusPill> : <StatusPill tone="amber">{t("whatsapp.sender.not_set")}</StatusPill>}
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!trimmed || invalid) return;
            save(trimmed);
          }}
        >
          <Field
            label={status.whatsapp_configured ? t("whatsapp.sender.replace_number") : t("whatsapp.sender.number")}
            hint={t("whatsapp.sender.number_hint")}
            error={invalid}
          >
            <Input
              type="tel"
              autoComplete="off"
              inputMode="tel"
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder="+14155550123"
              disabled={!canEdit}
            />
          </Field>
          {numbers.length > 0 && (
            <Field label={t("whatsapp.sender.pick_number")}>
              <NativeSelect value="" onChange={(e) => e.target.value && setNumber(e.target.value)} disabled={!canEdit}>
                <option value="">{t("whatsapp.sender.choose_number")}</option>
                {numbers.map((n) => <option key={n} value={n}>{n}</option>)}
              </NativeSelect>
            </Field>
          )}
          <div className="flex items-center justify-end gap-2">
            {status.whatsapp_configured && canEdit && (
              <Button type="button" variant="ghost" size="sm" onClick={remove} disabled={saving}>{t("whatsapp.sender.remove")}</Button>
            )}
            {canEdit ? (
              <Button type="submit" size="sm" disabled={saving || !trimmed || Boolean(invalid)}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? t("common:status.saving") : t("whatsapp.sender.save")}
              </Button>
            ) : (
              <LockedButton variant="default" size="sm" label={t("whatsapp.sender.change_label")} accountId={accountId} requestKey={REQUEST_KEY} help={t("whatsapp.admin_only")}>
                {t("whatsapp.sender.save")}
              </LockedButton>
            )}
          </div>
        </form>
      </Section>
      <Section title={t("whatsapp.sender.replies_title")}>
        <p className="text-[13px] text-ink-2">
          <Trans t={t} i18nKey="whatsapp.sender.replies_body" components={{ code: <span className="font-mono text-[12px]" /> }} />
        </p>
      </Section>
    </>
  );
}
