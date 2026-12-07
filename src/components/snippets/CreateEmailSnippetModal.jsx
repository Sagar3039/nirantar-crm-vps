import { useState, useRef, useEffect, useMemo } from "react";
import {
  X, Upload, Send, Trash2, Undo, Redo, Bold, Italic, Underline,
  Strikethrough, AlignLeft, AlignCenter,
  List, ListOrdered, Quote, Link2, Image, RemoveFormatting,
  Superscript, Subscript, Code2, Loader2, Paperclip
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import MergeFieldPicker from "@/components/bulk/MergeFieldPicker";
import EmojiPickerDropdown from "./EmojiPickerDropdown";
import DevicePhoneMockup from "./DevicePhoneMockup";
import { sendEmail } from "@/lib/emailService";
import { renderTemplate } from "@/lib/templateRender";
import { auth } from "@/lib/firebase";
import { uploadFile, safeFileName } from "@/lib/storageUpload";

const MAX_SNIPPET_FILES_BYTES = 10 * 1024 * 1024; // same cap as message attachments
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, NativeSelect } from "@/components/app/kit";
import { promptText } from "@/components/app/confirm";
import { useDialogKeys } from "@/hooks/useDialogKeys";
import { htmlToText } from "@/lib/htmlText";
import { sanitizeHtml } from "@/components/documents/render/renderModel";

