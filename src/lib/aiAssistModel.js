/**
 * AI assist in the browser (docs/vps/AI_ASSIST.md): pure helpers, no Firebase, no "@/" imports (Node tests load it).
 * The HTTP side is src/lib/aiAssistApi.js; the UI is src/components/ai/*.
 *
 * Flag (build-time): VITE_AI_ASSIST=on + VITE_CRM_API_URL (the VPS API, where the Anthropic key lives). Default off.
 * The assistant only suggests: every result is put into the text box for a person to review; nothing is sent.
 */
import { conversationsBackendFor } from "./conversationsApiModel.js";

import { lt } from "./libText.js";
export function aiAssistEnabled(env = {}) {
  return String(env.VITE_AI_ASSIST || "").trim().toLowerCase() === "on" && Boolean(String(env.VITE_CRM_API_URL || "").trim());
}

export const TONES = Object.freeze([
  { id: "friendly", get label() { return lt("aiAssist.tones.friendly", {}, "Friendly"); } },
  { id: "professional", get label() { return lt("aiAssist.tones.professional", {}, "Professional"); } },
  { id: "persuasive", get label() { return lt("aiAssist.tones.persuasive", {}, "Persuasive"); } },
  { id: "empathetic", get label() { return lt("aiAssist.tones.empathetic", {}, "Empathetic"); } },
  { id: "concise", get label() { return lt("aiAssist.tones.concise", {}, "Concise"); } },
]);

export const LANGUAGES = Object.freeze([
  { id: "en", get label() { return lt("aiAssist.languages.en", {}, "English"); } },
  { id: "hi", get label() { return lt("aiAssist.languages.hi", {}, "Hindi"); } },
  { id: "bn", get label() { return lt("aiAssist.languages.bn", {}, "Bengali"); } },
]);

/** The quick actions of the menu (rewrite / translate take a tone / language). */
export const QUICK_ACTIONS = Object.freeze([
  { id: "fix_grammar", get label() { return lt("aiAssist.quick_actions.fix_grammar", {}, "Fix Grammar & Spelling"); } },
  { id: "shorten", get label() { return lt("aiAssist.quick_actions.shorten", {}, "Shorten"); } },
  { id: "expand", get label() { return lt("aiAssist.quick_actions.expand", {}, "Expand"); } },
  { id: "continue", get label() { return lt("aiAssist.quick_actions.continue", {}, "Continue Writing"); } },
]);

const LABELS = {
  rewrite: "Rewrite", fix_grammar: "Fix grammar & spelling", shorten: "Shorten", expand: "Expand", translate: "Translate", continue: "Continue writing",
  draft_reply: "Draft reply", suggest_replies: "Suggest replies", subject_lines: "Subject lines", analyze_conversation: "Analyse conversation",
  contact_summary: "Contact summary", deal_insights: "Deal insights", daily_briefing: "Daily briefing", review_reply: "Reply to review",
};

/** Heading of a result: "Rewrite: Friendly", "Translate: Hindi", "Shorten". */
export function actionTitle(action, { tone, language } = {}) {
  if (action === "rewrite" && tone) return `Rewrite: ${TONES.find((t) => t.id === tone)?.label || tone}`;
  if (action === "translate" && language) return `Translate: ${LANGUAGES.find((l) => l.id === language)?.label || language}`;
  return LABELS[action] || "AI";
}

/** How a text result goes into the box: "continue" appends, everything else replaces. */
export function applyText(action, original, result) {
  const r = String(result || "");
  if (action !== "continue") return r;
  const o = String(original || "");
  if (!o) return r;
  const sep = /\s$/.test(o) || /^[\s,.;:!?]/.test(r) ? "" : " ";
  return `${o}${sep}${r}`;
}

/** Append below (keeps the original): a blank line between. */
export function appendText(original, result) {
  const o = String(original || "").replace(/\s+$/, "");
  return o ? `${o}\n\n${String(result || "")}` : String(result || "");
}

/**
 * Server-sent events parser for a fetch body read in chunks. -> { events: [{ event, data }], rest } where `rest` is
 * the unfinished tail to prepend to the next chunk.
 */
export function parseSse(buffer) {
  const parts = String(buffer).replace(/\r\n/g, "\n").split("\n\n");
  const rest = parts.pop();
  const events = [];
  for (const chunk of parts) {
    let event = "message";
    const data = [];
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (!data.length) continue;
    let parsed = null;
    try { parsed = JSON.parse(data.join("\n")); } catch { parsed = { text: data.join("\n") }; }
    events.push({ event, data: parsed });
  }
  return { events, rest };
}

