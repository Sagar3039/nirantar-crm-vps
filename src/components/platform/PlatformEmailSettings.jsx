import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, PlugZap, RefreshCw, Save, Send, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { SkeletonForm } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { When } from "@/components/support/parts";
import { useReportDirty } from "@/components/platform/settings/parts";
import {
  AwsKeyFields, Block, DnsRecords, DomainPill, Live, Notice, PolicyBlock, RadioCard, RegionField, SandboxNotice, SetupSteps, TextLink,
} from "@/components/settings/email/parts";
import { useAuth } from "@/lib/AuthContext";
import { Trans, useTranslation } from "@/i18n/react";
import { platformEmail } from "@/lib/emailService";
import { userErrorMessage } from "@/lib/errorMessage";
import {
  IAM_CONSOLE_URL, cleanDomain, domainOf, domainPending, domainState, iamPolicy, isEmail, needsAdding, platformCheck, platformConfig, platformFormErrors, platformPayload,
  platformState, quotaLine, senderLine, sesConsoleUrl, setupSteps, trustPolicy, usesAws,
} from "@/lib/emailModel";

const FIELD_ID = { role_arn: "pe-role-arn", access_key_id: "pe-access-key", secret_access_key: "pe-secret-key", from_email: "pe-from", reply_to: "pe-reply-to" };
const formOf = (c) => ({ auth_mode: c.auth_mode || "role", role_arn: c.role_arn, region: c.region, from_email: c.from_email, sender_name: c.sender_name, reply_to: c.reply_to });
const suggestedInbound = (c) => c.inbound.domain || (c.from_email ? `reply.${domainOf(c.from_email)}` : "");

/**
 * Platform Settings > "Email (AWS SES)": the one AWS account every email of the platform goes out through (sign-in codes,
 * password resets, notifications, and the mail of every workspace without an account of its own). Platform admins only;
 * the `platformEmail` callable decides and stores everything. Keys are write-only: typed into uncontrolled fields, sent
 * once, cleared.
 */
