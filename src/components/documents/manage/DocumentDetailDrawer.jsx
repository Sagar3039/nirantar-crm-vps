/**
 * Detail panel of a sent document: recipients with their status and times, the audit trail (DocumentEvent, live),
 * payment status, and the actions (remind, copy signing link, download PDF, view the signed copy, void...).
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import {
  BellRing, Link2, Download, Eye, Ban, Copy, FilePlus2, Trash2, Send, CheckCircle2, XCircle, Clock, Mail,
  MessageSquare, CreditCard, ExternalLink, PenLine, FileText, Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import { RowMenu } from "@/components/automation/list/ListUi";
import { canSignNow } from "../documentModel";
import {
  isDraft, isWaiting, canDeleteDocument, canVoidDocument, documentValue, formatMoney, describeEvent, EVENT_TONE,
  flattenFieldValues, toMillis, statusOf, recipientDelivery, recipientDisplayStatus,
} from "./manageModel";
import { useDocumentEvents } from "./documentsData";
import { remindAction, copyLinkAction, downloadAction, voidAction, deleteAction, duplicateAction, saveAsTemplateAction } from "./documentActions";
import { DocStatusPill, RecipientStatusPill, RoleDot, fmtDate, fmtDateTime, fmtRelative, KIND_LABEL, PreviewDialog } from "./ui";

const EVENT_ICON = {
  created: FileText, sent: Send, viewed: Eye, signed: PenLine, declined: XCircle, completed: CheckCircle2, voided: Ban,
  expired: Clock, reminder: BellRing, resent: Send, downloaded: Download, paid: CreditCard,
};
// Documents are read-only only for viewers (anyone else who can see them can edit them).
const LOCK_REASON = "Viewers can look but not change anything.";
const TONE_TEXT = { neutral: "text-ink-3", blue: "text-blue-300", green: "text-emerald-300", amber: "text-amber-300", red: "text-red-300" };

export default function DocumentDetailDrawer({
  open, onOpenChange, accountId, doc, contactName = "", canEdit = false, uid = null, onOpenEditor, onCreated, onSend,
}) {
  const { events, loading, error } = useDocumentEvents(accountId, open ? doc?.id : null);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(null);

  const recipients = useMemo(() => [...(doc?.recipients || [])].sort((a, b) => (a.order || 0) - (b.order || 0)), [doc?.recipients]);
  const byId = useMemo(() => Object.fromEntries(recipients.map((r) => [r.id, r])), [recipients]);
  const roleById = useMemo(() => Object.fromEntries((doc?.roles || []).map((r) => [r.id, r])), [doc?.roles]);

  if (!doc) return null;
  const status = statusOf(doc);
  const waiting = isWaiting(doc);
  const value = documentValue(doc);
  const paid = doc.payment?.status === "paid" || Boolean(doc.payment?.paid_at) || events.some((e) => e.type === "paid");
  // Hosted invoice page (/pay/invoice/<token>) once the server created the invoice at completion.
  const payUrl = doc.payment?.invoice_token
    ? `${String(doc.signing_origin || window.location.origin).replace(/\/+$/, "")}/pay/invoice/${doc.payment.invoice_token}`
    : doc.payment?.pay_url || null;
  const run = async (key, fn) => { setBusy(key); try { await fn(); } finally { setBusy(null); } };

  const menu = [
    { label: "Copy signing link", icon: Link2, hidden: !waiting || !canEdit, onSelect: () => run("link", () => copyLinkAction({ accountId, doc }).then((r) => { if (r === "pick") { toast.info("Several people can sign now. Use Copy link next to the person."); document.getElementById("doc-recipients")?.focus(); } })) },
    { label: "Duplicate", icon: Copy, hidden: !canEdit, onSelect: () => run("dup", async () => { const id = await duplicateAction({ doc, uid }); if (id) onCreated?.(id); }) },
    { label: "Save as template", icon: FilePlus2, hidden: !canEdit, onSelect: () => run("tpl", () => saveAsTemplateAction({ doc, uid })) },
    { separator: true, hidden: !canVoidDocument(doc) && !canDeleteDocument(doc) },
    { label: "Void", icon: Ban, danger: true, hidden: !canVoidDocument(doc), locked: !canEdit && "Void documents", onSelect: () => run("void", () => voidAction({ accountId, doc })) },
    { label: "Delete", icon: Trash2, danger: true, hidden: !canDeleteDocument(doc), locked: !canEdit && "Delete documents", onSelect: () => run("del", async () => { if (await deleteAction({ doc })) onOpenChange?.(false); }) },
  ];

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-xl">
          {/* header */}
          <div className="border-b border-line px-5 pb-4 pt-5 pr-12">
            <div className="flex flex-wrap items-center gap-2">
              <DocStatusPill status={status} />
              <span className="text-[12px] text-ink-3">{KIND_LABEL[doc.kind] || "Document"}</span>
            </div>
            <SheetTitle className="mt-2 break-words text-[17px] font-semibold leading-6 text-ink">{doc.name || "Untitled document"}</SheetTitle>
            <SheetDescription className="mt-1 text-[12.5px] text-ink-3">
              {[contactName && `For ${contactName}`, value.hasPricing && formatMoney(value.total, value.currency), toMillis(doc.sent_at) ? `Sent ${fmtDate(doc.sent_at)}` : `Created ${fmtDate(doc.created_at)}`].filter(Boolean).join(" · ")}
            </SheetDescription>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {isDraft(doc) && (canEdit ? (
                <Button size="sm" onClick={() => onSend?.(doc)}><Send aria-hidden="true" /> Send</Button>
              ) : (
                <LockedButton variant="default" size="sm" icon={Send} label="Send documents" requestKey="payments" accountId={accountId} reason={LOCK_REASON}>Send</LockedButton>
              ))}
              {waiting && (canEdit ? (
                <Button size="sm" variant="outline" disabled={busy === "remind"} onClick={() => run("remind", () => remindAction({ accountId, doc }))}>
                  <BellRing aria-hidden="true" /> Remind
                </Button>
              ) : (
                <LockedButton size="sm" icon={BellRing} label="Send reminders" requestKey="payments" accountId={accountId} reason={LOCK_REASON}>Remind</LockedButton>
              ))}
              <Button size="sm" variant="outline" onClick={() => setPreview(true)}>
                <Eye aria-hidden="true" /> {status === "completed" ? "Signed copy" : "View"}
              </Button>
              <Button size="sm" variant="outline" disabled={busy === "pdf"} onClick={() => run("pdf", () => downloadAction({ accountId, doc }))}>
                <Download aria-hidden="true" /> PDF
              </Button>
              {isDraft(doc) && canEdit && (
                <Button size="sm" variant="ghost" onClick={() => onOpenEditor?.(doc)}><Pencil aria-hidden="true" /> Edit</Button>
              )}
              {!isDraft(doc) && (
                <Button size="sm" variant="ghost" onClick={() => onOpenEditor?.(doc)}><FileText aria-hidden="true" /> Open</Button>
              )}
              {menu.some((m) => !m.hidden && !m.separator) && <div className="ml-auto"><RowMenu label="More actions" items={menu} /></div>}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
            {/* outcome banners */}
            {status === "declined" && (
              <Banner tone="red" icon={XCircle} title={`Declined${doc.declined_at ? ` on ${fmtDate(doc.declined_at)}` : ""}`}>
                {doc.decline_reason ? `Reason: ${doc.decline_reason}` : "No reason was given."}
              </Banner>
            )}
            {status === "voided" && (
              <Banner tone="neutral" icon={Ban} title={`Voided${doc.voided_at ? ` on ${fmtDate(doc.voided_at)}` : ""}`}>
                {doc.void_reason ? `Reason: ${doc.void_reason}` : "No reason was given."}
              </Banner>
            )}
            {status === "expired" && (
              <Banner tone="amber" icon={Clock} title="Expired">
                The signing link stopped working{doc.expires_at ? ` on ${fmtDate(doc.expires_at)}` : ""}. Duplicate it to send a fresh copy.
              </Banner>
            )}
            {status === "completed" && (
              <Banner tone="green" icon={CheckCircle2} title={`Completed${doc.completed_at ? ` on ${fmtDate(doc.completed_at)}` : ""}`}>
                Everyone has signed. Download the PDF for the signed copy with its certificate.
              </Banner>
            )}

            {/* recipients */}
            <section aria-labelledby="doc-recipients-h">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 id="doc-recipients-h" className="text-[13px] font-semibold text-ink">Recipients</h3>
                <span className="text-[12px] text-ink-3">{doc.signing_order === "sequential" ? "Sign one after another" : "Sign in any order"}</span>
              </div>
              <ul id="doc-recipients" tabIndex={-1} className="divide-y divide-line rounded-xl border border-line focus:outline-none">
                {recipients.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-ink-3">No recipients yet.</li>}
                {recipients.map((r) => {
                  const role = roleById[r.role_id];
                  const pending = waiting && r.status !== "signed" && r.status !== "declined";
                  const turn = pending && canSignNow(doc, r.id);
                  return (
                    <li key={r.id} className="px-4 py-3">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="flex items-center gap-2 text-[13px] font-medium text-ink">
                            {doc.signing_order === "sequential" && <span className="text-[11.5px] tabular-nums text-ink-4">{r.order}.</span>}
                            <RoleDot color={role?.color} />
                            <span className="truncate">{r.name || "Unnamed"}</span>
                            <span className="text-[12px] font-normal text-ink-3">{role?.label || r.role_id}</span>
                          </p>
                          <p className="mt-0.5 flex items-center gap-1.5 truncate text-[12px] text-ink-3">
                            {r.channel === "sms" ? <MessageSquare aria-hidden="true" className="h-3 w-3" /> : <Mail aria-hidden="true" className="h-3 w-3" />}
                            {[r.channel !== "sms" && r.email, r.channel !== "email" && r.phone].filter(Boolean).join(" · ") || "No contact details"}
                          </p>
                        </div>
                        <RecipientStatusPill status={recipientDisplayStatus(r)} />
                      </div>
                      {recipientDelivery(r).undelivered && (
                        <p role="status" className="mt-1.5 text-[12px] leading-5 text-red-300">
                          {recipientDelivery(r).reason} Fix it and press Remind, or copy the link and send it another way.
                        </p>
                      )}
                      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-ink-3">
                        {r.sent_at && <Stamp label={recipientDelivery(r).undelivered ? "Last tried" : "Sent"} at={recipientDelivery(r).at || r.sent_at} />}
                        {r.viewed_at && <Stamp label="Viewed" at={r.viewed_at} />}
                        {r.signed_at && <Stamp label="Signed" at={r.signed_at} />}
                        {r.declined_at && <Stamp label="Declined" at={r.declined_at} />}
                        {pending && !turn && <div><dt className="sr-only">Turn</dt><dd>Waiting for earlier signers</dd></div>}
                      </dl>
                      {pending && canEdit && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-[12.5px]" onClick={() => run(`link-${r.id}`, () => copyLinkAction({ accountId, doc, recipient: r }))} disabled={busy === `link-${r.id}`}>
                            <Link2 aria-hidden="true" /> Copy link
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-[12.5px]" disabled={!turn || busy === `remind-${r.id}`} title={turn ? undefined : "They get the document when the earlier signers have signed."} onClick={() => run(`remind-${r.id}`, () => remindAction({ accountId, doc, recipient: r }))}>
                            <BellRing aria-hidden="true" /> Remind
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {waiting && (
                <p className="mt-2 text-[12px] text-ink-3">
                  {doc.reminders?.enabled ? `Automatic reminders every ${doc.reminders.every_days} day${doc.reminders.every_days === 1 ? "" : "s"} (${Number(doc.reminder_count) || 0} of ${doc.reminders.max} sent).` : "Automatic reminders are off."}
                  {doc.expires_at ? ` Expires ${fmtDate(doc.expires_at)}.` : ""}
                </p>
              )}
            </section>

            {/* payment */}
            {doc.payment?.enabled && (
              <section aria-labelledby="doc-payment-h" className="rounded-xl border border-line p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="doc-payment-h" className="flex items-center gap-2 text-[13px] font-semibold text-ink"><CreditCard aria-hidden="true" className="h-4 w-4 text-ink-3" /> Payment after signing</h3>
                  <StatusPill tone={paid ? "green" : doc.payment.invoice_id ? "amber" : "neutral"}>{paid ? "Paid" : doc.payment.invoice_id ? "Waiting for payment" : "After signing"}</StatusPill>
                </div>
                <p className="mt-1 text-[13px] text-ink-2">{formatMoney(value.total, doc.payment.currency || value.currency)}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {doc.payment.invoice_id && (
                    <Button asChild size="sm" variant="outline"><Link to={`/account/${accountId}/payments?tab=invoices`}><FileText aria-hidden="true" /> {doc.payment.invoice_number ? `Invoice ${doc.payment.invoice_number}` : "Invoices"}</Link></Button>
                  )}
                  {payUrl && !paid && (
                    <Button asChild size="sm" variant="ghost"><a href={payUrl} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" /> Payment page</a></Button>
                  )}
                </div>
                {!doc.payment.invoice_id && !paid && (
                  <p className="mt-1 text-[12px] text-ink-3">{doc.payment_error ? `The invoice couldn't be created: ${doc.payment_error}` : "An invoice is created when the last person signs."}</p>
                )}
              </section>
            )}

            {/* activity */}
            <section aria-labelledby="doc-activity-h">
              <h3 id="doc-activity-h" className="mb-2 text-[13px] font-semibold text-ink">Activity</h3>
              {loading ? (
                <div className="space-y-3" aria-busy="true" aria-label="Loading activity">
                  {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-2" />)}
                </div>
              ) : error ? (
                <p className="text-[13px] text-ink-3">The activity couldn't be loaded. Close and reopen to try again.</p>
              ) : events.length === 0 ? (
                <p className="text-[13px] text-ink-3">No activity yet.</p>
              ) : (
                <ol className="relative space-y-4 border-l border-line pl-5">
                  {events.map((ev) => {
                    const d = describeEvent(ev, byId);
                    const Icon = EVENT_ICON[d.type] || Clock;
                    return (
                      <li key={ev.id} className="relative">
                        <span aria-hidden="true" className={cn("absolute -left-[29px] grid h-[18px] w-[18px] place-items-center rounded-full border border-line bg-surface-1", TONE_TEXT[EVENT_TONE[d.type]])}>
                          <Icon className="h-2.5 w-2.5" />
                        </span>
                        <p className="text-[13px] text-ink">
                          <span className="font-medium">{d.title}</span>
                          {d.who ? <span className="text-ink-2"> · {d.who}</span> : null}
                        </p>
                        {(d.detail || d.device) && (
                          <p className="mt-0.5 break-words text-[12px] text-ink-3">{[d.detail && (d.type === "declined" || d.type === "voided" ? `Reason: ${d.detail}` : d.detail), d.device && `on ${d.device}`].filter(Boolean).join(" · ")}</p>
                        )}
                        <p className="mt-0.5 text-[11.5px] text-ink-4" title={fmtDateTime(d.at)}>{fmtDateTime(d.at)}{d.at ? ` · ${fmtRelative(d.at)}` : ""}</p>
                      </li>
                    );
                  })}
                </ol>
              )}
              {status === "completed" && doc.final_hash ? (
                <p className="mt-4 break-all text-[11.5px] text-ink-4">Fingerprint of the signed copy (SHA-256): {doc.final_hash}</p>
              ) : null}
            </section>
          </div>
        </SheetContent>
      </Sheet>
      <PreviewDialog
        open={preview}
        onOpenChange={setPreview}
        title={status === "completed" ? `${doc.name || "Document"} (signed copy)` : doc.name || "Document"}
        doc={doc}
        values={flattenFieldValues(doc.field_values)}
      />
    </>
  );
}

function Stamp({ label, at }) {
  return (
    <div className="flex gap-1">
      <dt>{label}</dt>
      <dd className="tabular-nums text-ink-2" title={fmtDateTime(at)}>{fmtRelative(at)}</dd>
    </div>
  );
}

function Banner({ tone, icon: Icon, title, children }) {
  const tones = {
    red: "border-red-500/25 bg-red-500/10 text-red-200",
    amber: "border-amber-500/25 bg-amber-500/10 text-amber-200",
    green: "border-emerald-500/25 bg-emerald-500/10 text-emerald-200",
    neutral: "border-line-2 bg-surface-2 text-ink-2",
  };
  return (
    <div className={cn("flex gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px]", tones[tone])}>
      <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 break-words opacity-90">{children}</p>
      </div>
    </div>
  );
}
