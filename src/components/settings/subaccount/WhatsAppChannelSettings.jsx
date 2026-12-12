import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Copy, Facebook, KeyRound, Loader2, MessageCircle, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonForm, SkeletonGroup } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, Section, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { loadFacebookSdk, whatsappCall } from "@/lib/whatsappApi";
import { parseEmbeddedSignupMessage, statusLabel } from "@/lib/whatsappModel";
import { useWhatsAppStatus } from "@/components/whatsapp/useWhatsApp";
import WhatsAppSettings from "./WhatsAppSettings";
import WhatsAppTemplatesManager from "./WhatsAppTemplatesManager";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate } from "@/i18n/format";

/**
 * Settings → WhatsApp: which provider sends this sub-account's WhatsApp (Twilio, the original channel, or the
 * WhatsApp Business Platform through Meta's Cloud API), the Cloud API connection (Embedded Signup or manual), its
 * message templates, and the Twilio sender below. Everything goes through the `whatsapp` callable; tokens stay on the
 * server.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUALITY_TONE = { GREEN: "green", YELLOW: "amber", RED: "red" };
const PLATFORM = "WhatsApp Business Platform"; // i18n-ignore (Meta product name)

function CopyValue({ label, value }) {
  const { t } = useTranslation("settings");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t("whatsapp.channel.copied", { label }));
    } catch {
      toast.error(t("whatsapp.channel.copy_failed"));
    }
  };
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-[12.5px] text-ink-3">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded border border-line bg-surface-2 px-2 py-1 font-mono text-[12px] text-ink" title={value}>{value}</code>
      <Button type="button" size="sm" variant="ghost" onClick={copy} aria-label={t("whatsapp.channel.copy_label", { label })}><Copy aria-hidden="true" /></Button>
    </div>
  );
}

function Warnings({ list }) {
  if (!list?.length) return null;
  return (
    <ul role="status" className="list-disc space-y-1 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] py-2 pl-7 pr-3 text-[12.5px] text-amber-200">
      {list.map((w) => <li key={w}>{w}</li>)}
    </ul>
  );
}

function ConnectCloudApi({ accountId, status, onConnected }) {
  const { t } = useTranslation("settings");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(null); // "embedded" | "manual"
  const [manual, setManual] = useState({ phone_number_id: "", waba_id: "", access_token: "", app_secret: "" });
  const [showManual, setShowManual] = useState(!status.embeddedSignup?.available);
  const pinBad = pin && !/^\d{6}$/.test(pin);

  const done = (res) => {
    toast.success(t("whatsapp.channel.number_connected", { number: res?.connection?.display_phone_number || "" }));
    onConnected(res);
  };

  const connectEmbedded = async () => {
    const es = status.embeddedSignup;
    setBusy("embedded");
    let session = null;
    let failure = null;
    const onMessage = (event) => {
      const m = parseEmbeddedSignupMessage(event);
      if (!m) return;
      if (m.kind === "finish") session = m;
      else if (m.kind === "error") failure = m.message;
    };
    window.addEventListener("message", onMessage);
    try {
      const FB = await loadFacebookSdk({ appId: es.app_id, version: es.graph_version });
      const response = await new Promise((resolve) => {
        FB.login(resolve, { config_id: es.config_id, response_type: "code", override_default_response_type: true, extras: { setup: {} } });
      });
      const code = response?.authResponse?.code;
      if (!code) {
        toast.error(failure || t("whatsapp.channel.signup_cancelled"));
        return;
      }
      for (let i = 0; i < 20 && !session; i++) await sleep(150); // the finish message can trail the login callback
      const res = await whatsappCall("connect_embedded", {
        accountId, code, pin: pin || undefined,
        ...(session ? { phone_number_id: session.phone_number_id, waba_id: session.waba_id, business_id: session.business_id } : {}),
      });
      done(res);
    } catch (err) {
      toast.error(err?.message || t("whatsapp.channel.connect_failed_retry"));
    } finally {
      window.removeEventListener("message", onMessage);
      setBusy(null);
    }
  };

  const connectManual = async (e) => {
    e.preventDefault();
    setBusy("manual");
    try {
      const res = await whatsappCall("connect_manual", { accountId, ...manual, pin: pin || undefined });
      setManual({ phone_number_id: "", waba_id: "", access_token: "", app_secret: "" });
      done(res);
    } catch (err) {
      toast.error(err?.message || t("whatsapp.channel.connect_failed"));
    } finally {
      setBusy(null);
    }
  };
  const set = (k) => (e) => setManual((m) => ({ ...m, [k]: e.target.value }));

  return (
    <div className="space-y-5">
      <Field label={t("whatsapp.channel.pin")} hint={t("whatsapp.channel.pin_hint")} error={pinBad ? t("whatsapp.channel.pin_invalid") : null} id="wa-pin">
        <Input id="wa-pin" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="max-w-[160px]" />
      </Field>
      {status.embeddedSignup?.available && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={connectEmbedded} disabled={Boolean(busy) || pinBad}>
            {busy === "embedded" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Facebook aria-hidden="true" />}
            {busy === "embedded" ? t("whatsapp.channel.connecting") : t("whatsapp.channel.connect_facebook")}
          </Button>
          <span className="text-[12.5px] text-ink-3">{t("whatsapp.channel.facebook_hint")}</span>
        </div>
      )}
      {status.embeddedSignup?.available && (
        <button type="button" className="text-[12.5px] text-blue-300 underline-offset-2 hover:underline" onClick={() => setShowManual((v) => !v)}>
          {showManual ? t("whatsapp.channel.hide_manual") : t("whatsapp.channel.show_manual")}
        </button>
      )}
      {showManual && (
        <form onSubmit={connectManual} className="space-y-4 rounded-lg border border-line p-4">
          <p className="text-[12.5px] text-ink-2">
            <Trans t={t} i18nKey="whatsapp.channel.manual_help" components={{ code: <code /> }} />
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("whatsapp.channel.phone_number_id")} required id="wa-pnid">
              <Input id="wa-pnid" inputMode="numeric" autoComplete="off" value={manual.phone_number_id} onChange={set("phone_number_id")} placeholder="106540352242922" />
            </Field>
            <Field label={t("whatsapp.channel.waba_id")} hint={t("whatsapp.channel.waba_hint")} id="wa-waba">
              <Input id="wa-waba" inputMode="numeric" autoComplete="off" value={manual.waba_id} onChange={set("waba_id")} placeholder="102290129340398" />
            </Field>
            <Field label={t("whatsapp.channel.token")} required id="wa-token">
              {/* i18n-ignore */}
              <Input id="wa-token" type="password" autoComplete="new-password" spellCheck={false} value={manual.access_token} onChange={set("access_token")} placeholder="EAAG…" />
            </Field>
            <Field label={t("whatsapp.channel.app_secret")} hint={t("whatsapp.channel.app_secret_hint")} id="wa-secret">
              <Input id="wa-secret" type="password" autoComplete="new-password" spellCheck={false} value={manual.app_secret} onChange={set("app_secret")} />
            </Field>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={Boolean(busy) || pinBad || !manual.phone_number_id.trim() || !manual.access_token.trim()}>
              {busy === "manual" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <KeyRound aria-hidden="true" />}
              {busy === "manual" ? t("whatsapp.channel.checking") : t("whatsapp.channel.connect_number")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function CloudApiSection({ accountId, status, reload }) {
  const { t } = useTranslation("settings");
  const [warnings, setWarnings] = useState([]);
  const [busy, setBusy] = useState(null);
  const conn = status.connection;

  if (!status.appConfigured) {
    return (
      <Section title={PLATFORM}>
        <EmptyState
          icon={MessageCircle}
          title={t("whatsapp.channel.unavailable_title")}
          body={t("whatsapp.channel.unavailable_body")}
        />
      </Section>
    );
  }

  const refresh = async () => {
    setBusy("refresh");
    try {
      const res = await whatsappCall("refresh", { accountId });
      setWarnings(res?.warning ? [res.warning] : []);
      toast.success(res?.warning ? t("whatsapp.channel.checked_warning") : t("whatsapp.channel.checked_ok"));
    } catch (err) {
      toast.error(err?.message || t("whatsapp.channel.check_failed"));
    } finally {
      setBusy(null);
      reload();
    }
  };
  const disconnect = async () => {
    const ok = await confirmAction({
      title: t("whatsapp.channel.disconnect_title", { number: conn?.display_phone_number || t("whatsapp.channel.this_number") }),
      description: t("whatsapp.channel.disconnect_body"),
      confirmText: t("whatsapp.channel.disconnect"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy("disconnect");
    try {
      await whatsappCall("disconnect", { accountId });
      toast.success(t("whatsapp.channel.disconnected"));
      setWarnings([]);
    } catch (err) {
      toast.error(err?.message || t("whatsapp.channel.disconnect_failed"));
    } finally {
      setBusy(null);
      reload();
    }
  };

  if (!conn) {
    return (
      <Section title={PLATFORM} description={t("whatsapp.channel.platform_description")}>
        {status.canManage ? (
          <ConnectCloudApi accountId={accountId} status={status} onConnected={(res) => { setWarnings(res?.warnings || []); reload(); }} />
        ) : (
          <p className="text-[13px] text-ink-3">{t("whatsapp.channel.none_connected")}</p>
        )}
      </Section>
    );
  }

  const tone = conn.status === "connected" ? "green" : conn.status === "needs_reconnect" ? "red" : "amber";
  return (
    <>
      <Section
        title={PLATFORM}
        description={t("whatsapp.channel.number_description")}
        actions={<StatusPill tone={tone}>{conn.status === "connected" ? t("whatsapp.channel.connected") : conn.status === "needs_reconnect" ? t("whatsapp.channel.reconnect_needed") : t("whatsapp.channel.needs_attention")}</StatusPill>}
      >
        <div className="space-y-4">
          <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            <div><dt className="text-ink-3">{t("whatsapp.channel.number")}</dt><dd className="tabular-nums text-ink">{conn.display_phone_number || "—"}</dd></div>
            <div><dt className="text-ink-3">{t("whatsapp.channel.display_name")}</dt><dd className="text-ink">{conn.verified_name || "—"}</dd></div>
            <div><dt className="text-ink-3">{t("whatsapp.channel.quality_rating")}</dt><dd>{conn.quality_rating ? <StatusPill tone={QUALITY_TONE[conn.quality_rating] || "neutral"}>{statusLabel(conn.quality_rating)}</StatusPill> : <span className="text-ink-3">{t("whatsapp.channel.not_rated")}</span>}</dd></div>
            <div><dt className="text-ink-3">{t("whatsapp.channel.connected")}</dt><dd className="text-ink-2">{conn.connected_at ? formatDate(conn.connected_at) : "—"}{conn.connected_by_name ? ` ${t("whatsapp.channel.by", { name: conn.connected_by_name })}` : ""}{conn.connected_via === "manual" ? ` ${t("whatsapp.channel.manual")}` : ""}</dd></div>
            <div><dt className="text-ink-3">{t("whatsapp.channel.phone_number_id")}</dt><dd className="font-mono text-[12px] text-ink-2">{conn.phone_number_id}</dd></div>
            <div><dt className="text-ink-3">{t("whatsapp.channel.waba_id")}</dt><dd className="font-mono text-[12px] text-ink-2">{conn.waba_id}</dd></div>
          </dl>
          {conn.last_error && <p role="alert" className="text-[13px] text-red-300">{conn.last_error}</p>}
          {!conn.webhook_subscribed && <p className="text-[13px] text-amber-300">{t("whatsapp.channel.webhooks_off")}</p>}
          <Warnings list={warnings} />
          {status.ownAppWebhook && (
            <div className="space-y-2 rounded-lg border border-line p-3">
              <p className="text-[12.5px] text-ink-2">
                <Trans t={t} i18nKey="whatsapp.channel.own_app_help" components={{ code: <code /> }} />
              </p>
              <CopyValue label={t("whatsapp.channel.callback_url")} value={status.ownAppWebhook.url} />
              <CopyValue label={t("whatsapp.channel.verify_token")} value={status.ownAppWebhook.verify_token} />
            </div>
          )}
          {status.canManage && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={disconnect} disabled={Boolean(busy)}>
                {busy === "disconnect" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Unplug aria-hidden="true" />} {t("whatsapp.channel.disconnect")}
              </Button>
              <Button variant="outline" size="sm" onClick={refresh} disabled={Boolean(busy)}>
                {busy === "refresh" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} {t("whatsapp.channel.check")}
              </Button>
            </div>
          )}
          {conn.status === "needs_reconnect" && status.canManage && (
            <div className="border-t border-line pt-4">
              <p className="mb-3 text-[13px] text-ink-2">{t("whatsapp.channel.reconnect_help")}</p>
              <ConnectCloudApi accountId={accountId} status={status} onConnected={(res) => { setWarnings(res?.warnings || []); reload(); }} />
            </div>
          )}
        </div>
      </Section>
      <WhatsAppTemplatesManager accountId={accountId} canManage={status.canManage} />
    </>
  );
}

function ProviderSection({ accountId, status, reload }) {
  const { t } = useTranslation("settings");
  const [saving, setSaving] = useState(false);
  const choose = async (provider) => {
    if (provider === status.provider) return;
    setSaving(true);
    try {
      await whatsappCall("set_provider", { accountId, provider });
      toast.success(provider === "meta" ? t("whatsapp.channel.now_meta") : t("whatsapp.channel.now_twilio"));
      await reload();
    } catch (err) {
      toast.error(err?.message || t("whatsapp.channel.provider_failed"));
    } finally {
      setSaving(false);
    }
  };
  const items = [{ key: "twilio", label: "Twilio" }, { key: "meta", label: PLATFORM }];
  return (
    <Section
      title={t("whatsapp.channel.provider_title")}
      description={t("whatsapp.channel.provider_description")}
      actions={saving ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" /> : null}
    >
      {status.canManage ? (
        <div className="space-y-2">
          <Segmented aria-label={t("whatsapp.channel.provider_label")} items={items} value={status.provider} onChange={choose} />
          {!status.connection && <p className="text-[12.5px] text-ink-3">{t("whatsapp.channel.connect_below")}</p>}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-[13px] text-ink-2"><CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> {t("whatsapp.channel.provider_readonly", { provider: status.provider === "meta" ? "WhatsApp Business Platform (Meta Cloud API)" : "Twilio" })}</p>
      )}
    </Section>
  );
}

export default function WhatsAppChannelSettings({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const { loading, status, error, reload } = useWhatsAppStatus(accountId);
  return (
    <div className="space-y-6">
      {loading && !status ? (
        <>
          <Section title={t("whatsapp.channel.provider_title")} description={t("whatsapp.channel.provider_description")}>
            <SkeletonGroup label={t("common:status.loading")}><Skeleton className="h-8 w-72 max-w-full rounded-lg" /></SkeletonGroup>
          </Section>
          <Section><SkeletonForm fields={3} label={t("common:status.loading")} /></Section>
        </>
      ) : error ? (
        <Section>
          <div className="flex items-center justify-between gap-4">
            <p role="alert" className="text-[13px] text-red-300">{error}</p>
            <Button variant="outline" size="sm" onClick={reload}>{t("whatsapp.try_again")}</Button>
          </div>
        </Section>
      ) : status ? (
        <>
          <ProviderSection accountId={accountId} status={status} reload={reload} />
          <CloudApiSection accountId={accountId} status={status} reload={reload} />
        </>
      ) : null}
      <div className="space-y-3">
        <h2 className="text-[13px] font-semibold text-ink">Twilio WhatsApp</h2>
        <WhatsAppSettings accountId={accountId} canEdit={canEdit} />
      </div>
    </div>
  );
}
