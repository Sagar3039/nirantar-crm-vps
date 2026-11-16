import { useState } from "react";
import { Copy, Check } from "lucide-react";
import { toast } from "sonner";
import { Section, PageTabs } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { publicApiBaseUrl } from "@/lib/agencyApi";

const ENDPOINTS = [
  { method: "GET", path: "/v1/contacts", desc: "List contacts. Query: limit (1-100, default 25), cursor, email, phone." },
  { method: "GET", path: "/v1/contacts/:id", desc: "One contact." },
  { method: "POST", path: "/v1/contacts", desc: "Create a contact. Body: first_name, last_name, email, phone, company, tags[], source, custom_fields{}." },
  { method: "PATCH", path: "/v1/contacts/:id", desc: "Update a contact. Same fields as create; only the ones you send change." },
  {
    method: "GET",
    path: "/v1/opportunities",
    desc: "List opportunities. Query: limit (1-100), cursor, pipeline_id, stage_id, status (open, won, lost, abandoned), owner_id, contact_id, created_after, created_before (ISO dates). Filters can be combined.",
  },
  { method: "GET", path: "/v1/opportunities/:id", desc: "One opportunity." },
  { method: "POST", path: "/v1/opportunities", desc: "Create an opportunity. title is required; every other field below is optional." },
  { method: "PATCH", path: "/v1/opportunities/:id", desc: "Update an opportunity. Same fields as create; only the ones you send change. Unknown fields are refused." },
  { method: "DELETE", path: "/v1/opportunities/:id", desc: "Delete an opportunity. It cannot be undone." },
  { method: "GET", path: "/v1/pipelines", desc: "Every pipeline of the sub-account with its stages (id, name, order, probability), the default pipeline first. Use the ids in opportunity requests." },
  { method: "GET", path: "/v1/appointments", desc: "List appointments. Query: limit, cursor, from, to (ISO dates)." },
];

/** Opportunity fields accepted by POST and PATCH /v1/opportunities (functions/src/agency/publicApi.js). */
const OPPORTUNITY_FIELDS = [
  ["title", "The opportunity name (name also works). Required when creating."],
  ["value", "Amount as a number, 0 or more. Uses the sub-account's currency."],
  ["pipeline_id", "Pipeline id from GET /v1/pipelines. Left out: the default pipeline."],
  ["stage_id / stage", "Stage id, or the stage name. Left out on create: the first stage."],
  ["status", "open, won, lost or abandoned. The won / lost dates are set for you."],
  ["owner_id", "User id of a team member of this sub-account. null removes the owner."],
  ["source", "Where it came from (default “API”)."],
  ["lost_reason", "Why it was lost. Cleared when the status is no longer lost."],
  ["probability", "Win chance 0-100. null uses the stage's win chance."],
  ["close_date", "Expected close date (ISO 8601)."],
  ["contact_id / contact_email / contact_phone", "The contact, by id or by email / phone (the contact must exist; create it with POST /v1/contacts first)."],
];

function CodeBlock({ code }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-line bg-surface-2 p-3 pr-12 font-mono text-[12px] leading-5 text-ink-2"><code>{code}</code></pre>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="absolute right-1.5 top-1.5 h-7 w-7"
        aria-label="Copy example"
        onClick={() => {
          navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }).catch(() => toast.error("Could not copy. Select the text and copy it."));
        }}
      >
        {copied ? <Check aria-hidden="true" className="text-emerald-400" /> : <Copy aria-hidden="true" />}
      </Button>
    </div>
  );
}

