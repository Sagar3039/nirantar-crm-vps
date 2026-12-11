/** AI assist in the browser (docs/vps/AI_ASSIST.md): the pure helpers of src/lib/aiAssistModel.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aiAssistEnabled, applyText, appendText, parseSse, transcriptFromThread, conversationBody, unavailableReason,
  isAssistableField, channelOf, actionTitle, errorText, QUICK_ACTIONS, TONES, LANGUAGES,
  AI_LAYER, AI_CARD_MAX_HEIGHT, aiCardWidth, createAiSurfaceRegistry, aiToolbarState, keepOpenOnOutside, NOTE_CHANNEL_REASON, AI_PANEL_TITLES,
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
  assert.equal(unavailableReason({ configured: false }), "AI isn't available right now.");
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
  assert.match(errorText({ code: "ai-not-configured" }), /available right now/);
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

test("AI cards: one layer above page chrome and dialogs, below confirmations and toasts; sized to the window", () => {
  // Dialogs / sheets / popovers z-50, floating trays z-[55]; alert dialogs and the incoming-call card z-[60], toasts z-[100].
  assert.ok(AI_LAYER.zIndex > 55 && AI_LAYER.zIndex < 60);
  assert.equal(AI_LAYER.className, `z-[${AI_LAYER.zIndex}]`);
  assert.match(AI_CARD_MAX_HEIGHT, /--radix-popover-content-available-height/);
  assert.match(aiCardWidth("menu"), /^min\(360px, calc\(100vw - 24px\)\)$/);
  assert.match(aiCardWidth("composer"), /--radix-popover-trigger-width/);
  assert.match(aiCardWidth("composer"), /calc\(100vw - 24px\)/);
});

test("AI cards: only one open at a time; opening another closes (and so aborts) the first", () => {
  const reg = createAiSurfaceRegistry();
  const closed = [];
  reg.open("toolbar", () => closed.push("toolbar"));
  assert.equal(reg.current(), "toolbar");
  reg.open("toolbar", () => closed.push("toolbar-again")); // the same card re-opening (switching tool) closes nothing
  assert.deepEqual(closed, []);
  reg.open("menu", () => closed.push("menu"));
  assert.deepEqual(closed, ["toolbar-again"]); // the latest close of that card
  assert.equal(reg.current(), "menu");
  reg.release("toolbar"); // a card that is no longer current releasing changes nothing
  assert.equal(reg.current(), "menu");
  reg.release("menu");
  assert.equal(reg.current(), null);
  reg.open("ctrl-j", () => { throw new Error("gone"); });
  assert.doesNotThrow(() => reg.open("menu", () => {}));
  assert.equal(reg.current(), "menu");
});

test("conversation toolbar: ready, checking, unavailable (one line, full reason), internal note", () => {
  const ready = aiToolbarState({ reason: null, channel: "SMS" });
  assert.equal(ready.mode, "ready");
  assert.equal(ready.reason, null);
  assert.deepEqual(Object.values(ready.actions).map((a) => a.disabled), [false, false, false]);
  assert.equal(aiToolbarState({ reason: "Checking AI…", channel: "SMS" }).mode, "checking");
  const plan = "AI is not included in the Starter plan. Upgrade in Settings → Billing to use reply suggestions and drafts.";
  const off = aiToolbarState({ reason: plan, channel: "SMS" });
  assert.equal(off.mode, "unavailable");
  assert.equal(off.reason, plan); // the whole message, never cut
  assert.equal(off.actions.suggest.disabled, true);
  const note = aiToolbarState({ reason: null, channel: "Note" });
  assert.equal(note.mode, "ready");
  assert.deepEqual([note.actions.suggest.disabled, note.actions.draft.disabled, note.actions.analyse.disabled], [true, true, false]);
  assert.equal(note.actions.suggest.why, NOTE_CHANNEL_REASON);
  assert.equal(aiToolbarState({ channel: "Internal Comment" }).actions.draft.why, NOTE_CHANNEL_REASON);
  assert.equal(aiToolbarState({ channel: "WhatsApp" }).actions.draft.disabled, false);
  assert.deepEqual(Object.keys(AI_PANEL_TITLES), ["replies", "draft", "analysis"]);
});

test("click outside closes an AI card, except mid-selection (press started in the card) or on its own triggers", () => {
  assert.equal(keepOpenOnOutside({}), false);
  assert.equal(keepOpenOnOutside({ selecting: true }), true);
  assert.equal(keepOpenOnOutside({ targetIsTrigger: true }), true);
});

test("aiLayerFor: the AI layer, or one above the window the card opens from", async () => {
  const { aiLayerFor, AI_LAYER: L } = await import("../src/lib/aiAssistModel.js");
  const node = (z, parent = null) => ({ nodeType: 1, z, parentElement: parent });
  const zOf = (n) => n.z;
  assert.equal(aiLayerFor(node("auto", node("50", node("auto"))), zOf), L.zIndex); // inside a z-50 dialog
  assert.equal(aiLayerFor(node("auto", node("60")), zOf), 61); // a z-[60] panel
  assert.equal(aiLayerFor(node("9999"), zOf), 10000); // the dialer
  assert.equal(aiLayerFor(null, zOf), L.zIndex);
});

test("rich text: the AI reads plain text and its result goes back as paragraphs", async () => {
  const { richTextToPlain, plainToRichText, applyToRichText } = await import("../src/lib/aiAssistModel.js");
  const html = "<p>Hello <strong>you</strong> &amp; me</p><ul><li>one</li><li>two</li></ul>";
  assert.equal(richTextToPlain(html), "Hello you & me\n\n- one\n- two");
  assert.equal(plainToRichText("A <b>\nB\n\nC"), "<p>A &lt;b&gt;<br>B</p><p>C</p>");
  // A rewrite replaces; "Insert Below" keeps the formatting and adds paragraphs; "Continue" adds to the last paragraph.
  assert.equal(applyToRichText(html, "New text"), "<p>New text</p>");
  assert.equal(applyToRichText(html, `${richTextToPlain(html)}\n\nMore`), `${html}<p>More</p>`);
  assert.equal(applyToRichText("<p>Hi <em>there</em></p>", "Hi there, friend"), "<p>Hi <em>there</em>, friend</p>");
});
