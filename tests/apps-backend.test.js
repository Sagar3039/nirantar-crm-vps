/** The apps modules' backend flags (src/lib/appsApiModel.js): documents, reputation, live chat, AI agents. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { appsBackendFor, appsCallableRoute, documentsPublicBase, chatWidgetScript, documentPatch } from "../src/lib/appsApiModel.js";
import { documentsApiBase } from "../src/components/documents/render/renderModel.js";
import { chatEnv, chatApiBase, loaderUrl } from "../src/components/settings/subaccount/chatWidgetModel.js";

const PG = { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://srv.example.test/api", VITE_DOCUMENTS_BACKEND: "postgres", VITE_REPUTATION_BACKEND: "postgres", VITE_AI_BACKEND: "postgres", VITE_LIVECHAT_BACKEND: "postgres" };

test("Firestore stays the default; a module moves only with its flag, the API URL and the sub-account's contacts", () => {
  for (const m of ["documents", "reputation", "livechat", "ai"]) {
    assert.equal(appsBackendFor(m, "S1", {}), "firestore");
    assert.equal(appsBackendFor(m, "S1", PG), "postgres");
    assert.equal(appsBackendFor(m, "S1", { ...PG, VITE_CRM_API_URL: "" }), "firestore");
    assert.equal(appsBackendFor(m, "S1", { ...PG, VITE_CONTACTS_BACKEND: "firestore" }), "firestore");
  }
  assert.equal(appsBackendFor("documents", "S1", { ...PG, VITE_DOCUMENTS_BACKEND: "firestore" }), "firestore");
  assert.equal(appsBackendFor("reputation", "S1", { ...PG, VITE_DOCUMENTS_BACKEND: "firestore" }), "postgres", "flags are per module");
  const only = { ...PG, VITE_APPS_PG_ACCOUNTS: "S1" };
  assert.equal(appsBackendFor("ai", "S1", only), "postgres");
  assert.equal(appsBackendFor("ai", "S2", only), "firestore");
  assert.equal(appsBackendFor("nope", "S1", PG), "firestore");
});

test("callables are routed to /v1/callables/<name> only for their module", () => {
  assert.equal(appsCallableRoute("documentSend", { accountId: "S1" }, PG), "/v1/callables/documentSend");
  assert.equal(appsCallableRoute("sendReviewRequest", { accountId: "S1" }, PG), "/v1/callables/sendReviewRequest");
  assert.equal(appsCallableRoute("aiSuggestionSend", { accountId: "S1" }, PG), "/v1/callables/aiSuggestionSend");
  assert.equal(appsCallableRoute("documentSend", { accountId: "S1" }, {}), null);
  assert.equal(appsCallableRoute("aiAgentSave", { accountId: "S1" }, { ...PG, VITE_AI_BACKEND: "firestore" }), null);
  assert.equal(appsCallableRoute("billing", { accountId: "S1" }, PG), null, "other modules untouched");
});

test("public signing page, chat loader and server-kept document fields", () => {
  assert.equal(documentsPublicBase(PG), "https://srv.example.test/api/v1/public/documents");
  assert.equal(documentsPublicBase({}), null);
  assert.equal(documentsApiBase(PG, "app.example.test"), "https://srv.example.test/api/v1/public/documents");
  assert.equal(documentsApiBase({}, "app.example.test"), "/api/v1/public/documents");
  assert.equal(chatWidgetScript("https://app.example.test/", "w1", PG), "https://app.example.test/widget/chat.js?w=w1&backend=vps");
  assert.equal(chatWidgetScript("https://app.example.test", "w1", {}), "https://app.example.test/widget/chat.js?w=w1");
  const env = chatEnv(PG);
  assert.equal(chatApiBase(env), "https://srv.example.test/api/v1/public/chat");
  assert.equal(loaderUrl("https://app.example.test", "w1", env), "https://app.example.test/widget/chat.js?w=w1", "the loader always talks to the VPS: no backend flag");
  assert.deepEqual(chatEnv({}), { emulator: false, projectId: "nirantarcrm" });
  assert.deepEqual(documentPatch({ name: "x", token_hashes: ["h"], sub_account_id: "S2", automation_key: "k", blocks: [] }), { name: "x", blocks: [] });
});