/** How to call the public REST API (`api` HTTP function) with an agency API key. */
export default function ApiDocsPanel() {
  const base = publicApiBaseUrl();
  const [tab, setTab] = useState("list");
  const examples = {
    list: `curl "${base}/v1/contacts?limit=25" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
    create: `curl -X POST "${base}/v1/contacts" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"first_name":"Ana","email":"ana@example.com","tags":["api"]}'`,
    update: `curl -X PATCH "${base}/v1/contacts/<contact id>" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"+15551234567"}'`,
    deal: `curl -X POST "${base}/v1/opportunities" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"Website redesign","contact_email":"ana@example.com","pipeline_id":"<pipeline id>","stage_id":"<stage id>","value":2500,"owner_id":"<user id>","source":"Website"}'`,
    dealUpdate: `curl -X PATCH "${base}/v1/opportunities/<opportunity id>" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"status":"lost","lost_reason":"Price too high"}'`,
    dealList: `curl "${base}/v1/opportunities?pipeline_id=<pipeline id>&status=open&created_after=2026-01-01&limit=50" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
    pipelines: `curl "${base}/v1/pipelines" \\\n  -H "Authorization: Bearer $NIRANTAR_API_KEY" \\\n  -H "X-Sub-Account-Id: <sub-account id>"`,
  };

  return (
    <Section flush title="Using the API" description="A REST API for your own scripts and integrations. Every request acts on one sub-account of your agency.">
      <div className="space-y-5 border-t border-line px-5 py-4 text-[13px] text-ink-2">
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[140px_minmax(0,1fr)]">
          <dt className="text-ink-3">Base URL</dt>
          <dd className="break-all font-mono text-[12.5px] text-ink">{base}</dd>
          <dt className="text-ink-3">Authentication</dt>
          <dd><code className="font-mono text-[12.5px]">Authorization: Bearer &lt;API key&gt;</code></dd>
          <dt className="text-ink-3">Sub-account</dt>
          <dd><code className="font-mono text-[12.5px]">X-Sub-Account-Id: &lt;id&gt;</code> (or <code className="font-mono text-[12.5px]">?sub_account_id=</code>). It must belong to the key&apos;s agency. The id is in the sub-account URL: /account/&lt;id&gt;/…</dd>
          <dt className="text-ink-3">Rate limit</dt>
          <dd>120 requests per minute per key. Over the limit you get HTTP 429.</dd>
          <dt className="text-ink-3">Errors</dt>
          <dd><code className="font-mono text-[12.5px]">{`{ "error": { "code": "not_found", "message": "…" } }`}</code> with a matching HTTP status (400, 401, 403, 404, 429, 500).</dd>
          <dt className="text-ink-3">Paging</dt>
          <dd>List responses look like <code className="font-mono text-[12.5px]">{`{ "data": [...], "next_cursor": "…" }`}</code>. Pass next_cursor as ?cursor= to get the next page.</dd>
        </dl>

        <div>
          <p className="mb-2 text-[12.5px] font-medium text-ink-2">Endpoints</p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {ENDPOINTS.map((e) => (
              <li key={e.method + e.path} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
                <span className="w-14 font-mono text-[11.5px] font-semibold text-blue-300">{e.method}</span>
                <span className="font-mono text-[12.5px] text-ink">{e.path}</span>
                <span className="basis-full text-[12.5px] text-ink-3 sm:basis-auto">{e.desc}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="mb-2 text-[12.5px] font-medium text-ink-2">Opportunity fields</p>
          <dl className="grid gap-x-6 gap-y-1.5 rounded-lg border border-line px-3 py-2.5 sm:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
            {OPPORTUNITY_FIELDS.map(([name, desc]) => (
              <div key={name} className="contents">
                <dt className="font-mono text-[12px] text-ink">{name}</dt>
                <dd className="text-[12.5px] text-ink-3">{desc}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[12.5px] text-ink-3">
            Opportunity and pipeline requests need a key with the <code className="font-mono text-[12px]">opportunities.read</code> or <code className="font-mono text-[12px]">opportunities.write</code> permission (deleting needs write).
          </p>
        </div>

        <div>
          <PageTabs size="sm" value={tab} onChange={setTab} items={[
            { key: "list", label: "List contacts" },
            { key: "create", label: "Create contact" },
            { key: "update", label: "Update contact" },
            { key: "deal", label: "Create opportunity" },
            { key: "dealUpdate", label: "Mark lost" },
            { key: "dealList", label: "List opportunities" },
            { key: "pipelines", label: "List pipelines" },
          ]} />
          <div className="mt-3"><CodeBlock code={examples[tab]} /></div>
        </div>
      </div>
    </Section>
  );
}