/** Snippets are also used in conversations, where appointment fields fill in. */
const SNIPPET_MERGE_GROUPS = ["appointment"];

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
  const dialogRef = useDialogKeys(onClose, { active: !!open });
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
  const [uploadingFiles, setUploadingFiles] = useState(false);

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
        // Saved bodies are untrusted (other team members, shared snapshots): allowlist-sanitized before they reach the page.
        editorRef.current.innerHTML = sanitizeHtml(bodyHtml || "");
      }
    }
  }, [open, showHtmlSource]);

  // Clean text statistics
  const { characters, words } = useMemo(() => {
    const text = htmlToText(bodyHtml);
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

  // The in-app prompt takes focus from the editor, so keep the caret/selection and put it back before the command runs.
  const saveEditorRange = () => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editorRef.current) return null;
    const range = sel.getRangeAt(0);
    return editorRef.current.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
  };
  const restoreEditorRange = (range) => {
    if (!range || !editorRef.current) return;
    editorRef.current.focus();
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const handleLink = async () => {
    const range = saveEditorRange();
    const url = await promptText({ title: "Insert Link", label: "URL", defaultValue: "https://", inputType: "url", confirmText: "Insert Link" });
    if (!url) return;
    restoreEditorRange(range);
    execCmd("createLink", url);
  };

  const handleImage = async () => {
    const range = saveEditorRange();
    const url = await promptText({ title: "Insert Image", label: "Image URL", defaultValue: "https://", inputType: "url", confirmText: "Insert Image" });
    if (!url) return;
    restoreEditorRange(range);
    execCmd("insertImage", url);
  };

  const handleHeadingChange = (format) => {
    setHeadingFormat(format);
    execCmd("formatBlock", `<${format}>`);
  };

  // Files go to Storage under this sub-account's conversation files, so inserting the snippet can attach them.
  const handleFileUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (!files.length) return;
    if (!accountId) {
      toast.error("Open a sub-account to attach files.");
      return;
    }
    const used = attachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0);
    const added = files.reduce((sum, f) => sum + f.size, 0);
    if (used + added > MAX_SNIPPET_FILES_BYTES) {
      toast.error("Attachments are limited to 10 MB in total.");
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
      toast.error("Could not upload that file. Try again.");
    } finally {
      setUploadingFiles(false);
    }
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
    toast.loading("Sending test email…", { id: "test-email" });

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

  const toolBtn = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink";
  const divider = <div aria-hidden="true" className="mx-1 h-4 w-px bg-line-2" />;

  // Rendered in-tree (not portalled) so the editor ref exists when the open effect seeds its content.
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 animate-in fade-in duration-150">
      <div
        role="dialog" ref={dialogRef}
        aria-modal="true"
        aria-labelledby="email-snippet-title"
        aria-describedby="email-snippet-desc"
        className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line-2 bg-surface-1"
      >
        {/* Header */}
        <div className="relative border-b border-line px-5 py-4 pr-12">
          <h2 id="email-snippet-title" className="text-[15px] font-semibold text-ink">
            {snippet ? "Edit Email Snippet" : "Create Email Snippet"}
          </h2>
          <p id="email-snippet-desc" className="mt-0.5 text-[12.5px] text-ink-3">
            Save go-to emails once and insert them anywhere with a shortcut.
          </p>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="absolute right-3 top-3.5 grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        {/* Body: form + editor left, phone preview right */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
            <div className="space-y-4 md:col-span-7">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="Name" required>
                  <Input
                    type="text"
                    name="snippetName"
                    autoComplete="off"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Welcome Email"
                    required
                  />
                </Field>

                {folders.length > 0 && (
                  <Field label="Folder">
                    <NativeSelect value={folder} onChange={(e) => setFolder(e.target.value)}>
                      <option value="">No folder (Root)</option>
                      {folders.map((f) => (
                        <option key={f} value={f}>{f}</option>
                      ))}
                    </NativeSelect>
                  </Field>
                )}
              </div>

              <Field label="Subject" required>
                <Input
                  type="text"
                  name="subject"
                  autoComplete="off"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="e.g. Thanks for reaching out, {{contact.first_name}}"
                  required
                />
              </Field>

              {/* Rich editor */}
              <div className="space-y-1.5">
                <p id="email-snippet-body-label" className="text-[12.5px] font-medium text-ink-2">
                  Message
                  <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>
                </p>

                <div className="overflow-visible rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
                  {/* Toolbar row 1: actions */}
                  <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 border-b border-line px-1.5 py-1">
                    <button type="button" aria-label="Undo" title="Undo" onClick={() => execCmd("undo")} className={toolBtn}>
                      <Undo aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Redo" title="Redo" onClick={() => execCmd("redo")} className={toolBtn}>
                      <Redo aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>

                    {divider}

                    <EmojiPickerDropdown onSelect={insertHtmlAtCursor} side="bottom" />
                    <MergeFieldPicker onInsert={insertHtmlAtCursor} accountId={accountId} include={SNIPPET_MERGE_GROUPS} side="bottom" />

                    {divider}

                    <button type="button" aria-label="Bold" title="Bold" onClick={() => execCmd("bold")} className={toolBtn}>
                      <Bold aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Italic" title="Italic" onClick={() => execCmd("italic")} className={toolBtn}>
                      <Italic aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Underline" title="Underline" onClick={() => execCmd("underline")} className={toolBtn}>
                      <Underline aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Strikethrough" title="Strikethrough" onClick={() => execCmd("strikeThrough")} className={toolBtn}>
                      <Strikethrough aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>

                    {divider}

                    {/* Text colour picker */}
                    <label className={cn(toolBtn, "relative cursor-pointer")} title="Text Color">
                      <span aria-hidden="true" className="text-[12px] font-semibold underline" style={{ color: textColor }}>A</span>
                      <input
                        type="color"
                        aria-label="Text color"
                        ref={colorPickerRef}
                        value={textColor}
                        onChange={(e) => {
                          setTextColor(e.target.value);
                          execCmd("foreColor", e.target.value);
                        }}
                        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                      />
                    </label>

                    <button type="button" aria-label="Bullet List" title="Bullet List" onClick={() => execCmd("insertUnorderedList")} className={toolBtn}>
                      <List aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Numbered List" title="Numbered List" onClick={() => execCmd("insertOrderedList")} className={toolBtn}>
                      <ListOrdered aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Align Left" title="Align Left" onClick={() => execCmd("justifyLeft")} className={toolBtn}>
                      <AlignLeft aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Align Center" title="Align Center" onClick={() => execCmd("justifyCenter")} className={toolBtn}>
                      <AlignCenter aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Superscript" title="Superscript" onClick={() => execCmd("superscript")} className={toolBtn}>
                      <Superscript aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Subscript" title="Subscript" onClick={() => execCmd("subscript")} className={toolBtn}>
                      <Subscript aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Blockquote" title="Blockquote" onClick={() => execCmd("formatBlock", "<blockquote>")} className={toolBtn}>
                      <Quote aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Clear Formatting" title="Clear Formatting" onClick={() => execCmd("removeFormat")} className={toolBtn}>
                      <RemoveFormatting aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Insert Link" title="Insert Link" onClick={handleLink} className={toolBtn}>
                      <Link2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" aria-label="Insert Image" title="Insert Image" onClick={handleImage} className={toolBtn}>
                      <Image aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="HTML Source"
                      aria-pressed={showHtmlSource}
                      title="HTML Source"
                      onClick={() => setShowHtmlSource(!showHtmlSource)}
                      className={cn(toolBtn, showHtmlSource && "bg-primary/15 text-blue-300 hover:bg-primary/20 hover:text-blue-300")}
                    >
                      <Code2 aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Toolbar row 2: block, size, line height, font */}
                  <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1.5">
                    <NativeSelect size="sm" aria-label="Block format" className="w-[124px]" value={headingFormat} onChange={(e) => handleHeadingChange(e.target.value)}>
                      <option value="p">Paragraph</option>
                      <option value="h1">Heading 1</option>
                      <option value="h2">Heading 2</option>
                      <option value="h3">Heading 3</option>
                      <option value="pre">Code Block</option>
                    </NativeSelect>

                    <NativeSelect
                      size="sm"
                      aria-label="Font size"
                      className="w-[84px]"
                      value={fontSize}
                      onChange={(e) => {
                        setFontSize(e.target.value);
                        execCmd("fontSize", e.target.value === "12px" ? "2" : e.target.value === "14px" ? "3" : e.target.value === "18px" ? "4" : "5");
                      }}
                    >
                      <option value="12px">12px</option>
                      <option value="14px">14px</option>
                      <option value="16px">16px</option>
                      <option value="18px">18px</option>
                      <option value="24px">24px</option>
                    </NativeSelect>

                    <NativeSelect size="sm" aria-label="Line height" className="w-[76px]" value={lineHeight} onChange={(e) => setLineHeight(e.target.value)}>
                      <option value="1.0">1.0</option>
                      <option value="1.2">1.2</option>
                      <option value="1.5">1.5</option>
                      <option value="2.0">2.0</option>
                    </NativeSelect>

                    <NativeSelect
                      size="sm"
                      aria-label="Font family"
                      className="w-[116px]"
                      value={fontFamily}
                      onChange={(e) => {
                        setFontFamily(e.target.value);
                        execCmd("fontName", e.target.value);
                      }}
                    >
                      <option value="Inter">Inter</option>
                      <option value="Arial">Arial</option>
                      <option value="Roboto">Roboto</option>
                      <option value="Georgia">Georgia</option>
                      <option value="Courier New">Courier</option>
                    </NativeSelect>
                  </div>

                  {/* Editable area or raw HTML */}
                  {showHtmlSource ? (
                    <textarea
                      aria-labelledby="email-snippet-body-label"
                      spellCheck={false}
                      value={bodyHtml}
                      onChange={(e) => setBodyHtml(e.target.value)}
                      rows={8}
                      className="block w-full resize-none bg-surface-2 p-3 font-mono text-[12px] text-ink focus-visible:outline-none"
                    />
                  ) : (
                    <div
                      ref={editorRef}
                      contentEditable
                      role="textbox"
                      aria-multiline="true"
                      aria-labelledby="email-snippet-body-label"
                      onInput={handleEditorInput}
                      style={{
                        fontFamily,
                        lineHeight,
                        minHeight: "160px"
                      }}
                      className="prose prose-xs max-h-56 max-w-none overflow-y-auto bg-surface-1 p-3 text-[13.5px] text-ink focus:outline-none"
                    />
                  )}

                  <div className="flex items-center justify-end border-t border-line px-3 py-2 text-[12px] tabular-nums text-ink-3">
                    {characters} characters · {words} words
                  </div>
                </div>
              </div>

              {/* Attachments */}
              <div className="space-y-2">
                <p className="text-[12.5px] font-medium text-ink-2">Attachments</p>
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
                    <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> Uploading...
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
                          aria-label={`Remove ${att.name || "attachment"}`}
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
                  Upload File
                </Button>
              </div>

              {/* Test email */}
              <div className="space-y-3 rounded-xl border border-line p-4">
                <div>
                  <p className="text-[13px] font-semibold text-ink">Send a Test</p>
                  <p className="mt-0.5 text-[12px] text-ink-3">Merge tags are filled with sample contact data.</p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="From">
                    <Input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      spellCheck={false}
                      value={fromEmail}
                      onChange={(e) => setFromEmail(e.target.value)}
                      placeholder="you@yourcompany.com"
                    />
                  </Field>
                  <Field label="To">
                    <Input
                      type="email"
                      inputMode="email"
                      autoComplete="off"
                      spellCheck={false}
                      value={toEmail}
                      onChange={(e) => setToEmail(e.target.value)}
                      placeholder="name@example.com"
                    />
                  </Field>
                </div>
                <div className="flex justify-end">
                  <Button type="button" variant="outline" size="sm" disabled={sendingTest} onClick={handleSendTest}>
                    {sendingTest ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
                    {sendingTest ? "Sending…" : "Send Test Email"}
                  </Button>
                </div>
              </div>
            </div>

            {/* Phone preview */}
            <div className="flex items-center justify-center py-2 md:col-span-5">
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
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={saving || uploadingFiles} onClick={handleSubmit}>
            {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {saving ? "Saving…" : "Save Snippet"}
          </Button>
        </div>
      </div>
    </div>
  );
}
