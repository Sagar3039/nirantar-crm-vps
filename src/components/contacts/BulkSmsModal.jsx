import { useState, useEffect, useMemo, useRef } from "react";
import { useParams } from "react-router-dom";
import {
  MessageSquare, X, Send, Phone, AlertCircle, CheckCircle2,
  Users, Sparkles, Loader2, Eye, EyeOff
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { functions, db } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { collection, query, where, getDocs } from "firebase/firestore";
import { sendSmsMessage } from "@/lib/smsService";
import { renderTemplate } from "@/lib/templateRender";

const MERGE_TAGS = [
  { label: "First Name", tag: "first_name" },
  { label: "Last Name", tag: "last_name" },
  { label: "Full Name", tag: "full_name" },
  { label: "Email", tag: "email" },
  { label: "Phone", tag: "phone" },
  { label: "Company", tag: "company" },
  { label: "Job Title", tag: "job_title" },
];

export default function BulkSmsModal({
  open,
  onClose,
  selectedContacts = [],
  accountId: propAccountId,
  onComplete,
}) {
  const { accountId: urlAccountId } = useParams();
  const accountId = useMemo(() => {
    return (
      propAccountId ||
      urlAccountId ||
      selectedContacts.find((c) => c?.sub_account_id || c?.subAccountId)?.sub_account_id ||
      selectedContacts.find((c) => c?.sub_account_id || c?.subAccountId)?.subAccountId ||
      localStorage.getItem("nirantar_last_active_account") ||
      localStorage.getItem("currentAccountId") ||
      ""
    );
  }, [propAccountId, urlAccountId, selectedContacts]);

  const [message, setMessage] = useState("");
  const [templates, setTemplates] = useState([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [senderNumber, setSenderNumber] = useState("");
  const [availableNumbers, setAvailableNumbers] = useState([]);
  const [loadingNumbers, setLoadingNumbers] = useState(false);
  const [sending, setSending] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [showPreview, setShowPreview] = useState(false);
  const textareaRef = useRef(null);

  // Filter contacts that have a phone number
  const validContacts = useMemo(() => {
    return selectedContacts.filter((c) => Boolean(c?.phone && String(c.phone).trim().length >= 7));
  }, [selectedContacts]);

  const skippedCount = selectedContacts.length - validContacts.length;

  // Load Twilio numbers and SMS templates / snippets on modal open
  useEffect(() => {
    if (!open) return;

    let isMounted = true;
    setLoadingNumbers(true);
    setLoadingTemplates(true);

    if (accountId) {
      httpsCallable(functions, "getTwilioNumbers")({ accountId })
        .then((res) => {
          if (!isMounted) return;
          const data = res?.data || {};
          const nums = data.all || [];
          setAvailableNumbers(nums);
          const def = data.defaultNumber || nums[0]?.phone_number || "";
          setSenderNumber(def);
        })
        .catch((err) => {
          console.warn("Could not load Twilio numbers for modal:", err);
        })
        .finally(() => {
          if (isMounted) setLoadingNumbers(false);
        });
    } else {
      setLoadingNumbers(false);
    }

    const qSnippet = accountId
      ? query(collection(db, "Snippet"), where("sub_account_id", "==", accountId))
      : query(collection(db, "Snippet"));

    const qSms = accountId
      ? query(collection(db, "SmsTemplate"), where("sub_account_id", "==", accountId))
      : query(collection(db, "SmsTemplate"));

    Promise.all([
      getDocs(qSnippet).catch(() => ({ docs: [] })),
      getDocs(qSms).catch(() => ({ docs: [] })),
    ])
      .then(([snipSnap, smsSnap]) => {
        if (!isMounted) return;
        const snipList = snipSnap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .filter((s) => s.type !== "email");
        const smsList = smsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

        const map = new Map();
        smsList.forEach((t) => map.set(t.id, t));
        snipList.forEach((t) => map.set(t.id, t));
        const list = Array.from(map.values());
        list.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
        setTemplates(list);
      })
      .catch((err) => {
        console.warn("Could not load SMS templates / snippets for modal:", err);
      })
      .finally(() => {
        if (isMounted) setLoadingTemplates(false);
      });

    return () => {
      isMounted = false;
    };
  }, [open, accountId]);

  const handleSelectTemplate = (id) => {
    setSelectedTemplateId(id);
    if (!id) return;
    const tpl = templates.find((t) => t.id === id);
    if (tpl) {
      setMessage(tpl.body || "");
      toast.info(`Loaded snippet/template "${tpl.name}"`);
    }
  };

  // Insert personalization tag at current cursor
  const insertTag = (tag) => {
    const el = textareaRef.current;
    if (!el) {
      setMessage((prev) => prev + `{{${tag}}}`);
      return;
    }
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const text = el.value || "";
    const tagText = `{{${tag}}}`;
    const next = text.slice(0, start) + tagText + text.slice(end);
    setMessage(next);
    setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + tagText.length, start + tagText.length);
    }, 0);
  };

  // Preview personalized message for the first recipient
  const previewSample = useMemo(() => {
    const target = validContacts[0] || selectedContacts[0] || {};
    return {
      name: `${target.first_name || ""} ${target.last_name || ""}`.trim() || target.phone || "Sample Contact",
      phone: target.phone || "No phone",
      text: renderTemplate(message, target) || "(Empty message)",
    };
  }, [message, validContacts, selectedContacts]);

  // Character count & segment calculation
  const charCount = message.length;
  const segments = charCount === 0 ? 0 : charCount <= 160 ? 1 : Math.ceil(charCount / 153);

  // Send action
  const handleSend = async () => {
    if (!message.trim()) {
      toast.error("Please enter a message to broadcast.");
      return;
    }
    if (!validContacts.length) {
      toast.error("None of the selected contacts have a valid phone number.");
      return;
    }

    setSending(true);
    setProgress({ current: 0, total: validContacts.length });
    let sentCount = 0;
    let failedCount = 0;

    for (let i = 0; i < validContacts.length; i++) {
      const c = validContacts[i];
      setProgress({ current: i + 1, total: validContacts.length });

      const personalized = renderTemplate(message, c).trim();

      try {
        await sendSmsMessage({
          accountId,
          to: c.phone,
          from: senderNumber || undefined,
          message: personalized,
          contactId: c.id,
        });
        sentCount++;
      } catch (err) {
        console.error(`Failed to send SMS to ${c.phone}:`, err);
        failedCount++;
      }
    }

    setSending(false);
    if (sentCount > 0) {
      toast.success(
        `Successfully sent SMS broadcast to ${sentCount} contact${sentCount > 1 ? "s" : ""}!`,
        { duration: 5000 }
      );
      if (failedCount > 0) {
        toast.warning(`${failedCount} message${failedCount > 1 ? "s" : ""} could not be delivered.`);
      }
      onComplete?.();
      onClose();
    } else {
      toast.error("Failed to send broadcast. Check your Twilio sender number and account status.");
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
      <div className="bg-white rounded-2xl w-full max-w-xl shadow-2xl border border-border flex flex-col max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-slate-50 flex-shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600 flex-shrink-0">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-foreground">Send Bulk SMS</h2>
              <p className="text-xs text-muted-foreground">
                Broadcast an SMS message to {selectedContacts.length} selected contact{selectedContacts.length > 1 ? "s" : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-slate-200 transition-colors disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* Recipient summary cards */}
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 bg-slate-50 border border-border rounded-xl">
              <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-blue-600" /> Selected
              </span>
              <p className="text-lg font-bold text-foreground mt-0.5">
                {selectedContacts.length} <span className="text-xs font-normal text-muted-foreground">contact{selectedContacts.length > 1 ? "s" : ""}</span>
              </p>
            </div>
            <div className="p-3 bg-blue-50/60 border border-blue-100 rounded-xl">
              <span className="text-[11px] font-semibold text-blue-700 uppercase tracking-wide flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-blue-600" /> Valid Phone
              </span>
              <p className="text-lg font-bold text-blue-900 mt-0.5">
                {validContacts.length} <span className="text-xs font-normal text-blue-700">receivable</span>
              </p>
            </div>
          </div>

          {/* Warning banner if any contacts lack phone numbers */}
          {skippedCount > 0 && (
            <div className="flex items-start gap-2.5 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
              <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {skippedCount} contact{skippedCount > 1 ? "s do" : " does"} not have a phone number.
                </p>
                <p className="text-[11px] text-amber-700 mt-0.5">
                  Only the {validContacts.length} contact{validContacts.length > 1 ? "s" : ""} with a phone number will receive this broadcast.
                </p>
              </div>
            </div>
          )}

          {/* Sender Phone Number Picker */}
          <div>
            <Label className="text-xs font-semibold text-foreground flex items-center justify-between mb-1.5">
              <span>Send From (Caller ID / Twilio Number)</span>
              {loadingNumbers && <Loader2 className="w-3 h-3 animate-spin text-muted-foreground" />}
            </Label>
            {availableNumbers.length > 0 ? (
              <select
                value={senderNumber}
                onChange={(e) => setSenderNumber(e.target.value)}
                disabled={sending}
                className="w-full border border-input rounded-xl px-3 py-2 text-xs font-mono bg-white outline-none focus:ring-1 focus:ring-primary"
              >
                {availableNumbers.map((n) => {
                  const numStr = n.phone_number || n.phoneNumber;
                  const friendly = n.friendly_name || n.friendlyName || numStr;
                  return (
                    <option key={numStr} value={numStr}>
                      {friendly} {friendly !== numStr ? `(${numStr})` : ""}
                    </option>
                  );
                })}
              </select>
            ) : (
              <div className="p-3 rounded-xl border border-dashed border-border bg-slate-50 text-xs text-muted-foreground flex items-center justify-between">
                <span>{loadingNumbers ? "Loading sender numbers..." : "Using account default Twilio sender number"}</span>
                <span className="font-mono text-[11px] font-semibold text-foreground">{senderNumber || "Default"}</span>
              </div>
            )}
          </div>

          {/* Template Selector */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-600" /> Use Saved Snippet / Template
              </Label>
              <div className="flex items-center gap-2">
                {loadingTemplates && (
                  <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin text-primary" /> Loading snippets...
                  </span>
                )}
                {selectedTemplateId && (
                  <button
                    type="button"
                    onClick={() => setSelectedTemplateId("")}
                    className="text-[11px] text-muted-foreground hover:text-foreground font-medium"
                  >
                    Clear Selection
                  </button>
                )}
              </div>
            </div>
            <select
              value={selectedTemplateId}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              disabled={sending}
              className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-white text-foreground outline-none focus:ring-1 focus:ring-primary font-medium"
            >
              <option value="">-- Choose a Snippet / Template (Optional) --</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          {/* Message Composer */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold text-foreground">Message Content</Label>
              <button
                type="button"
                onClick={() => setShowPreview(!showPreview)}
                className="text-[11px] text-blue-600 hover:text-blue-700 font-medium flex items-center gap-1"
              >
                {showPreview ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {showPreview ? "Edit Message" : "Live Preview"}
              </button>
            </div>

            {showPreview ? (
              <div className="border border-border rounded-xl p-4 bg-slate-50 space-y-2">
                <div className="flex items-center justify-between text-[10px] text-muted-foreground border-b border-border/60 pb-1.5">
                  <span className="font-medium">Previewing for: <strong>{previewSample.name}</strong></span>
                  <span className="font-mono">{previewSample.phone}</span>
                </div>
                <div className="p-3 bg-white rounded-lg border border-border/80 text-xs text-foreground whitespace-pre-wrap leading-relaxed shadow-xs">
                  {previewSample.text || <span className="text-muted-foreground italic">Message is empty...</span>}
                </div>
              </div>
            ) : (
              <Textarea
                ref={textareaRef}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                disabled={sending}
                rows={5}
                placeholder="Type your SMS message here... You can use personal tags like {{first_name}} below."
                className="rounded-xl text-xs resize-none focus:ring-1 focus:ring-primary leading-relaxed"
              />
            )}

            {/* Personalization Tags */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
                <Sparkles className="w-3 h-3 text-blue-600" /> Insert tag:
              </span>
              {MERGE_TAGS.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => insertTag(t.tag)}
                  disabled={sending}
                  className="px-2 py-0.5 rounded-md text-[10px] font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors border border-border"
                >
                  +{t.label}
                </button>
              ))}
            </div>

            {/* Character & segment meter */}
            <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-1">
              <span>
                {charCount} character{charCount !== 1 ? "s" : ""}
              </span>
              <span>
                {segments} segment{segments !== 1 ? "s" : ""} {segments > 1 ? "(153 chars/segment)" : "(up to 160 chars)"}
              </span>
            </div>
          </div>

          {/* Sending Progress */}
          {sending && (
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-blue-900">
                <span className="flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  Broadcasting SMS...
                </span>
                <span>
                  {progress.current} of {progress.total}
                </span>
              </div>
              <div className="w-full bg-blue-200 rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-1.5 transition-all duration-200"
                  style={{ width: `${(progress.current / Math.max(progress.total, 1)) * 100}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3.5 border-t border-border bg-slate-50 flex-shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="px-4 py-2 text-xs font-semibold border border-border rounded-xl hover:bg-white transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <Button
            type="button"
            onClick={handleSend}
            disabled={sending || !message.trim() || validContacts.length === 0}
            className="rounded-xl text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold px-5"
          >
            {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            {sending ? `Sending (${progress.current}/${progress.total})...` : `Send to ${validContacts.length} Contact${validContacts.length > 1 ? "s" : ""}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
