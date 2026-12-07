/** Submissions table for one form: search, pagination, details, CSV export. */
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ChevronRight, Download, Inbox } from "lucide-react";
import { toast } from "sonner";
import * as sitesPg from "@/lib/sitesApi";
import { Button } from "@/components/ui/button";
import { EmptyState, Pagination, SearchInput, Section, Toolbar } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { allFields, formatAnswer, submissionsToRows, toCsv } from "./formModel";

const MAX = 2000;

async function loadSubmissions(accountId, formId) {
  const out = [];
  let cursor = null;
  do {
    const r = await sitesPg.formSubmissions(accountId, formId, { cursor, limit: 200 });
    out.push(...(r.submissions || []));
    cursor = r.nextCursor;
  } while (cursor && out.length < MAX);
  return out.slice(0, MAX);
}

export default function FormSubmissions({ accountId, form }) {
  const { t } = useTranslation("sites");
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [open, setOpen] = useState(null);

  useEffect(() => {
    let off = false;
    setRows(null);
    loadSubmissions(accountId, form.id)
      .then((r) => !off && setRows(r))
      .catch((err) => { console.error(err); if (!off) setError(err?.code === "permission-denied" ? "no_permission" : "load_failed"); });
    return () => { off = true; };
  }, [accountId, form.id]);

  const fields = allFields(form).filter((f) => f.type !== "hidden");
  const nameField = fields.find((f) => f.map_to === "full_name" || f.map_to === "first_name");
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!rows) return [];
    if (!q) return rows;
    return rows.filter((r) => JSON.stringify(r.answers || {}).toLowerCase().includes(q) || String(r.email || "").includes(q) || String(r.phone || "").includes(q));
  }, [rows, search]);
  const visible = filtered.slice((page - 1) * pageSize, page * pageSize);

  const exportCsv = () => {
    const csv = toCsv(submissionsToRows(form, filtered));
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(form.name || "form").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-submissions-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(t("submissions.exported", { count: filtered.length }));
  };

  return (
    <Section flush title={t("submissions.title")} description={rows ? (rows.length >= MAX ? t("submissions.count_capped", { shown: filtered.length, total: rows.length, max: MAX }) : t("submissions.count", { shown: filtered.length, total: rows.length })) : t("common:status.loading")}>
      <Toolbar className="border-t border-line px-5 py-3">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={t("submissions.search")} className="w-full max-w-xs" />
        <div className="ml-auto">
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={!filtered.length}><Download aria-hidden="true" />{t("submissions.export_csv")}</Button>
        </div>
      </Toolbar>
      {error ? (
        <p role="alert" className="border-t border-line px-5 py-6 text-[13px] text-red-400">{error === "no_permission" ? t("submissions.errors.no_permission") : t("submissions.errors.load_failed")}</p>
      ) : !rows ? (
        <ul className="divide-y divide-line border-t border-line">
          {[0, 1, 2, 3].map((i) => <li key={i} className="px-5 py-3.5"><div className="h-3 w-72 animate-pulse rounded bg-surface-3" /></li>)}
        </ul>
      ) : !filtered.length ? (
        <EmptyState className="border-t border-line" icon={Inbox} title={rows.length ? t("submissions.empty.no_match") : t("submissions.empty.title")} body={rows.length ? t("submissions.empty.no_match_body") : t("submissions.empty.body")} />
      ) : (
        <>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full min-w-[640px] text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] font-medium text-ink-3">
                  <th scope="col" className="w-8 py-2 pl-5" />
                  <th scope="col" className="py-2 pr-4 font-medium">{t("submissions.columns.submitted")}</th>
                  <th scope="col" className="py-2 pr-4 font-medium">{t("submissions.columns.name")}</th>
                  <th scope="col" className="py-2 pr-4 font-medium">{t("submissions.columns.email")}</th>
                  <th scope="col" className="py-2 pr-4 font-medium">{t("submissions.columns.phone")}</th>
                  <th scope="col" className="py-2 pr-5 font-medium">{t("submissions.columns.source")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((r) => {
                  const isOpen = open === r.id;
                  return (
                    <FragmentRow key={r.id}>
                      <tr className="transition-colors hover:bg-surface-2">
                        <td className="py-2.5 pl-5">
                          <button type="button" aria-expanded={isOpen} aria-label={isOpen ? t("submissions.hide_answers") : t("submissions.show_answers")} onClick={() => setOpen(isOpen ? null : r.id)} className="grid h-6 w-6 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-ink">
                            {isOpen ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : <ChevronRight aria-hidden="true" className="h-4 w-4" />}
                          </button>
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-4 tabular-nums text-ink-2">{formatDateTime(r.created_at) || "—"}</td>
                        <td className="py-2.5 pr-4 text-ink">
                          {r.contact_id ? (
                            <Link to={`/account/${accountId}/contacts/${r.contact_id}`} className="hover:text-blue-300 hover:underline">{formatAnswer(nameField ? r.answers?.[nameField.id] : "") || [r.contact_fields?.first_name, r.contact_fields?.last_name].filter(Boolean).join(" ") || t("submissions.view_contact")}</Link>
                          ) : formatAnswer(nameField ? r.answers?.[nameField.id] : "") || "—"}
                        </td>
                        <td className="py-2.5 pr-4 text-ink-2">{r.email || "—"}</td>
                        <td className="py-2.5 pr-4 text-ink-2">{r.phone || "—"}</td>
                        <td className="max-w-[220px] truncate py-2.5 pr-5 text-ink-3">{r.utm?.utm_source || (r.page?.url ? r.page.url.replace(/^https?:\/\//, "") : t("submissions.direct"))}</td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-surface-2">
                          <td />
                          <td colSpan={5} className="py-3 pr-5">
                            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                              {(r.answers_labelled || []).map((a) => (
                                <div key={a.field_id} className="min-w-0">
                                  <dt className="text-[12px] text-ink-3">{a.label}</dt>
                                  <dd className="whitespace-pre-line break-words text-ink-2">{formatAnswer(a.value) || "—"}</dd>
                                </div>
                              ))}
                              {Object.entries(r.utm || {}).map(([k, v]) => (
                                <div key={k}><dt className="font-mono text-[12px] text-ink-3">{k}</dt><dd className="text-ink-2">{v}</dd></div>
                              ))}
                              {r.page?.url ? <div className="sm:col-span-2"><dt className="text-[12px] text-ink-3">{t("submissions.page")}</dt><dd className="break-all text-ink-2">{r.page.url}</dd></div> : null}
                              {r.notification === "failed" ? <div className="sm:col-span-2 text-[12px] text-amber-300">{t("submissions.notification_failed")}</div> : null}
                            </dl>
                          </td>
                        </tr>
                      )}
                    </FragmentRow>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination page={page} pageSize={pageSize} total={filtered.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
        </>
      )}
    </Section>
  );
}

function FragmentRow({ children }) {
  return <>{children}</>;
}
