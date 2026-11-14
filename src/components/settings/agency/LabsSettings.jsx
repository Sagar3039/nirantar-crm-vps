import { FlaskConical } from "lucide-react";
import { toast } from "sonner";
import { Page, PageHeader, Section, EmptyState } from "@/components/app/kit";
import { Switch } from "@/components/ui/switch";
import useAgencyField from "./useAgencyField";
import { LAB_FLAGS } from "./labs";

/** Agency.labs = { <flagKey>: boolean }. Every flag listed here is read by the app shell (see labs.js). */
export default function LabsSettings({ agencyId }) {
  const f = useAgencyField(agencyId, "labs", {});
  const flags = f.saved || {};

  const toggle = async (key, value) => {
    try {
      await f.save({ ...flags, [key]: value });
      toast.success("Saved. It applies the next time a page loads.");
    } catch (err) {
      toast.error(err.message || "Could not save. Try again.");
    }
  };

  if (!agencyId) return <Page width="narrow"><EmptyState icon={FlaskConical} title="No agency selected" body="Pick an agency from the agency switcher first." /></Page>;

  return (
    <Page width="narrow">
      <PageHeader title="Labs" description="Optional parts of the agency workspace you can turn on or off for everyone in your agency." />
      <Section flush title="Options">
        <ul className="divide-y divide-line border-t border-line">
          {LAB_FLAGS.map((flag) => {
            const id = `lab-${flag.key}`;
            const on = flags[flag.key] ?? flag.default;
            return (
              <li key={flag.key} className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div className="min-w-0">
                  <label htmlFor={id} className="text-[13px] font-medium text-ink">{flag.name}</label>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">{flag.desc}</p>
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
