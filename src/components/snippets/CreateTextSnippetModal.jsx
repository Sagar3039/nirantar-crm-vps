import { useState, useRef, useEffect, useMemo } from "react";
import { X, Upload, Plus, Send, Info, Trash2, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import CustomValuesDropdown from "./CustomValuesDropdown";
import EmojiPickerDropdown from "./EmojiPickerDropdown";
import DevicePhoneMockup from "./DevicePhoneMockup";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";
import { auth } from "@/lib/firebase";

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
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [folder, setFolder] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [urlInput, setUrlInput] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [saving, setSaving] = useState(false);

  const textareaRef = useRef(null);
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
  const handleFileUpload = (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    files.forEach((file) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        setAttachments((prev) => [
          ...prev,
          {
            name: file.name,
            size: file.size,
            url: event.target?.result,
            type: file.type
          }
        ]);
      };
      reader.readAsDataURL(file);
    });

    if (fileInputRef.current) fileInputRef.current.value = "";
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
      toast.success("Attachment URL added");
    } catch {
      toast.error("Please enter a valid URL (e.g. https://example.com/image.png)");
    }
  };

  const removeAttachment = (idx) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  // Send Test SMS
  const handleSendTest = async () => {
    const phone = testPhone.trim();
    if (!phone) {
      return toast.error("Please enter a valid phone number for the test");
    }
    if (!body.trim()) {
      return toast.error("Snippet body cannot be empty");
    }

    setSendingTest(true);
    toast.loading("Sending test SMS...", { id: "test-sms" });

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
      toast.success(`Test SMS sent to ${phone}`, { id: "test-sms" });
    } catch (err) {
      console.error("Test SMS error:", err);
      toast.error(`Failed to send test SMS: ${err.message || "Unknown error"}`, { id: "test-sms" });
    } finally {
      setSendingTest(false);
    }
  };

  // Submit Save
  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error("Snippet Name is required");
    if (!body.trim()) return toast.error("Snippet Body is required");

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
      toast.error("Failed to save snippet");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-2xs animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between shrink-0 bg-white">
          <div>
            <h2 className="text-lg font-bold text-slate-900 leading-tight">
              {snippet ? "Edit Text Snippet" : "Create Text Snippet"}
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-normal max-w-xl">
              Create and reuse text snippets for quick access via shortcuts. Save your go-to phrases and speed up your workflow.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body: 2 Columns */}
        <div className="flex-1 overflow-y-auto px-6 py-5 grid grid-cols-1 md:grid-cols-12 gap-6 bg-white">
          {/* Left Column (Inputs) */}
          <div className="md:col-span-7 space-y-4">
            {/* Name */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Name <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter snippet name"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600 transition-all"
                required
              />
            </div>

            {/* Folder Select if folders exist */}
            {folders.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-slate-800 mb-1">Folder</label>
                <select
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600 bg-white"
                >
                  <option value="">No folder (Root)</option>
                  {folders.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Snippet Body Box */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Snippets Body <span className="text-red-500">*</span>
              </label>
              <div className="border border-slate-300 rounded-xl overflow-hidden focus-within:border-blue-600 focus-within:ring-1 focus-within:ring-blue-600 transition-all bg-white">
                {/* Internal Toolbar */}
                <div className="flex items-center gap-1 px-3 py-1.5 border-b border-slate-100 bg-white">
                  <EmojiPickerDropdown onSelect={insertAtCursor} />
                  <CustomValuesDropdown onSelect={insertAtCursor} />
                </div>

                {/* Textarea */}
                <textarea
                  ref={textareaRef}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Create and reuse text snippets for quick access via shortcuts. Save your go-to phrases and speed up your workflow."
                  rows={6}
                  className="w-full p-3 text-sm outline-none resize-none bg-white text-slate-800 placeholder:text-slate-400"
                />

                {/* Internal Footer Bar */}
                <div className="px-3 py-2 bg-white border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500 font-medium">
                  <div className="flex items-center gap-1 text-slate-600">
                    <span>Approximate Cost: ${cost}</span>
                    <span title="Calculated based on standard SMS segment rate ($0.0083/segment). Actual carrier fees may vary.">
                      <Info className="w-3.5 h-3.5 text-slate-400 cursor-help" />
                    </span>
                  </div>
                  <div>
                    {characters} characters | {words} words | {segments} segs
                  </div>
                </div>
              </div>
            </div>

            {/* Attachments Section */}
            <div>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handleFileUpload}
                multiple
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-2 px-3.5 py-1.5 border border-blue-600 text-blue-600 rounded-lg text-xs font-semibold hover:bg-blue-50 transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                Add Attachment
              </button>

              {/* Uploaded attachments chip list */}
              {attachments.length > 0 && (
                <div className="mt-2 space-y-1.5">
                  {attachments.map((att, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                    >
                      <span className="truncate max-w-[240px] font-medium text-slate-700">
                        📎 {att.name || att.url}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeAttachment(idx)}
                        className="text-slate-400 hover:text-red-600 p-0.5 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Add File Through URL */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Add file through URL
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="Enter URL"
                  className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={handleAddUrl}
                  className="flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5 text-blue-600" />
                  Add
                </button>
              </div>
            </div>

            {/* Test Snippet */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Test Snippet
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="tel"
                  value={testPhone}
                  onChange={(e) => setTestPhone(e.target.value)}
                  placeholder="Enter Phone Number"
                  className="flex-1 px-3 py-1.5 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                />
                <button
                  type="button"
                  disabled={sendingTest}
                  onClick={handleSendTest}
                  className="flex items-center gap-1.5 px-4 py-1.5 border border-blue-600 text-blue-600 rounded-lg text-xs font-semibold hover:bg-blue-50 transition-colors disabled:opacity-50"
                >
                  {sendingTest ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  Send
                </button>
              </div>
            </div>
          </div>

          {/* Right Column (iPhone Phone Mockup Preview) */}
          <div className="md:col-span-5 flex justify-center items-center py-2">
            <DevicePhoneMockup
              type="text"
              name={name}
              body={previewBody}
              attachments={attachments}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-white flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSubmit}
            className="px-5 py-2 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
