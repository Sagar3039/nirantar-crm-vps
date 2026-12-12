import { useEffect, useMemo, useState } from "react";
import { CornerDownRight, Plus, Pencil, Trash2, Eye } from "lucide-react";
import { vpsRequest } from "@/lib/vpsRecords";

// Redirects live on the VPS (GET/POST/PATCH/DELETE /v1/accounts/:a/url-redirects, sites module).
const redirectsPath = (accountId, id) => `/v1/accounts/${encodeURIComponent(accountId)}/url-redirects${id ? `/${encodeURIComponent(id)}` : ""}`;
import { Button } from "@/components/ui/button";
import { SkeletonTable } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput, Pagination } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";
import { useTranslation } from "@/i18n/react";

const REQUEST_KEY = "settings:domains";

const EMPTY = { domain: "", path: "/", target_url: "", code: 301, active: true };

/** "/old-page" style path: leading slash, no spaces, no query string. */
function normalizePath(p) {
  let v = String(p || "").trim();
  if (!v) return "/";
  if (!v.startsWith("/")) v = `/${v}`;
  return v.replace(/\s+/g, "-").replace(/\/{2,}/g, "/");
}

function normalizeDomain(d) {
  return String(d || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
}

function validate(form, t) {
  const errors = {};
  // Custom domains serve "/" and "/<page>" (see main.jsx CustomDomainSite), so only one-level paths can redirect.
  if (!/^\/[^/]*$/.test(form.path)) errors.path = t("redirects.errors.one_level");
  if (form.domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(normalizeDomain(form.domain))) errors.domain = t("redirects.errors.domain");
  try {
    const u = new URL(form.target_url);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error("bad");
  } catch {
    errors.target_url = t("redirects.errors.target");
  }
  return errors;
}

/**
 * URL redirects for this sub-account's sites and funnels, stored as UrlRedirect docs
 * ({ sub_account_id, agency_id, domain, path, target_url, code, active }). sitesPublic /page (functions/src/sites/api.js
 * findRedirect) answers a custom-domain request for that path with the redirect and PublicSitePage follows it.
 * Without `canEdit` (viewers) the list is read-only: "Add Redirect" stays visible but locked and a note offers
 * "Request edit access"; the per-row edit / delete buttons are left out.
 */
export default function UrlRedirects({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState(null); // { id?, ...form }
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const load = async () => {
    setLoading(true);
    try {
      const list = [...((await vpsRequest("GET", redirectsPath(accountId))).redirects || [])];
      list.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      setRows(list);
    } catch (err) {
      toast.error(errorText(err, t("redirects.load_failed")));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.domain, r.path, r.target_url].some((v) => String(v || "").toLowerCase().includes(q)));
  }, [rows, search]);
  const pageRows = filtered.slice((page - 1) * pageSize, page * pageSize);

  const submit = async () => {
    const form = { ...dialog, domain: normalizeDomain(dialog.domain), path: normalizePath(dialog.path), target_url: dialog.target_url.trim() };
    const errs = validate(form, t);
    const clash = rows.find((r) => r.id !== form.id && (r.domain || "") === form.domain && r.path === form.path);
    if (clash) errs.path = t("redirects.errors.clash");
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    const body = { domain: form.domain || "", path: form.path, target_url: form.target_url, code: Number(form.code) === 302 ? 302 : 301, active: form.active !== false };
    try {
      await vpsRequest(form.id ? "PATCH" : "POST", redirectsPath(accountId, form.id), { body });
      toast.success(form.id ? t("redirects.updated") : t("redirects.added"));
      setDialog(null);
      await load();
    } catch (err) {
      toast.error(errorText(err, t("redirects.save_failed")));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (r) => {
    try {
      await vpsRequest("PATCH", redirectsPath(accountId, r.id), { body: { active: !r.active } });
      setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, active: !r.active } : x)));
    } catch (err) {
      toast.error(errorText(err, t("redirects.toggle_failed")));
    }
  };

  const remove = async (r) => {
    const ok = await confirmAction({
      title: t("redirects.delete_title", { path: r.path }),
      description: t("redirects.delete_body"),
      confirmText: t("redirects.delete"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await vpsRequest("DELETE", redirectsPath(accountId, r.id));
      toast.success(t("redirects.deleted"));
      setRows((prev) => prev.filter((x) => x.id !== r.id));
    } catch (err) {
      toast.error(errorText(err, t("redirects.delete_failed")));
    }
  };

  const open = (r) => { setErrors({}); setDialog(r ? { ...EMPTY, ...r, domain: r.domain || "" } : { ...EMPTY }); };
  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: t("redirects.viewer_reason") };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">{t("redirects.view_only")}</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label={t("redirects.edit_label")}>
            {t("redirects.request_edit_access")}
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title={t("redirects.title")}
        description={t("redirects.description")}
        actions={canEdit
          ? <Button size="sm" onClick={() => open(null)}><Plus aria-hidden="true" />{t("redirects.add")}</Button>
          : <LockedButton variant="default" size="sm" icon={Plus} label={t("redirects.edit_label")} {...lockProps}>{t("redirects.add")}</LockedButton>}
      >
        {rows.length > 0 && (
          <Toolbar className="border-b border-line px-5 py-3">
            <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder={t("redirects.search")} className="w-full sm:w-64" />
          </Toolbar>
        )}
        {loading ? (
          <SkeletonTable rows={4} cols={4} label={t("common:status.loading")} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={CornerDownRight}
            title={rows.length ? t("redirects.empty_search_title") : t("redirects.empty_title")}
            body={rows.length ? t("redirects.empty_search_body") : t("redirects.empty_body")}
            action={!rows.length && (canEdit
              ? <Button size="sm" onClick={() => open(null)}>{t("redirects.add")}</Button>
              : <LockedButton variant="default" size="sm" label={t("redirects.edit_label")} {...lockProps}>{t("redirects.add")}</LockedButton>)}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">{t("redirects.col_from")}</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">{t("redirects.col_to")}</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">{t("redirects.col_type")}</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">{t("redirects.col_active")}</th>
                    <th scope="col" className="px-5 py-2.5"><span className="sr-only">{t("redirects.col_actions")}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => (
                    <tr key={r.id} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                      <td className="px-5 font-mono text-[12.5px] text-ink">
                        {r.domain ? `${r.domain}${r.path}` : r.path}
                        {!/^\/[^/]*$/.test(r.path || "") && <span className="ml-2 font-sans text-[11.5px] text-amber-300">{t("redirects.not_supported")}</span>}
                      </td>
                      <td className="max-w-[280px] truncate px-3 font-mono text-[12.5px] text-ink-2" title={r.target_url}>{r.target_url}</td>
                      <td className="px-3"><StatusPill tone="neutral" dot={false}>{r.code === 302 ? t("redirects.code_302") : t("redirects.code_301")}</StatusPill></td>
                      <td className="px-3"><Switch checked={r.active !== false} onCheckedChange={() => toggle(r)} disabled={!canEdit} aria-label={t("redirects.active_label", { path: r.path })} /></td>
                      <td className="px-5 text-right">
                        {canEdit && (
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={t("redirects.edit_row", { path: r.path })} onClick={() => open(r)}><Pencil aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={t("redirects.delete_row", { path: r.path })} onClick={() => remove(r)}><Trash2 aria-hidden="true" /></Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filtered.length > pageSize && (
              <Pagination page={page} pageSize={pageSize} total={filtered.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} />
            )}
          </>
        )}
      </Section>

      <Section title={t("redirects.domains_title")}>
        <p className="text-[13px] text-ink-2">
          {t("redirects.domains_body")}
        </p>
      </Section>

      <FormDialog
        open={Boolean(dialog)}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        title={dialog?.id ? t("redirects.dialog_edit") : t("redirects.add")}
        description={t("redirects.dialog_description")}
        onSubmit={submit}
        submitText={dialog?.id ? t("redirects.save") : t("redirects.add")}
        submitting={saving}
      >
        {dialog && (
          <div className="space-y-4">
            <Field label={t("redirects.domain")} hint={t("redirects.domain_hint")} error={errors.domain}>
              <Input value={dialog.domain} onChange={(e) => setDialog((d) => ({ ...d, domain: e.target.value }))} placeholder="example.com" autoComplete="off" spellCheck={false} />
            </Field>
            <Field label={t("redirects.path")} required hint={t("redirects.path_hint")} error={errors.path}>
              <Input value={dialog.path} onChange={(e) => setDialog((d) => ({ ...d, path: e.target.value }))} placeholder="/old-page" autoComplete="off" spellCheck={false} required />
            </Field>
            <Field label={t("redirects.destination")} required error={errors.target_url}>
              <Input type="url" value={dialog.target_url} onChange={(e) => setDialog((d) => ({ ...d, target_url: e.target.value }))} placeholder="https://example.com/new-page" autoComplete="off" required />
            </Field>
            <Field label={t("redirects.type")} hint={t("redirects.type_hint")}>
              <NativeSelect value={String(dialog.code)} onChange={(e) => setDialog((d) => ({ ...d, code: Number(e.target.value) }))}>
                <option value="301">{t("redirects.code_301")}</option>
                <option value="302">{t("redirects.code_302")}</option>
              </NativeSelect>
            </Field>
          </div>
        )}
      </FormDialog>
    </>
  );
}