/** ChatThread messages (Conversations.jsx activityToMessage) -> what the server needs, newest 80, no attachments. */
export function transcriptFromThread(messages = []) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    const text = String(m?.text ?? m?.content ?? m?.description ?? "").trim();
    if (!text) continue;
    const type = String(m.type || "sms").toLowerCase();
    if (type === "call" && !m.text) continue;
    out.push({
      type,
      direction: m.direction || (m.isIncoming ? "inbound" : type === "note" ? "internal" : "outbound"),
      text: text.slice(0, 3000),
      title: m.title ? String(m.title).slice(0, 200) : undefined,
      at: m.rawDate || (m.timestamp ? new Date(m.timestamp).toISOString() : null),
    });
  }
  return out.slice(-80);
}

/**
 * Conversation part of a request body: Postgres sub-accounts send ids only (the server loads the thread), Firestore
 * ones also send the messages the page shows.
 */
export function conversationBody(accountId, { contactId, contactIds, contactName, messages } = {}, env = {}) {
  const ids = (Array.isArray(contactIds) && contactIds.length ? contactIds : [contactId]).filter(Boolean).slice(0, 10);
  const body = { contactId: ids[0] || undefined, contactIds: ids.length > 1 ? ids : undefined, contactName: contactName || undefined };
  if (conversationsBackendFor(accountId, env) !== "postgres") body.messages = transcriptFromThread(messages);
  return body;
}

/** Composer channel label ("SMS", "WhatsApp", "Email", "Note", chat ids) -> the server's channel name. */
export function channelOf(channel) {
  const c = String(channel || "").toLowerCase();
  if (c === "sms" || c === "whatsapp" || c === "email" || c === "note") return c;
  if (c === "internal comment") return "note";
  if (c === "facebook" || c === "instagram") return c;
  if (["live_chat", "chat"].includes(c)) return "chat";
  return c || undefined;
}

/** A failed request -> the sentence to show. */
export function errorText(err) {
  const code = err?.code || err?.data?.error?.code;
  const msg = err?.message || err?.data?.error?.message;
  if (code === "ai-not-configured") return "AI is not set up yet. Ask the platform admin to add the Anthropic API key.";
  if (msg && !/^Request failed|^HTTP \d+/.test(msg)) return msg;
  return "The AI request failed. Try again.";
}

/** Why the AI buttons are unavailable (status from GET /ai-assist), or null when they work. */
export function unavailableReason(status) {
  if (!status) return "Checking AI…";
  if (!status.configured) return "AI is not set up yet (the platform admin adds the Anthropic API key).";
  if (!status.enabled) return "The AI assistant is switched off for this sub-account (AI Agents → AI Assistant).";
  if (!status.plan?.included) return status.plan?.message || "AI is not included in this plan.";
  return null;
}

/** The focused element Ctrl+J works on: a text box or text input (not passwords, numbers, dates, read-only). */
export function isAssistableField(el) {
  if (!el || el.disabled || el.readOnly) return false;
  const tag = String(el.tagName || "").toLowerCase();
  if (tag === "textarea") return true;
  if (tag !== "input") return false;
  const type = String(el.type || "text").toLowerCase();
  return ["text", "search", ""].includes(type);
}

/* ---- AI surfaces in the page (the toolbar results, the ✦ menu, Ctrl+J) -------------------------------------------- */

/**
 * One layering rule for every AI card: a floating card portalled to <body>, above page chrome (sticky headers, the
 * Details panel, trays at z-[55], ordinary dialogs at z-50, so it also works from inside a dialog) and below
 * confirmations, the incoming-call card (z-[60]) and toasts (z-[100]). The class is spelled out so Tailwind keeps it.
 */
export const AI_LAYER = Object.freeze({ zIndex: 58, className: "z-[58]" });

/**
 * The layer of an AI card opened from `el` (its ✦ button, or the text box of Ctrl+J): AI_LAYER, or one step above the
 * highest layer `el` sits in when that is higher (a z-[60] panel, the dialer at 9999), so the card never opens under
 * the window it came from. Confirmations and toasts opened later still go over it unless that window was above them.
 * `zOf(node)` reads a node's z-index (getComputedStyle by default; tests pass their own).
 */
export function aiLayerFor(el, zOf = (n) => (typeof window !== "undefined" ? window.getComputedStyle(n).zIndex : "auto")) {
  let top = -Infinity;
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const z = parseInt(zOf(n), 10);
    if (Number.isFinite(z) && z > top) top = z;
  }
  return top >= AI_LAYER.zIndex ? top + 1 : AI_LAYER.zIndex;
}

