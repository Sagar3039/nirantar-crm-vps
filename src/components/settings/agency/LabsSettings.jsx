import { FlaskConical } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader, Section, EmptyState } from "@/components/app/kit";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/i18n/react";
import useAgencyField from "./useAgencyField";
import { LAB_FLAGS, labName, labDesc } from "./labs";

/** Agency.labs = { <flagKey>: boolean }. Every flag listed here is read by the app shell (see labs.js). */
export default function LabsSettings({ agencyId }) {
  const { t } = useTranslation("settings");
  const f = useAgencyField(agencyId, "labs", {});
  const flags = f.saved || {};

  const toggle = async (key, value) => {
    try {
      await f.save({ ...flags, [key]: value });
      toast.success(t("agency.labs.saved"));
    } catch (err) {
      toast.error(err.message || t("agency.common.save_failed"));
    }
  };

  if (!agencyId) return <Page width="narrow"><EmptyState icon={FlaskConical} title={t("agency.common.no_agency_title")} body={t("agency.common.no_agency_body")} /></Page>;

  return (
    <Page width="narrow">
      <PageHeader title={t("agency.labs.title")} description={t("agency.labs.description")} />
      <Section flush title={t("agency.labs.options")}>
        <ul className="divide-y divide-line border-t border-line">
          {LAB_FLAGS.map((flag) => {
            const id = `lab-${flag.key}`;
            const on = flags[flag.key] ?? flag.default;
            return (
              <li key={flag.key} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <label htmlFor={id} className="text-[13px] font-medium text-ink">{labName(flag, t)}</label>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">{labDesc(flag, t)}</p>
                </div>
                <Switch id={id} checked={Boolean(on)} disabled={f.loading || f.saving} onCheckedChange={(v) => toggle(flag.key, v)} />
              </li>
            );
          })}
        </ul>
      </Section>
    </Page>
  );
}
