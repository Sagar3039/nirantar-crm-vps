/**
 * Account Snapshots & Industry Templates.
 *
 * Allows agencies to:
 *   1. Browse pre-built, industry-specific templates (Dental, Real Estate, Home Services, Agency).
 *   2. Capture custom snapshots from any existing sub-account (pipelines, stages, workflows, templates, calendars).
 *   3. Deploy snapshots into target sub-accounts with zero manual setup.
 *
 * Enforces plan feature access: snapshots require the Unlimited or Agency Pro tier.
 */

const { onCall, HttpsError } = require("firebase-functions/v2/https");
const guard = require("./lib/guard");
const { db } = require("./lib/admin");
const { billingService } = require("./billing/hooks");
const { enforceRateLimit } = require("./lib/rateLimit");

const PREBUILT_SNAPSHOTS = {
  "dental-starter": {
    id: "dental-starter",
    name: "Dental Practice Starter",
    description: "Complete patient acquisition, appointment confirmation, and automated review recovery setup for dental clinics.",
    category: "industry",
    agency_id: null,
    is_prebuilt: true,
    created_date: "2026-01-01T00:00:00.000Z",
    components: {
      pipelines: [
        {
          name: "Patient Consultations",
          stages: [
            { id: "s1", name: "New Patient Inquiry", order: 0, color: "#3b82f6" },
            { id: "s2", name: "Consultation Booked", order: 1, color: "#8b5cf6" },
            { id: "s3", name: "Treatment Proposed", order: 2, color: "#f59e0b" },
            { id: "s4", name: "Treatment Accepted", order: 3, color: "#10b981" },
            { id: "s5", name: "Recall Due", order: 4, color: "#64748b" },
          ],
        },
      ],
      workflows: [
        {
          name: "New Patient SMS & Email Welcome",
          status: "published",
          triggers: [{ id: "t1", type: "contact_created" }],
          steps: [
            {
              id: "step1",
              kind: "send_sms",
              config: {
                body: "Hi {{first_name}}, thank you for contacting our dental clinic! We look forward to meeting you.",
              },
            },
          ],
        },
        {
          name: "Post-Treatment Review Request",
          status: "published",
          triggers: [{ id: "t2", type: "opportunity_stage_changed", config: { stage_name: "Treatment Accepted" } }],
          steps: [
            {
              id: "step2",
              kind: "send_sms",
              config: {
                body: "Hi {{first_name}}, we hope your visit went smoothly today! Would you mind leaving us a quick Google review?",
              },
            },
          ],
        },
      ],
      templates: [
        {
          name: "Dental Appointment Reminder",
          type: "sms",
          body: "Reminder: Your appointment with Dr. Smile is scheduled for tomorrow. Reply C to confirm or R to reschedule.",
        },
        {
          name: "Welcome to Our Clinic",
          type: "email",
          subject: "Welcome to Our Dental Family",
          body: "<h1>Welcome {{first_name}}!</h1><p>We are delighted to care for your smile. Please arrive 10 minutes early to fill out your medical history.</p>",
        },
      ],
      calendars: [
        {
          name: "Dental Examination & Cleaning",
          description: "Standard 45-minute dental check-up and hygiene visit",
          slot_duration: 45,
        },
      ],
      tags: ["New Patient", "Recall Patient", "Insurance Pending"],
    },
    stats: {
      pipelines_count: 1,
      workflows_count: 2,
      templates_count: 2,
      calendars_count: 1,
      deployments_count: 42,
    },
  },
  "real-estate-pro": {
    id: "real-estate-pro",
    name: "Real Estate Pro",
    description: "High-converting buyer & seller deal pipelines, property viewing bookings, and open house follow-up sequences.",
    category: "industry",
    agency_id: null,
    is_prebuilt: true,
    created_date: "2026-01-01T00:00:00.000Z",
    components: {
      pipelines: [
        {
          name: "Buyer & Seller Deals",
          stages: [
            { id: "s1", name: "New Inbound Lead", order: 0, color: "#3b82f6" },
            { id: "s2", name: "Pre-Qualified", order: 1, color: "#6366f1" },
            { id: "s3", name: "Property Tour Scheduled", order: 2, color: "#8b5cf6" },
            { id: "s4", name: "Offer Submitted", order: 3, color: "#f59e0b" },
            { id: "s5", name: "Under Contract", order: 4, color: "#ec4899" },
            { id: "s6", name: "Closed Won", order: 5, color: "#10b981" },
          ],
        },
      ],
      workflows: [
        {
          name: "Instant Buyer Follow-Up (SMS + Email)",
          status: "published",
          triggers: [{ id: "t1", type: "contact_created" }],
          steps: [
            {
              id: "step1",
              kind: "send_sms",
              config: {
                body: "Hi {{first_name}}, this is your local real estate advisor. What neighborhoods are you currently exploring?",
              },
            },
          ],
        },
      ],
      templates: [
        {
          name: "Dream Home Criteria",
          type: "email",
          subject: "Your Custom Property Match",
          body: "<h1>Let's find your dream home, {{first_name}}</h1><p>Tell us your preferred bedrooms, bathrooms, and budget to get instant MLS alerts.</p>",
        },
        {
          name: "Open House VIP Invite",
          type: "sms",
          body: "Exclusive preview: Our featured property is open for viewing this Saturday at 2 PM. Reply YES to reserve your slot.",
        },
      ],
      calendars: [
        {
          name: "Property Showing / VIP Consultation",
          description: "60-minute private home showing or investment consultation",
          slot_duration: 60,
        },
      ],
      tags: ["Buyer", "Seller", "Investor", "Pre-Approved"],
    },
    stats: {
      pipelines_count: 1,
      workflows_count: 1,
      templates_count: 2,
      calendars_count: 1,
      deployments_count: 28,
    },
  },
  "home-services": {
    id: "home-services",
    name: "Home Services & Contractors",
    description: "Automated job dispatch, fast quote follow-ups, and post-service satisfaction surveys for HVAC, plumbing, and roofers.",
    category: "industry",
    agency_id: null,
    is_prebuilt: true,
    created_date: "2026-01-01T00:00:00.000Z",
    components: {
      pipelines: [
        {
          name: "Estimate & Dispatch Pipeline",
          stages: [
            { id: "s1", name: "Service Request", order: 0, color: "#3b82f6" },
            { id: "s2", name: "Estimate Scheduled", order: 1, color: "#8b5cf6" },
            { id: "s3", name: "Estimate Sent", order: 2, color: "#f59e0b" },
            { id: "s4", name: "Job Approved", order: 3, color: "#10b981" },
            { id: "s5", name: "In Progress", order: 4, color: "#06b6d4" },
            { id: "s6", name: "Job Completed", order: 5, color: "#64748b" },
          ],
        },
      ],
      workflows: [
        {
          name: "Emergency Service Request Auto-Responder",
          status: "published",
          triggers: [{ id: "t1", type: "contact_created" }],
          steps: [
            {
              id: "step1",
              kind: "send_sms",
              config: {
                body: "Hi {{first_name}}, we received your service request! A technician is reviewing your ticket and will call shortly.",
              },
            },
          ],
        },
      ],
      templates: [
        {
          name: "Estimate Details & Work Order",
          type: "email",
          subject: "Your Service Estimate is Ready",
          body: "<h1>Estimate Summary for {{first_name}}</h1><p>Please review your attached work order and approve to secure your service date.</p>",
        },
      ],
      calendars: [
        {
          name: "On-Site Estimate & Inspection",
          description: "30-minute diagnostic and repair estimate visit",
          slot_duration: 30,
        },
      ],
      tags: ["HVAC", "Plumbing", "Urgent", "Warranty"],
    },
    stats: {
      pipelines_count: 1,
      workflows_count: 1,
      templates_count: 1,
      calendars_count: 1,
      deployments_count: 19,
    },
  },
  "agency-client": {
    id: "agency-client",
    name: "Digital Marketing Agency",
    description: "Inbound lead qualification, discovery call booking sequences, and automated client onboarding pipelines.",
    category: "industry",
    agency_id: null,
    is_prebuilt: true,
    created_date: "2026-01-01T00:00:00.000Z",
    components: {
      pipelines: [
        {
          name: "Client Acquisition Pipeline",
          stages: [
            { id: "s1", name: "Discovery Lead", order: 0, color: "#3b82f6" },
            { id: "s2", name: "Discovery Call Booked", order: 1, color: "#8b5cf6" },
            { id: "s3", name: "Audit & Proposal Sent", order: 2, color: "#f59e0b" },
            { id: "s4", name: "Contract Signed", order: 3, color: "#10b981" },
            { id: "s5", name: "Onboarding Live", order: 4, color: "#06b6d4" },
            { id: "s6", name: "Active Retainer", order: 5, color: "#10b981" },
          ],
        },
      ],
      workflows: [
        {
          name: "Discovery Call Booking Sequence",
          status: "published",
          triggers: [{ id: "t1", type: "contact_created" }],
          steps: [
            {
              id: "step1",
              kind: "send_sms",
              config: {
                body: "Hi {{first_name}}, thanks for requesting a growth audit! Let's lock in your 30-min strategy session.",
              },
            },
          ],
        },
      ],
      templates: [
        {
          name: "Growth Strategy Audit",
          type: "email",
          subject: "Your Marketing Performance Audit",
          body: "<h1>Growth Opportunities for {{company}}</h1><p>We analyzed your current marketing funnels and prepared 3 key recommendations.</p>",
        },
      ],
      calendars: [
        {
          name: "30-Min Strategy Discovery",
          description: "Initial discovery call to assess business growth goals",
          slot_duration: 30,
        },
      ],
      tags: ["Prospect", "Proposal Sent", "Active Client"],
    },
    stats: {
      pipelines_count: 1,
      workflows_count: 1,
      templates_count: 1,
      calendars_count: 1,
      deployments_count: 35,
    },
  },
};

