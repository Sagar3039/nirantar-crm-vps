import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Loader2, RefreshCw, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Section, Field, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import {
  getSmsSettings, saveSmsProvider, testMsg91Connection, disconnectMsg91, rotateMsg91Webhook, refreshSmsProvider,
} from "@/lib/smsProviderApi";
import { errorText } from "./api";
import { useTranslation } from "@/i18n/react";

// Labels: settings:sms.providers.<key>.
const PROVIDERS = [{ key: "twilio" }, { key: "msg91" }];

async function copy(text, what, t) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t("sms.copied", { what }));
  } catch {
    toast.error(t("sms.copy_failed"));
  }
}

/**
 * Settings → SMS Provider: which service sends this sub-account's SMS (functions/src/sms/routing.js).
 *   Twilio  - the default, unchanged (Phone System).
 *   MSG91   - for India: every SMS must match an approved DLT template (Compliance → India (DLT)) or it is refused;
 *             it never falls back to Twilio. The auth key is stored on the server only; "Test connection" lists the
 *             account's MSG91 templates without sending anything.
 * Admins only (the tab is locked for everyone else).
 */
export default function SmsProviderSettings({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [choice, setChoice] = useState("twilio");
  const [authKey, setAuthKey] = useState("");
  const [country, setCountry] = useState("91");
  const [busy, setBusy] = useState("");
  const [test, setTest] = useState(null);

  const load = useCallback(async () => {
    try {
      const s = await getSmsSettings(accountId);
      setData(s);
      setChoice(s.provider);
      setCountry(s.msg91?.default_country_code || "91");
      setLoadError("");
    } catch (err) {
      setLoadError(errorText(err, t("sms.load_failed")));
    }
  }, [accountId]);
  useEffect(() => { load(); }, [load]);

  const after = (s, message) => {
    setData(s);
    setChoice(s.provider);
    setAuthKey("");
    refreshSmsProvider(accountId);
    if (message) toast.success(message);
  };

  const save = async (e) => {
    e.preventDefault();
    if (choice === "msg91" && !authKey.trim() && !data?.msg91?.configured) {
      toast.error(t("sms.key_first"));
      return;
    }
    if (choice === "msg91" && data?.provider !== "msg91") {
      const ok = await confirmAction({
        title: t("sms.switch_title"),
        description: t("sms.switch_body"),
        confirmText: t("sms.switch"),
        tone: "default",
      });
      if (!ok) return;
    }
    setBusy("save");
    try {
      const s = await saveSmsProvider(accountId, { provider: choice, authKey: authKey.trim(), defaultCountryCode: country });
      after(s, choice === "msg91" ? t("sms.saved_msg91") : t("sms.saved_twilio"));
    } catch (err) {
      toast.error(errorText(err, t("sms.save_failed")));
    } finally {
      setBusy("");
    }
  };

  const runTest = async () => {
    setBusy("test");
    setTest(null);
    try {
      const r = await testMsg91Connection(accountId, authKey.trim());
      setTest(r);
      if (!authKey.trim()) load();
    } catch (err) {
      setTest({ ok: false, message: errorText(err, t("sms.test_failed")) });
    } finally {
      setBusy("");
    }
  };

  const disconnect = async () => {
    const ok = await confirmAction({
      title: t("sms.disconnect_title"),
      description: t("sms.disconnect_body"),
      confirmText: t("sms.disconnect_confirm"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy("disconnect");
    try {
      after(await disconnectMsg91(accountId), t("sms.disconnected"));
      setTest(null);
    } catch (err) {
      toast.error(errorText(err, t("sms.disconnect_failed")));
    } finally {
      setBusy("");
    }
  };

  const rotate = async () => {
    const ok = await confirmAction({
      title: t("sms.rotate_title"),
      description: t("sms.rotate_body"),
      confirmText: t("sms.rotate"),
      tone: "danger",
    });
    if (!ok) return;
    setBusy("rotate");
    try {
      after(await rotateMsg91Webhook(accountId), t("sms.rotated"));
    } catch (err) {
      toast.error(errorText(err, t("sms.rotate_failed")));
    } finally {
      setBusy("");
    }
  };

  if (loadError) {
    return (
      <Section>
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={load}>{t("sms.try_again")}</Button>
      </Section>
    );
  }
  if (!data) {
    return (
      <Section title={t("sms.who_title")} description={t("sms.who_description")}>
        <SkeletonGroup label={t("common:status.loading")} className="space-y-3">
          <Skeleton className="h-8 w-56 max-w-full rounded-lg" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </SkeletonGroup>
      </Section>
    );
  }

  const m = data.msg91 || {};
  const isMsg91 = data.provider === "msg91";
  const dlt = data.dlt || {};
  const lastTest = test || m.last_test;
  const dis = !canEdit || Boolean(busy);

  return (
    <form onSubmit={save} className="space-y-6">
      <Section
        title={t("sms.who_title")}
        description={t("sms.who_description")}
        actions={<StatusPill tone={isMsg91 ? "blue" : "neutral"}>{isMsg91 ? "MSG91" : "Twilio"}</StatusPill>}
      >
        <Segmented aria-label={t("sms.provider_label")} items={PROVIDERS.map((p) => ({ key: p.key, label: t(`sms.providers.${p.key}`) }))} value={choice} onChange={(k) => canEdit && setChoice(k)} />
        <p className="mt-3 text-[13px] text-ink-2">
          {choice === "twilio"
            ? t("sms.twilio_explainer")
            : t("sms.msg91_explainer")}
        </p>
        {choice !== data.provider && <p className="mt-2 text-[12.5px] text-amber-300">{t("sms.not_saved")}</p>}
      </Section>

      {choice === "msg91" && (
        <Section
          title={t("sms.account_title")}
          description={t("sms.account_description")}
          actions={m.configured ? <StatusPill tone={lastTest?.ok === false ? "red" : lastTest?.ok ? "green" : "neutral"}>{lastTest?.ok === false ? t("sms.check_failed") : lastTest?.ok ? t("sms.connected") : t("sms.key_saved")}</StatusPill> : <StatusPill tone="amber">{t("sms.not_connected")}</StatusPill>}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
            <Field label={t("sms.auth_key")} hint={m.configured ? t("sms.auth_key_saved", { key: m.key_masked }) : t("sms.auth_key_hint")}>
              <Input type="password" value={authKey} onChange={(e) => setAuthKey(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder={m.configured ? "••••••••••" : t("sms.auth_key_placeholder")} disabled={dis} />
            </Field>
            <Field label={t("sms.country_code")} hint={t("sms.country_code_hint")}>
              <Input value={country} onChange={(e) => setCountry(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" disabled={dis} />
            </Field>
          </div>
          {lastTest && (
            <p role="status" className={`mt-3 text-[12.5px] ${lastTest.ok ? "text-emerald-300" : "text-red-300"}`}>
              {lastTest.message}
              {lastTest.missing?.length ? ` ${t("sms.not_found", { names: lastTest.missing.map((x) => x.name).join(", ") })}` : ""}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={runTest} disabled={dis || (!authKey.trim() && !m.configured)}>
              {busy === "test" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <PlugZap aria-hidden="true" />}
              {t("sms.test")}
            </Button>
            {m.configured && (
              <Button type="button" variant="ghost" size="sm" onClick={disconnect} disabled={dis} className="text-red-300 hover:text-red-200">
                {t("sms.disconnect")}
              </Button>
            )}
          </div>
          <p className="mt-4 text-[12.5px] text-ink-3">
            {t("sms.dlt_summary", { entity: dlt.entity_id || t("sms.not_added"), count: dlt.active_count || 0, linked: dlt.linked_count || 0 })}{" "}
            <Link className="text-blue-300 hover:text-blue-200" to={`/account/${accountId}/settings-account?tab=compliance`}>{t("sms.manage_compliance")}</Link>
          </p>
        </Section>
      )}

      {isMsg91 && data.webhook_url && (
        <Section title={t("sms.reports_title")} description={t("sms.reports_description")}>
          <ol className="list-decimal space-y-1.5 pl-5 text-[13px] text-ink-2">
            <li>{t("sms.reports_step1")}</li>
            <li>{t("sms.reports_step2")}</li>
            <li>{t("sms.reports_step3")}</li>
          </ol>
          <Field label={t("sms.webhook_url")} className="mt-4" hint={t("sms.webhook_hint")}>
            <div className="flex gap-2">
              <Input readOnly value={data.webhook_url} className="font-mono text-[12px]" onFocus={(e) => e.target.select()} />
              <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => copy(data.webhook_url, t("sms.what_url"), t)}><Copy aria-hidden="true" />{t("common:actions.copy")}</Button>
            </div>
          </Field>
          <Field label={t("sms.payload")} className="mt-4">
            <div className="relative">
              <pre className="overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-[12px] text-ink-2">{data.payload_template}</pre>
              <Button type="button" variant="outline" size="sm" className="absolute right-2 top-2 h-7" onClick={() => copy(data.payload_template, t("sms.payload"), t)}><Copy aria-hidden="true" />{t("common:actions.copy")}</Button>
            </div>
          </Field>
          {canEdit && (
            <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={rotate} disabled={Boolean(busy)}>
              {busy === "rotate" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
              {t("sms.rotate")}
            </Button>
          )}
          <p className="mt-3 text-[12.5px] text-ink-3">
            {t("sms.no_replies")}
            {data.queue_waiting ? ` ${t("sms.queue_waiting", { count: data.queue_waiting })}` : ""}
          </p>
        </Section>
      )}

      {canEdit && (
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={Boolean(busy) || (choice === data.provider && !(choice === "msg91" && (authKey.trim() || country !== (m.default_country_code || "91"))))}>
            {busy === "save" && <Loader2 aria-hidden="true" className="animate-spin" />}
            {busy === "save" ? t("common:status.saving") : t("common:actions.save")}
          </Button>
        </div>
      )}
    </form>
  );
}
