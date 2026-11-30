import { useEffect, useMemo, useState } from "react";
import { CornerDownRight, Plus, Pencil, Trash2, Eye } from "lucide-react";
import { collection, query, where, getDocs, doc, addDoc, updateDoc, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";

// A sub-account on the VPS keeps its redirects there (GET/POST/PATCH/DELETE /v1/accounts/:a/url-redirects, sites module).
const redirectsPath = (accountId, id) => `/v1/accounts/${encodeURIComponent(accountId)}/url-redirects${id ? `/${encodeURIComponent(id)}` : ""}`;
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput, Pagination } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { toast } from "sonner";
import { errorText } from "./api";

const REQUEST_KEY = "settings:domains";
const VIEWER_REASON = "Viewers can look but not change anything.";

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

function validate(form) {
  const errors = {};
  // Custom domains serve "/" and "/<page>" (see main.jsx CustomDomainSite), so only one-level paths can redirect.
  if (!/^\/[^/]*$/.test(form.path)) errors.path = "Use a one-level path like /old-page (no further slashes).";
  if (form.domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(normalizeDomain(form.domain))) errors.domain = "Enter a domain like example.com, without https://.";
  try {
    const u = new URL(form.target_url);
    if (!["http:", "https:"].includes(u.protocol)) throw new Error("bad");
  } catch {
    errors.target_url = "Enter the full address to send visitors to, starting with https://.";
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
export default function UrlRedirects({ accountId, agencyId, canEdit }) {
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
      const list = accountOnVps(accountId)
        ? [...((await vpsRequest("GET", redirectsPath(accountId))).redirects || [])]
        : (await getDocs(query(collection(db, "UrlRedirect"), where("sub_account_id", "==", accountId)))).docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      setRows(list);
    } catch (err) {
      toast.error(errorText(err, "Could not load redirects."));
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
    const errs = validate(form);
    const clash = rows.find((r) => r.id !== form.id && (r.domain || "") === form.domain && r.path === form.path);
    if (clash) errs.path = "Another redirect already uses this domain and path.";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    const now = new Date().toISOString();
    const data = { domain: form.domain || null, path: form.path, target_url: form.target_url, code: Number(form.code) === 302 ? 302 : 301, active: form.active !== false, updated_at: now };
    try {
      const { updated_at: _u, ...body } = data; // eslint-disable-line no-unused-vars
      if (accountOnVps(accountId)) {
        await vpsRequest(form.id ? "PATCH" : "POST", redirectsPath(accountId, form.id), { body: { ...body, domain: body.domain || "" } });
        toast.success(form.id ? "Redirect updated" : "Redirect added");
      } else if (form.id) {
        await updateDoc(doc(db, "UrlRedirect", form.id), data);
        toast.success("Redirect updated");
      } else {
        await addDoc(collection(db, "UrlRedirect"), { ...data, sub_account_id: accountId, agency_id: agencyId || null, created_at: now, hits: 0 });
        toast.success("Redirect added");
      }
      setDialog(null);
      await load();
    } catch (err) {
      toast.error(errorText(err, "Could not save the redirect."));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (r) => {
    try {
      if (accountOnVps(accountId)) await vpsRequest("PATCH", redirectsPath(accountId, r.id), { body: { active: !r.active } });
      else await updateDoc(doc(db, "UrlRedirect", r.id), { active: !r.active, updated_at: new Date().toISOString() });
      setRows((prev) => prev.map((x) => (x.id === r.id ? { ...x, active: !r.active } : x)));
    } catch (err) {
      toast.error(errorText(err, "Could not change the redirect."));
    }
  };

  const remove = async (r) => {
    const ok = await confirmAction({
      title: `Delete the redirect for ${r.path}?`,
      description: "Visitors to this path will get a 404 page instead. This cannot be undone.",
      confirmText: "Delete Redirect",
      tone: "danger",
    });
    if (!ok) return;
    try {
      if (accountOnVps(accountId)) await vpsRequest("DELETE", redirectsPath(accountId, r.id));
      else await deleteDoc(doc(db, "UrlRedirect", r.id));
      toast.success("Redirect deleted");
      setRows((prev) => prev.filter((x) => x.id !== r.id));
    } catch (err) {
      toast.error(errorText(err, "Could not delete the redirect."));
    }
  };

  const open = (r) => { setErrors({}); setDialog(r ? { ...EMPTY, ...r, domain: r.domain || "" } : { ...EMPTY }); };
  const lockProps = { accountId, requestKey: REQUEST_KEY, reason: VIEWER_REASON };

  return (
    <>
      {!canEdit && (
        <div role="note" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
          <Eye aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">View only. You can see the redirects, but not add, change or delete them.</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey={REQUEST_KEY} label="Edit URL redirects">
            Request edit access
          </RequestAccessButton>
        </div>
      )}
      <Section
        flush
        title="URL Redirects"
        description="Send visitors from an old or short path on your connected custom domains to another address."
        actions={canEdit
          ? <Button size="sm" onClick={() => open(null)}><Plus aria-hidden="true" />Add Redirect</Button>
          : <LockedButton variant="default" size="sm" icon={Plus} label="Edit URL redirects" {...lockProps}>Add Redirect</LockedButton>}
      >
        {rows.length > 0 && (
          <Toolbar className="border-b border-line px-5 py-3">
            <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search redirects…" className="w-full sm:w-64" />
          </Toolbar>
        )}
        {loading ? (
          <p className="px-5 py-6 text-[13px] text-ink-3">Loading…</p>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={CornerDownRight}
            title={rows.length ? "No redirects match your search" : "No redirects yet"}
            body={rows.length ? "Try a different domain, path or address." : "Add a redirect to keep old links working after you move or rename a page."}
            action={!rows.length && (canEdit
              ? <Button size="sm" onClick={() => open(null)}>Add Redirect</Button>
              : <LockedButton variant="default" size="sm" label="Edit URL redirects" {...lockProps}>Add Redirect</LockedButton>)}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-line">
                    <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">From</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">To</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Type</th>
                    <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Active</th>
                    <th scope="col" className="px-5 py-2.5"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => (
                    <tr key={r.id} className="h-11 border-b border-line last:border-0 hover:bg-surface-2">
                      <td className="px-5 font-mono text-[12.5px] text-ink">
                        {r.domain ? `${r.domain}${r.path}` : r.path}
                        {!/^\/[^/]*$/.test(r.path || "") && <span className="ml-2 font-sans text-[11.5px] text-amber-300">Not supported: use a one-level path</span>}
                      </td>
                      <td className="max-w-[280px] truncate px-3 font-mono text-[12.5px] text-ink-2" title={r.target_url}>{r.target_url}</td>
                      <td className="px-3"><StatusPill tone="neutral" dot={false}>{r.code === 302 ? "302 Temporary" : "301 Permanent"}</StatusPill></td>
                      <td className="px-3"><Switch checked={r.active !== false} onCheckedChange={() => toggle(r)} disabled={!canEdit} aria-label={`Redirect ${r.path} active`} /></td>
                      <td className="px-5 text-right">
                        {canEdit && (
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit redirect ${r.path}`} onClick={() => open(r)}><Pencil aria-hidden="true" /></Button>
                            <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete redirect ${r.path}`} onClick={() => remove(r)}><Trash2 aria-hidden="true" /></Button>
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

      <Section title="Custom Domains">
        <p className="text-[13px] text-ink-2">
          Connect domains to your sites and funnels from the Sites area of this sub-account. Redirects work on those connected domains (not on the app&apos;s own /s/ links); a redirect without a domain applies to every one of them.
        </p>
      </Section>

      <FormDialog
        open={Boolean(dialog)}
        onOpenChange={(o) => { if (!o) setDialog(null); }}
        title={dialog?.id ? "Edit Redirect" : "Add Redirect"}
        description="Visitors who open the domain and path below are sent to the destination."
        onSubmit={submit}
        submitText={dialog?.id ? "Save Redirect" : "Add Redirect"}
        submitting={saving}
      >
        {dialog && (
          <div className="space-y-4">
            <Field label="Domain" hint="Leave empty to apply to every domain of this sub-account." error={errors.domain}>
              <Input value={dialog.domain} onChange={(e) => setDialog((d) => ({ ...d, domain: e.target.value }))} placeholder="example.com" autoComplete="off" spellCheck={false} />
            </Field>
            <Field label="Path" required hint="One level, e.g. /old-page or / for the home page." error={errors.path}>
              <Input value={dialog.path} onChange={(e) => setDialog((d) => ({ ...d, path: e.target.value }))} placeholder="/old-page" autoComplete="off" spellCheck={false} required />
            </Field>
            <Field label="Destination" required error={errors.target_url}>
              <Input type="url" value={dialog.target_url} onChange={(e) => setDialog((d) => ({ ...d, target_url: e.target.value }))} placeholder="https://example.com/new-page" autoComplete="off" required />
            </Field>
            <Field label="Redirect type" hint="Use 301 when the move is permanent so search engines update their links.">
              <NativeSelect value={String(dialog.code)} onChange={(e) => setDialog((d) => ({ ...d, code: Number(e.target.value) }))}>
                <option value="301">301 Permanent</option>
                <option value="302">302 Temporary</option>
              </NativeSelect>
            </Field>
          </div>
        )}
      </FormDialog>
    </>
  );
}
