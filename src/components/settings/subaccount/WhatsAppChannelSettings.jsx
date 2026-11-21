import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Copy, Facebook, KeyRound, Loader2, MessageCircle, RefreshCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, Section, Segmented, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { loadFacebookSdk, whatsappCall } from "@/lib/whatsappApi";
import { parseEmbeddedSignupMessage, statusLabel } from "@/lib/whatsappModel";
import { useWhatsAppStatus } from "@/components/whatsapp/useWhatsApp";
import WhatsAppSettings from "./WhatsAppSettings";
import WhatsAppTemplatesManager from "./WhatsAppTemplatesManager";

/**
 * Settings → WhatsApp: which provider sends this sub-account's WhatsApp (Twilio, the original channel, or the
 * WhatsApp Business Platform through Meta's Cloud API), the Cloud API connection (Embedded Signup or manual), its
 * message templates, and the Twilio sender below. Everything goes through the `whatsapp` callable; tokens stay on the
 * server.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUALITY_TONE = { GREEN: "green", YELLOW: "amber", RED: "red" };

function CopyValue({ label, value }) {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Couldn't copy. Select the text and copy it instead.");
    }
  };
  return (
    <div className="flex items-center gap-2">
      <span className="w-28 shrink-0 text-[12.5px] text-ink-3">{label}</span>
      <code className="min-w-0 flex-1 truncate rounded border border-line bg-surface-2 px-2 py-1 font-mono text-[12px] text-ink" title={value}>{value}</code>
      <Button type="button" size="sm" variant="ghost" onClick={copy} aria-label={`Copy ${label}`}><Copy aria-hidden="true" /></Button>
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
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(null); // "embedded" | "manual"
  const [manual, setManual] = useState({ phone_number_id: "", waba_id: "", access_token: "", app_secret: "" });
  const [showManual, setShowManual] = useState(!status.embeddedSignup?.available);
  const pinBad = pin && !/^\d{6}$/.test(pin);

  const done = (res) => {
    toast.success(`WhatsApp number ${res?.connection?.display_phone_number || ""} connected`);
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
        toast.error(failure || "WhatsApp sign-up was cancelled before it finished.");
        return;
      }
      for (let i = 0; i < 20 && !session; i++) await sleep(150); // the finish message can trail the login callback
      const res = await whatsappCall("connect_embedded", {
        accountId, code, pin: pin || undefined,
        ...(session ? { phone_number_id: session.phone_number_id, waba_id: session.waba_id, business_id: session.business_id } : {}),
      });
      done(res);
    } catch (err) {
      toast.error(err?.message || "Couldn't connect WhatsApp. Please try again.");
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
      toast.error(err?.message || "Couldn't connect WhatsApp.");
    } finally {
      setBusy(null);
    }
  };
  const set = (k) => (e) => setManual((m) => ({ ...m, [k]: e.target.value }));

  return (
    <div className="space-y-5">
      <Field label="Two-step verification PIN (6 digits)" hint="Needed the first time a number is used with the WhatsApp Cloud API: choose one, or enter the PIN your number already has. Leave it blank if the number already sends through the Cloud API." error={pinBad ? "The PIN is 6 digits." : null} id="wa-pin">
        <Input id="wa-pin" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} className="max-w-[160px]" />
      </Field>
      {status.embeddedSignup?.available && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={connectEmbedded} disabled={Boolean(busy) || pinBad}>
            {busy === "embedded" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Facebook aria-hidden="true" />}
            {busy === "embedded" ? "Connecting…" : "Connect with Facebook"}
          </Button>
          <span className="text-[12.5px] text-ink-3">Sign in with Facebook, pick or create your WhatsApp Business account and number. Meta bills your own WhatsApp Business account for conversations.</span>
        </div>
      )}
      {status.embeddedSignup?.available && (
        <button type="button" className="text-[12.5px] text-blue-300 underline-offset-2 hover:underline" onClick={() => setShowManual((v) => !v)}>
          {showManual ? "Hide the manual connection" : "Or connect manually with a phone number ID and access token"}
        </button>
      )}
      {showManual && (
        <form onSubmit={connectManual} className="space-y-4 rounded-lg border border-line p-4">
          <p className="text-[12.5px] text-ink-2">
            In WhatsApp Manager → API Setup copy the phone number ID and WhatsApp Business account ID. Create a permanent token for a system user
            (Business Settings → System users → Generate token) with <code>whatsapp_business_messaging</code> and <code>whatsapp_business_management</code>.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Phone number ID" required id="wa-pnid">
              <Input id="wa-pnid" inputMode="numeric" autoComplete="off" value={manual.phone_number_id} onChange={set("phone_number_id")} placeholder="106540352242922" />
            </Field>
            <Field label="WhatsApp Business account ID" hint="Optional when the token can use only one account." id="wa-waba">
              <Input id="wa-waba" inputMode="numeric" autoComplete="off" value={manual.waba_id} onChange={set("waba_id")} placeholder="102290129340398" />
            </Field>
            <Field label="Permanent access token" required id="wa-token">
              <Input id="wa-token" type="password" autoComplete="new-password" spellCheck={false} value={manual.access_token} onChange={set("access_token")} placeholder="EAAG…" />
            </Field>
            <Field label="App Secret (only for your own Meta app)" hint="Needed when the token was made in your own Meta app, to check the messages Meta sends." id="wa-secret">
              <Input id="wa-secret" type="password" autoComplete="new-password" spellCheck={false} value={manual.app_secret} onChange={set("app_secret")} />
            </Field>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={Boolean(busy) || pinBad || !manual.phone_number_id.trim() || !manual.access_token.trim()}>
              {busy === "manual" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <KeyRound aria-hidden="true" />}
              {busy === "manual" ? "Checking…" : "Connect Number"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function CloudApiSection({ accountId, status, reload }) {
  const [warnings, setWarnings] = useState([]);
  const [busy, setBusy] = useState(null);
  const conn = status.connection;

  if (!status.appConfigured) {
    return (
      <Section title="WhatsApp Business Platform">
        <EmptyState
          icon={MessageCircle}
          title="Not available yet"
          body="Sending WhatsApp through Meta's Cloud API needs the platform's Meta app. Ask your platform admin to set it up in Platform Settings; until then WhatsApp goes through Twilio."
        />
      </Section>
    );
  }

  const refresh = async () => {
    setBusy("refresh");
    try {
      const res = await whatsappCall("refresh", { accountId });
      setWarnings(res?.warning ? [res.warning] : []);
      toast.success(res?.warning ? "Number checked, with a warning" : "Connection checked: everything works");
    } catch (err) {
      toast.error(err?.message || "Couldn't check the connection.");
    } finally {
      setBusy(null);
      reload();
    }
  };
  const disconnect = async () => {
    const ok = await confirmAction({
      title: `Disconnect ${conn?.display_phone_number || "this number"}?`,
      description: "WhatsApp goes back through Twilio. New WhatsApp messages to this number stop arriving here, and its templates are removed from this sub-account. Existing conversations stay. You can connect it again later.",
      confirmText: "Disconnect",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("disconnect");
    try {
      await whatsappCall("disconnect", { accountId });
      toast.success("WhatsApp Business number disconnected");
      setWarnings([]);
    } catch (err) {
      toast.error(err?.message || "Couldn't disconnect.");
    } finally {
      setBusy(null);
      reload();
    }
  };

  if (!conn) {
    return (
      <Section title="WhatsApp Business Platform" description="Send and receive WhatsApp through Meta's Cloud API with your own WhatsApp Business account: approved templates, delivery and read receipts.">
        {status.canManage ? (
          <ConnectCloudApi accountId={accountId} status={status} onConnected={(res) => { setWarnings(res?.warnings || []); reload(); }} />
        ) : (
          <p className="text-[13px] text-ink-3">No WhatsApp Business number is connected. Only account admins can connect one.</p>
        )}
      </Section>
    );
  }

  const tone = conn.status === "connected" ? "green" : conn.status === "needs_reconnect" ? "red" : "amber";
  return (
    <>
      <Section
        title="WhatsApp Business Platform"
        description="Your WhatsApp Business number on Meta's Cloud API."
        actions={<StatusPill tone={tone}>{conn.status === "connected" ? "Connected" : conn.status === "needs_reconnect" ? "Reconnect needed" : "Needs attention"}</StatusPill>}
      >
        <div className="space-y-4">
          <dl className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            <div><dt className="text-ink-3">Number</dt><dd className="tabular-nums text-ink">{conn.display_phone_number || "—"}</dd></div>
            <div><dt className="text-ink-3">Display name</dt><dd className="text-ink">{conn.verified_name || "—"}</dd></div>
            <div><dt className="text-ink-3">Quality rating</dt><dd>{conn.quality_rating ? <StatusPill tone={QUALITY_TONE[conn.quality_rating] || "neutral"}>{statusLabel(conn.quality_rating)}</StatusPill> : <span className="text-ink-3">Not rated yet</span>}</dd></div>
            <div><dt className="text-ink-3">Connected</dt><dd className="text-ink-2">{conn.connected_at ? new Date(conn.connected_at).toLocaleDateString() : "—"}{conn.connected_by_name ? ` by ${conn.connected_by_name}` : ""}{conn.connected_via === "manual" ? " (manual)" : ""}</dd></div>
            <div><dt className="text-ink-3">Phone number ID</dt><dd className="font-mono text-[12px] text-ink-2">{conn.phone_number_id}</dd></div>
            <div><dt className="text-ink-3">WhatsApp Business account ID</dt><dd className="font-mono text-[12px] text-ink-2">{conn.waba_id}</dd></div>
          </dl>
          {conn.last_error && <p role="alert" className="text-[13px] text-red-300">{conn.last_error}</p>}
          {!conn.webhook_subscribed && <p className="text-[13px] text-amber-300">Incoming messages may not arrive: Meta's webhooks aren't on for this account. Click Check Connection.</p>}
          <Warnings list={warnings} />
          {status.ownAppWebhook && (
            <div className="space-y-2 rounded-lg border border-line p-3">
              <p className="text-[12.5px] text-ink-2">
                This number uses your own Meta app. In that app open WhatsApp → Configuration, set this callback URL and verify token,
                and subscribe to <code>messages</code> and <code>message_template_status_update</code>.
              </p>
              <CopyValue label="Callback URL" value={status.ownAppWebhook.url} />
              <CopyValue label="Verify token" value={status.ownAppWebhook.verify_token} />
            </div>
          )}
          {status.canManage && (
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={disconnect} disabled={Boolean(busy)}>
                {busy === "disconnect" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Unplug aria-hidden="true" />} Disconnect
              </Button>
              <Button variant="outline" size="sm" onClick={refresh} disabled={Boolean(busy)}>
                {busy === "refresh" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />} Check Connection
              </Button>
            </div>
          )}
          {conn.status === "needs_reconnect" && status.canManage && (
            <div className="border-t border-line pt-4">
              <p className="mb-3 text-[13px] text-ink-2">Connect the number again to replace the expired access:</p>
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
  const [saving, setSaving] = useState(false);
  const choose = async (provider) => {
    if (provider === status.provider) return;
    setSaving(true);
    try {
      await whatsappCall("set_provider", { accountId, provider });
      toast.success(provider === "meta" ? "WhatsApp now goes through the WhatsApp Business Platform" : "WhatsApp now goes through Twilio");
      await reload();
    } catch (err) {
      toast.error(err?.message || "Couldn't change the WhatsApp provider.");
    } finally {
      setSaving(false);
    }
  };
  const items = [{ key: "twilio", label: "Twilio" }, { key: "meta", label: "WhatsApp Business Platform" }];
  return (
    <Section
      title="Send WhatsApp through"
      description="Messages from the inbox, workflows, bulk sends and Conversation AI use this provider. Replies arrive in Conversations either way."
      actions={saving ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-3" /> : null}
    >
      {status.canManage ? (
        <div className="space-y-2">
          <Segmented aria-label="WhatsApp provider" items={items} value={status.provider} onChange={choose} />
          {!status.connection && <p className="text-[12.5px] text-ink-3">Connect a WhatsApp Business number below to choose the WhatsApp Business Platform.</p>}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-[13px] text-ink-2"><CheckCircle2 aria-hidden="true" className="h-4 w-4 text-emerald-400" /> {status.provider === "meta" ? "WhatsApp Business Platform (Meta Cloud API)" : "Twilio"}. Only account admins can change this.</p>
      )}
    </Section>
  );
}

export default function WhatsAppChannelSettings({ accountId, canEdit }) {
  const { loading, status, error, reload } = useWhatsAppStatus(accountId);
  return (
    <div className="space-y-6">
      {loading && !status ? (
        <Section><p className="text-[13px] text-ink-3">Loading…</p></Section>
      ) : error ? (
        <Section>
          <div className="flex items-center justify-between gap-4">
            <p role="alert" className="text-[13px] text-red-300">{error}</p>
            <Button variant="outline" size="sm" onClick={reload}>Try Again</Button>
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
