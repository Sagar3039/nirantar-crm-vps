import { useEffect, useMemo, useState } from "react";
import { bookingCalendars } from "@/lib/appointmentsStore";
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { scopedList } from "@/lib/accountDocs";
import { listAssignees } from "@/lib/crmApi";
import { mergeTags } from "@/lib/tagNames";
import { loadScopedList } from "./catalog/useScopedLookups";

const NO_MEMBERSHIP = { courses: [], lessons: [] };
/** Does a workflow (published config or saved draft) filter a trigger on a membership course / lesson? */
const usesCourses = (w) => [w?.triggers, w?.draft?.triggers].some((list) => Array.isArray(list) && list.some((t) => t?.config && (t.config.course_id || t.config.lesson_id)));

/**
 * Everything the builder needs to offer real choices: saved email templates,
 * SMS snippets, pipelines (+ their stages), tags, custom fields, the team and
 * the sub-account's time zone. Every query is scoped to one sub-account.
 * (Contacts are searched on the server where needed - e.g. the Test dialog - so none are loaded here; `contacts`
 * stays an empty list for older callers.)
 * Membership courses [{ id, name, status }] / lessons [{ id, name, course_id }] (names for export / import / copy) are
 * read only when one of the sub-account's workflows filters on a course or lesson, or the caller asks (`membership`,
 * e.g. while an import is open); until then both are empty lists.
 */
export function useWorkflowLookups(accountId, { membership = false } = {}) {
  const [membershipLists, setMembershipLists] = useState(NO_MEMBERSHIP);
  const [referencesCourses, setReferencesCourses] = useState(false);
  const [state, setState] = useState({ loading: true, emailTemplates: [], smsTemplates: [], pipelines: [], tags: [], customFields: [], calendars: [], opportunityCustomFields: [], lostReasons: [], contacts: [], staff: [], workflows: [], triggerLinks: [], forms: [], campaigns: [], timezone: "" });

  useEffect(() => {
    if (!accountId) return undefined;
    let cancelled = false;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js); SubAccount (tenancy) stays on Firebase
    const scoped = (coll) => scopedList(coll, accountId).catch((err) => { console.warn(`[workflow] could not load ${coll}:`, err?.message); return []; });

    (async () => {
      const [emailTemplates, smsRaw, snippets, pipelines, tags, customFields, workflows, staffRes, triggerLinks, forms, campaigns, subAccount, calendars] = await Promise.all([
        scoped("EmailTemplate"),
        scoped("SmsTemplate"),
        scoped("Snippet"),
        scoped("Pipeline"),
        scoped("Tag"),
        scoped("CustomField"),
        scoped("Automation"),
        // crmListAssignees (any member of the sub-account may call it). listSubAccountStaff needs a sub-account admin,
        // so staff who may edit workflows got an empty team in every picker. -> [{ id, name, email, role }]
        listAssignees(accountId).catch(() => []),
        scoped("TriggerLink"),
        scoped("Form"),
        scoped("Campaign"),
        // Lost reasons for the opportunity steps (a pipeline's own list, else the sub-account's) and the time zone.
        getDoc(doc(db, "SubAccount", accountId)).then((s) => (s.exists() ? s.data() : {})).catch(() => ({})),
        bookingCalendars(accountId, () => scoped("BookingCalendar")).catch((err) => { console.warn("[workflow] could not load BookingCalendar:", err?.message); return []; }),
      ]);
      // The Send SMS step accepts SMS templates and text snippets (same rule as the backend).
      const sms = new Map();
      smsRaw.forEach((t) => sms.set(t.id, { id: t.id, name: t.name || t.title || "SMS template", body: t.body || "" }));
      snippets.filter((s) => s.type !== "email").forEach((t) => sms.set(t.id, { id: t.id, name: t.name || t.title || "Snippet", body: t.body || "" }));
      if (cancelled) return;
      setReferencesCourses(workflows.some((w) => !w.deleted_at && usesCourses(w)));
      setState({
        loading: false,
        emailTemplates: emailTemplates.map((t) => ({ id: t.id, name: t.name || t.subject || "Email template", subject: t.subject || "" })),
        smsTemplates: Array.from(sms.values()),
        pipelines: pipelines.map((p) => ({ id: p.id, name: p.name || "Pipeline", stages: (p.stages || []).map((s) => ({ id: s.id, name: s.name })), lost_reasons: Array.isArray(p.lost_reasons) ? p.lost_reasons.filter(Boolean) : [] })),
        lostReasons: Array.isArray(subAccount?.lost_reasons) ? subAccount.lost_reasons.filter(Boolean) : [],
        // The Tag collection and the sub-account's saved tag list (Settings > Tags), once each whatever the case.
        tags: mergeTags(tags, Array.isArray(subAccount?.tags_meta) ? subAccount.tags_meta : [], Array.isArray(subAccount?.tags) ? subAccount.tags : []),
        // `type` (text / number / date) lets conditions and date fields pick the right inputs without another read.
        customFields: customFields.filter((f) => (f.object_type || "Contact") === "Contact").map((f) => {
          const t = String(f.field_type || f.type || f.data_type || "").toLowerCase();
          return { id: f.id, name: f.field_name || f.name || f.id, type: t.includes("date") ? "date" : t === "number" || t.includes("monetary") || t.includes("numeric") ? "number" : "text" };
        }),
        calendars: calendars.filter((c) => !c.deleted_at).map((c) => ({ id: c.id, name: c.name || c.title || "Calendar" })),
        opportunityCustomFields: customFields.filter((f) => f.object_type === "Opportunity").map((f) => ({ id: f.id, name: f.field_name || f.name || f.id })),
        contacts: [],
        timezone: typeof subAccount?.timezone === "string" ? subAccount.timezone : "",
        staff: (Array.isArray(staffRes) ? staffRes : [])
          // The callable already drops inactive people; members without an email can't receive internal notifications.
          .filter((m) => m && m.email && (m.id || m.uid) && (m.status || "active") === "active")
          // `name` is what older steps saved (Assign to user stores it); `label` is the person's display name for new pickers.
          // resolveStaffMember matches a stored value against id, email, name and label, so old saves still resolve.
          .map((m) => ({ id: m.id || m.uid, email: String(m.email).toLowerCase(), name: m.name || m.full_name || m.email, label: m.name || m.display_name || m.full_name || m.email })),
        triggerLinks: triggerLinks.map((l) => ({ id: l.id, name: l.name || l.key, key: l.key })),
        forms: forms.filter((f) => !f.deleted_at).map((f) => ({ id: f.id, name: f.name || "Untitled form" })),
        // Email / SMS campaigns only (the Campaign collection also holds social posts).
        campaigns: campaigns.filter((c) => c.type === "email" || c.type === "sms").map((c) => ({ id: c.id, name: c.name || "Untitled campaign", type: c.type, status: c.status || "draft", targetMode: c.target?.mode || "all" })),
        workflows: workflows.filter((w) => !w.deleted_at).map((w) => ({ id: w.id, name: w.name || "Untitled workflow", published: w.status === "active" })),
      });
    })();
    return () => { cancelled = true; };
  }, [accountId]);

  const wantCourses = membership || referencesCourses;
  useEffect(() => {
    if (!accountId || !wantCourses) return undefined;
    let alive = true;
    Promise.all([loadScopedList("courses", accountId), loadScopedList("lessons", accountId)])
      .then(([courses, lessons]) => { if (alive) setMembershipLists({ courses, lessons }); });
    return () => { alive = false; };
  }, [accountId, wantCourses]);

  return useMemo(() => ({ ...state, ...membershipLists }), [state, membershipLists]);
}
