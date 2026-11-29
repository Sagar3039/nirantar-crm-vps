/** AI assist in the browser (docs/vps/AI_ASSIST.md): the pure helpers of src/lib/aiAssistModel.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aiAssistEnabled, applyText, appendText, parseSse, transcriptFromThread, conversationBody, unavailableReason,
  isAssistableField, channelOf, actionTitle, errorText, QUICK_ACTIONS, TONES, LANGUAGES,
} from "../src/lib/aiAssistModel.js";

test("flag: off by default, on only with VITE_AI_ASSIST=on and the VPS API URL", () => {
  assert.equal(aiAssistEnabled({}), false);
  assert.equal(aiAssistEnabled({ VITE_AI_ASSIST: "on" }), false);
  assert.equal(aiAssistEnabled({ VITE_AI_ASSIST: "off", VITE_CRM_API_URL: "https://x" }), false);
  assert.equal(aiAssistEnabled({ VITE_AI_ASSIST: " ON ", VITE_CRM_API_URL: "https://x" }), true);
});

test("results go into the box: replace, continue appends, insert below", () => {
  assert.equal(applyText("shorten", "long text", "short"), "short");
  assert.equal(applyText("continue", "We open at 9", "and close at 5."), "We open at 9 and close at 5.");
  assert.equal(applyText("continue", "We open at 9 ", "and close."), "We open at 9 and close.");
  assert.equal(applyText("continue", "Hi", ", welcome"), "Hi, welcome");
  assert.equal(applyText("continue", "", "Hello"), "Hello");
  assert.equal(appendText("Original  \n", "AI"), "Original\n\nAI");
  assert.equal(appendText("", "AI"), "AI");
});

test("SSE parser: events split across chunks, JSON data, unfinished tail kept", () => {
  const a = parseSse('event: start\ndata: {"action":"rewrite"}\n\nevent: delta\ndata: {"text":"Hel');
  assert.deepEqual(a.events, [{ event: "start", data: { action: "rewrite" } }]);
  const b = parseSse(`${a.rest}lo"}\n\nevent: done\r\ndata: {"text":"Hello"}\r\n\r\n`);
  assert.deepEqual(b.events.map((e) => [e.event, e.data.text]), [["delta", "Hello"], ["done", "Hello"]]);
  assert.equal(b.rest, "");
});

test("conversation: Firestore sub-accounts send the thread, Postgres ones only ids", () => {
  const msgs = [
    { type: "sms", isIncoming: true, text: "Is Saturday free?", rawDate: "2026-11-29T09:00:00Z" },
    { type: "sms", direction: "outbound", content: "Let me check", timestamp: Date.parse("2026-11-29T09:05:00Z") },
    { type: "call", text: "" },
    { type: "note", text: "VIP customer" },
  ];
  const t = transcriptFromThread(msgs);
  assert.equal(t.length, 3);
  assert.deepEqual(t.map((m) => m.direction), ["inbound", "outbound", "internal"]);
  assert.equal(t[1].at, "2026-11-29T09:05:00.000Z");
  const fs = conversationBody("S1", { contactId: "c1", contactName: "Asha", messages: msgs }, {});
  assert.equal(fs.contactId, "c1");
  assert.equal(fs.messages.length, 3);
  const pg = conversationBody("S1", { contactIds: ["c1", "c2"], messages: msgs }, { VITE_CONVERSATIONS_BACKEND: "postgres", VITE_CRM_API_URL: "https://x" });
  assert.equal(pg.messages, undefined);
  assert.deepEqual(pg.contactIds, ["c1", "c2"]);
  assert.equal(transcriptFromThread(Array.from({ length: 200 }, (_, i) => ({ text: `m${i}` }))).length, 80);
});

test("status reasons, channels, labels, errors, fields", () => {
  assert.match(unavailableReason(null), /Checking/);
  assert.match(unavailableReason({ configured: false }), /not set up/);
  assert.match(unavailableReason({ configured: true, enabled: false }), /switched off/);
  assert.match(unavailableReason({ configured: true, enabled: true, plan: { included: false, message: "Upgrade to Pro." } }), /Upgrade to Pro/);
  assert.equal(unavailableReason({ configured: true, enabled: true, plan: { included: true } }), null);
  assert.equal(channelOf("WhatsApp"), "whatsapp");
  assert.equal(channelOf("Internal Comment"), "note");
  assert.equal(channelOf("live_chat"), "chat");
  assert.equal(channelOf("Facebook"), "facebook");
  assert.equal(channelOf("Instagram"), "instagram");
  assert.equal(actionTitle("rewrite", { tone: "empathetic" }), "Rewrite: Empathetic");
  assert.equal(actionTitle("translate", { language: "bn" }), "Translate: Bengali");
  assert.equal(actionTitle("translate", { language: "Tamil" }), "Translate: Tamil");
  assert.match(errorText({ code: "ai-not-configured" }), /not set up/);
  assert.equal(errorText({ message: "Wait 5 seconds and try again." }), "Wait 5 seconds and try again.");
  assert.equal(isAssistableField({ tagName: "TEXTAREA" }), true);
  assert.equal(isAssistableField({ tagName: "INPUT", type: "text" }), true);
  assert.equal(isAssistableField({ tagName: "INPUT", type: "password" }), false);
  assert.equal(isAssistableField({ tagName: "TEXTAREA", readOnly: true }), false);
  assert.equal(isAssistableField(null), false);
  assert.equal(QUICK_ACTIONS.length, 4);
  assert.deepEqual(TONES.map((t) => t.id), ["friendly", "professional", "persuasive", "empathetic", "concise"]);
  assert.deepEqual(LANGUAGES.map((l) => l.label), ["English", "Hindi", "Bengali"]);
});
