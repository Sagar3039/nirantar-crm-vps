import { useState } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "sonner";
import { Section, PageTabs } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { publicApiBaseUrl } from "@/lib/agencyApi";
import { useTranslation, Trans } from "@/i18n/react";

/** Method and path are API values (shown as is); the description is settings:apiDocs.endpoints.<key>. */
const ENDPOINTS = [
  { method: "GET", path: "/v1/contacts", key: "list_contacts" },
  { method: "GET", path: "/v1/contacts/:id", key: "get_contact" },
  { method: "POST", path: "/v1/contacts", key: "create_contact" },
  { method: "PATCH", path: "/v1/contacts/:id", key: "update_contact" },
  { method: "GET", path: "/v1/opportunities", key: "list_opportunities" },
  { method: "GET", path: "/v1/opportunities/:id", key: "get_opportunity" },
  { method: "POST", path: "/v1/opportunities", key: "create_opportunity" },
  { method: "PATCH", path: "/v1/opportunities/:id", key: "update_opportunity" },
  { method: "DELETE", path: "/v1/opportunities/:id", key: "delete_opportunity" },
  { method: "GET", path: "/v1/pipelines", key: "list_pipelines" },
  { method: "GET", path: "/v1/appointments", key: "list_appointments" },
];

/** Opportunity fields accepted by POST and PATCH /v1/opportunities (functions/src/agency/publicApi.js): [API field names, description key in settings:apiDocs.fields]. */
const OPPORTUNITY_FIELDS = [
  ["title", "title"],
  ["value", "value"],
  ["pipeline_id", "pipeline_id"],
  ["stage_id / stage", "stage"],
  ["status", "status"],
  ["owner_id", "owner_id"],
  ["source", "source"],
  ["lost_reason", "lost_reason"],
  ["probability", "probability"],
  ["close_date", "close_date"],
  ["contact_id / contact_email / contact_phone", "contact"],
];

function CodeBlock({ code }) {
  const { t } = useTranslation("settings");
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 pr-12 font-mono text-[12px] leading-5 text-ink-2"><code>{code}</code></pre>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute right-1.5 top-1.5 h-7 w-7"
        aria-label={t("apiDocs.copy_example")}
        onClick={() => {
          navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }).catch(() => toast.error(t("apiDocs.copy_failed")));
        }}
      >
        {copied ? <Check aria-hidden="true" className="text-emerald-400" /> : <Copy aria-hidden="true" />}
      </Button>
    </div>
  );
}

