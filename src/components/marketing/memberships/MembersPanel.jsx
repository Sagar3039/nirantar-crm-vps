import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AlertTriangle, ChevronRight, Copy, Download, ExternalLink, FileUp, Loader2, RotateCw, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput } from "@/components/app/kit";
import { SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import LockedButton from "@/components/access/LockedButton";
import { downloadCsvFile } from "@/utils/csvHelper";
import {
  callFn, portalUrl, findMemberByEmail, grantsForMembers, activeGrantsForOffer, membersByIds, listMembersPage,
} from "./membershipsApi";
import { isActiveGrant, isEmail, normalizeEmail, memberProgressPct, sq, toMembersCsv } from "./membershipsModel";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";
import MemberDetailSheet from "./MemberDetailSheet";
import ImportMembersDialog from "./ImportMembersDialog";

const LOCK = { requestKey: "settings:memberships", label: "Edit memberships" }; // i18n-ignore: permission name sent with the access request
const fmtDate = (iso) => (iso ? formatDate(iso, { month: "short", day: "numeric", year: "numeric" }) : "");
const nf = { format: (v) => formatNumber(v) };
const EXPORT_CAP = 20000;

/**
 * Members (one page of 50 at a time) and their access grants. Filters live in the URL (?q, ?status, ?offer) and
 * so does the open member (?member). Every change goes through the member* / membershipsStaff callables.
 */
export default function MembersPanel({
  accountId, members, loading, loadingMore, hasMore, ordered, error, onLoadMore, onRetry, onMerge,
  stats, offers, courses, canEdit, onChanged,
}) {
  const { t } = useTranslation("marketing");
  const [params, setParams] = useSearchParams();
  const q = params.get("q") || "";
  const status = params.get("status") || "all";
  const offerFilter = params.get("offer") || "";
  const selectedId = params.get("member") || "";

  const [searchText, setSearchText] = useState(q);
  const [grants, setGrants] = useState({}); // memberId -> [MemberAccess]
  const [offerMembers, setOfferMembers] = useState(null); // { offerId, ids:Set, loading, error }
  const [lookup, setLookup] = useState(""); // "", "searching", "none"
  const [inviteOpen, setInviteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", offerId: "", sendWelcome: true });
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [version, setVersion] = useState(0); // bump to re-run the offer filter after changes
  const fetchedGrants = useRef(new Set());

  const activeOffers = useMemo(() => offers.filter((o) => o.status === "active"), [offers]);
  const offerById = useMemo(() => new Map(offers.map((o) => [o.id, o])), [offers]);

  const setParam = useCallback((key, value) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (value) next.set(key, value); else next.delete(key);
      return next;
    }, { replace: true });
  }, [setParams]);

  // Search box -> ?q (debounced) and an exact-email lookup for members beyond the loaded pages.
  useEffect(() => { setSearchText((cur) => (cur.trim() === q ? cur : q)); }, [q]);
  useEffect(() => {
    const t = setTimeout(() => { if (searchText.trim() !== q) setParam("q", searchText.trim()); }, 300);
    return () => clearTimeout(t);
  }, [searchText, q, setParam]);

  useEffect(() => {
    const email = normalizeEmail(q);
    if (!isEmail(email) || members.some((m) => m.email === email)) { setLookup(""); return undefined; }
    let live = true;
    setLookup("searching");
    findMemberByEmail(accountId, email)
      .then((found) => { if (!live) return; onMerge(found); setLookup(found.length ? "" : "none"); })
      .catch(() => { if (live) setLookup(""); });
    return () => { live = false; };
    // members intentionally left out: a merge must not start a second lookup
  }, [accountId, q, onMerge]);

  // Grants for the loaded members only (pills + export), fetched once per member.
  const loadGrants = useCallback(async (ids, { force = false } = {}) => {
    const want = ids.filter((id) => force || !fetchedGrants.current.has(id));
    if (!want.length) return;
    want.forEach((id) => fetchedGrants.current.add(id));
    try {
      const list = await grantsForMembers(accountId, want);
      setGrants((prev) => {
        const next = { ...prev };
        for (const id of want) next[id] = [];
        for (const g of list) (next[g.member_id] ||= []).push(g);
        return next;
      });
    } catch (e) {
      want.forEach((id) => fetchedGrants.current.delete(id));
      console.warn("[memberships] grants failed:", e?.message);
    }
  }, [accountId]);

  useEffect(() => { loadGrants(members.map((m) => m.id)); }, [members, loadGrants]);

  // ?member=<id> for someone outside the loaded pages (shared link): fetch just that member.
  useEffect(() => {
    if (!selectedId || loading || members.some((m) => m.id === selectedId)) return;
    membersByIds(accountId, [selectedId]).then(onMerge).catch(() => null);
    // members left out on purpose: one lookup per selected id
  }, [accountId, selectedId, loading, onMerge]);

  // Offer filter: who holds the offer (beyond the loaded pages too).
  useEffect(() => {
    if (!offerFilter) { setOfferMembers(null); return undefined; }
    let live = true;
    setOfferMembers({ offerId: offerFilter, ids: new Set(), loading: true, error: "" });
    (async () => {
      try {
        const list = await activeGrantsForOffer(accountId, offerFilter);
        const ids = new Set(list.map((g) => g.member_id));
        const known = new Set(members.map((m) => m.id));
        const missing = [...ids].filter((id) => !known.has(id));
        if (missing.length) onMerge(await membersByIds(accountId, missing.slice(0, 500)));
        if (live) setOfferMembers({ offerId: offerFilter, ids, loading: false, error: "" });
      } catch (e) {
        if (live) setOfferMembers({ offerId: offerFilter, ids: new Set(), loading: false, error: e.message || "Could not filter by offer." });
      }
    })();
    return () => { live = false; };
  }, [accountId, offerFilter, onMerge, version]);

  /** After grants / revokes / imports: forget cached grants, reload page 1 and the totals. */
  const refreshAll = useCallback(() => {
    fetchedGrants.current.clear();
    setGrants({});
    Promise.resolve(onChanged?.()).catch(() => null).finally(() => setVersion((v) => v + 1));
  }, [onChanged]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return members.filter((m) => {
      if (needle && !`${m.name || ""} ${m.email || ""}`.toLowerCase().includes(needle)) return false;
      if (status !== "all" && (status === "active" ? m.status !== "active" : m.status === "active")) return false;
      if (offerFilter && !(offerMembers?.ids || new Set()).has(m.id)) return false;
      return true;
    });
  }, [members, q, status, offerFilter, offerMembers]);

  const filtered = Boolean(q || status !== "all" || offerFilter);
  const selectedMember = members.find((m) => m.id === selectedId) || null;
  const total = stats?.members;

  const invite = async () => {
    const email = normalizeEmail(form.email);
    if (!isEmail(email)) { toast.error(t("memberships.members.badEmail")); return; }
    if (!form.offerId) { toast.error(t("memberships.import.needOffer")); return; }
    setSaving(true);
    try {
      const res = await callFn("memberGrantAccess", { accountId, email, name: form.name.trim(), offerId: form.offerId, sendWelcomeEmail: form.sendWelcome });
      const offerName = offerById.get(form.offerId)?.name || t("memberships.members.theOffer");
      const mailNote = res?.welcome_email?.status === "failed" ? t("memberships.members.welcomeFailed") : form.sendWelcome ? t("memberships.members.welcomeSent") : "";
      toast.success(t("memberships.members.granted", { email, offer: sq(offerName), note: mailNote }));
      setInviteOpen(false);
      setForm({ email: "", name: "", offerId: "", sendWelcome: true });
      refreshAll();
    } catch (e) { toast.error(e.message || t("memberships.members.grantFailed")); } finally { setSaving(false); }
  };

  const openGrant = (member = null) => {
    setForm({ email: member?.email || "", name: member?.name || "", offerId: "", sendWelcome: true });
    setInviteOpen(true);
  };

  const copyPortal = async () => {
    try { await navigator.clipboard.writeText(portalUrl(accountId)); toast.success(t("memberships.members.portalCopied")); } catch { toast.error(t("memberships.members.copyFailed")); }
  };

  /** Export every member matching the filters (loads the remaining pages first). */
  const exportCsv = async () => {
    setExporting(true);
    const tid = toast.loading(t("memberships.members.exporting"));
    try {
      let all = [...members];
      if (hasMore) {
        all = [];
        let cursor = null;
        let useOrder = ordered;
        for (;;) {
          const page = await listMembersPage(accountId, { cursor, ordered: useOrder, pageSize: 500 });
          useOrder = page.ordered;
          all.push(...page.items);
          if (!page.hasMore || all.length >= EXPORT_CAP) break;
          cursor = page.cursor;
        }
      }
      const needGrants = all.map((m) => m.id).filter((id) => !grants[id]);
      const extra = needGrants.length ? await grantsForMembers(accountId, needGrants) : [];
      const byMember = { ...grants };
      for (const id of needGrants) byMember[id] = [];
      for (const g of extra) (byMember[g.member_id] ||= []).push(g);
      const needle = q.trim().toLowerCase();
      const out = all.filter((m) => {
        if (needle && !`${m.name || ""} ${m.email || ""}`.toLowerCase().includes(needle)) return false;
        if (status !== "all" && (status === "active" ? m.status !== "active" : m.status === "active")) return false;
        if (offerFilter && !(byMember[m.id] || []).some((g) => g.offer_id === offerFilter && isActiveGrant(g))) return false;
        return true;
      });
      if (!out.length) { toast.error(t("memberships.members.noMatchExport"), { id: tid }); return; }
      downloadCsvFile(toMembersCsv(out, { grantsByMember: byMember }), `members-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success(all.length >= EXPORT_CAP ? t("memberships.members.exportedCapped", { count: out.length, n: nf.format(out.length), cap: nf.format(EXPORT_CAP) }) : t("memberships.members.exported", { count: out.length, n: nf.format(out.length) }), { id: tid });
    } catch (e) {
      toast.error(e.message || t("memberships.members.exportFailed"), { id: tid });
    } finally { setExporting(false); }
  };

  const clearFilters = () => {
    setSearchText("");
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      ["q", "status", "offer"].forEach((k) => next.delete(k));
      return next;
    }, { replace: true });
  };

  const grantButton = canEdit
    ? <Button size="sm" onClick={() => openGrant()} disabled={!activeOffers.length} title={activeOffers.length ? undefined : t("memberships.members.needOffer")}><UserPlus aria-hidden="true" />{t("memberships.members.grant")}</Button>
    : <LockedButton size="sm" icon={UserPlus} accountId={accountId} {...LOCK}>{t("memberships.members.grant")}</LockedButton>;
  const importButton = canEdit
    ? <Button size="sm" variant="outline" onClick={() => setImportOpen(true)} disabled={!activeOffers.length}><FileUp aria-hidden="true" />{t("memberships.members.importCsv")}</Button>
    : <LockedButton size="sm" icon={FileUp} accountId={accountId} {...LOCK}>{t("memberships.members.importCsv")}</LockedButton>;

  const countLine = loading
    ? <SkeletonInline className="w-28" label={t("memberships.members.loading")} />
    : filtered
      ? (hasMore ? t("memberships.members.matchesLoaded", { count: rows.length, n: nf.format(rows.length) }) : t("memberships.members.matches", { count: rows.length, n: nf.format(rows.length) }))
      : typeof total === "number"
        ? t("memberships.members.showingOf", { count: total, n: nf.format(members.length), total: nf.format(total) })
        : t(hasMore ? "memberships.members.showingMore" : "memberships.members.showing", { count: hasMore ? 2 : members.length, n: nf.format(members.length) });

  return (
    <div className="flex flex-col gap-6">
      <Section title={t("memberships.members.portal")} description={t("memberships.members.portalBody")}>
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-3 px-3 py-2 font-mono text-[12.5px] text-ink-2">{portalUrl(accountId)}</code>
          <Button variant="outline" size="sm" className="h-9" onClick={copyPortal}><Copy aria-hidden="true" />{t("media.item.copyLink")}</Button>
          <Button asChild variant="ghost" size="sm" className="h-9">
            <a href={portalUrl(accountId)} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />{t("common:actions.open")}<span className="sr-only"> {t("memberships.members.portalNewTab")}</span></a>
          </Button>
        </div>
      </Section>

      <Section
        title={t("memberships.members.title")}
        actions={(
          <>
            <Button size="sm" variant="ghost" onClick={exportCsv} disabled={exporting || loading || !members.length}>
              {exporting ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />}{t("memberships.members.exportCsv")}
            </Button>
            {importButton}
            {grantButton}
          </>
        )}
        flush
      >
        <Toolbar className="flex-wrap border-y border-line px-5 py-3">
          <SearchInput value={searchText} onChange={setSearchText} placeholder={t("memberships.members.searchPlaceholder")} size="sm" aria-label={t("memberships.members.search")} />
          <NativeSelect size="sm" className="w-[140px]" value={status} onChange={(e) => setParam("status", e.target.value === "all" ? "" : e.target.value)} aria-label={t("memberships.members.filterStatus")}>
            <option value="all">{t("memberships.members.allStatuses")}</option>
            <option value="active">{t("memberships.status.active")}</option>
            <option value="revoked">{t("memberships.status.revoked")}</option>
          </NativeSelect>
          <NativeSelect size="sm" className="w-[200px]" value={offerFilter} onChange={(e) => setParam("offer", e.target.value)} aria-label={t("memberships.members.filterOffer")}>
            <option value="">{t("memberships.members.allOffers")}</option>
            {offers.map((o) => <option key={o.id} value={o.id}>{o.name}{o.status !== "active" ? ` ${t("memberships.members.inactive")}` : ""}</option>)}
          </NativeSelect>
          {filtered && <Button variant="ghost" size="sm" onClick={clearFilters}>{t("memberships.members.clearFilters")}</Button>}
          <p className="ml-auto text-[12px] tabular-nums text-ink-3" role={loading ? undefined : "status"}>{countLine}</p>
        </Toolbar>

        {!ordered && !loading && <p className="border-b border-line px-5 py-2 text-[12px] text-amber-300">{t("memberships.members.unordered")}</p>}
        {offerMembers?.error && <p role="alert" className="border-b border-line px-5 py-2 text-[12px] text-red-300">{offerMembers.error}</p>}
        {lookup === "searching" && <p role="status" className="border-b border-line px-5 py-2 text-[12px] text-ink-3">{t("memberships.members.lookingUp", { q })}</p>}

        {loading || (offerFilter && (!offerMembers || offerMembers.loading || offerMembers.offerId !== offerFilter)) ? (
          <SkeletonList rows={6} avatar={false} label={t("memberships.members.loading")} />
        ) : error && !members.length ? (
          <EmptyState compact icon={AlertTriangle} title={t("memberships.members.loadFailed")} body={error} action={<Button size="sm" onClick={onRetry}><RotateCw aria-hidden="true" />{t("common:actions.retry")}</Button>} />
        ) : rows.length === 0 ? (
          <EmptyState
            compact
            icon={Users}
            title={filtered ? t("memberships.members.noMatch") : t("memberships.members.none")}
            body={filtered
              ? (lookup === "none" ? t("memberships.members.noneUses", { q }) : hasMore ? t("memberships.members.loadMoreHint") : t("memberships.members.tryFilters"))
              : activeOffers.length ? t("memberships.members.emptyBody") : t("memberships.members.emptyNoOffer")}
            action={filtered ? <Button size="sm" variant="outline" onClick={clearFilters}>{t("memberships.members.clearFilters")}</Button> : null}
          />
        ) : (
          <ul className="divide-y divide-line">
            {rows.map((m) => {
              const active = (grants[m.id] || []).filter(isActiveGrant);
              const pct = memberProgressPct(m);
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-2.5">
                  <button
                    type="button"
                    onClick={() => setParam("member", m.id)}
                    className="mr-auto min-w-0 flex-1 basis-48 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    <span className="block truncate text-[13.5px] font-medium text-ink hover:text-blue-300">{m.name || m.email}</span>
                    <span className="block truncate text-[12px] text-ink-3">{m.name ? `${m.email} · ` : ""}{t("memberships.members.joined", { date: fmtDate(m.created_at) })}</span>
                  </button>
                  <div className="flex flex-wrap items-center gap-1.5" aria-label={t("memberships.detail.offers")}>
                    {active.slice(0, 3).map((g) => (
                      <StatusPill key={g.offer_id} tone={g.source === "purchase" ? "blue" : "neutral"}>{g.offer_name || offerById.get(g.offer_id)?.name || t("memberships.import.offer")}</StatusPill>
                    ))}
                    {active.length > 3 && <span className="text-[12px] text-ink-4">+{active.length - 3}</span>}
                  </div>
                  <span className="w-20 text-right text-[12px] tabular-nums text-ink-3" title={t("memberships.members.pctTitle")}>
                    {pct === null ? <span aria-label={t("memberships.members.noPct")}>—</span> : t("memberships.members.pctDone", { pct })}
                  </span>
                  <StatusPill tone={m.status === "active" ? "green" : "red"}>{m.status === "active" ? t("memberships.status.active") : t("memberships.status.revoked")}</StatusPill>
                  <Button variant="ghost" size="sm" className="h-9" onClick={() => setParam("member", m.id)} aria-label={t("memberships.members.view", { name: m.name || m.email })}>
                    {t("common:actions.view")}<ChevronRight aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        {!loading && hasMore && (
          <div className="flex justify-center border-t border-line px-5 py-3">
            <Button variant="outline" size="sm" className="h-9" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{t("memberships.members.loadMore")}
            </Button>
          </div>
        )}
      </Section>

      <MemberDetailSheet
        open={Boolean(selectedId)}
        onOpenChange={(o) => { if (!o) setParam("member", ""); }}
        accountId={accountId}
        memberId={selectedId}
        fallbackMember={selectedMember}
        fallbackGrants={grants[selectedId]}
        offers={offers}
        courses={courses}
        canEdit={canEdit}
        onGrant={(m) => openGrant(m)}
        onChanged={refreshAll}
      />

      <ImportMembersDialog open={importOpen} onOpenChange={setImportOpen} accountId={accountId} offers={activeOffers} onDone={refreshAll} />

      <FormDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title={t("memberships.members.grant")}
        description={t("memberships.members.grantBody")}
        onSubmit={invite}
        submitting={saving}
        submitText={t("memberships.members.grant")}
      >
        <div className="flex flex-col gap-4">
          <Field label={t("memberships.import.email")} required>
            <Input type="email" autoComplete="off" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label={t("memberships.import.name")}>
            <Input autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label={t("memberships.import.offer")} required>
            <NativeSelect value={form.offerId} onChange={(e) => setForm({ ...form, offerId: e.target.value })}>
              <option value="">{t("memberships.import.chooseOffer")}</option>
              {activeOffers.map((o) => {
                const n = (o.course_ids || []).filter((id) => courses.some((c) => c.id === id)).length;
                return <option key={o.id} value={o.id}>{o.name} ({t("memberships.members.courses", { count: n, n: formatNumber(n) })})</option>;
              })}
            </NativeSelect>
          </Field>
          <label className="flex items-start gap-2 text-[13px] text-ink-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-blue-600" checked={form.sendWelcome} onChange={(e) => setForm({ ...form, sendWelcome: e.target.checked })} />
            <span>{t("memberships.members.sendWelcome")}</span>
          </label>
        </div>
      </FormDialog>
    </div>
  );
}