function createSnapshotsService({ db, billingService: bSvc = billingService(), clock = () => Date.now() }) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();

  async function listSnapshots(agencyId) {
    const prebuilt = Object.values(PREBUILT_SNAPSHOTS);
    let custom = [];
    if (agencyId) {
      const snap = await col("AccountSnapshot").where("agency_id", "==", agencyId).limit(200).get();
      custom = snap.docs.map((d) => ({ id: d.id, is_prebuilt: false, ...d.data() }));
    }
    return [...custom.sort((a, b) => (a.created_date < b.created_date ? 1 : -1)), ...prebuilt];
  }

  async function getSnapshot(agencyId, snapshotId) {
    if (PREBUILT_SNAPSHOTS[snapshotId]) return PREBUILT_SNAPSHOTS[snapshotId];
    const snap = await col("AccountSnapshot").doc(snapshotId).get();
    if (!snap.exists) throw new Error("Snapshot not found.");
    const data = { id: snap.id, is_prebuilt: false, ...snap.data() };
    if (data.agency_id && data.agency_id !== agencyId) {
      throw new Error("You do not have access to this snapshot.");
    }
    return data;
  }

  async function createSnapshot(agencyId, data, createdBy = null) {
    if (bSvc && bSvc.assertFeature) {
      await bSvc.assertFeature(agencyId, "snapshots", "Account Snapshots");
    }
    const name = String(data?.name || "").trim();
    if (!name) throw new Error("Snapshot name is required.");
    const sourceSubAccountId = String(data?.sourceSubAccountId || "").trim();
    if (!sourceSubAccountId) throw new Error("Source sub-account is required.");

    const sub = await col("SubAccount").doc(sourceSubAccountId).get();
    if (!sub.exists || sub.data().agency_id !== agencyId) {
      throw new Error("Source sub-account not found or not in your agency.");
    }

    const include = Array.isArray(data?.includeComponents) && data.includeComponents.length > 0
      ? data.includeComponents
      : ["pipelines", "workflows", "templates", "calendars", "tags"];

    const components = { pipelines: [], workflows: [], templates: [], calendars: [], tags: [] };

    if (include.includes("pipelines")) {
      const pSnap = await col("Pipeline").where("sub_account_id", "==", sourceSubAccountId).limit(50).get();
      components.pipelines = pSnap.docs.map((d) => {
        const item = d.data();
        return { name: item.name, stages: item.stages || [] };
      });
    }

    if (include.includes("workflows")) {
      const wSnap = await col("Workflow").where("sub_account_id", "==", sourceSubAccountId).limit(100).get();
      components.workflows = wSnap.docs.map((d) => {
        const item = d.data();
        return { name: item.name, triggers: item.triggers || [], steps: item.steps || [], status: item.status || "draft" };
      });
    }

    if (include.includes("templates")) {
      const tSnap = await col("Template").where("sub_account_id", "==", sourceSubAccountId).limit(100).get();
      components.templates = tSnap.docs.map((d) => {
        const item = d.data();
        return { name: item.name, type: item.type || "email", subject: item.subject || "", body: item.body || "" };
      });
    }

    if (include.includes("calendars")) {
      const cSnap = await col("Calendar").where("sub_account_id", "==", sourceSubAccountId).limit(50).get();
      components.calendars = cSnap.docs.map((d) => {
        const item = d.data();
        return { name: item.name, description: item.description || "", slot_duration: item.slot_duration || 30 };
      });
    }

    if (include.includes("tags")) {
      const tagSet = new Set();
      const contSnap = await col("Contact").where("sub_account_id", "==", sourceSubAccountId).limit(500).get();
      for (const d of contSnap.docs) {
        for (const t of d.data().tags || []) tagSet.add(t);
      }
      components.tags = Array.from(tagSet);
    }

    const now = clock();
    const docData = {
      name,
      description: String(data?.description || "").trim() || `Snapshot created from ${sub.data().name}`,
      category: "custom",
      agency_id: agencyId,
      source_sub_account_id: sourceSubAccountId,
      source_sub_account_name: sub.data().name || "",
      created_by: createdBy,
      created_date: iso(now),
      components,
      stats: {
        pipelines_count: components.pipelines.length,
        workflows_count: components.workflows.length,
        templates_count: components.templates.length,
        calendars_count: components.calendars.length,
        deployments_count: 0,
      },
    };

    const ref = await col("AccountSnapshot").add(docData);
    return { id: ref.id, is_prebuilt: false, ...docData };
  }

  async function deploySnapshot(agencyId, snapshotId, targetSubAccountId, { callerUid = null } = {}) {
    if (bSvc && bSvc.assertFeature) {
      await bSvc.assertFeature(agencyId, "snapshots", "Account Snapshots");
    }
    const targetSub = await col("SubAccount").doc(targetSubAccountId).get();
    if (!targetSub.exists || targetSub.data().agency_id !== agencyId) {
      throw new Error("Target sub-account not found or not in your agency.");
    }

    const snapshot = await getSnapshot(agencyId, snapshotId);
    const comps = snapshot.components || {};
    const now = clock();

    let deployedPipelines = 0;
    let deployedWorkflows = 0;
    let deployedTemplates = 0;
    let deployedCalendars = 0;

    // 1. Pipelines
    if (Array.isArray(comps.pipelines) && comps.pipelines.length > 0) {
      const existing = await col("Pipeline").where("sub_account_id", "==", targetSubAccountId).limit(100).get();
      const existingNames = new Set(existing.docs.map((d) => d.data().name));
      for (const p of comps.pipelines) {
        if (!existingNames.has(p.name)) {
          await col("Pipeline").add({
            name: p.name,
            stages: p.stages || [],
            sub_account_id: targetSubAccountId,
            agency_id: agencyId,
            created_date: iso(now),
            created_via: "snapshot",
            snapshot_id: snapshotId,
          });
          deployedPipelines++;
        }
      }
    }

    // 2. Templates
    if (Array.isArray(comps.templates) && comps.templates.length > 0) {
      const existing = await col("Template").where("sub_account_id", "==", targetSubAccountId).limit(200).get();
      const existingNames = new Set(existing.docs.map((d) => d.data().name));
      for (const t of comps.templates) {
        if (!existingNames.has(t.name)) {
          await col("Template").add({
            name: t.name,
            type: t.type || "email",
            subject: t.subject || "",
            body: t.body || "",
            sub_account_id: targetSubAccountId,
            agency_id: agencyId,
            created_date: iso(now),
          });
          deployedTemplates++;
        }
      }
    }

    // 3. Calendars
    if (Array.isArray(comps.calendars) && comps.calendars.length > 0) {
      const existing = await col("Calendar").where("sub_account_id", "==", targetSubAccountId).limit(100).get();
      const existingNames = new Set(existing.docs.map((d) => d.data().name));
      for (const c of comps.calendars) {
        if (!existingNames.has(c.name)) {
          await col("Calendar").add({
            name: c.name,
            description: c.description || "",
            slot_duration: c.slot_duration || 30,
            sub_account_id: targetSubAccountId,
            agency_id: agencyId,
            created_date: iso(now),
          });
          deployedCalendars++;
        }
      }
    }

    // 4. Workflows
    if (Array.isArray(comps.workflows) && comps.workflows.length > 0) {
      for (const w of comps.workflows) {
        await col("Workflow").add({
          name: w.name,
          triggers: w.triggers || [],
          steps: w.steps || [],
          status: "draft",
          sub_account_id: targetSubAccountId,
          agency_id: agencyId,
          created_date: iso(now),
          created_via: "snapshot",
          snapshot_id: snapshotId,
        });
        deployedWorkflows++;
      }
    }

    // Update deployment counter on custom snapshots
    if (!snapshot.is_prebuilt && snapshot.id) {
      try {
        const snapDoc = await col("AccountSnapshot").doc(snapshot.id).get();
        if (snapDoc.exists) {
          const cur = snapDoc.data().stats || {};
          await col("AccountSnapshot").doc(snapshot.id).set({
            ...snapDoc.data(),
            stats: { ...cur, deployments_count: (cur.deployments_count || 0) + 1 },
          });
        }
      } catch (e) {
        // non-blocking
      }
    }

    return {
      ok: true,
      snapshot_id: snapshotId,
      snapshot_name: snapshot.name,
      target_sub_account_id: targetSubAccountId,
      target_sub_account_name: targetSub.data().name,
      deployed: {
        pipelines: deployedPipelines,
        workflows: deployedWorkflows,
        templates: deployedTemplates,
        calendars: deployedCalendars,
      },
    };
  }

  async function deleteSnapshot(agencyId, snapshotId) {
    if (PREBUILT_SNAPSHOTS[snapshotId]) {
      throw new Error("Pre-built platform templates cannot be deleted.");
    }
    const snap = await col("AccountSnapshot").doc(snapshotId).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) {
      throw new Error("Snapshot not found.");
    }
    await col("AccountSnapshot").doc(snapshotId).delete();
    return { ok: true, id: snapshotId };
  }

  return {
    PREBUILT_SNAPSHOTS,
    listSnapshots,
    getSnapshot,
    createSnapshot,
    deploySnapshot,
    deleteSnapshot,
  };
}

