import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Lock, PlugZap, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonCards, SkeletonLines } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Field, PageHeader, Section, StatusPill } from "@/components/app/kit";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { AwsKeyFields, Block, DomainPill, Live, Notice, PolicyBlock, RadioCard, RegionField, SandboxNotice, SecretField, TextLink } from "@/components/settings/email/parts";
import WorkspaceDomain from "@/components/settings/email/WorkspaceDomain";
import { useAuth } from "@/lib/AuthContext";
import { getEmailStatus, saveEmailSettings, sendTestEmail, validateSendGridKey, validateSesCredentials } from "@/lib/emailService";
import { userErrorMessage } from "@/lib/errorMessage";
import { cn } from "@/lib/utils";
import {
  IAM_CONSOLE_URL, activeOption, carrierLabel, domainOf, emailForm, emailFormErrors, emailOptions, emailPayload, emailStatus, emailSummary,
  iamPolicy, isEmail, senderLine, typedKeys,
} from "@/lib/emailModel";
import { useTranslation, Trans } from "@/i18n/react";

const DEFAULT_SUB_ACCOUNT_ID = "agency_default";
const FIELD_ID = { access_key_id: "es-access-key", secret_access_key: "es-secret-key", from_email: "es-from", reply_to: "es-reply-to" };

/**
 * How a sub-account's (or, with "agency_default", the agency's) emails are sent: the platform's email, its own domain, its
 * own AWS account, or the SendGrid key it saved earlier. The server decides what is really used (getEmailStatus).
 */
export default function EmailServicesSettings({ subAccountId = DEFAULT_SUB_ACCOUNT_ID, canEdit = true }) {
  const accountId = subAccountId || DEFAULT_SUB_ACCOUNT_ID;
  return <EmailServices key={accountId} accountId={accountId} canEdit={canEdit} />;
}

