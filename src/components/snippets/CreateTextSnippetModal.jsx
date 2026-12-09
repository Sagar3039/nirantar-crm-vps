import { useState, useRef, useEffect, useMemo } from "react";
import { Upload, Plus, Send, Info, Trash2, Loader2, Paperclip } from "lucide-react";
import { toast } from "sonner";
import MergeFieldPicker from "@/components/bulk/MergeFieldPicker";
import { useAiSpellcheck } from "@/components/ai/AiSpellcheck";
import EmojiPickerDropdown from "./EmojiPickerDropdown";
import DevicePhoneMockup from "./DevicePhoneMockup";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";
import { auth } from "@/lib/firebase";
import { uploadFile, safeFileName } from "@/lib/storageUpload";

const MAX_SNIPPET_FILES_BYTES = 10 * 1024 * 1024; // same cap as message attachments
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect } from "@/components/app/kit";
import { phoneExampleE164 } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";

/** Snippets are also used in conversations, where appointment fields fill in. */
const SNIPPET_MERGE_GROUPS = ["appointment"];

// Helper to calculate GSM segments
function calculateSmsSegments(text = "") {
  if (!text) return { characters: 0, words: 0, segments: 0, isUnicode: false };
  const characters = text.length;
  const words = text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;
  // Check if text has non-GSM characters (emojis, unicode, etc.)
  const gsmRegex = /^[@£$¥èéùìòÇ\r\nØø\r\nÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
  const isUnicode = !gsmRegex.test(text);

  let segments = 1;
  if (isUnicode) {
    if (characters > 70) {
      segments = Math.ceil(characters / 67);
    }
  } else {
    if (characters > 160) {
      segments = Math.ceil(characters / 153);
    }
  }

  return { characters, words, segments: characters === 0 ? 0 : segments, isUnicode };
}

export default function CreateTextSnippetModal({
  open,
  onClose,
  onSave,
  snippet = null, // for edit mode
  accountId = null,
  folders = []
}) {
  const { t } = useTranslation("snippets");
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [folder, setFolder] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [urlInput, setUrlInput] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState(false);

  const textareaRef = useRef(null);
  const spell = useAiSpellcheck({ accountId, targetRef: textareaRef, value: body || "", onChange: setBody });
  const fileInputRef = useRef(null);

  // Initialize data on open / snippet change
  useEffect(() => {
    if (snippet) {
      setName(snippet.name || "");
      setBody(snippet.body || "");
      setFolder(snippet.folder || "");
      setAttachments(snippet.attachments || []);
    } else {
      setName("");
      setBody("");
      setFolder("");
      setAttachments([]);
    }
    setUrlInput("");
    setTestPhone("");
  }, [snippet, open]);

  const { characters, words, segments } = useMemo(() => calculateSmsSegments(body), [body]);
  const cost = (segments * 0.0083).toFixed(4);

  // Compute live rendered preview with sample contact data so merge tags are previewed as real text
  const previewBody = useMemo(() => {
    return renderTemplate(body, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: "john.doe@example.com",
        phone: "+1 (555) 000-0000",
        company_name: "Acme Corp",
        company: "Acme Corp",
        address: "123 Main St",
        city: "San Francisco",
        state: "CA",
        postal_code: "94105",
      },
      user: auth.currentUser || { displayName: "Your Name", email: "agent@yourcompany.com" },
      location: { name: "Your Business", email: "business@yourcompany.com" },
    });
  }, [body]);

  // Insert text at current cursor in textarea
  const insertAtCursor = (textToInsert) => {
    const el = textareaRef.current;
    if (!el) {
      setBody((prev) => prev + textToInsert);
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const before = body.substring(0, start);
    const after = body.substring(end);
    const updated = before + textToInsert + after;
    setBody(updated);

    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + textToInsert.length, start + textToInsert.length);
    }, 0);
  };

  // Add attachment from file picker
  // Files go to Storage under this sub-account's conversation files, so inserting the snippet can attach them.
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (!files.length) return;
    if (!accountId) {
      toast.error(t("editor.openAccount"));
      return;
    }
    const used = attachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0);
    const added = files.reduce((sum, f) => sum + f.size, 0);
    if (used + added > MAX_SNIPPET_FILES_BYTES) {
      toast.error(t("editor.tooBig"));
      return;
    }
    setUploadingFiles(true);
    try {
      for (const file of files) {
        const contentType = file.type || "application/octet-stream";
        const path = `accounts/${accountId}/conversations/snippets/${Date.now()}_${safeFileName(file.name)}`;
        const { url, path: storedPath } = await uploadFile(path, file, { contentType, cacheControl: "private, max-age=3600" });
        setAttachments((prev) => [...prev, { name: file.name, size: file.size, url, path: storedPath || path, type: contentType, content_type: contentType }]);
      }
    } catch (err) {
      console.error("Snippet attachment upload failed:", err);
      toast.error(t("editor.uploadFailed"));
    } finally {
      setUploadingFiles(false);
    }
  };

  // Add attachment through URL
  const handleAddUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    try {
      new URL(trimmed);
      setAttachments((prev) => [
        ...prev,
        {
          name: trimmed.split("/").pop() || "Linked Attachment",
          url: trimmed,
          isUrl: true
        }
      ]);
      setUrlInput("");
      toast.success(t("editor.urlAdded"));
    } catch {
      toast.error(t("editor.badUrl"));
    }
  };

  const removeAttachment = (idx) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  // Send Test SMS
  const handleSendTest = async () => {
    const phone = testPhone.trim();
    if (!phone) {
      return toast.error(t("editor.badPhone"));
    }
    if (!body.trim()) {
      return toast.error(t("editor.bodyEmpty"));
    }

    setSendingTest(true);
    toast.loading(t("editor.sendingSms"), { id: "test-sms" });

    // Render merge tags with sample contact or real sender so test SMS arrives resolved
    const renderedMessage = renderTemplate(body, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: "john.doe@example.com",
        phone,
        company_name: "Acme Corp",
        company: "Acme Corp",
      },
      user: auth.currentUser || {},
      location: { name: "Your Business" }
    });

    try {
      await sendSmsMessage({
        accountId,
        to: phone,
        message: renderedMessage
      });
      toast.success(t("editor.smsSent", { phone }), { id: "test-sms" });
    } catch (err) {
      console.error("Test SMS error:", err);
      toast.error(t("editor.smsFailed", { error: err.message || t("editor.unknownError") }), { id: "test-sms" });
    } finally {
      setSendingTest(false);
    }
  };

  // Submit Save
  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error(t("editor.nameRequired"));
    if (!body.trim()) return toast.error(t("editor.bodyRequired"));

    setSaving(true);
    try {
      await onSave?.({
        name: name.trim(),
        body: body.trim(),
        folder: folder.trim(),
        type: "text",
        attachments,
        id: snippet?.id
      });
      onClose();
    } catch (err) {
      console.error("Save snippet error:", err);
      toast.error(t("editor.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-4xl flex-col gap-0 p-0">
        {/* Header */}
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">
            {snippet ? t("editor.text.edit") : t("editor.text.create")}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {t("editor.text.body")}
          </DialogDescription>
        </div>

        {/* Body: form left, phone preview right */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
            <div className="space-y-4 md:col-span-7">
              <Field label={t("editor.name")} required>
                <Input
                  type="text"
                  name="snippetName"
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("editor.text.namePlaceholder")}
                  required
                />
              </Field>

              {folders.length > 0 && (
                <Field label={t("editor.folder")}>
                  <NativeSelect value={folder} onChange={(e) => setFolder(e.target.value)}>
                    <option value="">{t("editor.noFolder")}</option>
                    {folders.map((f) => (
                      <option key={f} value={f}>{f}</option>
                    ))}
                  </NativeSelect>
                </Field>
              )}

              {/* Snippet body editor */}
              <div className="space-y-1.5">
                <label htmlFor="text-snippet-body" className="block text-[12.5px] font-medium text-ink-2">
                  {t("editor.text.message")}
                  <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>
                </label>
                <div className="rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                  <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
                    <EmojiPickerDropdown onSelect={insertAtCursor} side="bottom" />
                    <MergeFieldPicker onInsert={insertAtCursor} accountId={accountId} include={SNIPPET_MERGE_GROUPS} side="bottom" />
                    {spell.control}
                  </div>
                  <textarea
                    id="text-snippet-body"
                    ref={textareaRef}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder={t("editor.text.bodyPlaceholder", { tag: "{{contact.first_name}}" })}
                    rows={6}
                    required
                    aria-describedby="text-snippet-body-meta"
                    className="block w-full resize-none bg-transparent p-3 text-[13.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none"
                  />
                  {spell.layer}
                  <div
                    id="text-snippet-body-meta"
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[12px] text-ink-3"
                  >
                    <span className="flex items-center gap-1 tabular-nums">
                      {t("editor.text.cost", { cost: `$${cost}` })}
                      <span title={t("editor.text.costHint")}>
                        <Info aria-hidden="true" className="h-3.5 w-3.5 cursor-help text-ink-4" />
                      </span>
                    </span>
                    <span className="tabular-nums">
                      {t("editor.chars", { count: characters, n: formatNumber(characters) })} · {t("editor.words", { count: words })} · {t("editor.text.segments", { count: segments })}
                    </span>
                  </div>
                </div>
              </div>

              {/* Attachments */}
              <div className="space-y-2">
                <p className="text-[12.5px] font-medium text-ink-2">{t("editor.attachments")}</p>
                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  multiple
                  className="hidden"
                  tabIndex={-1}
                  aria-hidden="true"
                />
                {uploadingFiles && (
                  <p className="flex items-center gap-2 text-[12.5px] text-ink-3" aria-live="polite">
                    <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> {t("editor.uploading")}
                  </p>
                )}
                {attachments.length > 0 && (
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {attachments.map((att, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-3 px-3 py-2 text-[13px]">
                        <span className="flex min-w-0 items-center gap-2">
                          <Paperclip aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                          <span className="truncate text-ink-2">{att.name || att.url}</span>
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0 text-ink-3 hover:text-red-400"
                          aria-label={t("editor.removeAttachment", { name: att.name || t("editor.attachment") })}
                          onClick={() => removeAttachment(idx)}
                        >
                          <Trash2 aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
                <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
                  <Upload aria-hidden="true" />
                  {t("editor.uploadFile")}
                </Button>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="text-snippet-url" className="block text-[12.5px] font-medium text-ink-2">{t("editor.fromUrl")}</label>
                <div className="flex items-center gap-2">
                  <Input
                    id="text-snippet-url"
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://example.com/image.png" // i18n-ignore: sample URL

                    className="flex-1"
                  />
                  <Button type="button" variant="outline" onClick={handleAddUrl}>
                    <Plus aria-hidden="true" />
                    {t("editor.addUrl")}
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="text-snippet-test-phone" className="block text-[12.5px] font-medium text-ink-2">{t("editor.sendTest")}</label>
                <div className="flex items-center gap-2">
                  <Input
                    id="text-snippet-test-phone"
                    aria-describedby="text-snippet-test-hint"
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    value={testPhone}
                    onChange={(e) => setTestPhone(e.target.value)}
                    placeholder={phoneExampleE164()}
                    className="flex-1"
                  />
                  <Button type="button" variant="outline" disabled={sendingTest} onClick={handleSendTest}>
                    {sendingTest ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
                    {sendingTest ? t("editor.sending") : t("editor.text.sendTest")}
                  </Button>
                </div>
                <p id="text-snippet-test-hint" className="text-[12px] text-ink-3">{t("editor.mergeHint")}</p>
              </div>
            </div>

            {/* Phone preview */}
            <div className="flex items-center justify-center py-2 md:col-span-5">
              <DevicePhoneMockup
                type="text"
                name={name}
                body={previewBody}
                attachments={attachments}
              />
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common:actions.cancel")}
          </Button>
          <Button type="button" disabled={saving || uploadingFiles} onClick={handleSubmit}>
            {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {saving ? t("editor.saving") : t("editor.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
