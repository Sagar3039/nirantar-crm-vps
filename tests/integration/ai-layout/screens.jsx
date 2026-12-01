/**
 * Browser side of tests/integration/ai-assist-screens.integration.mjs: REAL screens that carry the ✦ AI button, one per
 * container type, with the app's CSS and the Ctrl+J provider (as SubAccountLayout mounts it), against the in-memory
 * Firebase stand-in. The fake VPS AI API is served by Playwright (page.route). Query: ?screen=<name>
 *   page        a workflow "Send Email" step (subject + body) on a page under a sticky header
 *   dialog      the bulk SMS dialog (Radix dialog, z-50)
 *   formdialog  a FormDialog (the dialog of invoices, reviews, campaigns): its <form> must not submit from the AI card
 *   sheet       the task drawer (Radix sheet, z-50)
 *   richtext    a documents-editor text block (Quill, contenteditable)
 *   builder     the email builder (blocks + preview) inside the email-template editor's own z-50 overlay
 *   high        a text box inside a window above the AI layer (the dialer is at 9999)
 */
import "/src/index.css";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import * as mock from "../firebase-mock.js";
import { auth } from "/src/lib/firebase.js";
import AiAssistProvider from "/src/components/ai/AiAssistProvider.jsx";
import AiAssistMenu from "/src/components/ai/AiAssistMenu.jsx";
import { EmailFields } from "/src/components/automation/actionFields/MessageComposer.jsx";
import BulkSmsModal from "/src/components/contacts/BulkSmsModal.jsx";
import TaskDrawer from "/src/components/contacts/tasks/TaskDrawer.jsx";
import TextBlock from "/src/components/documents/editor/blocks/TextBlock.jsx";
import EmailBuilder from "/src/components/marketing/EmailBuilder.jsx";
import { createBlock } from "/src/components/marketing/emailBlocks.js";
import { FormDialog } from "/src/components/app/kit.jsx";

const params = new URLSearchParams(window.location.search);
const screen = params.get("screen") || "page";
document.documentElement.dataset.theme = "dark";
document.body.style.margin = "0";
document.body.style.background = "hsl(var(--canvas))";
if (auth.currentUser) auth.currentUser.getIdToken = async () => "test-id-token";

mock.store.clear();
mock.store.set("SubAccount/acc1", { name: "Acme", timezone: "Asia/Kolkata" });
mock.store.set("Users/u1", { display_name: "Agent", email: "agent@example.com" });
mock.store.set("Contact/c1", { sub_account_id: "acc1", first_name: "Asha", last_name: "Rao", phone: "+919800000001", email: "asha@x.com" });

const TEXT = "we is open saturday";
window.__submits = 0;

function PageScreen() {
  const [config, setConfig] = useState({ mode: "inline", subject: "welcom to the salon", body: TEXT });
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="sticky top-0 z-10 flex h-12 items-center border-b border-line bg-canvas px-4 text-[14px] font-semibold">Workflow · Send Email</header>
      <main className="mx-auto max-w-xl p-4">
        <EmailFields config={config} setConfig={(p) => setConfig((c) => ({ ...c, ...p }))} lookups={{ customFields: [], smsTemplates: [], emailTemplates: [] }} />
      </main>
    </div>
  );
}

function FormDialogScreen() {
  const [notes, setNotes] = useState(TEXT);
  return (
    <FormDialog open onOpenChange={() => {}} title="Edit Invoice" size="lg" onSubmit={() => { window.__submits += 1; }}>
      <div className="space-y-1.5">
        <div className="flex justify-end"><AiAssistMenu value={notes} onChange={setNotes} surface="payments" channel="general" label="AI" /></div>
        <textarea aria-label="Notes" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full rounded-lg border border-line-2 bg-surface-1 p-2 text-[13px] text-ink" />
      </div>
    </FormDialog>
  );
}

function RichTextScreen() {
  const [block, setBlock] = useState({ id: "b1", type: "text", html: "<p>we is open <strong>saturday</strong></p><p>Second line</p>" });
  return (
    <div className="min-h-screen bg-canvas p-6 text-ink">
      <div className="mx-auto max-w-2xl rounded-lg bg-white p-6 text-black" data-testid="doc-block">
        <TextBlock block={block} selected readOnly={false} onChange={(patch) => setBlock((b) => ({ ...b, ...patch }))} />
      </div>
      <pre data-testid="state" className="hidden">{block.html}</pre>
    </div>
  );
}

function BuilderScreen() {
  const [value, setValue] = useState(() => ({ blocks: [{ ...createBlock("text"), text: TEXT }], design: {} }));
  return (
    // The email-template editor (EmailTemplatesView) draws its own z-50 overlay around the builder.
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-y-auto rounded-xl border border-line bg-surface-1 p-4 text-ink">
        <EmailBuilder accountId="acc1" value={value} onChange={({ blocks, design }) => setValue({ blocks, design })} />
      </div>
    </div>
  );
}

function HighScreen() {
  const [text, setText] = useState(TEXT);
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <div className="fixed bottom-4 right-4 flex w-[min(340px,calc(100vw-2rem))] flex-col gap-2 rounded-xl border border-line bg-surface-1 p-4 shadow-2xl" style={{ zIndex: 9999 }} data-testid="high-window">
        <div className="flex items-center justify-between"><span className="text-[13px] font-semibold">Call notes</span><AiAssistMenu value={text} onChange={setText} surface="general" channel="note" label="AI" /></div>
        <textarea aria-label="Call notes" rows={4} value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-lg border border-line-2 bg-surface-2 p-2 text-[13px] text-ink" />
      </div>
    </div>
  );
}

const SCREENS = {
  page: PageScreen,
  dialog: () => <BulkSmsModal open onClose={() => {}} accountId="acc1" selectedContacts={[{ id: "c1", first_name: "Asha", last_name: "Rao", phone: "+919800000001" }]} />,
  formdialog: FormDialogScreen,
  sheet: () => <TaskDrawer isOpen onClose={() => {}} onSave={() => {}} accountId="acc1" contactsList={[]} />,
  richtext: RichTextScreen,
  builder: BuilderScreen,
  high: HighScreen,
};
const Screen = SCREENS[screen] || PageScreen;

createRoot(document.getElementById("root")).render(
  <MemoryRouter initialEntries={["/account/acc1/screen"]}>
    <Routes>
      <Route path="/account/:accountId/screen" element={<AiAssistProvider accountId="acc1"><Screen /></AiAssistProvider>} />
    </Routes>
  </MemoryRouter>,
);
window.__harnessReady = true;
