/**
 * "Contact created" on the contact's Activity timeline.
 *
 * Written by the Contact trigger (automation/triggers.js) when a contact document is created, so every way a contact
 * is made gets it the same way: added by hand, imported, a form, a booking, the public API, website chat, a payment,
 * a workflow, a Facebook / Instagram message. The Activity id is fixed per contact (contact_created_<contactId>) and
 * written with create(), so a repeated trigger delivery never adds a second entry.
 */
const { recordDate } = require("../reporting/math");

/** How the contact was made, in words (created_source / source as the creating code stamps them). */
function howCreated(c) {
  // "CRM UI" is the placeholder the app writes when the person has no name or email.
  const named = String(c.created_by_name || "").trim();
  const by = named && named !== "CRM UI" ? named.slice(0, 80) : "";
  const source = String(c.source || "").trim();
  if (c.created_via === "api") return "Added through the API";
  switch (String(c.created_source || "")) {
    case "manual": return by ? `Added by ${by}` : "Added by hand";
    case "import": return by ? `Imported by ${by}` : "Imported from a file";
    case "form": return source.startsWith("Form: ") ? `From the form "${source.slice(6).slice(0, 120)}"` : "From a form";
    case "live_chat": return "From the website chat";
    case "workflow_copy": return "Copied by a workflow";
    case "api": return "Added through the API";
    default: break;
  }
  if (/^booking (page|calendar)$/i.test(source)) return "From a booking";
  if (c.automation_id || c.automation_run_id) return "Added by a workflow";
  return by ? `Added by ${by}` : "";
}

const contactName = (c) => [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.name || c.full_name || c.email || c.phone || "";

/** The Activity document for a new contact. */
function contactCreatedActivity(contactId, c, now = new Date()) {
  const at = (recordDate(c) || now).toISOString();
  const how = howCreated(c);
  const source = String(c.source || "").trim().slice(0, 200);
  // The form / booking / API wording already names these sources.
  const showSource = source && !/^(form: .*|booking (page|calendar)|api)$/i.test(source);
  return {
    type: "contact",
    title: "Contact created",
    description: [how, showSource ? `Source: ${source}` : ""].filter(Boolean).join(" · "),
    contact_id: contactId,
    contact_name: String(contactName(c)).slice(0, 200),
    sub_account_id: c.sub_account_id,
    ...(c.agency_id ? { agency_id: c.agency_id } : {}),
    ...(c.created_by_id || c.created_by ? { created_by: String(c.created_by_id || c.created_by) } : {}),
    system: true,
    created_date: at,
    created_at: at,
  };
}

const ALREADY_EXISTS = 6;

/** Writes the entry when `before` is empty and `after` is a contact of a sub-account. Returns true when written. */
async function logContactCreated(db, contactId, before, after) {
  if (before || !after || typeof after.sub_account_id !== "string" || !after.sub_account_id) return false;
  const ref = db.collection("Activity").doc(`contact_created_${contactId}`);
  try {
    await ref.create(contactCreatedActivity(contactId, after));
    return true;
  } catch (err) {
    if (err?.code === ALREADY_EXISTS || err?.code === "already-exists") return false;
    throw err;
  }
}

module.exports = { contactCreatedActivity, logContactCreated, howCreated };
