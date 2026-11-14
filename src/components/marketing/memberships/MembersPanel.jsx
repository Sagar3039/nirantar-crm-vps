import { useMemo, useState } from "react";
import { UserPlus, Users, Copy, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section, EmptyState, StatusPill, Field, NativeSelect, FormDialog, Toolbar, SearchInput, Pagination } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { callFn, portalUrl } from "./membershipsApi";

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

/** Members and their access grants. Every change goes through the member* callables. */
export default function MembersPanel({ accountId, members, access, offers, courses, lessons, progress, onChanged }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", offerId: "" });
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return members
      .filter((m) => !q || `${m.name || ""} ${m.email}`.toLowerCase().includes(q))
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  }, [members, search]);
  const shown = rows.slice((page - 1) * pageSize, page * pageSize);

  const lessonCount = useMemo(() => {
    const map = {};
    for (const l of lessons) map[l.course_id] = (map[l.course_id] || 0) + 1;
    return map;
  }, [lessons]);

  const progressFor = (member) => {
    const grants = access.filter((a) => a.member_id === member.id && !a.revoked_at);
    const courseIds = new Set(grants.flatMap((a) => a.course_ids || []));
    const total = [...courseIds].reduce((s, id) => s + (lessonCount[id] || 0), 0);
    const done = progress.filter((p) => p.member_id === member.id && courseIds.has(p.course_id)).length;
    return total ? Math.round((done / total) * 100) : 0;
  };

  const invite = async () => {
    if (!form.offerId) { toast.error("Choose the offer to grant."); return; }
    setSaving(true);
    try {
      await callFn("memberGrantAccess", { accountId, email: form.email, name: form.name, offerId: form.offerId });
      toast.success(`Access granted. ${form.email} can sign in at the member portal.`);
      setInviteOpen(false);
      setForm({ email: "", name: "", offerId: "" });
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setSaving(false); }
  };

  const revoke = async (member, grant = null) => {
    const ok = await confirmAction({
      title: grant ? `Revoke "${grant.offer_name}" from ${member.email}?` : `Revoke all access for ${member.email}?`,
      description: grant ? "They lose the courses in this offer right away. You can grant it again later." : "They can no longer sign in to the member portal. You can grant access again later.",
      confirmText: grant ? "Revoke Offer" : "Revoke Access",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(member.id);
    try {
      await callFn("memberRevokeAccess", { accountId, memberId: member.id, ...(grant ? { offerId: grant.offer_id } : {}) });
      onChanged?.();
    } catch (e) { toast.error(e.message); } finally { setBusy(""); }
  };

  const copyPortal = async () => {
    try { await navigator.clipboard.writeText(portalUrl(accountId)); toast.success("Portal link copied"); } catch { toast.error("Could not copy. Select the link and copy it manually."); }
  };

  return (
    <div className="flex flex-col gap-6">
      <Section title="Member Portal" description="Members sign in here with a one-time email link and see only the courses they have access to.">
        <div className="flex flex-wrap items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface-3 px-3 py-2 font-mono text-[12.5px] text-ink-2">{portalUrl(accountId)}</code>
          <Button variant="outline" size="sm" onClick={copyPortal}><Copy aria-hidden="true" />Copy Link</Button>
          <Button asChild variant="ghost" size="sm">
            <a href={portalUrl(accountId)} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />Open</a>
          </Button>
        </div>
      </Section>

      <Section
        title="Members"
        actions={<Button size="sm" onClick={() => setInviteOpen(true)} disabled={!offers.length}><UserPlus aria-hidden="true" />Grant Access</Button>}
        flush
      >
        <Toolbar className="border-y border-line px-5 py-3">
          <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search members" size="sm" />
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState
            compact
            icon={Users}
            title={members.length ? "No members match" : "No members yet"}
            body={offers.length ? "Grant access by email, or share the portal link for free offers. Buyers of paid offers are added automatically." : "Create an offer first, then grant it to people."}
          />
        ) : (
          <>
            <ul className="divide-y divide-line">
              {shown.map((m) => {
                const grants = access.filter((a) => a.member_id === m.id && !a.revoked_at);
                return (
                  <li key={m.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5">
                    <div className="mr-auto min-w-0">
                      <p className="truncate text-[13.5px] font-medium text-ink">{m.name || m.email}</p>
                      <p className="truncate text-[12px] text-ink-3">{m.name ? `${m.email} · ` : ""}Joined {fmtDate(m.created_at)}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {grants.map((g) => (
                        <button
                          key={g.offer_id}
                          type="button"
                          onClick={() => revoke(m, g)}
                          title={`Revoke ${g.offer_name}`}
                          className="rounded-full focus-visible:ring-2 focus-visible:ring-primary/40"
                        >
                          <StatusPill tone={g.source === "purchase" ? "blue" : "neutral"}>{g.offer_name || "Offer"}</StatusPill>
                        </button>
                      ))}
                    </div>
                    <span className="w-24 text-right text-[12px] tabular-nums text-ink-3">{progressFor(m)}% done</span>
                    <StatusPill tone={m.status === "active" ? "green" : "red"}>{m.status === "active" ? "Active" : "Revoked"}</StatusPill>
                    {m.status === "active" && (
                      <Button variant="ghost" size="sm" className="hover:text-red-300" disabled={busy === m.id} onClick={() => revoke(m)}>
                        {busy === m.id ? "Revoking…" : "Revoke"}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} className="border-t border-line px-5 py-3" />
          </>
        )}
      </Section>

      <FormDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        title="Grant Access"
        description="The person signs in at the member portal with this email. No password is needed."
        onSubmit={invite}
        submitting={saving}
        submitText="Grant Access"
      >
        <div className="flex flex-col gap-4">
          <Field label="Email" required>
            <Input type="email" autoComplete="off" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="Name">
            <Input autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Offer" required>
            <NativeSelect value={form.offerId} onChange={(e) => setForm({ ...form, offerId: e.target.value })}>
              <option value="">Choose an offer</option>
              {offers.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name} ({(o.course_ids || []).map((id) => courses.find((c) => c.id === id)?.title).filter(Boolean).length} courses)
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      </FormDialog>
    </div>
  );
}
