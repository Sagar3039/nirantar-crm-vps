/** The apps pages' list reads on the VPS (src/lib/appsListsModel.js): flag routing and API response -> page shapes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  listsBackendFor, LIST_PATHS, aiAgentsFrom, newestItemsFrom, pendingSuggestionsFor, reviewsFrom, reviewRequestsFrom,
  reputationSettingsFrom, reviewBody, chatWidgetsFrom, chatWidgetBody, chatSessionFrom, dashboardTotalsFrom, dashboardNumbersFrom,
} from "../src/lib/appsListsModel.js";

const API = "https://srv.example.test/api";
const PG = { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: API, VITE_AI_BACKEND: "postgres", VITE_REPUTATION_BACKEND: "postgres", VITE_LIVECHAT_BACKEND: "postgres", VITE_TENANCY_BACKEND: "postgres" };

test("Firestore stays the default for every page; each moves with its own flag", () => {
  for (const k of ["ai", "reputation", "livechat", "dashboard"]) {
    assert.equal(listsBackendFor(k, "S1", {}), "firestore", k);
    assert.equal(listsBackendFor(k, "S1", PG), "postgres", k);
    assert.equal(listsBackendFor(k, "S1", { ...PG, VITE_CRM_API_URL: "" }), "firestore", k);
    assert.equal(listsBackendFor(k, "S1", { ...PG, VITE_CONTACTS_BACKEND: "firestore" }), "firestore", `${k} waits for the contacts`);
  }
  assert.equal(listsBackendFor("ai", "S1", { ...PG, VITE_AI_BACKEND: "firestore" }), "firestore");
  assert.equal(listsBackendFor("reputation", "S1", { ...PG, VITE_AI_BACKEND: "firestore" }), "postgres");
  assert.equal(listsBackendFor("dashboard", "S1", { ...PG, VITE_TENANCY_BACKEND: "firestore" }), "postgres", "the dashboard follows the sub-account, not the tenancy switch");
  assert.equal(listsBackendFor("dashboard", "S1", { ...PG, VITE_AI_BACKEND: "firestore", VITE_REPUTATION_BACKEND: "", VITE_LIVECHAT_BACKEND: "" }), "postgres");
  assert.equal(listsBackendFor("dashboard", null, PG), "firestore");
  assert.equal(listsBackendFor("ai", "S2", { ...PG, VITE_APPS_PG_ACCOUNTS: "S1" }), "firestore");
  assert.equal(listsBackendFor("nope", "S1", PG), "firestore");
});

test("routes are the server's list endpoints, ids encoded", () => {
  assert.equal(LIST_PATHS.aiAgents("S1"), "/v1/accounts/S1/ai-agents");
  assert.equal(LIST_PATHS.aiSuggestions("S1"), "/v1/accounts/S1/ai-suggestions");
  assert.equal(LIST_PATHS.aiUsage("S1"), "/v1/accounts/S1/ai-usage");
  assert.equal(LIST_PATHS.reviews("S1"), "/v1/accounts/S1/reviews");
  assert.equal(LIST_PATHS.reviewRequests("S1"), "/v1/accounts/S1/review-requests");
  assert.equal(LIST_PATHS.reputationSettings("S1"), "/v1/accounts/S1/reputation-settings");
  assert.equal(LIST_PATHS.chatWidgets("S1"), "/v1/accounts/S1/chat-widgets");
  assert.equal(LIST_PATHS.chatSession("S1", "a/b"), "/v1/accounts/S1/chat-sessions/a%2Fb");
  assert.equal(LIST_PATHS.dashboard("S 1"), "/v1/accounts/S%201/dashboard");
});

test("AI agents: deleted agents hidden, sorted by name; suggestions / usage newest first; a contact's pending drafts oldest first", () => {
  const agents = aiAgentsFrom({ items: [{ id: "b", name: "Zed" }, { id: "a", name: "Asha" }, { id: "c", name: "Old", deleted_at: "x" }, null, { name: "no id" }] });
  assert.deepEqual(agents.map((x) => x.id), ["a", "b"]);
  assert.deepEqual(aiAgentsFrom({}), []);
  const items = [{ id: "1", created_at: "2026-11-01" }, { id: "2", created_at: "2026-11-03" }, { id: "3", created_at: "2026-11-02" }];
  assert.deepEqual(newestItemsFrom({ items }).map((x) => x.id), ["2", "3", "1"]);
  const sugg = { items: [
    { id: "s1", contact_id: "c1", status: "pending", created_at: "2026-11-02" },
    { id: "s2", contact_id: "c1", status: "pending", created_at: "2026-11-01" },
    { id: "s3", contact_id: "c2", status: "pending", created_at: "2026-11-01" },
    { id: "s4", contact_id: "c1", status: "sent", created_at: "2026-11-01" },
  ] };
  assert.deepEqual(pendingSuggestionsFor(sugg, "c1").map((x) => x.id), ["s2", "s1"]);
});

test("reputation: reviews by review date, requests newest first, settings default {}, server keys never sent", () => {
  const rv = reviewsFrom({ reviews: [{ id: "a", review_date: "2026-10-01" }, { id: "b", created_at: "2026-11-05" }, { id: "c", review_date: "2026-11-01" }] });
  assert.deepEqual(rv.map((x) => x.id), ["b", "c", "a"]);
  assert.deepEqual(reviewRequestsFrom({ requests: [{ id: "x", created_at: "1" }, { id: "y", created_at: "2" }] }).map((x) => x.id), ["y", "x"]);
  assert.deepEqual(reputationSettingsFrom({ settings: null }), {});
  assert.deepEqual(reputationSettingsFrom({ settings: { widget_enabled: true } }), { widget_enabled: true });
  assert.deepEqual(reviewBody({ id: "x", sub_account_id: "S9", agency_id: "A9", created_by: "u", rating: 5, reply: undefined, status: "approved" }), { rating: 5, status: "approved" });
});

test("website chat: widgets oldest first, tenant stamp stripped, session document", () => {
  assert.deepEqual(chatWidgetsFrom({ widgets: [{ id: "w2", created_at: "2" }, { id: "w1", created_at: "1" }] }).map((x) => x.id), ["w1", "w2"]);
  assert.deepEqual(chatWidgetBody({ sub_account_id: "S9", agency_id: "A", name: "Chat", enabled: true }), { name: "Chat", enabled: true });
  assert.equal(chatSessionFrom({}), null);
  assert.deepEqual(chatSessionFrom({ session: { id: "s", page_url: "https://x.test" } }), { id: "s", page_url: "https://x.test" });
});

test("dashboard: the server's numbers -> the page's aggregation shape", () => {
  const res = {
    contacts: { total: 120, byStatus: { lead: 100, customer: 20 }, new30: 5, prev30: 3 },
    deals: { open: { count: 4, value: 400 }, won: { count: 2, value: 1000 }, lost: { count: 1, value: 50 }, abandoned: { count: 1, value: 10 } },
  };
  assert.deepEqual(dashboardTotalsFrom(res), {
    contactCount: 120,
    deals: { dealCount: 8, dealValue: 1460, wonCount: 2, wonValue: 1000, lostCount: 1, lostValue: 50, abandonedCount: 1, abandonedValue: 10 },
  });
  assert.deepEqual(dashboardTotalsFrom(res, { withDeals: false }), { contactCount: 120, deals: null });
  assert.deepEqual(dashboardTotalsFrom({}), { contactCount: 0, deals: { dealCount: 0, dealValue: 0, wonCount: 0, wonValue: 0, lostCount: 0, lostValue: 0, abandonedCount: 0, abandonedValue: 0 } });
});

test("dashboard: status chart, new contacts and open tasks from the server", () => {
  const res = { contacts: { total: 120, byStatus: { lead: 100, customer: 20 }, new30: 5, prev30: 3 }, tasks: { pending: 7 } };
  assert.deepEqual(dashboardNumbersFrom(res), {
    total: 120,
    status: { lead: 100, prospect: 0, customer: 20, churned: 0, unqualified: 0 },
    created: { current: 5, previous: 3 },
    pendingTasks: 7,
  });
  assert.equal(dashboardNumbersFrom({}).pendingTasks, null, "unknown, not 0");
});
