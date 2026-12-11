import { useCallback, useEffect, useState } from "react";
import { useOutletContext, useParams, useSearchParams } from "react-router-dom";
import { PhoneCall, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { EmptyState, Page, PageHeader, Section, Segmented, StatusPill } from "@/components/app/kit";
import NewSessionDialog from "@/components/powerDialer/NewSessionDialog";
import SessionRunner from "@/components/powerDialer/SessionRunner";
import NoPhoneBanner, { usePhoneOff } from "@/components/powerDialer/NoPhoneBanner";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";
import { listDialerSessions } from "@/lib/powerDialerApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

const TONE = { active: "green", paused: "amber", finished: "neutral" };

/** Power dialer: call a list of contacts one after another (docs/vps/POWER_DIALER.md). ?session=<id> opens one. */
export default function PowerDialer() {
  const { t } = useTranslation("conversations");
  const { accountId } = useParams();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const isAdmin = Boolean(useOutletContext()?.subAccountAccess?.isAdmin);
  const allowed = isAdmin || hasSubPermission(getScopedUser(user, accountId), "conversations", "make_calls");
  const id = params.get("session") || "";
  const [sessions, setSessions] = useState(null);
  const [error, setError] = useState("");
  const [who, setWho] = useState("mine");
  const [adding, setAdding] = useState(false);
  const phoneOff = usePhoneOff(allowed ? accountId : null);
  const open = (sid) => setParams(sid ? { session: sid } : {});

  const load = useCallback(async () => {
    setError("");
    setSessions(null);
    try {
      setSessions(await listDialerSessions(accountId, { all: who === "all" }));
    } catch (err) {
      setError(err?.message || "error");
    }
  }, [accountId, who]);
  useEffect(() => { if (!id && allowed) load(); }, [id, allowed, load]);

  if (!allowed) return <Page><EmptyState icon={PhoneCall} title={t("powerDialer.denied.title")} body={t("powerDialer.denied.body")} /></Page>;
  if (id) return <SessionRunner key={`${accountId}:${id}`} accountId={accountId} id={id} phoneOff={phoneOff} onBack={() => open("")} />;

  const add = <Button onClick={() => setAdding(true)}><Plus aria-hidden="true" /> {t("powerDialer.home.new")}</Button>;
  const list = () => {
    if (error) return <EmptyState icon={PhoneCall} title={error === "error" ? t("powerDialer.errors.failed") : error} action={<Button variant="outline" onClick={load}>{t("common:actions.retry")}</Button>} />;
    if (sessions === null) return <SkeletonList rows={4} avatar={false} label={t("common:status.loading")} />;
    if (!sessions.length) return <EmptyState icon={PhoneCall} title={t("powerDialer.home.empty_title")} body={t("powerDialer.home.empty_body")} action={add} />;
    return (
      <ul className="divide-y divide-line">
        {sessions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
            <div className="min-w-0 flex-1 basis-56">
              <p className="truncate text-[13.5px] font-medium text-ink">{s.name || t("powerDialer.untitled")}</p>
              <p className="text-[12.5px] text-ink-3">
                {[who === "all" && s.owner_name, formatDateTime(s.created_at, { dateStyle: "medium", timeStyle: "short" }), t("powerDialer.run.progress", { done: s.done + s.skipped, total: s.total })].filter(Boolean).join(" · ")}
              </p>
            </div>
            <StatusPill tone={TONE[s.status]}>{t(`powerDialer.session_status.${s.status}`)}</StatusPill>
            <Button size="sm" variant="outline" onClick={() => open(s.id)} aria-label={t("powerDialer.home.open_label", { name: s.name || t("powerDialer.untitled") })}>
              {t("powerDialer.home.open")}
            </Button>
          </li>
        ))}
      </ul>
    );
  };
  return (
    <Page>
      <PageHeader title={t("powerDialer.title")} description={t("powerDialer.home.description")} actions={add} />
      {phoneOff && <NoPhoneBanner accountId={accountId} />}
      {isAdmin && (
        <Segmented className="self-start" aria-label={t("powerDialer.home.show")} value={who} onChange={setWho} items={[{ key: "mine", label: t("powerDialer.home.mine") }, { key: "all", label: t("powerDialer.home.everyone") }]} />
      )}
      <Section flush>{list()}</Section>
      <NewSessionDialog accountId={accountId} open={adding} onOpenChange={setAdding} onCreated={(s) => open(s.id)} />
    </Page>
  );
}