/** Space kept between an AI card and the window edge; its height never exceeds the room left on its side. */
export const AI_CARD_EDGE = 12;
export const AI_CARD_MAX_HEIGHT = `min(var(--radix-popover-content-available-height, 80vh), 80vh)`;

/** Widths: the composer's results follow the composer (300–600 px); menus are a fixed 360 px. Never wider than the window. */
export function aiCardWidth(kind = "menu") {
  const inner = kind === "composer" ? "max(300px, min(var(--radix-popover-trigger-width, 560px), 600px))" : "360px";
  return `min(${inner}, calc(100vw - ${AI_CARD_EDGE * 2}px))`;
}

/**
 * Only one AI card is open at a time: opening one closes the one before it (its close() runs, which also aborts its
 * request). release() is called when a card closes by itself.
 */
export function createAiSurfaceRegistry() {
  let current = null; // { id, close }
  return {
    open(id, close) {
      if (current && current.id !== id) {
        const prev = current;
        current = null;
        try { prev.close(); } catch { /* a card that is gone already */ }
      }
      current = { id, close };
    },
    release(id) { if (current?.id === id) current = null; },
    current: () => current?.id || null,
  };
}
export const aiSurfaces = createAiSurfaceRegistry();

export const NOTE_CHANNEL_REASON = "Internal notes are only for your team. Switch to SMS, WhatsApp, Email or a chat channel to get a reply from AI.";

/**
 * What the conversation toolbar shows. reason: why AI is unavailable (useAiAssistStatus), null when it works.
 *   { mode: "checking" | "unavailable" | "ready", reason, actions: { suggest, draft, analyse } each { disabled, why } }
 * Unavailable collapses to one quiet line with the full reason (no row of dead buttons); on an internal note Suggest
 * and Draft are disabled with the reason, Analyse still works.
 */
export function aiToolbarState({ reason = null, channel } = {}) {
  const checking = reason === "Checking AI…";
  const mode = checking ? "checking" : reason ? "unavailable" : "ready";
  const note = channelOf(channel) === "note";
  const off = (why) => ({ disabled: Boolean(why), why: why || null });
  const replyWhy = mode !== "ready" ? reason : note ? NOTE_CHANNEL_REASON : null;
  return {
    mode,
    reason: mode === "ready" ? null : reason,
    actions: { suggest: off(replyWhy), draft: off(replyWhy), analyse: off(mode !== "ready" ? reason : null) },
  };
}

/** Titles of the conversation results. */
export const AI_PANEL_TITLES = Object.freeze({ replies: "Suggested Replies", draft: "Draft Reply", analysis: "Conversation Analysis" });

/**
 * A pointer-down / focus outside an AI card closes it, except while the person is still selecting text that they
 * started selecting in the card (the press has not been released), or when the target is one of the card's own
 * triggers (they switch tools).
 */
export function keepOpenOnOutside({ selecting = false, targetIsTrigger = false } = {}) {
  return Boolean(selecting || targetIsTrigger);
}

/* ---- rich-text boxes (the documents editor): the AI reads and writes plain text ---------------------------------- */

const ENTITIES = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'" };
const escapeHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text of rich-text html for the AI: one paragraph / list item per line, a blank line between paragraphs. */
export function richTextToPlain(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/(p|h[1-6]|div|blockquote)>/gi, "\n\n")
    .replace(/<\/(ol|ul)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(nbsp|amp|lt|gt|quot|#39|#x27);/gi, (m) => ENTITIES[m.toLowerCase()] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Html paragraphs for plain text: a blank line starts a new <p>, a single line break is a <br>. */
export function plainToRichText(text) {
  const paras = String(text || "").replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return paras.map((p) => `<p>${p.split("\n").map(escapeHtml).join("<br>")}</p>`).join("");
}

/**
 * The new html of a rich-text box after the AI result `nextPlain` is used. When the person kept their text and added
 * to it ("Add Below", "Continue Writing"), their formatting stays and only the new part is added; a rewrite replaces it.
 */
export function applyToRichText(originalHtml, nextPlain) {
  const html = String(originalHtml || "");
  const before = richTextToPlain(html);
  const next = String(nextPlain || "");
  if (before && next.startsWith(before) && next.length > before.length) {
    const rest = next.slice(before.length);
    if (/^\s*\n/.test(rest)) return `${html}${plainToRichText(rest)}`;
    const inline = escapeHtml(rest.replace(/\s+$/, "")).replace(/\n/g, "<br>");
    const at = html.toLowerCase().lastIndexOf("</p>");
    return at >= 0 ? `${html.slice(0, at)}${inline}${html.slice(at)}` : `${html}${inline}`;
  }
  return plainToRichText(next);
}
