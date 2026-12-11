/**
 * Browser side of tests/integration/ai-assist-layout.integration.mjs: mounts the REAL Conversations page (with the
 * app's CSS and the Ctrl+J provider, as SubAccountLayout does) against the in-memory Firebase stand-in. The fake VPS
 * AI API is served by Playwright (page.route). Query: ?theme=light|dark&details=0|1
 */
import "/src/index.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as mock from "../firebase-mock.js";
import { auth } from "/src/lib/firebase.js";
import { installStoreApi } from "../store-api.mjs";
import Conversations from "/src/pages/account/Conversations.jsx";
import AiAssistProvider from "/src/components/ai/AiAssistProvider.jsx";

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get("theme") === "light" ? "light" : "dark";
document.body.style.margin = "0";
document.body.style.background = "hsl(var(--canvas))";
localStorage.setItem("nirantar_context_panel", params.get("details") === "0" ? "false" : "true");
// Every conversation here is read: start on Recent (the page opens on Unread by default, see conversations-ux).
sessionStorage.setItem("inasuitcase_inbox_tab", params.get("tab") || "Recent");
if (auth.currentUser) auth.currentUser.getIdToken = async () => "test-id-token";
installStoreApi({ mock, auth, window }); // Firebase-zero: the contact / phone reads go to the VPS API, answered from the mock

const t0 = Date.now() - 3600_000;
const iso = (ms) => new Date(ms).toISOString();
mock.store.clear();
// a connected phone number, so the composer opens on SMS (without one it starts on Email)
mock.callables.getTwilioNumbers = () => ({ assigned: ["+18005550100"], defaultNumber: "+18005550100" });
mock.store.set("SubAccount/acc1", { name: "Acme", timezone: "Asia/Kolkata" });
mock.store.set("Users/u1", { display_name: "Agent", email: "agent@example.com" });
mock.store.set("Contact/c1", { sub_account_id: "acc1", first_name: "Asha", last_name: "Rao", phone: "+919800000001", email: "asha@x.com", created_date: iso(t0) });
mock.store.set("Contact/c2", { sub_account_id: "acc1", first_name: "Bob", last_name: "T", phone: "+919800000002", email: "bob@x.com", created_date: iso(t0) });
for (let i = 0; i < 14; i++) {
  const inbound = i % 2 === 0;
  mock.store.set(`Activity/a${i}`, {
    sub_account_id: "acc1", contact_id: "c1", type: "sms", direction: inbound ? "inbound" : "outbound",
    title: inbound ? "SMS Received" : "SMS Sent", description: inbound ? `Is Saturday ${i} free for a facial?` : `Let me check the calendar (${i}).`,
    created_date: iso(t0 + 60_000 * i), from_number: inbound ? "+9198" : "+1555", to_number: inbound ? "+1555" : "+9198", read: true,
  });
}
mock.store.set("Activity/b1", { sub_account_id: "acc1", contact_id: "c2", type: "sms", direction: "inbound", title: "SMS Received", description: "Hello", created_date: iso(t0), from_number: "+9198", to_number: "+1555", read: true });

createRoot(document.getElementById("root")).render(
  <MemoryRouter initialEntries={["/account/acc1/conversations"]}>
    <Routes>
      <Route path="/account/:accountId/conversations" element={<AiAssistProvider accountId="acc1"><div style={{ height: "100vh" }}><Conversations /></div></AiAssistProvider>} />
    </Routes>
  </MemoryRouter>,
);
window.__harnessReady = true;
