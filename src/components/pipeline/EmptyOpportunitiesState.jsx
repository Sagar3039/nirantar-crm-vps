import { Plus, Upload, KanbanSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { EmptyState } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * Empty pipeline: icon, what is missing, what to do next. When the person may not add deals (canAdd false), the
 * Add button stays visible with a lock that explains why and lets them ask an admin (accountId / lockReason).
 */
export default function EmptyOpportunitiesState({
  onAddOpportunity,
  onImport,
  pipelineName,
  compact = false,
  canAdd = true,
  canImport = true,
  accountId = null,
  lockReason
}) {
  const { t } = useTranslation("pipeline");
  const prefix = pipelineName ? t("dialogs.empty.prefix", { name: pipelineName }) : "";
  const body = canAdd || canImport
    ? t(canImport ? "dialogs.empty.body_add_import" : "dialogs.empty.body_add", { prefix })
    : t("dialogs.empty.body_none", { prefix });
  return (
    <EmptyState
      icon={KanbanSquare}
      compact={compact}
      title={t("dialogs.empty.title")}
      body={body}
      action={
        canAdd || canImport ? (
          <>
            {canAdd && (
              <Button size="sm" variant="outline" onClick={onAddOpportunity}>
                <Plus aria-hidden="true" />
                {t("dialogs.empty.add")}
              </Button>
            )}
            {canImport && (
              <Button size="sm" variant="ghost" onClick={onImport}>
                <Upload aria-hidden="true" />
                {t("dialogs.empty.import")}
              </Button>
            )}
          </>
        ) : (
          <LockedButton size="sm" icon={Plus} label={t("dialogs.empty.create_label")} requestKey="opportunities:create_deals" accountId={accountId} reason={lockReason}>
            {t("dialogs.empty.add")}
          </LockedButton>
        )
      }
    />
  );
}
