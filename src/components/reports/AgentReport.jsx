import { Clock, MessageSquare, Phone, Trophy, Users } from "lucide-react";
import { EmptyState, Section, StatCard, StatGrid } from "@/components/app/kit";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { DataTable } from "@/components/marketing/reporting/ReportViews";
import { fmtCurrency, formatDuration } from "@/components/marketing/reporting/reportData";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import { showRate } from "./reportModel";
import { DownloadButton, LoadError, useReportPart } from "./reportParts";

/** One row per person: calls, talk time, messages, appointments and won opportunities of the range. */
export default function AgentReport({ accountId, range, fileDate }) {
  const { t } = useTranslation("marketing");
  const { data, loading, error } = useReportPart(accountId, "agents", range, {});
  const rows = (data?.agents || []).map((r) => ({ ...r, id: r.uid, average: r.talked ? Math.round(r.seconds / r.talked) : 0, rate: showRate(r) }));
  const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
  const figure = (value) => (loading && !rows.length ? <SkeletonInline className="w-16" /> : value);
  const num = (key, label, format) => ({ key, label, num: true, ...(format ? { format } : {}) });
  const cols = [
    { key: "name", label: t("callReport.col.agent") }, num("outbound", t("callReport.agent.outbound")), num("connected", t("callReport.agent.connected")), num("inbound", t("callReport.agent.inbound")),
    num("seconds", t("callReport.agent.talk"), formatDuration), num("average", t("callReport.agent.average"), formatDuration),
    num("texts", t("callReport.agent.texts")), num("emails", t("callReport.agent.emails")), num("appointments", t("callReport.agent.appointments")),
    num("rate", t("callReport.show_rate"), (v) => (v === null ? "—" : t("callReport.percent", { n: formatNumber(v) }))),
    num("won", t("callReport.agent.won")), num("won_value", t("callReport.agent.won_value"), (v) => fmtCurrency(v, data?.currency)),
  ];
  return (
    <>
      <LoadError error={error} />
      <StatGrid>
        <StatCard label={t("callReport.agent.calls")} icon={Phone} value={figure(formatNumber(sum((r) => r.outbound + r.inbound)))} />
        <StatCard label={t("callReport.agent.talk")} icon={Clock} value={figure(formatDuration(sum((r) => r.seconds)))} />
        <StatCard label={t("callReport.agent.messages")} icon={MessageSquare} value={figure(formatNumber(sum((r) => r.texts + r.emails)))} />
        <StatCard label={t("callReport.agent.won_value")} icon={Trophy} value={figure(fmtCurrency(sum((r) => r.won_value), data?.currency))} />
      </StatGrid>
      <Section
        flush
        title={t("callReport.agent.title")}
        description={data?.only_me ? t("callReport.agent.only_me") : t("callReport.agent.body")}
        actions={<DownloadButton filename={`agents-${fileDate}.csv`} columns={cols.map(({ format: _f, ...c }) => c)} disabled={!rows.length} load={async () => rows} />}
      >
        {rows.length ? <DataTable columns={cols} rows={rows} empty={null} />
          : loading ? <SkeletonTable rows={5} cols={6} label={t("callReport.loading")} />
            : <EmptyState compact icon={Users} title={t("callReport.agent.none")} body={t("callReport.agent.none_body")} />}
      </Section>
    </>
  );
}
