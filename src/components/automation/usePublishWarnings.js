/**
 * Things a workflow needs that this sub-account hasn't set up yet: a phone number for texts / calls, the paid add-on
 * for the Webhook step. The builder and the workflow list say so when one is published; they never stop anyone.
 *   usePublishWarnings(accountId, workflows) -> warningsFor(workflow): plain sentences ([] while it isn't known)
 * The phone numbers are asked for only when one of `workflows` sends texts or plans calls.
 */
import { useCallback, useMemo } from "react";
import { useTranslation } from "@/i18n/react";
import useTwilioNumbers from "@/hooks/useTwilioNumbers";
import useTextingSetup from "@/hooks/useTextingSetup";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { workflowNeeds } from "./workflowModel";

export function usePublishWarnings(accountId, workflows) {
  const { t } = useTranslation("automation");
  const { hasFeature } = useEntitlements();
  const askAbout = useMemo(() => {
    const needs = (workflows || []).filter(Boolean).map(workflowNeeds);
    return needs.some((n) => n.texts || n.calls) ? accountId : null;
  }, [workflows, accountId]);
  const numbers = useTwilioNumbers(askAbout);
  const { smsOff, phoneOff } = useTextingSetup(askAbout, numbers);
  const noWebhooks = !hasFeature("workflow_premium");
  return useCallback((workflow) => {
    const needs = workflowNeeds(workflow);
    return [
      needs.texts && smsOff && t("builder.warn.texts"),
      needs.calls && phoneOff && t("builder.warn.calls"),
      needs.webhooks && noWebhooks && t("builder.warn.webhooks"),
    ].filter(Boolean);
  }, [smsOff, phoneOff, noWebhooks, t]);
}
