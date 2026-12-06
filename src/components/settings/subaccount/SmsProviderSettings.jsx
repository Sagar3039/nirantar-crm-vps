import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Loader2, RefreshCw, PlugZap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, Field, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import {
  getSmsSettings, saveSmsProvider, testMsg91Connection, disconnectMsg91, rotateMsg91Webhook, refreshSmsProvider,
} from "@/lib/smsProviderApi";
import { errorText } from "./api";

const PROVIDERS = [{ key: "twilio", label: "Twilio" }, { key: "msg91", label: "MSG91 (India, DLT)" }];

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error("Could not copy. Select the text and copy it yourself.");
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
      setLoadError(errorText(err, "Could not load the SMS provider settings."));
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
      toast.error("Enter your MSG91 auth key first.");
      return;
    }
    if (choice === "msg91" && data?.provider !== "msg91") {
      const ok = await confirmAction({
        title: "Send this sub-account's SMS through MSG91?",
        description: "From now on every SMS (conversations, workflows, bulk, reminders) must match an approved DLT template, or it is not sent. Twilio is no longer used for SMS here; WhatsApp and calls stay on Twilio.",
        confirmText: "Switch to MSG91",
        tone: "default",
      });
      if (!ok) return;
    }
    setBusy("save");
    try {
      const s = await saveSmsProvider(accountId, { provider: choice, authKey: authKey.trim(), defaultCountryCode: country });
      after(s, choice === "msg91" ? "Saved. SMS now goes through MSG91." : "Saved. SMS goes through Twilio.");
    } catch (err) {
      toast.error(errorText(err, "Could not save."));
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
      setTest({ ok: false, message: errorText(err, "Could not test the key.") });
    } finally {
      setBusy("");
    }
  };

  const disconnect = async () => {
    const ok = await confirmAction({
      title: "Disconnect MSG91?",
      description: "The saved auth key is deleted and SMS goes back through Twilio. Your DLT templates stay in Compliance. Promotional messages still waiting for 10:00 IST will not be sent.",
      confirmText: "Disconnect",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("disconnect");
    try {
      after(await disconnectMsg91(accountId), "MSG91 disconnected.");
      setTest(null);
    } catch (err) {
      toast.error(errorText(err, "Could not disconnect."));
    } finally {
      setBusy("");
    }
  };

  const rotate = async () => {
    const ok = await confirmAction({
      title: "Create a new delivery-report URL?",
      description: "The current URL stops working right away. Paste the new one into MSG91, or delivery statuses stop updating.",
      confirmText: "Create New URL",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("rotate");
    try {
      after(await rotateMsg91Webhook(accountId), "New URL created. Update it in MSG91.");
    } catch (err) {
      toast.error(errorText(err, "Could not create a new URL."));
    } finally {
      setBusy("");
    }
  };

  if (loadError) {
    return (
      <Section>
        <p role="alert" className="text-[13px] text-red-300">{loadError}</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={load}>Try Again</Button>
      </Section>
    );
  }
  if (!data) return <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>;

  const m = data.msg91 || {};
  const isMsg91 = data.provider === "msg91";
  const dlt = data.dlt || {};
  const lastTest = test || m.last_test;
  const dis = !canEdit || Boolean(busy);

  return (
    <form onSubmit={save} className="space-y-6">
      <Section
        title="Who Sends SMS"
        description="WhatsApp and calls always use Twilio. This only decides who sends text messages."
        actions={<StatusPill tone={isMsg91 ? "blue" : "neutral"}>{isMsg91 ? "MSG91" : "Twilio"}</StatusPill>}
      >
        <Segmented aria-label="SMS provider" items={PROVIDERS} value={choice} onChange={(k) => canEdit && setChoice(k)} />
        <p className="mt-3 text-[13px] text-ink-2">
          {choice === "twilio"
            ? "SMS goes through this sub-account's Twilio account and numbers (Settings → Phone System)."
            : "SMS goes through your own MSG91 account. Indian carriers only deliver business SMS that match a DLT-approved template, so every message is checked first: one that matches no approved template is not sent, and is never sent through Twilio instead."}
        </p>
        {choice !== data.provider && <p className="mt-2 text-[12.5px] text-amber-300">Not saved yet: click Save to switch.</p>}
      </Section>

      {choice === "msg91" && (
        <Section
          title="MSG91 Account"
          description="Your MSG91 account pays for the messages (nothing is charged from your wallet)."
          actions={m.configured ? <StatusPill tone={lastTest?.ok === false ? "red" : lastTest?.ok ? "green" : "neutral"}>{lastTest?.ok === false ? "Check failed" : lastTest?.ok ? "Connected" : "Key saved"}</StatusPill> : <StatusPill tone="amber">Not connected</StatusPill>}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_120px]">
            <Field label="Auth key" hint={m.configured ? `Saved key ${m.key_masked}. Leave empty to keep it.` : "MSG91 → your name (top right) → Authkey. It is stored on the server and never shown again."}>
              <Input type="password" value={authKey} onChange={(e) => setAuthKey(e.target.value)} autoComplete="new-password" spellCheck={false} placeholder={m.configured ? "••••••••••" : "Paste the auth key"} disabled={dis} />
            </Field>
            <Field label="Country code" hint="For numbers saved without one.">
              <Input value={country} onChange={(e) => setCountry(e.target.value.replace(/\D/g, "").slice(0, 4))} inputMode="numeric" disabled={dis} />
            </Field>
          </div>
          {lastTest && (
            <p role="status" className={`mt-3 text-[12.5px] ${lastTest.ok ? "text-emerald-300" : "text-red-300"}`}>
              {lastTest.message}
              {lastTest.missing?.length ? ` Not found: ${lastTest.missing.map((x) => x.name).join(", ")}.` : ""}
            </p>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={runTest} disabled={dis || (!authKey.trim() && !m.configured)}>
              {busy === "test" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <PlugZap aria-hidden="true" />}
              Test Connection
            </Button>
            {m.configured && (
              <Button type="button" variant="ghost" size="sm" onClick={disconnect} disabled={dis} className="text-red-300 hover:text-red-200">
                Disconnect MSG91
              </Button>
            )}
          </div>
          <p className="mt-4 text-[12.5px] text-ink-3">
            DLT: entity ID {dlt.entity_id || "not added"} · {dlt.active_count || 0} approved template{dlt.active_count === 1 ? "" : "s"}, {dlt.linked_count || 0} linked to MSG91.{" "}
            <Link className="text-blue-300 hover:text-blue-200" to={`/account/${accountId}/settings-account?tab=compliance`}>Manage in Compliance</Link>
          </p>
        </Section>
      )}

      {isMsg91 && data.webhook_url && (
        <Section title="Delivery Reports" description="So each message shows Delivered or Failed instead of only Sent.">
          <ol className="list-decimal space-y-1.5 pl-5 text-[13px] text-ink-2">
            <li>In MSG91 open SMS → Webhook (New) → Create webhook, and pick the event “On Report Received”.</li>
            <li>Paste the URL below as the webhook URL and choose JSON.</li>
            <li>Paste the payload below as the payload template, then save.</li>
          </ol>
          <Field label="Webhook URL" className="mt-4" hint="Keep it private: it carries a secret for this sub-account.">
            <div className="flex gap-2">
              <Input readOnly value={data.webhook_url} className="font-mono text-[12px]" onFocus={(e) => e.target.select()} />
              <Button type="button" variant="outline" size="sm" className="h-9 shrink-0" onClick={() => copy(data.webhook_url, "URL")}><Copy aria-hidden="true" />Copy</Button>
            </div>
          </Field>
          <Field label="Payload" className="mt-4">
            <div className="relative">
              <pre className="overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-[12px] text-ink-2">{data.payload_template}</pre>
              <Button type="button" variant="outline" size="sm" className="absolute right-2 top-2 h-7" onClick={() => copy(data.payload_template, "Payload")}><Copy aria-hidden="true" />Copy</Button>
            </div>
          </Field>
          {canEdit && (
            <Button type="button" variant="ghost" size="sm" className="mt-3" onClick={rotate} disabled={Boolean(busy)}>
              {busy === "rotate" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}
              Create New URL
            </Button>
          )}
          <p className="mt-3 text-[12.5px] text-ink-3">
            Replies sent to an MSG91 number are not received in Conversations.
            {data.queue_waiting ? ` ${data.queue_waiting} promotional message${data.queue_waiting === 1 ? " is" : "s are"} waiting for 10:00 IST.` : ""}
          </p>
        </Section>
      )}

      {canEdit && (
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={Boolean(busy) || (choice === data.provider && !(choice === "msg91" && (authKey.trim() || country !== (m.default_country_code || "91"))))}>
            {busy === "save" && <Loader2 aria-hidden="true" className="animate-spin" />}
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
        </div>
      )}
    </form>
  );
}
