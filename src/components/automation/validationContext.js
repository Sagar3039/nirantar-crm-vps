/**
 * What validateWorkflow() needs to know about the sub-account (templates, pipelines, links, campaigns, workflows,
 * team). Built from useWorkflowLookups() in ONE place so the builder, the list page ("Needs review") and publish
 * checks always agree. Returns null while lookups are still loading: callers must not judge a workflow then, or
 * every template step looks "missing".
 */
export function validationContext(lookups) {
  if (!lookups || lookups.loading) return null;
  const ids = (list) => new Set((list || []).map((x) => x.id));
  const staff = lookups.staff || [];
  return {
    emailTemplateIds: ids(lookups.emailTemplates),
    smsTemplateIds: ids(lookups.smsTemplates),
    pipelines: lookups.pipelines || [],
    triggerLinkIds: ids(lookups.triggerLinks),
    formIds: lookups.forms ? ids(lookups.forms) : undefined,
    campaignIds: ids(lookups.campaigns),
    workflowIds: ids(lookups.workflows),
    staffEmails: staff.length ? new Set(staff.map((m) => m.email).filter(Boolean)) : undefined,
    staffIds: staff.length ? new Set(staff.map((m) => m.id)) : undefined,
  };
}
