import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import {
  Rocket, CheckCircle2, Circle, ArrowRight, ShieldCheck,
  Building2, Phone, Mail, Globe, CreditCard, Sparkles, Camera
} from "lucide-react";
import { Page, PageHeader, Segmented } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/AuthContext";
import { _getDoc, _listDocs } from "@/lib/firestoreCrud";
import { getEmailStatus } from "@/lib/emailService";
import { emailSummary } from "@/lib/emailModel";
import { useTranslation } from "@/i18n/react";

export default function AgencyLaunchpad() {
  const { t } = useTranslation("pages");
  const { user } = useAuth();
  const [tab, setTab] = useState("foundational");
  const [loading, setLoading] = useState(true);
  const [agencyData, setAgencyData] = useState(null);
  const [subAccounts, setSubAccounts] = useState([]);
  const [email, setEmail] = useState(null);

  useEffect(() => {
    getEmailStatus("agency_default").then(setEmail).catch(() => setEmail(null));
    async function load() {
      try {
        const agencyId = user?.agency_id;
        if (agencyId) {
          const doc = await _getDoc("Agency", agencyId);
          setAgencyData(doc || {});
        }
        const subs = await _listDocs("SubAccount", "-created_at", 10);
        setSubAccounts(subs || []);
      } catch (err) {
        console.warn("Could not load agency launchpad data:", err);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [user?.agency_id]);

  const cs = agencyData?.company_settings || {};
  const wl = cs.white_label || {};

  // Status checks
  const hasPhone = Boolean(agencyData?.twilio?.account_sid || agencyData?.phone);
  const hasLogo = Boolean(wl.logo_light_url || wl.logo_dark_url || agencyData?.logo_url);
  const mail = emailSummary(email);
  const hasSubAccount = subAccounts.length > 0;
  const hasWhiteLabelDomain = Boolean(wl.white_label_domain);
  const hasApiDomain = Boolean(wl.api_domain);
  const hasBillingGateway = Boolean(agencyData?.stripe_connect?.connected || agencyData?.billing_gateway);
  const hasSnapshot = true;

  const foundationalSteps = [
    {
      id: "phone",
      title: t("launchpad.steps.phone.title"),
      desc: t("launchpad.steps.phone.desc"),
      done: hasPhone,
      link: "/settings?tab=phone",
      action: t("launchpad.steps.phone.action"),
      icon: Phone
    },
    {
      id: "logo",
      title: t("launchpad.steps.logo.title"),
      desc: t("launchpad.steps.logo.desc"),
      done: hasLogo,
      link: "/settings?tab=company",
      action: t("launchpad.steps.logo.action"),
      icon: Sparkles
    },
    {
      id: "email",
      title: mail.ready ? t("launchpad.steps.email.title_ready") : t("launchpad.steps.email.title"),
      desc: mail.ready
        ? `${t("launchpad.steps.email.from", { from: mail.from })}${mail.tone !== "green" ? ` ${mail.detail}` : mail.carrier === "Platform email" ? ` ${t("launchpad.steps.email.own_domain")}` : ""}` // i18n-ignore: "Platform email" is the model's value
        : mail.known ? mail.detail : t("launchpad.steps.email.desc"),
      done: mail.tone === "green",
      link: "/settings?tab=email-services",
      action: t("launchpad.steps.email.action"),
      icon: Mail
    },
    {
      id: "subaccount",
      title: t("launchpad.steps.subaccount.title"),
      desc: t("launchpad.steps.subaccount.desc"),
      done: hasSubAccount,
      link: "/sub-accounts",
      action: t("launchpad.steps.subaccount.action"),
      icon: Building2
    }
  ];

  const brandSteps = [
    {
      id: "domain",
      title: t("launchpad.steps.domain.title"),
      desc: t("launchpad.steps.domain.desc"),
      done: hasWhiteLabelDomain,
      link: "/settings?tab=company",
      action: t("launchpad.steps.domain.action"),
      icon: Globe
    },
    {
      id: "api_domain",
      title: t("launchpad.steps.api_domain.title"),
      desc: t("launchpad.steps.api_domain.desc"),
      done: hasApiDomain,
      link: "/settings?tab=company",
      action: t("launchpad.steps.api_domain.action"),
      icon: ShieldCheck
    },
    {
      id: "billing",
      title: t("launchpad.steps.billing.title"),
      desc: t("launchpad.steps.billing.desc"),
      done: hasBillingGateway,
      link: "/reselling",
      action: t("launchpad.steps.billing.action"),
      icon: CreditCard
    }
  ];

  const leadSteps = [
    {
      id: "snapshots",
      title: t("launchpad.steps.snapshots.title"),
      desc: t("launchpad.steps.snapshots.desc"),
      done: hasSnapshot,
      link: "/snapshots",
      action: t("launchpad.steps.snapshots.action"),
      icon: Camera
    },
    {
      id: "subaccount_prospecting",
      title: t("launchpad.steps.subaccount_prospecting.title"),
      desc: t("launchpad.steps.subaccount_prospecting.desc"),
      done: false,
      link: subAccounts[0] ? `/account/${subAccounts[0].id}/marketing` : "/sub-accounts",
      action: t("launchpad.steps.subaccount_prospecting.action"),
      icon: Rocket
    }
  ];

  const currentList = tab === "foundational" ? foundationalSteps : tab === "brand" ? brandSteps : leadSteps;
  const doneCount = currentList.filter((s) => s.done).length;
  const pct = Math.round((doneCount / currentList.length) * 100);

  return (
    <Page>
      <PageHeader
        title={t("launchpad.title")}
        description={t("launchpad.desc", { name: user?.name || t("launchpad.there") })}
      >
        <Segmented
          value={tab}
          onChange={setTab}
          items={[
            { key: "foundational", label: t("launchpad.tabs.foundational") },
            { key: "brand", label: t("launchpad.tabs.brand") },
            { key: "lead", label: t("launchpad.tabs.lead") }
          ]}
        />
      </PageHeader>

      <div className="space-y-4">
        {/* Progress Card */}
        <div className="panel p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[14px] font-semibold text-ink">
                {t(`launchpad.progress.${tab}`)}
              </h3>
              <p className="text-[12.5px] text-ink-3">
                {t("launchpad.done_of", { n: doneCount, total: currentList.length })}
              </p>
            </div>
            <span className="text-[18px] font-bold text-primary tabular-nums">{pct}%</span>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-surface-3">
            <div
              className="h-full bg-primary transition-all duration-300 rounded-full"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* Steps List */}
        <div className="space-y-3">
          {currentList.map((step) => {
            const Icon = step.icon;
            return (
              <div
                key={step.id}
                className="panel p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-line hover:border-line-2 transition-colors"
              >
                <div className="flex items-start gap-3.5">
                  <div className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl border ${step.done ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-400" : "border-line bg-surface-2 text-ink-3"}`}>
                    <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                  </div>
                  <div className="space-y-1 max-w-xl">
                    <div className="flex items-center gap-2">
                      <h4 className="text-[14px] font-semibold text-ink">{step.title}</h4>
                      {step.done ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                          <CheckCircle2 className="w-3 h-3" /> {t("launchpad.done")}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-4 bg-surface-3 px-2 py-0.5 rounded-full">
                          <Circle className="w-3 h-3" /> {t("launchpad.todo")}
                        </span>
                      )}
                    </div>
                    <p className="text-[12.5px] text-ink-3 leading-relaxed">{step.desc}</p>
                  </div>
                </div>

                <div className="shrink-0 pl-12 sm:pl-0">
                  <Button asChild size="sm" variant={step.done ? "outline" : "default"}>
                    <Link to={step.link} className="flex items-center gap-1.5">
                      <span>{step.action}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </Page>
  );
}
