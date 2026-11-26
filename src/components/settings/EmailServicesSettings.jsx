import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Lock, PlugZap, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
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
      setLoadError(userErrorMessage(err, "Couldn't load the email settings."));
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
      return "Saved.";
    });
  };

  /** Leaves an own account; `next` is the choice to show afterwards. */
  const moveToPlatform = (next) => run("switch", "save", async () => {
    await saveEmailSettings(accountId, { mode: "platform" });
    await load();
    if (next) setOption(next);
    return "Emails now go out through the platform.";
  });

  const testAws = () => run("check", "aws", async () => {
    const keys = typedKeys(typed());
    if (Boolean(keys.access_key_id) !== Boolean(keys.secret_access_key)) throw new Error("Paste the access key ID and the secret access key to test them.");
    if (!keys.access_key_id && !status.has_own_keys) throw new Error("Paste the access key ID and the secret access key first.");
    setSandbox(false);
    const res = await validateSesCredentials(accountId, keys.access_key_id ? { ...keys, region: form.region } : {});
    setSandbox(res?.productionAccess === false);
    return "Connected. AWS accepted the keys.";
  });

  const testSendGrid = () => run("check", "sendgrid", async () => {
    await validateSendGridKey(accountId, typed().api_key.trim() || undefined);
    return "Connected. The key works.";
  });

  const sendTest = (e) => {
    e.preventDefault();
    if (!canEdit) return;
    const to = testTo.trim();
    if (to && !isEmail(to)) { setErrors((x) => ({ ...x, test: "Enter a full email address, or leave it empty." })); return; }
    run("test", "test", async () => {
      const res = await sendTestEmail(accountId, to);
      const through = res?.provider === "ses" ? " through AWS SES" : "";
      return `Sent to ${res?.to || to || user?.email}${res?.from ? ` from ${res.from}` : ""}${through}.`;
    });
  };

  const header = (
    <PageHeader
      title="Email Services"
      description={isSubAccount
        ? "Where this sub-account's emails come from: workflows, campaigns, bookings, invoices and notifications. Team members with a connected Gmail or Outlook mailbox send from their own address."
        : "Where your agency's emails come from. Sub-accounts that have not chosen their own setup use this one."}
    />
  );
  const lockNote = !canEdit && (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-1 px-3.5 py-2.5">
      <Lock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
      <p className="min-w-0 flex-1 text-[12.5px] leading-5 text-ink-2">Only account admins can change these settings.</p>
      <RequestAccessButton
        accountId={isSubAccount ? accountId : null}
        kind="role"
        requestKey="settings:email-services"
        label="Email Services settings"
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
        <Section>
          {loadError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-red-300">
              <span>{loadError}</span>
              <Button type="button" size="sm" variant="outline" onClick={reload}><RefreshCw aria-hidden="true" /> Try Again</Button>
            </div>
          ) : <p role="status" className="text-[13px] text-ink-3">Loading…</p>}
        </Section>
      </div>
    );
  }

  const summary = emailSummary(status);
  const active = activeOption(status);
  const ownAccount = active === "aws" || active === "sendgrid";
  const off = !canEdit || Boolean(busy);
  const badge = (o) => {
    if (o.key === active && status.mode !== "none") return <StatusPill tone="green">In use</StatusPill>;
    if (o.key === "domain" && status.domain && !ownAccount) return <DomainPill domain={status.domain} />;
    return o.badge ? <StatusPill tone="blue" dot={false}>{o.badge}</StatusPill> : null;
  };
  const domainProps = { accountId, domain: status.domain, canEdit, suggestion: domainOf(status.from_email), onDomain: (domain) => setStatus((s) => ({ ...s, domain })) };
  const spin = (action) => busy === action && <Loader2 aria-hidden="true" className="animate-spin" />;
  const fromField = (hint, placeholder = "hello@yourbusiness.com", disabled = false) => (
    <Field id="es-from" label="From address" error={errors.from_email} hint={hint}>
      <Input type="email" value={form.from_email} onChange={(e) => set("from_email", e.target.value)} disabled={off || disabled} autoComplete="off" spellCheck={false} placeholder={placeholder} />
    </Field>
  );
  const platformMissing = !status.platform_available && (
    <Notice tone="amber">
      <p>The platform&apos;s email is not set up yet, so emails can&apos;t be sent this way for now.{user?.isPlatformAdmin ? <> Set it up in <Link to="/platform/settings?section=email" className="underline underline-offset-2">Platform Settings</Link>.</> : null}</p>
    </Notice>
  );

  return (
    <div className="flex flex-col gap-6">
      {header}
      {lockNote}
      {status.problem && <Notice tone="red" role="alert"><p>{status.problem}</p></Notice>}
      {!isSubAccount && user?.isPlatformAdmin && (
        <Notice><p>The platform&apos;s own AWS account is set up in <Link to="/platform/settings?section=email" className="underline underline-offset-2">Platform Settings</Link>.</p></Notice>
      )}

      <Section title="What recipients see" actions={<StatusPill tone={summary.tone}>{summary.label}</StatusPill>}>
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {[
            ["From", summary.sender || "Nothing is sent yet", "sm:col-span-2"],
            ["Replies go to", status.effective_reply_to || (summary.from ? "The from address" : "Not set")],
            ["Sent through", carrierLabel(status)],
          ].map(([label, value, span]) => (
            <div key={label} className={cn("min-w-0", span)}>
              <dt className="text-[12px] text-ink-3">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="How emails are sent" flush>
        <form onSubmit={save} noValidate autoComplete="off" aria-label="Email settings" aria-busy={Boolean(busy)}>
          <div className="space-y-5 px-5 pb-5">
            <div role="radiogroup" aria-label="How emails are sent" className="grid gap-2.5">
              {emailOptions(status).map((o) => (
                <RadioCard key={o.key} name="es-option" checked={option === o.key} onSelect={() => choose(o.key)} disabled={off} title={o.title} text={o.text} badge={badge(o)} />
              ))}
            </div>

            {option === "platform" && (
              <Block title={status.by_agency ? "Your agency's email service" : "Platform email"} text={status.by_agency ? "" : "Charged to your wallet at the email rate."}>
                {platformMissing}
                <dl className="space-y-1 text-[13px]">
                  <div className="flex flex-wrap gap-x-2"><dt className="text-ink-3">From</dt><dd className="min-w-0 break-words text-ink">{active === "platform" && summary.from ? senderLine(form.sender_name, summary.from) : `${form.sender_name || "Your business name"}, with the platform's address`}</dd></div>
                  <div className="flex flex-wrap gap-x-2"><dt className="text-ink-3">Reply-to</dt><dd className="min-w-0 break-words text-ink">{form.reply_to || status.effective_reply_to || "Your business email"}</dd></div>
                </dl>
                {ownAccount && <p className="text-[12.5px] text-ink-3">Your own keys stay saved, but they are no longer used.</p>}
              </Block>
            )}

            {option === "domain" && (
              <Block title="Your own domain" text={status.by_agency ? "" : "Sent through the platform and charged to your wallet at the email rate."}>
                {ownAccount ? (
                  <Notice>
                    <p>You send through your own account now. Move to the platform&apos;s email first, then add your domain.</p>
                    <Button type="button" size="sm" variant="outline" onClick={() => moveToPlatform("domain")} disabled={off}>{spin("switch")} Use Platform Email</Button>
                  </Notice>
                ) : (
                  <>
                    {platformMissing}
                    <WorkspaceDomain {...domainProps} />
                    {fromField(
                      status.domain?.verified ? `Any address that ends with @${status.domain.name}.` : "You can choose it when the domain is verified.",
                      status.domain ? `hello@${status.domain.name}` : undefined,
                      !status.domain?.verified,
                    )}
                  </>
                )}
              </Block>
            )}

            {option === "aws" && (
              <Block title="Your own AWS account" text="AWS bills you for these emails. Nothing is charged to your wallet.">
                <div className="grid gap-4 sm:grid-cols-2">
                  <AwsKeyFields idPrefix="es" keyRef={keyRef} secretRef={secretRef} saved={status.has_own_keys} errors={errors} disabled={off} />
                  <RegionField id="es-region" value={form.region} onChange={(v) => set("region", v)} disabled={off} hint="The region your Amazon SES is in." />
                  {fromField("On a domain that is verified in your AWS account.")}
                </div>
                <Button type="button" size="sm" variant="outline" onClick={testAws} disabled={off}>{busy === "check" ? spin("check") : <PlugZap aria-hidden="true" />} Test Connection</Button>
                <Live result={results.aws} />
                {sandbox && <SandboxNotice region={form.region} />}
                {active === "aws" ? (
                  <div className="space-y-2">
                    <p className="text-[13px] font-medium text-ink">Domain in your AWS account</p>
                    <WorkspaceDomain {...domainProps} />
                  </div>
                ) : <p className="text-[12.5px] text-ink-3">After you save the keys you can verify your domain here.</p>}
                <AwsHelp />
              </Block>
            )}

            {option === "sendgrid" && (
              <Block title="Your own SendGrid key" text="SendGrid bills you for these emails. Nothing is charged to your wallet.">
                <div className="grid gap-4 sm:grid-cols-2">
                  <SecretField id="es-sendgrid-key" label="API key" inputRef={apiKeyRef} saved disabled={off} hint="Saved. Leave empty to keep it." />
                  {fromField("A sender that is verified in SendGrid.")}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={testSendGrid} disabled={off}>{busy === "check" ? spin("check") : <PlugZap aria-hidden="true" />} Test Connection</Button>
                  {active === "sendgrid" && <Button type="button" size="sm" variant="outline" onClick={() => moveToPlatform()} disabled={off}>{spin("switch")} Stop Using SendGrid</Button>}
                </div>
                <Live result={results.sendgrid} />
              </Block>
            )}

            <div className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
              <Field id="es-sender" label="Sender name" hint="The name people see in their inbox.">
                <Input value={form.sender_name} onChange={(e) => set("sender_name", e.target.value)} disabled={off} maxLength={100} autoComplete="organization" placeholder="Your business name" />
              </Field>
              <Field id="es-reply-to" label="Reply-to" error={errors.reply_to} hint="Where replies go. Leave empty to use your business email.">
                <Input type="email" value={form.reply_to} onChange={(e) => set("reply_to", e.target.value)} disabled={off} autoComplete="email" spellCheck={false} placeholder={status.effective_reply_to || "you@yourbusiness.com"} />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-line px-5 py-3">
            <div className="mr-auto min-w-0"><Live result={results.save} /></div>
            <Button type="submit" size="sm" disabled={off || (option === "domain" && ownAccount)}>{spin("save")} {busy === "save" ? "Saving…" : "Save Settings"}</Button>
          </div>
        </form>
      </Section>

      <Section title="Send a test email" description="Uses the saved settings above.">
        <form onSubmit={sendTest} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field id="es-test" label="Send it to" error={errors.test} className="min-w-0 flex-1">
            <Input type="email" value={testTo} onChange={(e) => { setTestTo(e.target.value); setErrors((x) => ({ ...x, test: undefined })); }} disabled={!canEdit} autoComplete="email" spellCheck={false} placeholder={user?.email ? `${user.email} (you)` : "Your own address"} />
          </Field>
          <Button type="submit" variant="outline" disabled={off}>{busy === "test" ? spin("test") : <Send aria-hidden="true" />} {busy === "test" ? "Sending…" : "Send Test Email"}</Button>
        </form>
        <Live result={results.test} className="mt-3" />
      </Section>
    </div>
  );
}

function AwsHelp() {
  return (
    <details>
      <summary className="cursor-pointer text-[13px] font-medium text-ink-2">How to get the keys</summary>
      <div className="mt-3 space-y-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2">
          <li>In AWS, open <TextLink href={IAM_CONSOLE_URL}>IAM</TextLink>, then <b>Users</b> and <b>Create user</b>. It needs no console access.</li>
          <li>Choose <b>Attach policies directly</b> and <b>Create policy</b>, open the <b>JSON</b> tab and paste the permissions below.</li>
          <li>Open the user, then <b>Security credentials</b> and <b>Create access key</b>. Paste both values above, choose the region and save.</li>
          <li>Verify your domain, and ask AWS for production access if the account is new.</li>
        </ol>
        <PolicyBlock title="Permissions" policy={iamPolicy("workspace")} />
      </div>
    </details>
  );
}