function EmailServices({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const isSubAccount = accountId !== DEFAULT_SUB_ACCOUNT_ID;
  const { user } = useAuth();
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [option, setOption] = useState("platform");
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState({});
  const [sandbox, setSandbox] = useState(false);
  const [testTo, setTestTo] = useState("");
  const keyRef = useRef(null);
  const secretRef = useRef(null);
  const apiKeyRef = useRef(null);

  const load = useCallback(async () => {
    const s = emailStatus(await getEmailStatus(accountId));
    setStatus(s);
    setForm(emailForm(s));
    setOption(activeOption(s));
  }, [accountId]);

  const reload = useCallback(async () => {
    setLoadError("");
    try {
      await load();
    } catch (err) {
      setLoadError(userErrorMessage(err, t("email.services.load_failed")));
    }
  }, [load]);
  useEffect(() => { reload(); }, [reload]);

  /** Runs one action; what it returns (or why it failed) is shown and read out in `area`. */
  const run = async (action, area, fn) => {
    setBusy(action);
    setResults((r) => ({ ...r, [area]: null }));
    try {
      const text = await fn();
      setResults((r) => ({ ...r, [area]: text ? { ok: true, text } : null }));
    } catch (err) {
      setResults((r) => ({ ...r, [area]: { ok: false, text: userErrorMessage(err) } }));
    } finally {
      setBusy("");
    }
  };

  const typed = () => ({ access_key_id: keyRef.current?.value || "", secret_access_key: secretRef.current?.value || "", api_key: apiKeyRef.current?.value || "" });
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const choose = (key) => { setOption(key); setErrors({}); setResults({}); };

  const save = (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const keys = typed();
    const found = emailFormErrors(option, form, status, keys);
    setErrors(found);
    const first = Object.keys(FIELD_ID).find((k) => found[k]);
    if (first) { document.getElementById(FIELD_ID[first])?.focus(); return; }
    run("save", "save", async () => {
      await saveEmailSettings(accountId, emailPayload(option, form, status, keys));
      for (const r of [keyRef, secretRef, apiKeyRef]) if (r.current) r.current.value = "";
      await load();
      return t("email.services.saved");
    });
  };

  /** Leaves an own account; `next` is the choice to show afterwards. */
  const moveToPlatform = (next) => run("switch", "save", async () => {
    await saveEmailSettings(accountId, { mode: "platform" });
    await load();
    if (next) setOption(next);
    return t("email.services.moved_to_platform");
  });

  const testAws = () => run("check", "aws", async () => {
    const keys = typedKeys(typed());
    if (Boolean(keys.access_key_id) !== Boolean(keys.secret_access_key)) throw new Error(t("email.services.keys_both"));
    if (!keys.access_key_id && !status.has_own_keys) throw new Error(t("email.services.keys_first"));
    setSandbox(false);
    const res = await validateSesCredentials(accountId, keys.access_key_id ? { ...keys, region: form.region } : {});
    setSandbox(res?.productionAccess === false);
    return t("email.services.aws_ok");
  });

  const testSendGrid = () => run("check", "sendgrid", async () => {
    await validateSendGridKey(accountId, typed().api_key.trim() || undefined);
    return t("email.services.sendgrid_ok");
  });

  const sendTest = (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const to = testTo.trim();
    if (to && !isEmail(to)) { setErrors((x) => ({ ...x, test: t("email.services.test_invalid") })); return; }
    run("test", "test", async () => {
      const res = await sendTestEmail(accountId, to);
      const sentTo = res?.to || to || user?.email;
      const viaSes = res?.provider === "ses";
      if (res?.from) return viaSes ? t("email.services.test_sent_from_ses", { to: sentTo, from: res.from }) : t("email.services.test_sent_from", { to: sentTo, from: res.from });
      return viaSes ? t("email.services.test_sent_ses", { to: sentTo }) : t("email.services.test_sent", { to: sentTo });
    });
  };

  const header = (
    <PageHeader
      title={t("email.services.title")}
      description={isSubAccount ? t("email.services.description_sub") : t("email.services.description_agency")}
    />
  );
  const lockNote = !canEdit && (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
      <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
      <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">{t("email.services.admins_only")}</p>
      <RequestAccessButton
        accountId={isSubAccount ? accountId : null}
        kind="role"
        requestKey="settings:email-services"
        label={t("email.services.request_label")}
        variant="outline"
        size="sm"
      />
    </div>
  );

  if (loadError || !status) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        {lockNote}
        {loadError ? (
          <Section>
            <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-red-300">
              <span>{loadError}</span>
              <Button type="button" size="sm" variant="outline" onClick={reload}><RefreshCw aria-hidden="true" /> {t("email.services.try_again")}</Button>
            </div>
          </Section>
        ) : (
          <>
            <Section title={t("email.services.recipients_title")}>
              <SkeletonLines lines={4} label={t("common:status.loading")} />
            </Section>
            <Section title={t("email.services.how_title")}>
              <SkeletonCards count={4} lines={1} grid="grid gap-2.5" label={t("common:status.loading")} />
            </Section>
          </>
        )}
      </div>
    );
  }

  const summary = emailSummary(status);
  const active = activeOption(status);
  const ownAccount = active === "aws" || active === "sendgrid";
  const off = !canEdit || Boolean(busy);
  const badge = (o) => {
    if (o.key === active && status.mode !== "none") return <StatusPill tone="green">{t("email.services.in_use")}</StatusPill>;
    if (o.key === "domain" && status.domain && !ownAccount) return <DomainPill domain={status.domain} />;
    return o.badge ? <StatusPill tone="blue" dot={false}>{o.badge}</StatusPill> : null;
  };
  const domainProps = { accountId, domain: status.domain, canEdit, suggestion: domainOf(status.from_email), onDomain: (domain) => setStatus((s) => ({ ...s, domain })) };
  const spin = (action) => busy === action && <Loader2 aria-hidden="true" className="animate-spin" />;
  const fromField = (hint, placeholder = "hello@yourbusiness.com", disabled = false) => (
    <Field id="es-from" label={t("email.services.from_address")} error={errors.from_email} hint={hint}>
      <Input type="email" value={form.from_email} onChange={(e) => set("from_email", e.target.value)} disabled={off || disabled} autoComplete="off" spellCheck={false} placeholder={placeholder} />
    </Field>
  );
  const platformMissing = !status.platform_available && (
    <Notice tone="amber">
      <p>{t("email.services.platform_missing")}{user?.isPlatformAdmin ? <> <Trans t={t} i18nKey="email.services.platform_missing_admin" components={{ link: <Link to="/platform/settings?section=email" className="underline underline-offset-2" /> }} /></> : null}</p>
    </Notice>
  );

  return (
    <div className="flex flex-col gap-6">
      {header}
      {lockNote}
      {status.problem && <Notice tone="red" role="alert"><p>{status.problem}</p></Notice>}
      {!isSubAccount && user?.isPlatformAdmin && (
        <Notice><p><Trans t={t} i18nKey="email.services.platform_aws_note" components={{ link: <Link to="/platform/settings?section=email" className="underline underline-offset-2" /> }} /></p></Notice>
      )}

      <Section title={t("email.services.recipients_title")} actions={<StatusPill tone={summary.tone}>{summary.label}</StatusPill>}>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {[
            [t("email.services.from"), summary.sender || t("email.services.nothing_sent"), "sm:col-span-2"],
            [t("email.services.replies_to"), status.effective_reply_to || (summary.from ? t("email.services.the_from_address") : t("email.services.not_set"))],
            [t("email.services.sent_through"), carrierLabel(status)],
          ].map(([label, value, span]) => (
            <div key={label} className={cn("min-w-0", span)}>
              <dt className="text-[12px] text-ink-3">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title={t("email.services.how_title")} flush>
        <form onSubmit={save} noValidate autoComplete="off" aria-label={t("email.services.form_aria")} aria-busy={Boolean(busy)}>
          <div className="space-y-5 px-5 pb-5">
            <div role="radiogroup" aria-label={t("email.services.how_title")} className="grid gap-2.5">
              {emailOptions(status).map((o) => (
                <RadioCard key={o.key} name="es-option" checked={option === o.key} onSelect={() => choose(o.key)} disabled={off} title={o.title} text={o.text} badge={badge(o)} />
              ))}
            </div>

            {option === "platform" && (
              <Block title={status.by_agency ? t("email.services.agency_service") : t("email.services.platform_email")} text={status.by_agency ? "" : t("email.services.platform_charge")}>
                {platformMissing}
                <dl className="space-y-1 text-[13px]">
                  <div className="flex flex-wrap gap-x-2"><dt className="text-ink-3">{t("email.services.from")}</dt><dd className="min-w-0 break-words text-ink">{active === "platform" && summary.from ? senderLine(form.sender_name, summary.from) : t("email.services.from_platform", { name: form.sender_name || t("email.services.your_business_name") })}</dd></div>
                  <div className="flex flex-wrap gap-x-2"><dt className="text-ink-3">{t("email.services.reply_to")}</dt><dd className="min-w-0 break-words text-ink">{form.reply_to || status.effective_reply_to || t("email.services.your_business_email")}</dd></div>
                </dl>
                {ownAccount && <p className="text-[12.5px] text-ink-3">{t("email.services.keys_unused")}</p>}
              </Block>
            )}

            {option === "domain" && (
              <Block title={t("email.services.own_domain")} text={status.by_agency ? "" : t("email.services.own_domain_charge")}>
                {ownAccount ? (
                  <Notice>
                    <p>{t("email.services.own_account_now")}</p>
                    <Button type="button" size="sm" variant="outline" onClick={() => moveToPlatform("domain")} disabled={off}>{spin("switch")} {t("email.services.use_platform")}</Button>
                  </Notice>
                ) : (
                  <>
                    {platformMissing}
                    <WorkspaceDomain {...domainProps} />
                    {fromField(
                      status.domain?.verified ? t("email.services.from_any", { domain: status.domain.name }) : t("email.services.from_after_verify"),
                      status.domain ? `hello@${status.domain.name}` : undefined,
                      !status.domain?.verified,
                    )}
                  </>
                )}
              </Block>
            )}

            {option === "aws" && (
              <Block title={t("email.services.own_aws")} text={t("email.services.own_aws_text")}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <AwsKeyFields idPrefix="es" keyRef={keyRef} secretRef={secretRef} saved={status.has_own_keys} errors={errors} disabled={off} />
                  <RegionField id="es-region" value={form.region} onChange={(v) => set("region", v)} disabled={off} hint={t("email.services.region_hint")} />
                  {fromField(t("email.services.from_aws_hint"))}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={testAws} disabled={off}>{busy === "check" ? spin("check") : <PlugZap aria-hidden="true" />} {t("email.services.test_connection")}</Button>
                <Live result={results.aws} />
                {sandbox && <SandboxNotice region={form.region} />}
                {active === "aws" ? (
                  <div className="space-y-2">
                    <p className="text-[13px] font-medium text-ink">{t("email.services.aws_domain")}</p>
                    <WorkspaceDomain {...domainProps} />
                  </div>
                ) : <p className="text-[12.5px] text-ink-3">{t("email.services.aws_after_save")}</p>}
                <AwsHelp />
              </Block>
            )}

            {option === "sendgrid" && (
              <Block title={t("email.services.own_sendgrid")} text={t("email.services.own_sendgrid_text")}>
                <div className="grid gap-4 sm:grid-cols-2">
                  <SecretField id="es-sendgrid-key" label={t("email.services.api_key")} inputRef={apiKeyRef} saved disabled={off} hint={t("email.services.api_key_saved")} />
                  {fromField(t("email.services.from_sendgrid_hint"))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={testSendGrid} disabled={off}>{busy === "check" ? spin("check") : <PlugZap aria-hidden="true" />} {t("email.services.test_connection")}</Button>
                  {active === "sendgrid" && <Button type="button" size="sm" variant="outline" onClick={() => moveToPlatform()} disabled={off}>{spin("switch")} {t("email.services.stop_sendgrid")}</Button>}
                </div>
                <Live result={results.sendgrid} />
              </Block>
            )}

            <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
              <Field id="es-sender" label={t("email.services.sender_name")} hint={t("email.services.sender_hint")}>
                <Input value={form.sender_name} onChange={(e) => set("sender_name", e.target.value)} disabled={off} maxLength={100} autoComplete="organization" placeholder={t("email.services.your_business_name")} />
              </Field>
              <Field id="es-reply-to" label={t("email.services.reply_to")} error={errors.reply_to} hint={t("email.services.reply_to_hint")}>
                <Input type="email" value={form.reply_to} onChange={(e) => set("reply_to", e.target.value)} disabled={off} autoComplete="email" spellCheck={false} placeholder={status.effective_reply_to || "you@yourbusiness.com"} />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-line px-5 py-3">
            <div className="mr-auto min-w-0"><Live result={results.save} /></div>
            <Button type="submit" size="sm" disabled={off || (option === "domain" && ownAccount)}>{spin("save")} {busy === "save" ? t("common:status.saving") : t("email.services.save")}</Button>
          </div>
        </form>
      </Section>

      <Section title={t("email.services.test_title")} description={t("email.services.test_description")}>
        <form onSubmit={sendTest} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="es-test" label={t("email.services.test_to")} error={errors.test} className="min-w-0 flex-1">
            <Input type="email" value={testTo} onChange={(e) => { setTestTo(e.target.value); setErrors((x) => ({ ...x, test: undefined })); }} disabled={!canEdit} autoComplete="email" spellCheck={false} placeholder={user?.email ? t("email.services.test_you", { email: user.email }) : t("email.services.test_own")} />
          </Field>
          <Button type="submit" variant="outline" disabled={off}>{busy === "test" ? spin("test") : <Send aria-hidden="true" />} {busy === "test" ? t("common:status.sending") : t("email.services.test_send")}</Button>
        </form>
        <Live result={results.test} className="mt-3" />
      </Section>
    </div>
  );
}

function AwsHelp() {
  const { t } = useTranslation("settings");
  return (
    <details>
      <summary className="cursor-pointer text-[13px] font-medium text-ink-2">{t("email.services.help_title")}</summary>
      <div className="mt-3 space-y-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2">
          <li><Trans t={t} i18nKey="email.services.help_1" components={{ iam: <TextLink href={IAM_CONSOLE_URL} />, b: <b /> }} /></li>
          <li><Trans t={t} i18nKey="email.services.help_2" components={{ b: <b /> }} /></li>
          <li><Trans t={t} i18nKey="email.services.help_3" components={{ b: <b /> }} /></li>
          <li>{t("email.services.help_4")}</li>
        </ol>
        <PolicyBlock title={t("email.services.permissions")} policy={iamPolicy("workspace")} />
      </div>
    </details>
  );
}
