import { useState } from "react";
import { Link } from "react-router-dom";
import { Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import catalog from "@/lib/auditCatalog";
import { actorView, diffRows, entryLinks, formatAuditTime, moduleLabel } from "@/lib/auditLogModel";
import { actionLook, moduleIcon, AVATAR_TONE } from "./auditIcons";
import { t as translate } from "@/i18n";
import { useTranslation } from "@/i18n/react";

/** Everything about one audit entry: who, what, when, where from, field-level before / after, links, raw JSON. */
export default function AuditLogDrawer({ entry, timeZone, onClose }) {
  return (
    <Sheet open={Boolean(entry)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 border-line bg-surface-1 p-0 text-ink sm:max-w-xl">
        {entry && <DrawerBody entry={entry} timeZone={timeZone} />}
      </SheetContent>
    </Sheet>
  );
}

function copy(text) {
  try {
    navigator.clipboard?.writeText(String(text));
    toast.success(translate("audit:logs.drawer.copied"));
  } catch {
    /* clipboard not available */
  }
}

function Row({ label, children }) {
  return (
    <div className="grid grid-cols-[120px_minmax(0,1fr)] gap-3 py-1.5">
      <dt className="text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

function DrawerBody({ entry, timeZone }) {
  const { t } = useTranslation("audit");
  const [showRaw, setShowRaw] = useState(false);
  const when = formatAuditTime(entry.created_at, timeZone);
  const who = actorView(entry.actor);
  const look = actionLook(entry.action_kind);
  const ActionIcon = look.icon;
  const ModuleIcon = moduleIcon(entry.module);
  const rows = diffRows(entry.changes, timeZone);
  const links = entryLinks(entry);
  return (
    <>
      <div className="border-b border-line px-5 pb-4 pt-5 pr-12">
        <p className={cn("flex items-center gap-1.5 text-[12.5px] font-medium", look.className)}>
          <ActionIcon aria-hidden="true" className="h-3.5 w-3.5" /> {entry.action_label}
        </p>
        <SheetTitle className="mt-1.5 text-[16px] font-semibold leading-6 text-ink">{entry.document_name || entry.document_id || entry.action_label}</SheetTitle>
        <SheetDescription className="mt-0.5 text-[12.5px] text-ink-3">{entry.summary || t("logs.drawer.no_summary")}</SheetDescription>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        <dl className="divide-y divide-line text-[12.5px]">
          <Row label={t("logs.drawer.module")}><span className="inline-flex items-center gap-1.5"><ModuleIcon aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />{moduleLabel(catalog, entry.module)}</span></Row>
          <Row label={t("logs.drawer.action")}><span>{entry.action_label}</span> <span className="font-mono text-[11.5px] text-ink-4">{entry.action}</span></Row>
          {entry.document_id && (
            <Row label={t("logs.drawer.document_id")}>
              <span className="inline-flex items-center gap-1.5 font-mono text-[12px]">
                {entry.document_id}
                <button type="button" aria-label={t("logs.drawer.copy_document_id")} onClick={() => copy(entry.document_id)} className="rounded p-0.5 text-ink-4 hover:bg-surface-3 hover:text-ink"><Copy aria-hidden="true" className="h-3 w-3" /></button>
              </span>
            </Row>
          )}
          <Row label={t("logs.drawer.done_by")}>
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className={cn("grid h-7 w-7 shrink-0 place-items-center rounded-full text-[10.5px] font-semibold", AVATAR_TONE[who.kind] || AVATAR_TONE.system)}>{who.initials}</span>
              <span className="min-w-0">
                <span className="block truncate">{who.name}</span>
                <span className="block truncate text-[11.5px] text-ink-3">{who.subtitle}{who.email && who.email !== who.name ? ` · ${who.email}` : ""}{entry.actor?.role ? ` · ${entry.actor.role.replace(/_/g, " ")}` : ""}</span>
              </span>
            </span>
            {entry.actor?.impersonated && <p className="mt-1 text-[11.5px] text-amber-300">{t("logs.drawer.impersonated")}</p>}
          </Row>
          <Row label={t("logs.drawer.date_time")}><span className="tabular-nums">{when.full || "—"}</span><span className="block font-mono text-[11px] text-ink-4">{entry.created_at}</span></Row>
          {entry.sub_account_id && <Row label={t("logs.drawer.sub_account")}><span className="font-mono text-[12px]">{entry.sub_account_id}</span></Row>}
          {entry.request?.ip && <Row label={t("logs.drawer.ip_address")}><span className="font-mono text-[12px]">{entry.request.ip}</span></Row>}
          {entry.request?.user_agent && <Row label={t("logs.drawer.browser")}><span className="text-[12px] text-ink-2">{entry.request.user_agent}</span></Row>}
        </dl>

        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-ink">{t("logs.drawer.changes")} {rows.length > 0 && <span className="font-normal tabular-nums text-ink-3">({rows.length})</span>}</h3>
          {rows.length === 0 ? (
            <p className="text-[12.5px] text-ink-3">{t("logs.drawer.no_changes")}</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full text-left text-[12px]" aria-label={t("logs.drawer.changes")}>
                <thead className="bg-surface-2 text-ink-3">
                  <tr>
                    <th scope="col" className="px-3 py-1.5 font-medium">{t("logs.drawer.field")}</th>
                    <th scope="col" className="px-3 py-1.5 font-medium">{t("logs.drawer.before")}</th>
                    <th scope="col" className="px-3 py-1.5 font-medium">{t("logs.drawer.after")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.map((r) => (
                    <tr key={r.field} className="align-top">
                      <td className="px-3 py-1.5 text-ink-2">{r.label}</td>
                      <td className={cn("px-3 py-1.5 break-words", r.kind === "added" ? "text-ink-4" : "text-red-300/90")}>{r.before}</td>
                      <td className={cn("px-3 py-1.5 break-words", r.kind === "removed" ? "text-ink-4" : "text-emerald-300")}>
                        {r.after}
                        {(r.added?.length > 0 || r.removed?.length > 0) && (
                          <span className="mt-1 flex flex-wrap gap-1">
                            {r.added?.map((v) => <span key={`a-${v}`} className="rounded bg-emerald-500/10 px-1.5 text-[11px] text-emerald-300">+ {v}</span>)}
                            {r.removed?.map((v) => <span key={`r-${v}`} className="rounded bg-red-500/10 px-1.5 text-[11px] text-red-300">- {v}</span>)}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {links.length > 0 && (
          <section className="flex flex-wrap gap-2">
            {links.map((l) => (
              <Link key={l.label} to={l.to} className="inline-flex items-center gap-1.5 rounded-md border border-line-2 px-2.5 py-1 text-[12.5px] text-blue-400 hover:bg-surface-2">
                <ExternalLink aria-hidden="true" className="h-3 w-3" /> {l.label}
              </Link>
            ))}
          </section>
        )}

        <section>
          <button type="button" onClick={() => setShowRaw((v) => !v)} className="text-[12.5px] font-medium text-ink-3 hover:text-ink" aria-expanded={showRaw}>
            {showRaw ? t("logs.drawer.hide_raw") : t("logs.drawer.show_raw")}
          </button>
          {showRaw && (
            <pre className="mt-2 max-h-80 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-[11px] leading-4 text-ink-2">{JSON.stringify(entry, null, 2)}</pre>
          )}
        </section>
      </div>
    </>
  );
}
