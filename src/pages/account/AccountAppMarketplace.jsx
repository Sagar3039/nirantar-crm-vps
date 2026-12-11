import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowUpRight, Store } from "lucide-react";
import { getTwilioStatus } from "@/lib/twilioCredentialsService";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { listMailboxConnections } from "@/lib/mailboxService";
import { listCalendarConnections } from "@/lib/calendarSyncApi";
import { payHub } from "@/lib/billingApi";
import { Page, PageHeader, Section, EmptyState, StatusPill, Toolbar, SearchInput } from "@/components/app/kit";
import { Skeleton, SkeletonInline } from "@/components/ui/skeleton";

/**
 * Integrations that really exist in this app, each with its live connection status and a link to the
 * page where it is set up. Nothing here connects anything by itself: connecting happens on the linked page.
 */
const UNKNOWN = { tone: "neutral", label: "Status unavailable" };
const ok = (label = "Connected") => ({ tone: "green", label });
const off = (label = "Not connected") => ({ tone: "neutral", label });
const warn = (label) => ({ tone: "amber", label });

function calendarStatus(cal, provider) {
  if (!cal) return UNKNOWN;
  const c = (cal.connections || []).find((x) => x.provider === provider);
  if (!c) return off();
  return c.status === "connected" ? ok(c.account_email || c.email ? `Connected · ${c.account_email || c.email}` : "Connected") : warn("Needs attention");
}