let _svc = null;
function getSnapshotsService() {
  if (!_svc) {
    _svc = createSnapshotsService({ db, billingService: billingService() });
  }
  return _svc;
}

const snapshots = onCall(async (request) => {
  const data = request.data || {};
  const action = String(data.action || "");
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  const agencyId = guard.isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
  if (!agencyId) throw new HttpsError("failed-precondition", "No agency is linked to your account.");
  await guard.requireAgencyOwner(request, agencyId);
  await enforceRateLimit("snapshots", agencyId, 60);

  const svc = getSnapshotsService();
  try {
    switch (action) {
      case "list":
        return { snapshots: await svc.listSnapshots(agencyId) };
      case "create":
        return svc.createSnapshot(agencyId, data.snapshot || {}, caller.uid);
      case "deploy":
        return svc.deploySnapshot(agencyId, String(data.snapshotId || ""), String(data.targetSubAccountId || ""), { callerUid: caller.uid });
      case "delete":
        return svc.deleteSnapshot(agencyId, String(data.snapshotId || ""));
      default:
        throw new HttpsError("invalid-argument", `Unknown snapshot action "${action}".`);
    }
  } catch (err) {
    if (err.name === "BillingError") {
      throw new HttpsError(err.code, err.message);
    }
    throw new HttpsError("failed-precondition", err.message);
  }
});

module.exports = {
  PREBUILT_SNAPSHOTS,
  createSnapshotsService,
  getSnapshotsService,
  snapshots,
};
