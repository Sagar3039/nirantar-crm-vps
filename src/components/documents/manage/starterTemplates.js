/**
 * The three starter templates a sub-account gets on its first visit to Documents & Contracts (when it has no
 * templates yet): Service Agreement, Proposal (with a pricing table) and a simple mutual NDA. Pure JS.
 * Doc ids are fixed per sub-account (`<accountId>_starter_<key>`), so two tabs seeding at once never make duplicates.
 */
import { DEFAULT_ROLES, newBlock } from "../documentModel.js";

const h = (text, level = 2) => newBlock("heading", { text, level });
const p = (html) => newBlock("text", { html });
const field = (kind, label, roleId, required = true) => newBlock("field", { field: { kind, label, role_id: roleId, required } });

function signatureBlocks(roleId, who) {
  return [
    field("signature", `${who} signature`, roleId),
    field("text", `${who} full name`, roleId),
    field("date_signed", "Date signed", roleId),
  ];
}

export const STARTER_KEYS = ["service_agreement", "proposal", "nda"];

/** [{ key, name, kind, blocks, roles, settings }] */
export function starterTemplates({ currency = "USD" } = {}) {
  const cur = String(currency || "USD").toUpperCase();
  const roles = () => DEFAULT_ROLES.map((r) => ({ ...r }));
  return [
    {
      key: "service_agreement",
      name: "Service Agreement",
      kind: "agreement",
      roles: roles(),
      settings: { signing_order: "sequential", reminders: { enabled: true, every_days: 3, max: 3 } },
      blocks: [
        h("Service Agreement", 1),
        p("<p>This Service Agreement (the \"Agreement\") is made on {{right_now.date}} between <strong>{{location.name}}</strong> (the \"Company\") and <strong>{{contact.name}}</strong> (the \"Client\").</p>"),
        h("1. Services"),
        p("<p>The Company will provide the services described below (the \"Services\"). Any change to the scope must be agreed in writing by both parties.</p>"),
        newBlock("table", { header: true, rows: [["Service", "What is included"], ["Describe the service", "Deliverables, timeline and how often"], ["", ""]] }),
        h("2. Fees and payment"),
        p("<p>The Client will pay the fees agreed for the Services. Invoices are due within 14 days of the invoice date unless stated otherwise. The Company may pause the Services while an invoice is overdue.</p>"),
        h("3. Client responsibilities"),
        p("<p>The Client will give the Company the information, access and feedback it reasonably needs, on time. Delays on the Client's side may move the timeline.</p>"),
        h("4. Term and termination"),
        p("<p>This Agreement starts when both parties have signed it and continues until the Services are complete. Either party may end it with 30 days' written notice. Fees for work already done remain payable.</p>"),
        h("5. Confidentiality"),
        p("<p>Each party will keep the other party's confidential information private and use it only to carry out this Agreement.</p>"),
        h("6. Liability"),
        p("<p>Neither party is liable for indirect or consequential losses. The Company's total liability under this Agreement is limited to the fees paid in the 12 months before the claim.</p>"),
        h("7. General"),
        p("<p>This Agreement is the whole agreement between the parties about the Services. Any change must be in writing and signed by both parties.</p>"),
        h("Signatures"),
        p("<p>By signing below, both parties agree to the terms of this Agreement.</p>"),
        h("Client: {{contact.name}}", 3),
        ...signatureBlocks("client", "Client"),
        h("Company: {{location.name}}", 3),
        ...signatureBlocks("company", "Company"),
      ],
    },
    {
      key: "proposal",
      name: "Proposal",
      kind: "proposal",
      roles: roles(),
      settings: { signing_order: "parallel", reminders: { enabled: true, every_days: 3, max: 3 } },
      blocks: [
        h("Proposal for {{contact.name}}", 1),
        p("<p>Hi {{contact.first_name}},</p><p>Thank you for the chance to work together. This proposal sets out how {{location.name}} can help, what is included and the investment.</p>"),
        h("Overview"),
        p("<p>Describe the client's goals and the result they can expect. Keep it short: two or three sentences about the problem and how you will solve it.</p>"),
        h("Scope of work"),
        p("<ul><li>Discovery call and goal setting</li><li>Planning and recommendations</li><li>Set-up, delivery and launch</li><li>Review and handover</li></ul>"),
        h("Timeline"),
        newBlock("table", { header: true, rows: [["Phase", "Timing"], ["Kick-off and discovery", "Week 1"], ["Delivery", "Weeks 2 to 4"], ["Review and handover", "Week 5"]] }),
        h("Investment"),
        newBlock("pricing", {
          currency: cur,
          show_total: true,
          tax_percent: 0,
          items: [
            { id: "itm_strategy", name: "Strategy and planning", description: "Discovery workshop, goals and a written plan", quantity: 1, unit_price: 1500 }, // i18n-ignore: starter template sample content
            { id: "itm_delivery", name: "Implementation", description: "Set-up, delivery and launch", quantity: 1, unit_price: 3500 }, // i18n-ignore: starter template sample content
            { id: "itm_support", name: "Monthly support", description: "Updates, reporting and support (optional)", quantity: 1, unit_price: 500, optional: true, selected: false }, // i18n-ignore: starter template sample content
          ],
        }),
        h("Next steps"),
        p("<p>To accept, sign below. We will then send your first invoice and book the kick-off call. This proposal is valid for 30 days from {{right_now.date}}.</p>"),
        h("Accepted by {{contact.name}}", 3),
        ...signatureBlocks("client", "Client"),
      ],
    },
    {
      key: "nda",
      name: "Simple NDA",
      kind: "contract",
      roles: roles(),
      settings: { signing_order: "parallel", reminders: { enabled: false, every_days: 3, max: 3 } },
      blocks: [
        h("Mutual Non-Disclosure Agreement", 1),
        p("<p>This Non-Disclosure Agreement is made on {{right_now.date}} between <strong>{{location.name}}</strong> and <strong>{{contact.name}}</strong> (each a \"Party\", together the \"Parties\").</p>"),
        h("1. Confidential information"),
        p("<p>\"Confidential information\" means any business, technical or financial information one Party shares with the other, in any form, that is marked confidential or that a reasonable person would treat as confidential.</p>"),
        h("2. What each Party agrees to"),
        p("<p>Each Party will keep the other's confidential information private, use it only to evaluate or carry out work together, and share it only with people who need to know it and are bound by similar duties.</p>"),
        h("3. What is not covered"),
        p("<p>This Agreement does not cover information that is already public, that the receiving Party already knew, that it receives lawfully from someone else, or that it must disclose by law.</p>"),
        h("4. How long it lasts"),
        p("<p>These duties last for two years from the date of the last signature. When asked, each Party will return or delete the other's confidential information.</p>"),
        h("Signatures"),
        h("{{contact.name}}", 3),
        ...signatureBlocks("client", "Client"),
        h("{{location.name}}", 3),
        ...signatureBlocks("company", "Company"),
      ],
    },
  ];
}

export const starterTemplateId = (accountId, key) => `${accountId}_starter_${key}`;

/** [{ id, data }] ready for setDoc(doc(db, "DocumentTemplate", id), data). */
export function starterTemplateDocs({ accountId, agencyId = null, uid = null, currency = "USD", now = new Date().toISOString() } = {}) {
  return starterTemplates({ currency }).map((t) => ({
    id: starterTemplateId(accountId, t.key),
    data: {
      sub_account_id: accountId,
      agency_id: agencyId || null,
      name: t.name,
      kind: t.kind,
      blocks: t.blocks,
      roles: t.roles,
      settings: { ...t.settings, starter: t.key },
      created_by: uid || null,
      created_at: now,
      updated_at: now,
    },
  }));
}
