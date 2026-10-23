import { useState, useRef, useEffect, useMemo } from "react";
import {
  X, Upload, Send, Trash2, Undo, Redo, Bold, Italic, Underline,
  Strikethrough, AlignLeft, AlignCenter, AlignRight, AlignJustify,
  List, ListOrdered, Code, Quote, Link2, Image, RemoveFormatting,
  Superscript, Subscript, Code2, Loader2
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import CustomValuesDropdown from "./CustomValuesDropdown";
import EmojiPickerDropdown from "./EmojiPickerDropdown";
import DevicePhoneMockup from "./DevicePhoneMockup";
import { sendEmail } from "@/lib/emailService";
import { renderTemplate } from "@/lib/templateRender";
import { auth } from "@/lib/firebase";

export default function CreateEmailSnippetModal({
  open,
  onClose,
  onSave,
  snippet = null,
  accountId = null,
  folders = [],
  businessName = "Your Business",
  businessEmail = "business@yourcompany.com"
}) {
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [folder, setFolder] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [showHtmlSource, setShowHtmlSource] = useState(false);
  const [attachments, setAttachments] = useState([]);

  // Formatting state
  const [fontFamily, setFontFamily] = useState("Inter");
  const [fontSize, setFontSize] = useState("14px");
  const [lineHeight, setLineHeight] = useState("1.5");
  const [headingFormat, setHeadingFormat] = useState("p");
  const [textColor, setTextColor] = useState("#000000");

  // Test email state
  const [fromEmail, setFromEmail] = useState("");
  const [toEmail, setToEmail] = useState("");
  const [sendingTest, setSendingTest] = useState(false);
  const [saving, setSaving] = useState(false);

  const editorRef = useRef(null);
  const fileInputRef = useRef(null);
  const colorPickerRef = useRef(null);

  // Initialize data
  useEffect(() => {
    if (snippet) {
      setName(snippet.name || "");
      setSubject(snippet.subject || "");
      setFolder(snippet.folder || "");
      setBodyHtml(snippet.body || "");
      setAttachments(snippet.attachments || []);
    } else {
      setName("");
      setSubject("");
      setFolder("");
      setBodyHtml("");
      setAttachments([]);
    }
    setFromEmail(businessEmail || "");
    setToEmail("");
    setShowHtmlSource(false);
  }, [snippet, open, businessEmail]);

  // Keep editor content in sync when opening
  useEffect(() => {
    if (editorRef.current && !showHtmlSource) {
      if (editorRef.current.innerHTML !== bodyHtml) {
        editorRef.current.innerHTML = bodyHtml || "";
      }
    }
  }, [open, showHtmlSource]);

  // Clean text statistics
  const { characters, words } = useMemo(() => {
    const tempDiv = document.createElement("div");
    tempDiv.innerHTML = bodyHtml || "";
    const text = tempDiv.textContent || tempDiv.innerText || "";
    const chars = text.length;
    const w = text.trim() ? text.trim().split(/\s+/).filter(Boolean).length : 0;
    return { characters: chars, words: w };
  }, [bodyHtml]);

  // Formatting execution
  const execCmd = (command, value = null) => {
    if (showHtmlSource) return;
    document.execCommand(command, false, value);
    if (editorRef.current) {
      setBodyHtml(editorRef.current.innerHTML);
    }
  };

  const handleEditorInput = () => {
    if (editorRef.current) {
      setBodyHtml(editorRef.current.innerHTML);
    }
  };

  // Insert tag or emoji into rich editor
  const insertHtmlAtCursor = (htmlToInsert) => {
    if (showHtmlSource) {
      setBodyHtml((prev) => prev + htmlToInsert);
      return;
    }
    if (editorRef.current) {
      editorRef.current.focus();
      document.execCommand("insertHTML", false, htmlToInsert);
      setBodyHtml(editorRef.current.innerHTML);
    } else {
      setBodyHtml((prev) => prev + htmlToInsert);
    }
  };

  const handleLink = () => {
    const url = prompt("Enter URL:", "https://");
    if (url) execCmd("createLink", url);
  };

  const handleImage = () => {
    const url = prompt("Enter Image URL:", "https://");
    if (url) execCmd("insertImage", url);
  };

  const handleHeadingChange = (format) => {
    setHeadingFormat(format);
    execCmd("formatBlock", `<${format}>`);
  };

  // File attachments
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

  const removeAttachment = (idx) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  };

  // Live rendered previews for phone mockup
  const previewSubject = useMemo(() => {
    return renderTemplate(subject, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: toEmail || "customer@email.com",
        company_name: "Acme Corp",
      },
      user: auth.currentUser || { displayName: "Your Name", email: "agent@yourcompany.com" },
      location: { name: businessName, email: businessEmail },
    });
  }, [subject, toEmail, businessName, businessEmail]);

  const previewBody = useMemo(() => {
    return renderTemplate(bodyHtml, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: toEmail || "customer@email.com",
        company_name: "Acme Corp",
      },
      user: auth.currentUser || { displayName: "Your Name", email: "agent@yourcompany.com" },
      location: { name: businessName, email: businessEmail },
    });
  }, [bodyHtml, toEmail, businessName, businessEmail]);

  // Test Email
  const handleSendTest = async () => {
    const target = toEmail.trim();
    if (!target) return toast.error("Please enter a recipient email address");
    if (!subject.trim()) return toast.error("Please enter a subject for the test email");
    if (!bodyHtml.trim()) return toast.error("Snippet body cannot be empty");

    setSendingTest(true);
    toast.loading("Sending test email...", { id: "test-email" });

    const renderedSubj = renderTemplate(`[TEST] ${subject.trim()}`, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: target,
        company_name: "Acme Corp",
      },
      user: auth.currentUser || {},
      location: { name: businessName }
    });
    const renderedContent = renderTemplate(bodyHtml, {
      contact: {
        first_name: "John",
        last_name: "Doe",
        name: "John Doe",
        email: target,
        company_name: "Acme Corp",
      },
      user: auth.currentUser || {},
      location: { name: businessName }
    });

    try {
      await sendEmail({
        to: target,
        from: fromEmail.trim() || undefined,
        subject: renderedSubj,
        html: renderedContent,
        subAccountId: accountId
      });
      toast.success(`Test email sent to ${target}`, { id: "test-email" });
    } catch (err) {
      console.error("Test email error:", err);
      toast.error(`Failed to send test email: ${err.message || "Unknown error"}`, { id: "test-email" });
    } finally {
      setSendingTest(false);
    }
  };

  // Save Snippet
  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error("Snippet Name is required");
    if (!subject.trim()) return toast.error("Subject is required");
    if (!bodyHtml.trim()) return toast.error("Snippet Body is required");

    setSaving(true);
    try {
      await onSave?.({
        name: name.trim(),
        subject: subject.trim(),
        body: bodyHtml,
        folder: folder.trim(),
        type: "email",
        attachments,
        id: snippet?.id
      });
      onClose();
    } catch (err) {
      console.error("Save email snippet error:", err);
      toast.error("Failed to save snippet");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-2xs animate-in fade-in duration-150">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between shrink-0 bg-white">
          <div>
            <h2 className="text-lg font-bold text-slate-900 leading-tight">
              {snippet ? "Edit Email Snippet" : "Create Email Snippet"}
            </h2>
            <p className="text-xs text-slate-500 mt-1 leading-normal max-w-xl">
              Create and reuse email snippets for quick access via shortcuts. Save your go-to phrases and speed up your workflow.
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
          {/* Left Column (Inputs & Rich Editor) */}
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
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                required
              />
            </div>

            {/* Subject */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Subject <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Enter email subject"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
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

            {/* Rich Editor Box */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Snippets Body <span className="text-red-500">*</span>
              </label>

              <div className="border border-slate-300 rounded-xl overflow-hidden focus-within:border-blue-600 focus-within:ring-1 focus-within:ring-blue-600 transition-all bg-white">
                {/* Toolbar Row 1 */}
                <div className="flex items-center flex-wrap gap-0.5 p-1.5 border-b border-slate-200 bg-slate-50/60 text-slate-700">
                  <button
                    type="button"
                    onClick={() => execCmd("undo")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-600"
                    title="Undo"
                  >
                    <Undo className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("redo")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-600"
                    title="Redo"
                  >
                    <Redo className="w-3.5 h-3.5" />
                  </button>

                  <div className="h-4 w-px bg-slate-300 mx-1" />

                  <EmojiPickerDropdown onSelect={insertHtmlAtCursor} />
                  <CustomValuesDropdown onSelect={insertHtmlAtCursor} />

                  <div className="h-4 w-px bg-slate-300 mx-1" />

                  <button
                    type="button"
                    onClick={() => execCmd("bold")}
                    className="p-1 rounded hover:bg-slate-200 font-bold text-slate-700 text-xs px-1.5"
                    title="Bold"
                  >
                    <Bold className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("italic")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700 text-xs px-1.5"
                    title="Italic"
                  >
                    <Italic className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("underline")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700 text-xs px-1.5"
                    title="Underline"
                  >
                    <Underline className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("strikeThrough")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Strikethrough"
                  >
                    <Strikethrough className="w-3.5 h-3.5" />
                  </button>

                  <div className="h-4 w-px bg-slate-300 mx-1" />

                  {/* Text Color Picker */}
                  <label className="relative p-1 rounded hover:bg-slate-200 cursor-pointer" title="Text Color">
                    <span className="text-xs font-bold underline" style={{ color: textColor }}>A</span>
                    <input
                      type="color"
                      ref={colorPickerRef}
                      value={textColor}
                      onChange={(e) => {
                        setTextColor(e.target.value);
                        execCmd("foreColor", e.target.value);
                      }}
                      className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={() => execCmd("insertUnorderedList")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Bullet List"
                  >
                    <List className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("insertOrderedList")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Numbered List"
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => execCmd("justifyLeft")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Align Left"
                  >
                    <AlignLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("justifyCenter")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Align Center"
                  >
                    <AlignCenter className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => execCmd("superscript")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Superscript"
                  >
                    <Superscript className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("subscript")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Subscript"
                  >
                    <Subscript className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("formatBlock", "<blockquote>")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Blockquote"
                  >
                    <Quote className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => execCmd("removeFormat")}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Clear Formatting"
                  >
                    <RemoveFormatting className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleLink}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Insert Link"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleImage}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700"
                    title="Insert Image"
                  >
                    <Image className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHtmlSource(!showHtmlSource)}
                    className={cn(
                      "p-1 rounded hover:bg-slate-200 text-slate-700",
                      showHtmlSource && "bg-blue-100 text-blue-700"
                    )}
                    title="HTML Source"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Toolbar Row 2: Selectors */}
                <div className="flex items-center flex-wrap gap-2 px-2.5 py-1.5 border-b border-slate-200 bg-white text-xs">
                  {/* Paragraph / Heading */}
                  <select
                    value={headingFormat}
                    onChange={(e) => handleHeadingChange(e.target.value)}
                    className="border border-slate-200 rounded px-2 py-1 bg-white text-slate-700 font-medium outline-none"
                  >
                    <option value="p">Paragraph</option>
                    <option value="h1">Heading 1</option>
                    <option value="h2">Heading 2</option>
                    <option value="h3">Heading 3</option>
                    <option value="pre">Code Block</option>
                  </select>

                  {/* Font Size */}
                  <select
                    value={fontSize}
                    onChange={(e) => {
                      setFontSize(e.target.value);
                      execCmd("fontSize", e.target.value === "12px" ? "2" : e.target.value === "14px" ? "3" : e.target.value === "18px" ? "4" : "5");
                    }}
                    className="border border-slate-200 rounded px-2 py-1 bg-white text-slate-700 font-medium outline-none"
                  >
                    <option value="12px">12px</option>
                    <option value="14px">14px</option>
                    <option value="16px">16px</option>
                    <option value="18px">18px</option>
                    <option value="24px">24px</option>
                  </select>

                  {/* Line Height */}
                  <select
                    value={lineHeight}
                    onChange={(e) => setLineHeight(e.target.value)}
                    className="border border-slate-200 rounded px-2 py-1 bg-white text-slate-700 font-medium outline-none"
                  >
                    <option value="1.0">1.0</option>
                    <option value="1.2">1.2</option>
                    <option value="1.5">1.5</option>
                    <option value="2.0">2.0</option>
                  </select>

                  {/* Font Family */}
                  <select
                    value={fontFamily}
                    onChange={(e) => {
                      setFontFamily(e.target.value);
                      execCmd("fontName", e.target.value);
                    }}
                    className="border border-slate-200 rounded px-2 py-1 bg-white text-slate-700 font-medium outline-none"
                  >
                    <option value="Inter">Inter</option>
                    <option value="Arial">Arial</option>
                    <option value="Roboto">Roboto</option>
                    <option value="Georgia">Georgia</option>
                    <option value="Courier New">Courier</option>
                  </select>
                </div>

                {/* Editable Area OR Raw HTML textarea */}
                {showHtmlSource ? (
                  <textarea
                    value={bodyHtml}
                    onChange={(e) => setBodyHtml(e.target.value)}
                    rows={8}
                    className="w-full p-3 font-mono text-xs bg-slate-900 text-slate-100 outline-none resize-none"
                  />
                ) : (
                  <div
                    ref={editorRef}
                    contentEditable
                    onInput={handleEditorInput}
                    style={{
                      fontFamily,
                      lineHeight,
                      minHeight: "160px"
                    }}
                    className="p-3 text-sm outline-none text-slate-800 bg-white overflow-y-auto max-h-56 prose prose-xs max-w-none focus:outline-none"
                  />
                )}

                {/* Editor Footer: Character / word count */}
                <div className="px-3 py-2 bg-white border-t border-slate-100 flex items-center justify-end text-[11px] text-slate-400 font-medium">
                  {characters} characters | {words} words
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

            {/* Test Email Snippet */}
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                Test Email Snippet
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="email"
                  value={fromEmail}
                  onChange={(e) => setFromEmail(e.target.value)}
                  placeholder="From Email Address"
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                />
                <input
                  type="email"
                  value={toEmail}
                  onChange={(e) => setToEmail(e.target.value)}
                  placeholder="To Email Address"
                  className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg outline-none focus:border-blue-600"
                />
              </div>
              <div className="flex justify-end mt-2">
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
                  Send Test
                </button>
              </div>
            </div>
          </div>

          {/* Right Column (iPhone Phone Mockup Preview) */}
          <div className="md:col-span-5 flex justify-center items-center py-2">
            <DevicePhoneMockup
              type="email"
              name={name}
              subject={previewSubject}
              body={previewBody}
              attachments={attachments}
              businessName={businessName}
              businessEmail={fromEmail || businessEmail}
              recipientEmail={toEmail || "customer@email.com"}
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
