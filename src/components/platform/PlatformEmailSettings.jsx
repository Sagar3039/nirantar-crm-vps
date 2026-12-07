import { BRAND } from "@/lib/brand";
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, PlugZap, RefreshCw, Save, Send, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { When } from "@/components/support/parts";
import { useReportDirty } from "@/components/platform/settings/parts";
import {
  AwsKeyFields, Block, DnsRecords, DomainPill, Live, Notice, PolicyBlock, RadioCard, RegionField, SandboxNotice, SetupSteps, TextLink,
} from "@/components/settings/email/parts";
import { useAuth } from "@/lib/AuthContext";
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
      answer = platformCheck({ valid: false, error: userErrorMessage(err, "AWS could not be reached. Try again.") });
    }
    setCheck(answer);
    return answer;
  }, []);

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
        if (alive) setLoadError(userErrorMessage(err, "Couldn't load the email settings."));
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
      return c.auth_mode === "role" && !c.role_arn ? "Saved. Create the role in AWS with the trust policy, then paste its ARN here." : "Saved.";
    });
  };

  const testConnection = () => run("check", "save", async () => {
    const keys = typed();
    const changed = keys.access_key_id || keys.secret_access_key || form.auth_mode !== config.auth_mode || form.role_arn.trim() !== config.role_arn || form.region !== config.region;
    if (changed) throw new Error("Save your changes first, then test the connection.");
    const c = await readCheck();
    if (!c.valid) throw new Error(c.error || "AWS did not accept the sign-in.");
    return c.production_access ? "Connected. AWS accepted the sign-in." : "Connected. AWS accepted the sign-in, but the account is still in the sandbox.";
  });

  const disconnect = async () => {
    const sure = await confirmAction({
      title: "Disconnect AWS SES?",
      description: "The saved sign-in is deleted and emails stop going out through AWS: sign-in codes, notifications and the mail of every workspace that uses the platform's email. Nothing is deleted in AWS.",
      confirmText: "Disconnect",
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
      return "Disconnected.";
    });
  };

  const addDomain = (domain) => run("domain", "domain", async () => {
    const answer = domainState(await platformEmail("verify_domain", { domain }), domain);
    setCheck((c) => ({ ...c, identity: { ...answer, type: "DOMAIN" } }));
    return answer.verified ? `${domain} is verified.` : "Add these records where your domain's DNS is managed, then check again.";
  });

  const checkDomain = () => run("domain", "domain", async () => {
    const c = await readCheck();
    if (!c.valid) throw new Error(c.error || "AWS could not be reached. Try again.");
    if (c.identity?.verified) return `${c.identity.name} is verified.`;
    throw new Error(c.identity ? domainPending(c.identity) : c.identity_error || c.error || "AWS does not have this domain yet.");
  });

  const setUp = (action, area, payload, done) => run(action, area, async () => {
    const res = await platformEmail(action, payload);
    setSteps((s) => ({ ...s, [area]: setupSteps(res) }));
    if (area === "inbound") setMx(res?.records || []);
    setConfig(platformConfig(await platformEmail("get")));
    if (!res?.ok) throw new Error("Some steps did not work. Fix what they say, then try again.");
    return done;
  });

  const setUpInbound = (e) => {
    e.preventDefault();
    const domain = cleanDomain(inbound);
    if (!domain) { setErrors((x) => ({ ...x, inbound: "Enter a domain, like reply.yourdomain.com." })); return; }
    setInbound(domain);
    setUp("setup_inbound", "inbound", { domain }, "Replies are set up. Add the records below where your domain is managed, if you have not yet.");
  };

  const sendTest = (e) => {
    e.preventDefault();
    const to = testTo.trim();
    if (to && !isEmail(to)) { setErrors((x) => ({ ...x, test: "Enter a full email address, or leave it empty." })); return; }
    run("send_test", "test", async () => {
      const res = await platformEmail("send_test", to ? { to } : {});
      return `Sent to ${res?.to || to || user?.email}${res?.from ? ` from ${res.from}` : ""}.`;
    });
  };

  if (loadError || !config) {
    return (
      <Section title="Email (AWS SES)">
        {loadError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-red-300">
            <span>{loadError}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}><RefreshCw aria-hidden="true" /> Try Again</Button>
          </div>
        ) : <p role="status" className="text-[13px] text-ink-3">Loading…</p>}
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
      title="Email (AWS SES)"
      description="Every email goes out through this AWS account: sign-in codes, password resets, notifications, and the mail of every agency and sub-account that has not set up its own."
      actions={<StatusPill tone={state.tone}>{state.label}</StatusPill>}
      bodyClassName="space-y-6"
    >
      <div className="space-y-3" aria-live="polite">
        {!connected && (
          <Notice tone="amber">
            <p>{config.configured ? "Emails still go out through the old email service. Set up AWS below to replace it." : "The platform has no email service yet, so its emails can't be sent. Set up AWS below."}</p>
          </Notice>
        )}
        {state.problems.length > 0 && (
          <Notice tone="red">{state.problems.map((p) => <p key={p}>{p}</p>)}</Notice>
        )}
        {check?.valid && !check.sending_enabled && <p className="text-[12.5px]"><TextLink href={sesConsoleUrl(config.region)}>Open the AWS console</TextLink></p>}
        {check?.valid && !check.production_access && <SandboxNotice region={config.region} review={check.review_status} />}
      </div>

      {connected && (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
          {[
            ["Sends from", senderLine(config.sender_name, config.from_email) || "Not set"],
            ["Signs in with", config.auth_mode === "role" ? "IAM role" : `Access key${config.key_hint ? ` ending in ${config.key_hint}` : ""}`],
            ["AWS account", !check?.valid ? "Not known" : check.production_access ? "Production" : "Sandbox"],
            ["Sent in the last 24 hours", quotaLine(check) || "Not known"],
            ["Last delivery event", config.events.last_at ? <When key="t" at={config.events.last_at} /> : config.events.on ? "None received yet" : "Tracking is not set up"],
            ["Last reply received", config.inbound.last_at ? <When key="t" at={config.inbound.last_at} /> : config.inbound.on ? "None received yet" : "Replies are not set up"],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[12px] text-ink-3">{label}</dt>
              <dd className="mt-0.5 break-words text-[13px] text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}

      <form onSubmit={save} onInput={onKeyInput} noValidate autoComplete="off" aria-label="AWS SES settings" aria-busy={locked} className="space-y-5 border-t border-line pt-5">
        <fieldset className="space-y-2.5">
          <legend className="mb-2 text-[13px] font-semibold text-ink">Sign in to AWS with</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <RadioCard name="pe-auth" checked={role} onSelect={() => set("auth_mode", "role")} disabled={locked} title="IAM role (no keys, recommended)" text="AWS trusts this platform's own identity. There is no secret to store or to lose." />
            <RadioCard name="pe-auth" checked={!role} onSelect={() => set("auth_mode", "keys")} disabled={locked} title="Access key" text="A key ID and a secret of an IAM user. Kept on the server, never shown again." />
          </div>
        </fieldset>

        {role ? (
          <div className="space-y-4">
            <Field id="pe-role-arn" label="Role ARN" error={errors.role_arn} hint="From the role's page in AWS. It is not a secret.">
              <Input value={form.role_arn} onChange={(e) => set("role_arn", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} className="font-mono" placeholder="arn:aws:iam::123456789012:role/nirantar-email" />
            </Field>
            {config.trust
              ? <PolicyBlock title="Trust policy" policy={trustPolicy(config.trust)} />
              : <p className="text-[12.5px] text-ink-3">The trust policy for the role is shown here after you save for the first time.</p>}
          </div>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            <AwsKeyFields idPrefix="pe" keyRef={keyRef} secretRef={secretRef} saved={config.has_keys} hint={config.key_hint} errors={errors} disabled={locked} />
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <RegionField id="pe-region" value={form.region} onChange={(v) => set("region", v)} disabled={locked} hint="The region your Amazon SES is in." />
          <Field id="pe-from" label="From address" error={errors.from_email} hint="On a domain you own.">
            <Input type="email" value={form.from_email} onChange={(e) => set("from_email", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} placeholder="no-reply@yourdomain.com" />
          </Field>
          <Field id="pe-sender" label="Sender name">
            <Input value={form.sender_name} onChange={(e) => set("sender_name", e.target.value)} disabled={locked} maxLength={100} autoComplete="off" placeholder={BRAND.name} />
          </Field>
          <Field id="pe-reply-to" label="Reply-to" error={errors.reply_to} hint="Optional. Where answers to platform emails go.">
            <Input type="email" value={form.reply_to} onChange={(e) => set("reply_to", e.target.value)} disabled={locked} autoComplete="off" spellCheck={false} placeholder="care@yourdomain.com" />
          </Field>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {(connected || config.has_keys) && (
            <Button type="button" variant="ghost" onClick={disconnect} disabled={locked} className="mr-auto text-red-300 hover:text-red-300">{spinner("disconnect", Unplug)} Disconnect</Button>
          )}
          <Button type="button" variant="outline" onClick={testConnection} disabled={locked || !connected}>{spinner("check", PlugZap)} Test Connection</Button>
          <Button type="submit" disabled={locked}>{spinner("save", Save)} {busy === "save" ? "Saving…" : "Save"}</Button>
        </div>
        <Live result={results.save} />
      </form>

      {connected && (
        <>
          <Block
            title="Send a test email"
            text={check?.valid && !check.production_access ? "In the sandbox the address must be verified in AWS first." : "Checks the whole way, from here to an inbox."}
          >
            <form onSubmit={sendTest} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field id="pe-test" label="Send it to" error={errors.test} className="min-w-0 flex-1">
                <Input type="email" value={testTo} onChange={(e) => { setTestTo(e.target.value); setErrors((x) => ({ ...x, test: undefined })); }} disabled={locked} autoComplete="off" spellCheck={false} placeholder={user?.email ? `${user.email} (you)` : "Your own address"} />
              </Field>
              <Button type="submit" variant="outline" disabled={locked}>{spinner("send_test", Send)} Send Test Email</Button>
            </form>
            <Live result={results.test} />
          </Block>

          <Block
            title="Sending domain"
            text="AWS only sends from a domain you have shown is yours. Add the DNS records once, where your domain is managed."
            actions={check?.valid && fromDomain ? (unknown ? <StatusPill tone="amber">Status unknown</StatusPill> : <DomainPill domain={toAdd ? null : identity} />) : null}
          >
            {!fromDomain ? <p className="text-[12.5px] text-ink-3">Save a from address first.</p> : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 break-all text-[13px] font-medium text-ink">{toAdd || !identity ? fromDomain : identity.name}</p>
                  {!toAdd
                    ? <Button type="button" size="sm" variant="outline" onClick={checkDomain} disabled={locked}>{spinner("domain", RefreshCw)} Check Again</Button>
                    : <Button type="button" size="sm" variant="outline" onClick={() => addDomain(fromDomain)} disabled={locked || !check?.valid}>{busy === "domain" && <Loader2 aria-hidden="true" className="animate-spin" />} Get DNS Records</Button>}
                </div>
                {unknown && <p role="status" className="text-[12.5px] leading-5 text-amber-300">{check.identity_error}</p>}
                {singleAddress && <p className="text-[12.5px] leading-5 text-ink-3">Only the address {identity.name} is verified. Verify the whole domain so emails reach the inbox and every address on it can be used.</p>}
                {identity?.verified && identity.records.length > 0 ? (
                  <details className="text-[12.5px] text-ink-3">
                    <summary className="cursor-pointer text-ink-2">Show the DNS records</summary>
                    <div className="mt-2"><DnsRecords records={identity.records} /></div>
                  </details>
                ) : <DnsRecords records={identity?.records} />}
                <Live result={results.domain} />
              </>
            )}
          </Block>

          <Block
            title="Delivery events"
            text="Delivered, opened, clicked, bounced and complaint reports for every email. Bounced addresses are not emailed again."
            actions={<StatusPill tone={config.events.on ? "green" : "neutral"}>{config.events.on ? "On" : "Not set up"}</StatusPill>}
          >
            <Button type="button" size="sm" variant="outline" onClick={() => setUp("setup_events", "events", {}, "Delivery tracking is on.")} disabled={locked}>
              {busy === "setup_events" && <Loader2 aria-hidden="true" className="animate-spin" />} {busy === "setup_events" ? "Setting up…" : "Set Up Delivery Tracking"}
            </Button>
            <SetupSteps steps={steps.events} label="Delivery tracking steps" />
            <Live result={results.events} />
          </Block>

          <Block
            title="Replies"
            text="Lets answers to emails come back into Conversations. Optional."
            actions={<StatusPill tone={config.inbound.on ? "green" : "neutral"}>{config.inbound.on ? "On" : "Not set up"}</StatusPill>}
          >
            <form onSubmit={setUpInbound} noValidate className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <Field id="pe-inbound" label="Domain for replies" error={errors.inbound} className="min-w-0 flex-1">
                <Input value={inbound} onChange={(e) => { setInbound(e.target.value); setErrors((x) => ({ ...x, inbound: undefined })); }} disabled={locked} autoComplete="off" spellCheck={false} inputMode="url" placeholder="reply.yourdomain.com" />
              </Field>
              <Button type="submit" variant="outline" disabled={locked}>{busy === "setup_inbound" && <Loader2 aria-hidden="true" className="animate-spin" />} {busy === "setup_inbound" ? "Setting up…" : "Set Up Replies"}</Button>
            </form>
            {fromDomain && cleanDomain(inbound) === fromDomain && (
              <Notice tone="amber"><p>All mail to {fromDomain} would come here instead of to your mailbox. Use a subdomain that gets no other mail, like reply.{fromDomain}.</p></Notice>
            )}
            <SetupSteps steps={steps.inbound} label="Replies steps" />
            <Live result={results.inbound} />
            <DnsRecords records={mx} label="DNS records for replies" />
          </Block>
        </>
      )}

      <AwsGuide role={role} region={form.region} />
    </Section>
  );
}

/** What to do in AWS, for the chosen way of signing in. */
function AwsGuide({ role, region }) {
  const iam = <TextLink href={IAM_CONSOLE_URL}>IAM</TextLink>;
  const signIn = role
    ? [
      <>In AWS, open {iam}, then <b>Roles</b> and <b>Create role</b>. Choose <b>Custom trust policy</b> and paste the trust policy shown above.</>,
      <>On the permissions step choose <b>Create policy</b>, open the <b>JSON</b> tab and paste the permissions below. Name the role nirantar-email.</>,
      <>Open the new role, copy its <b>ARN</b>, paste it above, choose the region and save.</>,
    ]
    : [
      <>In AWS, open {iam}, then <b>Users</b> and <b>Create user</b>. Name it nirantar-email. It needs no console access.</>,
      <>Choose <b>Attach policies directly</b> and <b>Create policy</b>, open the <b>JSON</b> tab and paste the permissions below.</>,
      <>Open the user, then <b>Security credentials</b> and <b>Create access key</b> (an application running outside AWS). Paste both values above, choose the region and save.</>,
    ];
  const steps = [
    ...signIn,
    <>Press <b>Get DNS Records</b> under Sending domain and add the records where your domain is managed (GoDaddy, Hostinger, Cloudflare and so on).</>,
    <>Ask AWS for production access: open the <TextLink href={sesConsoleUrl(region)}>SES account page</TextLink> and press <b>Request production access</b>.</>,
    <>Come back here, press <b>Set Up Delivery Tracking</b>, and <b>Set Up Replies</b> if you want replies in Conversations.</>,
  ];
  return (
    <details className="border-t border-line pt-5">
      <summary className="cursor-pointer text-[13px] font-semibold text-ink">What to do in AWS</summary>
      <div className="mt-3 space-y-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-[12.5px] leading-5 text-ink-2">
          {steps.map((s, i) => <li key={i}>{s}</li>)}
        </ol>
        <PolicyBlock title="Permissions" policy={iamPolicy("platform")} />
      </div>
    </details>
  );
}