/** How to call the public REST API (`api` HTTP function) with an agency API key. */
export default function ApiDocsPanel() {
  const { t } = useTranslation("settings");
  const base = publicApiBaseUrl();
  const [tab, setTab] = useState("list");
  // i18n-ignore-next: code samples (curl commands, JSON) stay as they are in every language
  const examples = {
    list: `curl "${base}/contacts?limit=25" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
    create: `curl -X POST "${base}/contacts" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"first_name":"Ana","email":"ana@example.com","tags":["api"]}'`,
    update: `curl -X PATCH "${base}/contacts/<contact id>" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"+15551234567"}'`,
    deal: `curl -X POST "${base}/opportunities" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"Website redesign","contact_email":"ana@example.com","pipeline_id":"<pipeline id>","stage_id":"<stage id>","value":2500,"owner_id":"<user id>","source":"Website"}'`,
    dealUpdate: `curl -X PATCH "${base}/opportunities/<opportunity id>" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"status":"lost","lost_reason":"Price too high"}'`,
    dealList: `curl "${base}/opportunities?pipeline_id=<pipeline id>&status=open&created_after=2026-01-01&limit=50" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
    pipelines: `curl "${base}/pipelines" \\\n  -H "Authorization: Bearer $INASUITCASE_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
  };

  return (
    <Section flush title={t("apiDocs.title")} description={t("apiDocs.description")}>
      <div className="space-y-5 border-t border-line px-5 py-4 text-[13px] text-ink-2">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[140px_minmax(0,1fr)]">
          <dt className="text-ink-3">{t("apiDocs.base_url")}</dt>
          <dd className="break-all font-mono text-[12.5px] text-ink">{base}</dd>
          <dt className="text-ink-3">{t("apiDocs.auth")}</dt>
          <dd><code className="font-mono text-[12.5px]">Authorization: Bearer &lt;API key&gt;</code></dd>{/* i18n-ignore: HTTP header sample */}
          <dt className="text-ink-3">{t("apiDocs.sub_account")}</dt>
          <dd>
            <Trans
              t={t}
              i18nKey="apiDocs.sub_account_body"
              components={{
                header: <code className="font-mono text-[12.5px]">{"X-Sub-Account-Id: <id>"}</code>, // i18n-ignore
                param: <code className="font-mono text-[12.5px]">{"?sub_account_id="}</code>, // i18n-ignore
                url: <span>{"/account/<id>/…"}</span>, // i18n-ignore
              }}
            />
          </dd>
          <dt className="text-ink-3">{t("apiDocs.rate_limit")}</dt>
          <dd>{t("apiDocs.rate_limit_body", { limit: 120 })}</dd>
          <dt className="text-ink-3">{t("apiDocs.errors")}</dt>
          <dd>
            <Trans
              t={t}
              i18nKey="apiDocs.errors_body"
              components={{ json: <code className="font-mono text-[12.5px]">{`{ "error": { "code": "not_found", "message": "…" } }`}</code> /* i18n-ignore */ }}
            />
          </dd>
          <dt className="text-ink-3">{t("apiDocs.paging")}</dt>
          <dd>
            <Trans
              t={t}
              i18nKey="apiDocs.paging_body"
              components={{ json: <code className="font-mono text-[12.5px]">{`{ "data": [...], "next_cursor": "…" }`}</code> /* i18n-ignore */ }}
            />
          </dd>
        </dl>

        <div>
          <p className="mb-2 text-[12.5px] font-medium text-ink-2">{t("apiDocs.endpoints_title")}</p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {ENDPOINTS.map((e) => (
              <li key={e.method + e.path} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
                <span className="w-14 font-mono text-[11.5px] font-semibold text-blue-300">{e.method}</span>
                <span className="font-mono text-[12.5px] text-ink">{e.path}</span>
                <span className="basis-full text-[12.5px] text-ink-3 sm:basis-auto">{t(`apiDocs.endpoints.${e.key}`)}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="mb-2 text-[12.5px] font-medium text-ink-2">{t("apiDocs.fields_title")}</p>
          <dl className="grid gap-x-6 gap-y-1.5 rounded-lg border border-line px-3 py-2.5 sm:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
            {OPPORTUNITY_FIELDS.map(([name, descKey]) => (
              <div key={name} className="contents">
                <dt className="font-mono text-[12px] text-ink">{name}</dt>
                <dd className="text-[12.5px] text-ink-3">{t(`apiDocs.fields.${descKey}`)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[12.5px] text-ink-3">
            <Trans t={t} i18nKey="apiDocs.fields_permission" components={{ c: <code className="font-mono text-[12px]" /> }} />
          </p>
        </div>

        <div>
          <PageTabs size="sm" value={tab} onChange={setTab} items={[
            { key: "list", label: t("apiDocs.tabs.list") },
            { key: "create", label: t("apiDocs.tabs.create") },
            { key: "update", label: t("apiDocs.tabs.update") },
            { key: "deal", label: t("apiDocs.tabs.deal") },
            { key: "dealUpdate", label: t("apiDocs.tabs.deal_update") },
            { key: "dealList", label: t("apiDocs.tabs.deal_list") },
            { key: "pipelines", label: t("apiDocs.tabs.pipelines") },
          ]} />
          <div className="mt-3"><CodeBlock code={examples[tab]} /></div>
        </div>
      </div>
    </Section>
  );
}
