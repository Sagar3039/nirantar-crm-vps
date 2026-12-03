/** WhatsApp Cloud API, Facebook / Instagram and Social Planner backend flags (src/lib/appsApiModel.js, docs/vps/META.md). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { appsBackendFor, appsCallableRoute, socialListPath, socialInviteUrl, SOCIAL_LISTS, SOCIAL_ENTITY_TYPES } from "../src/lib/appsApiModel.js";

const API = "https://srv.example.test/api";
const PG = { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: API, VITE_WHATSAPP_BACKEND: "postgres", VITE_META_BACKEND: "postgres", VITE_SOCIAL_BACKEND: "postgres" };

test("Firestore stays the default; each module moves with its own flag, the API URL and the sub-account's contacts", () => {
  for (const m of ["whatsapp", "meta", "social"]) {
    assert.equal(appsBackendFor(m, "S1", {}), "firestore");
    assert.equal(appsBackendFor(m, "S1", PG), "postgres");
    assert.equal(appsBackendFor(m, "S1", { ...PG, VITE_CRM_API_URL: "" }), "firestore");
    assert.equal(appsBackendFor(m, "S1", { ...PG, VITE_CONTACTS_BACKEND: "firestore" }), "firestore");
  }
  assert.equal(appsBackendFor("social", "S1", { ...PG, VITE_WHATSAPP_BACKEND: "firestore" }), "postgres");
  assert.equal(appsBackendFor("whatsapp", "S2", { ...PG, VITE_APPS_PG_ACCOUNTS: "S1" }), "firestore");
});

test("callables: whatsapp, the meta* connect flow, sendChannelMessage and socialPlanner route to /v1/callables/<name>", () => {
  for (const name of ["whatsapp", "metaConnectUrl", "metaPendingPages", "metaConnectPages", "metaConnections", "metaDisconnect", "sendChannelMessage", "socialPlanner"]) {
    assert.equal(appsCallableRoute(name, { accountId: "S1" }, PG), `/v1/callables/${name}`);
    assert.equal(appsCallableRoute(name, { accountId: "S1" }, {}), null);
  }
  // platform settings (no sub-account): the flag alone decides
  assert.equal(appsCallableRoute("metaSaveAppConfig", {}, PG), "/v1/callables/metaSaveAppConfig");
  assert.equal(appsCallableRoute("whatsapp", { op: "app_status" }, PG), "/v1/callables/whatsapp");
  assert.equal(appsCallableRoute("socialPlanner", { accountId: "S1" }, { ...PG, VITE_SOCIAL_BACKEND: "firestore" }), null);
  assert.equal(appsCallableRoute("sendSms", { accountId: "S1" }, PG), null, "SMS is the conversations module's");
});

test("Social Planner lists, live-update entity types and the public invite route", () => {
  assert.deepEqual(Object.keys(SOCIAL_LISTS), ["SocialAccount", "SocialPost", "SocialCategory", "SocialRssFeed"]);
  assert.equal(socialListPath("SocialPost", "S 1"), "/v1/accounts/S%201/social/posts");
  assert.equal(socialListPath("SocialCredential", "S1"), null, "server-only collections are never listed");
  assert.ok(SOCIAL_ENTITY_TYPES.has("social_post"));
  assert.equal(socialInviteUrl(PG), `${API}/v1/public/social/invite`);
  assert.equal(socialInviteUrl({}), null);
});

test("the Social Planner and Meta screens reach their data only through the router (no Firestore reads)", () => {
  const api = readFileSync(new URL("../src/components/marketing/social/socialApi.js", import.meta.url), "utf8");
  assert.match(api, /watchVps\(coll, accountId, onData, onError\)/);
  assert.doesNotMatch(api, /firebase\/firestore|onSnapshot/, "Firebase-zero: the lists come from the VPS only");
  assert.match(api, /\/v1\/public\/social\/invite/, "the client invite page calls the VPS (Firebase-zero)");
  for (const f of ["../src/lib/whatsappApi.js", "../src/components/settings/integrations/MetaConnect.jsx", "../src/lib/conversationMessaging.js"]) {
    assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /from "@\/lib\/callable"/, f);
  }
});