export default function AccountAppMarketplace() {
  const { accountId } = useParams();
  const [status, setStatus] = useState({});
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    const settle = (p) => p.then((v) => v).catch((err) => { console.warn("Marketplace status failed:", err?.message); return null; });
    Promise.all([
      settle(getTwilioStatus(accountId)),
      settle(getEmailStatus(accountId)),
      settle(listMailboxConnections()),
      settle(listCalendarConnections(accountId)),
      settle(payHub(accountId, "status")),
    ]).then(([twilio, email, mailbox, calendar, payments]) => {
      if (!alive) return;
      setStatus({ twilio, email, mailbox, calendar, payments });
      setLoading(false);
    });
    return () => { alive = false; };
  }, [accountId]);

  const base = `/account/${accountId}`;
  const { twilio, email, mailbox, calendar, payments } = status;
  const mail = emailSummary(email);
  const mailboxes = mailbox?.connections || [];
  const mailboxFor = (p) => mailboxes.find((c) => c.provider === p);

  const apps = [
    {
      id: "twilio", name: "Twilio", category: "Phone & SMS", mark: "Tw",
      desc: "Calls, SMS and phone numbers for this account.",
      status: !twilio ? UNKNOWN : twilio.connected ? ok(twilio.voice_configured ? "Connected · voice ready" : "Connected") : off(),
      to: `${base}/phone-system`, action: "Phone System",
    },
    {
      id: "whatsapp", name: "WhatsApp (via Twilio)", category: "Messaging", mark: "Wa",
      desc: "Send and receive WhatsApp messages through your Twilio WhatsApp sender.",
      status: !twilio ? UNKNOWN : twilio.whatsapp_configured ? ok() : twilio.connected ? off("No WhatsApp sender") : off(),
      to: `${base}/phone-system`, action: "Phone System",
    },
    {
      id: "email", name: "Email service", category: "Email", mark: "Em",
      desc: "Sends campaigns, workflows, bookings and notifications when no personal mailbox is used.",
      status: { tone: mail.tone, label: mail.tone === "green" ? `${mail.label} · ${mail.from}` : mail.label },
      to: `${base}/settings-account?tab=email-services`, action: "Email Services",
    },
    {
      id: "gmail", name: "Gmail", category: "Email", mark: "Gm",
      desc: "Send and sync email from your own Google mailbox. Connected per team member.",
      status: !mailbox ? UNKNOWN : mailboxFor("google") ? ok(mailboxFor("google").email ? `Connected · ${mailboxFor("google").email}` : "Connected") : mailbox.configured?.google === false ? warn("Not set up by your admin") : off(),
      to: `${base}/settings-account?tab=email-sync`, action: "Email Sync",
    },
    {
      id: "outlook", name: "Outlook / Microsoft 365", category: "Email", mark: "Ol",
      desc: "Send and sync email from your Microsoft mailbox. Connected per team member.",
      status: !mailbox ? UNKNOWN : mailboxFor("microsoft") ? ok(mailboxFor("microsoft").email ? `Connected · ${mailboxFor("microsoft").email}` : "Connected") : mailbox.configured?.microsoft === false ? warn("Not set up by your admin") : off(),
      to: `${base}/settings-account?tab=email-sync`, action: "Email Sync",
    },
    {
      id: "gcal", name: "Google Calendar", category: "Calendars", mark: "Gc",
      desc: "Two-way sync between your Google Calendar and CRM appointments.",
      status: calendar && calendar.configured?.google === false ? warn("Not set up by your admin") : calendarStatus(calendar, "google"),
      to: `${base}/calendars`, action: "Calendars",
    },
    {
      id: "outlook_cal", name: "Outlook Calendar", category: "Calendars", mark: "Oc",
      desc: "Two-way sync between your Microsoft calendar and CRM appointments.",
      status: calendar && calendar.configured?.outlook === false ? warn("Not set up by your admin") : calendarStatus(calendar, "outlook"),
      to: `${base}/calendars`, action: "Calendars",
    },
    {
      id: "calcom", name: "Cal.com", category: "Calendars", mark: "Cc",
      desc: "Import Cal.com bookings as appointments.",
      status: calendarStatus(calendar, "calcom"), to: `${base}/calendars`, action: "Calendars",
    },
    {
      id: "calendly", name: "Calendly", category: "Calendars", mark: "Cy",
      desc: "Import Calendly bookings as appointments.",
      status: calendarStatus(calendar, "calendly"), to: `${base}/calendars`, action: "Calendars",
    },
    {
      // Online payments go through Razorpay on the VPS (Stripe is not used); manual payments need no app.
      id: "razorpay", name: "Razorpay", category: "Payments", mark: "Rz",
      desc: "Take online payments on invoices and payment links.",
      status: !payments ? UNKNOWN : payments.connection?.connected && payments.connection?.mode === "razorpay" ? ok() : off(),
      to: `${base}/payments`, action: "Payments",
    },
  ];

  const q = search.trim().toLowerCase();
  const visible = apps.filter((a) => !q || `${a.name} ${a.category} ${a.desc}`.toLowerCase().includes(q));
  const connected = apps.filter((a) => a.status.tone === "green").length;

  return (
    <Page>
      <PageHeader
        title="App Marketplace"
        description={loading ? <SkeletonInline className="w-64" label="Checking connections…" /> : `${connected} of ${apps.length} integrations connected. Set each one up on its own settings page.`}
      />
      <Section flush>
        <Toolbar className="border-b border-line px-5 py-3">
          <SearchInput value={search} onChange={setSearch} placeholder="Search integrations…" aria-label="Search integrations" className="w-full sm:w-72" />
        </Toolbar>
        {visible.length === 0 ? (
          <EmptyState icon={Store} title="No integrations match" body="Try a different search term." />
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((a) => (
              <li key={a.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-[12px] font-semibold text-ink-3">{a.mark}</span>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-[13.5px] font-medium text-ink">
                      {a.name}
                      <span className="text-[12px] font-normal text-ink-3">{a.category}</span>
                    </p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">{a.desc}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  {loading ? <Skeleton className="h-5 w-24 rounded-full" /> : <StatusPill tone={a.status.tone}>{a.status.label}</StatusPill>}
                  <Link to={a.to} className="inline-flex h-8 items-center gap-1 rounded-lg border border-line-2 px-3 text-[12.5px] font-medium text-ink-2 transition-colors hover:bg-surface-2 hover:text-ink">
                    Open {a.action} <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