export default function PlatformEmailSettings() {
  const { t } = useTranslation("platform");
  const { user } = useAuth();
  const [config, setConfig] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState({});
  const [steps, setSteps] = useState({});
  const [mx, setMx] = useState([]);
  const [inbound, setInbound] = useState("");
  const [testTo, setTestTo] = useState("");
  const [keysTyped, setKeysTyped] = useState(false);
  const keyRef = useRef(null);
  const secretRef = useRef(null);
  // Unsaved changes (Platform Settings asks before leaving): the form differs from what is saved, or a key is typed.
  useReportDirty("email", Boolean(config && form) && (keysTyped || JSON.stringify(form) !== JSON.stringify(formOf(config))));

  /** Asks AWS. Never throws: a refusal is what the status at the top shows. */
  const readCheck = useCallback(async () => {
    let answer;
    try {
      answer = platformCheck(await platformEmail("check"));
    } catch (err) {
      answer = platformCheck({ valid: false, error: userErrorMessage(err, t("email.errors.aws_unreachable")) });
    }
    setCheck(answer);
    return answer;
  }, [t]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoadError("");
      try {
        const c = platformConfig(await platformEmail("get"));
        if (!alive) return;
        setConfig(c);
        setForm(formOf(c));
        setInbound(suggestedInbound(c));
        if (usesAws(c)) await readCheck();
      } catch (err) {
        if (alive) setLoadError(userErrorMessage(err, t("email.errors.load")));
      }
    })();
    return () => { alive = false; };
  }, [attempt, readCheck]);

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

  const typed = () => ({ access_key_id: keyRef.current?.value || "", secret_access_key: secretRef.current?.value || "" });
  const clearTyped = () => { for (const r of [keyRef, secretRef]) if (r.current) r.current.value = ""; setKeysTyped(false); };
  const onKeyInput = (e) => { if (e.target === keyRef.current || e.target === secretRef.current) setKeysTyped(Boolean(keyRef.current?.value || secretRef.current?.value)); };
  const set = (k, v) => { setForm((f) => ({ ...f, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };

  const save = (e) => {
    e.preventDefault();
    const keys = typed();
    const found = platformFormErrors(form, keys, config);
    setErrors(found);
    const first = Object.keys(FIELD_ID).find((k) => found[k]);
    if (first) { document.getElementById(FIELD_ID[first])?.focus(); return; }
    run("save", "save", async () => {
      const c = platformConfig(await platformEmail("save", platformPayload(form, keys)));
      clearTyped();
      setConfig(c);
      setForm(formOf(c));
      setInbound((v) => v || suggestedInbound(c));
      setCheck(null);
      if (usesAws(c)) await readCheck();
      return c.auth_mode === "role" && !c.role_arn ? t("email.results.saved_create_role") : t("email.results.saved");
    });
  };

  const testConnection = () => run("check", "save", async () => {
    const keys = typed();
    const changed = keys.access_key_id || keys.secret_access_key || form.auth_mode !== config.auth_mode || form.role_arn.trim() !== config.role_arn || form.region !== config.region;
    if (changed) throw new Error(t("email.errors.save_first"));
    const c = await readCheck();
    if (!c.valid) throw new Error(c.error || t("email.errors.sign_in_refused"));
    return c.production_access ? t("email.results.connected") : t("email.results.connected_sandbox");
  });

  const disconnect = async () => {
    const sure = await confirmAction({
      title: t("email.disconnect.title"),
      description: t("email.disconnect.description"),
      confirmText: t("email.disconnect.confirm"),
    });
    if (!sure) return;
    run("disconnect", "save", async () => {
      const c = platformConfig(await platformEmail("disconnect"));
      clearTyped();
      setConfig(c);
      setForm(formOf(c));
      setCheck(null);
      setSteps({});
      setMx([]);
      return t("email.results.disconnected");
    });
  };

  const addDomain = (domain) => run("domain", "domain", async () => {
    const answer = domainState(await platformEmail("verify_domain", { domain }), domain);
    setCheck((c) => ({ ...c, identity: { ...answer, type: "DOMAIN" } }));
    return answer.verified ? t("email.results.domain_verified", { domain }) : t("email.results.add_records");
  });

  const checkDomain = () => run("domain", "domain", async () => {
    const c = await readCheck();
    if (!c.valid) throw new Error(c.error || t("email.errors.aws_unreachable"));
    if (c.identity?.verified) return t("email.results.domain_verified", { domain: c.identity.name });
    throw new Error(c.identity ? domainPending(c.identity) : c.identity_error || c.error || t("email.errors.domain_unknown"));
  });

  const setUp = (action, area, payload, done) => run(action, area, async () => {
    const res = await platformEmail(action, payload);
    setSteps((s) => ({ ...s, [area]: setupSteps(res) }));
    if (area === "inbound") setMx(res?.records || []);
    setConfig(platformConfig(await platformEmail("get")));
    if (!res?.ok) throw new Error(t("email.errors.steps_failed"));
    return done;
  });

  const setUpInbound = (e) => {
    e.preventDefault();
    const domain = cleanDomain(inbound);
    if (!domain) { setErrors((x) => ({ ...x, inbound: t("email.errors.inbound_domain") })); return; }
    setInbound(domain);
    setUp("setup_inbound", "inbound", { domain }, t("email.results.replies_set_up"));
  };

  const sendTest = (e) => {
    e.preventDefault();
    const to = testTo.trim();
    if (to && !isEmail(to)) { setErrors((x) => ({ ...x, test: t("email.errors.test_address") })); return; }
    run("send_test", "test", async () => {
      const res = await platformEmail("send_test", to ? { to } : {});
      return res?.from ? t("email.results.sent_from", { to: res?.to || to || user?.email, from: res.from }) : t("email.results.sent", { to: res?.to || to || user?.email });
    });
  };

  if (loadError || !config) {
    return (
      <Section title={t("email.title")} description={loadError ? undefined : t("email.description")}>
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-red-300">
            <span>{loadError}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}><RefreshCw aria-hidden="true" /> {t("email.try_again")}</Button>
          </div>
        ) : <SkeletonForm fields={6} cols={2} label={t("common:status.loading")} />}
      </Section>
    );
  }

  const connected = usesAws(config);
  const state = platformState(config, check);
  const fromDomain = domainOf(config.from_email);
  const identity = check?.identity || null;
  const singleAddress = identity?.type === "EMAIL_ADDRESS";
  const unknown = !identity && Boolean(check?.identity_error); // SES could not be asked: neither "Not added" nor Get DNS Records
  const toAdd = !unknown && (needsAdding(identity) || singleAddress);
  const role = form.auth_mode === "role";
  const locked = Boolean(busy);
  const spinner = (action, Icon) => (busy === action ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Icon aria-hidden="true" />);

  return (
    <Section
      title={t("email.title")}
      description={t("email.description")}
      actions={<StatusPill tone={state.tone}>{state.label}</StatusPill>}
      bodyClassName="space-y-6"
    >
      <div className="space-y-3" aria-live="polite">
        {!connected && (
          <Notice tone="amber">
            <p>{config.configured ? t("email.notice.old_service") : t("email.notice.no_service")}</p>
          </Notice>
        )}
        {state.problems.length > 0 && (
          <Notice tone="red">{state.problems.map((p) => <p key={p}>{p}</p>)}</Notice>
        )}
        {check?.valid && !check.sending_enabled && <p className="text-[12.5px]"><TextLink href={sesConsoleUrl(config.region)}>{t("email.open_console")}</TextLink></p>}
        {check?.valid && !check.production_access && <SandboxNotice region={config.region} review={check.review_status} />}
      </div>

      {connected && (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {[
            [t("email.summary.sends_from"), senderLine(config.sender_name, config.from_email) || t("email.summary.not_set")],
            [t("email.summary.signs_in_with"), config.auth_mode === "role" ? t("email.summary.iam_role") : config.key_hint ? t("email.summary.access_key_ending", { hint: config.key_hint }) : t("email.summary.access_key")],
            [t("email.summary.aws_account"), !check?.valid ? t("email.summary.not_known") : check.production_access ? t("email.summary.production") : t("email.summary.sandbox")],
            [t("email.summary.sent_24h"), quotaLine(check) || t("email.summary.not_known")],
            [t("email.summary.last_event"), config.events.last_at ? <When key="t" at={config.events.last_at} /> : config.events.on ? t("email.summary.none_yet") : t("email.summary.tracking_off")],
            [t("email.summary.last_reply"), config.inbound.last_at ? <When key="t" at={config.inbound.last_at} /> : config.inbound.on ? t("email.summary.none_yet") : t("email.summary.replies_off")],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[12px] text-ink-3">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      <form onSubmit={save} onInput={onKeyInput} noValidate autoComplete="off" aria-label={t("email.form_label")} aria-busy={locked} className="space-y-5 border-t border-line pt-5">
        <fieldset className="space-y-2.5">
          <legend className="mb-2 text-[13px] font-semibold text-ink">{t("email.auth.legend")}</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <RadioCard name="pe-auth" checked={role} onSelect={() => set("auth_mode", "role")} disabled={locked} title={t("email.auth.role_title")} text={t("email.auth.role_text")} />
            <RadioCard name="pe-auth" checked={!role} onSelect={() => set("auth_mode", "keys")} disabled={locked} title={t("email.auth.keys_title")} text={t("email.auth.keys_text")} />
          </div>
        </fieldset>

        {role ? (
          <div className="space-y-4">
            <Field id="pe-role-arn" label={t("email.fields.role_arn")} error={errors.role_arn} hint={t("email.fields.role_arn_hint")}>
              <Input value={form.role_arn} onChange={(e) => set("role_arn", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} className="font-mono" placeholder="arn:aws:iam::123456789012:role/nirantar-email" />
            </Field>
            {config.trust
              ? <PolicyBlock title={t("email.trust_policy")} policy={trustPolicy(config.trust)} />
              : <p className="text-[12.5px] text-ink-3">{t("email.trust_policy_later")}</p>}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <AwsKeyFields idPrefix="pe" keyRef={keyRef} secretRef={secretRef} saved={config.has_keys} hint={config.key_hint} errors={errors} disabled={locked} />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <RegionField id="pe-region" value={form.region} onChange={(v) => set("region", v)} disabled={locked} hint={t("email.fields.region_hint")} />
          <Field id="pe-from" label={t("email.fields.from")} error={errors.from_email} hint={t("email.fields.from_hint")}>
            <Input type="email" value={form.from_email} onChange={(e) => set("from_email", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} placeholder="no-reply@yourdomain.com" />
          </Field>
          <Field id="pe-sender" label={t("email.fields.sender_name")}>
            <Input value={form.sender_name} onChange={(e) => set("sender_name", e.target.value)} disabled={locked} maxLength={100} autoComplete="off" placeholder={BRAND.name} />
          </Field>
          <Field id="pe-reply-to" label={t("email.fields.reply_to")} error={errors.reply_to} hint={t("email.fields.reply_to_hint")}>
            <Input type="email" value={form.reply_to} onChange={(e) => set("reply_to", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} placeholder="care@yourdomain.com" />
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {(connected || config.has_keys) && (
            <Button type="button" variant="ghost" onClick={disconnect} disabled={locked} className="mr-auto text-red-300 hover:text-red-300">{spinner("disconnect", Unplug)} {t("email.disconnect.confirm")}</Button>
          )}
          <Button type="button" variant="outline" onClick={testConnection} disabled={locked || !connected}>{spinner("check", PlugZap)} {t("email.test_connection")}</Button>
          <Button type="submit" disabled={locked}>{spinner("save", Save)} {busy === "save" ? t("common:status.saving") : t("common:actions.save")}</Button>
        </div>
        <Live result={results.save} />
      </form>

      {connected && (
        <>
          <Block
            title={t("email.test.title")}
            text={check?.valid && !check.production_access ? t("email.test.sandbox_text") : t("email.test.text")}
          >
            <form onSubmit={sendTest} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field id="pe-test" label={t("email.test.to")} error={errors.test} className="min-w-0 flex-1">
                <Input type="email" value={testTo} onChange={(e) => { setTestTo(e.target.value); setErrors((x) => ({ ...x, test: undefined })); }} disabled={locked} autoComplete="off" spellCheck={false} placeholder={user?.email ? t("email.test.to_you", { email: user.email }) : t("email.test.own_address")} />
              </Field>
              <Button type="submit" variant="outline" disabled={locked}>{spinner("send_test", Send)} {t("email.test.send")}</Button>
            </form>
            <Live result={results.test} />
          </Block>

          <Block
            title={t("email.domain.title")}
            text={t("email.domain.text")}
            actions={check?.valid && fromDomain ? (unknown ? <StatusPill tone="amber">{t("email.domain.status_unknown")}</StatusPill> : <DomainPill domain={toAdd ? null : identity} />) : null}
          >
            {!fromDomain ? <p className="text-[12.5px] text-ink-3">{t("email.domain.save_from_first")}</p> : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 break-all text-[13px] font-medium text-ink">{toAdd || !identity ? fromDomain : identity.name}</p>
                  {!toAdd
                    ? <Button type="button" size="sm" variant="outline" onClick={checkDomain} disabled={locked}>{spinner("domain", RefreshCw)} {t("email.domain.check_again")}</Button>
                    : <Button type="button" size="sm" variant="outline" onClick={() => addDomain(fromDomain)} disabled={locked || !check?.valid}>{busy === "domain" && <Loader2 aria-hidden="true" className="animate-spin" />} {t("email.domain.get_records")}</Button>}
                </div>
                {unknown && <p role="status" className="text-[12.5px] leading-5 text-amber-300">{check.identity_error}</p>}
                {singleAddress && <p className="text-[12.5px] leading-5 text-ink-3">{t("email.domain.single_address", { address: identity.name })}</p>}
                {identity?.verified && identity.records.length > 0 ? (
                  <details className="text-[12.5px] text-ink-3">
                    <summary className="cursor-pointer text-ink-2">{t("email.domain.show_records")}</summary>
                    <div className="mt-2"><DnsRecords records={identity.records} /></div>
                  </details>
                ) : <DnsRecords records={identity?.records} />}
                <Live result={results.domain} />
              </>
            )}
          </Block>

          <Block
            title={t("email.events.title")}
            text={t("email.events.text")}
            actions={<StatusPill tone={config.events.on ? "green" : "neutral"}>{config.events.on ? t("email.on") : t("email.not_set_up")}</StatusPill>}
          >
            <Button type="button" size="sm" variant="outline" onClick={() => setUp("setup_events", "events", {}, t("email.events.done"))} disabled={locked}>
              {busy === "setup_events" && <Loader2 aria-hidden="true" className="animate-spin" />} {busy === "setup_events" ? t("email.setting_up") : t("email.events.set_up")}
            </Button>
            <SetupSteps steps={steps.events} label={t("email.events.steps_label")} />
            <Live result={results.events} />
          </Block>

          <Block
            title={t("email.replies.title")}
            text={t("email.replies.text")}
            actions={<StatusPill tone={config.inbound.on ? "green" : "neutral"}>{config.inbound.on ? t("email.on") : t("email.not_set_up")}</StatusPill>}
          >
            <form onSubmit={setUpInbound} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field id="pe-inbound" label={t("email.replies.domain")} error={errors.inbound} className="min-w-0 flex-1">
                <Input value={inbound} onChange={(e) => { setInbound(e.target.value); setErrors((x) => ({ ...x, inbound: undefined })); }} disabled={locked} autoComplete="off" spellCheck={false} inputMode="url" placeholder="reply.yourdomain.com" />
              </Field>
              <Button type="submit" variant="outline" disabled={locked}>{busy === "setup_inbound" && <Loader2 aria-hidden="true" className="animate-spin" />} {busy === "setup_inbound" ? t("email.setting_up") : t("email.replies.set_up")}</Button>
            </form>
            {fromDomain && cleanDomain(inbound) === fromDomain && (
              <Notice tone="amber"><p>{t("email.replies.same_domain", { domain: fromDomain })}</p></Notice>
            )}
            <SetupSteps steps={steps.inbound} label={t("email.replies.steps_label")} />
            <Live result={results.inbound} />
            <DnsRecords records={mx} label={t("email.replies.records_label")} />
          </Block>
        </>
      )}

      <AwsGuide role={role} region={form.region} />
    </Section>
  );
}

/** What to do in AWS, for the chosen way of signing in. */
function AwsGuide({ role, region }) {
  const { t } = useTranslation("platform");
  const parts = { b: <b />, iam: <TextLink href={IAM_CONSOLE_URL} />, ses: <TextLink href={sesConsoleUrl(region)} /> };
  const keys = [
    ...(role ? ["role_1", "role_2", "role_3"] : ["keys_1", "keys_2", "keys_3"]),
    "dns", "production", "tracking",
  ];
  const steps = keys.map((k) => <Trans key={k} t={t} i18nKey={`email.guide.${k}`} components={parts} />);
  return (
    <details className="border-t border-line pt-5">
      <summary className="cursor-pointer text-[13px] font-semibold text-ink">{t("email.guide.title")}</summary>
      <div className="mt-3 space-y-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2">
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
        <PolicyBlock title={t("email.guide.permissions")} policy={iamPolicy("platform")} />
      </div>
    </details>
  );
}
