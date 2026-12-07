/**
 * The "Create a sub-account" flow (GoHighLevel's): a start screen (a snapshot or blank) and a 4-step wizard
 * (src/components/subaccounts/CreateSubAccountWizard.jsx). Pure: no Firebase, no "@/" imports (Node tests load it).
 *
 *   WIZARD_STEPS                      the stepper: name, details, owner, review
 *   INCLUDED_MODULES                  "What your client gets": what every sub-account includes
 *   emptyWizard(defaults)             the form state
 *   withCountry(form, country, zoneOf)  country changed: the time zone follows it until the person picked one
 *   stepErrors(step, form)            { field: message } for that step (empty = Next allowed)
 *   accountPayload(form)              -> the `account` sent to createSubAccount (owner e-mail only when invited)
 *   reviewRows(form)                  [[label, value]] for the Review step (empty values left out)
 *   placeToForm(place)                a Google Places result -> form fields (name, address, phone, website, category)
 *   snapshotGroups(items)             { mine: [...], imported: [...], library: { <category>: [...] } }
 *   continueLabel(snapshot)           "Continue with a blank account" | "Continue with <name>"
 */
import { lt } from "./libText.js";
export const WIZARD_STEPS = [
  { key: "name", get label() { return lt("createWizard.wizard_steps.name", {}, "Name and category"); } },
  { key: "details", get label() { return lt("createWizard.wizard_steps.details", {}, "Business details"); } },
  { key: "owner", get label() { return lt("createWizard.wizard_steps.owner", {}, "Business owner"); } },
  { key: "review", get label() { return lt("createWizard.wizard_steps.review", {}, "Review"); } },
];

export const INCLUDED_MODULES = ["Conversations", "Contacts", "Calendars", "Payments", "Opportunities", "Funnels", "Website builder", "Forms", "Marketing", "Automation", "Reputation", "Reporting"];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const clean = (v) => String(v ?? "").trim();

export function emptyWizard({ timezone = "", agencyId = "" } = {}) {
  return {
    agency_id: agencyId, name: "", business_niche: "", labels: [],
    address: "", city: "", state: "", postal_code: "", country: "", timezone, timezone_touched: false, phone: "", business_email: "", website: "",
    first_name: "", last_name: "", email: "", owner_phone: "", invite_owner: true,
  };
}

/** `zoneOf(countryName)` -> a default zone ("" when unknown). */
export function withCountry(form, country, zoneOf = () => "") {
  const next = { ...form, country };
  if (!form.timezone_touched) {
    const tz = zoneOf(country);
    if (tz) next.timezone = tz;
  }
  return next;
}

export function stepErrors(step, f = {}) {
  const e = {};
  if (step === "name") {
    if (!clean(f.name)) e.name = "Enter the business name.";
  } else if (step === "details") {
    if (!clean(f.timezone)) e.timezone = "Pick the time zone (it sets the default phone number too).";
    if (clean(f.business_email) && !EMAIL_RE.test(clean(f.business_email))) e.business_email = "That e-mail address doesn't look valid.";
    if (clean(f.website) && !/^(https?:\/\/)?[^\s.]+\.[^\s]+$/i.test(clean(f.website))) e.website = "That website doesn't look valid.";
  } else if (step === "owner") {
    if (!clean(f.email) || !EMAIL_RE.test(clean(f.email).toLowerCase())) e.email = "Enter the owner's e-mail address.";
  } else if (step === "agency") {
    if (!clean(f.agency_id)) e.agency_id = "Pick the agency this sub-account belongs to.";
  } else if (step === "review") {
    return { ...stepErrors("name", f), ...stepErrors("details", f), ...stepErrors("owner", f) };
  }
  return e;
}

export function accountPayload(f = {}) {
  const email = clean(f.email).toLowerCase();
  const out = {
    name: clean(f.name),
    business_niche: clean(f.business_niche) || undefined,
    labels: Array.isArray(f.labels) && f.labels.length ? [...new Set(f.labels.map(clean).filter(Boolean))] : undefined,
    address: clean(f.address) || undefined, city: clean(f.city) || undefined, state: clean(f.state) || undefined,
    postal_code: clean(f.postal_code) || undefined, country: clean(f.country) || undefined, timezone: clean(f.timezone) || undefined,
    phone: clean(f.phone) || undefined, business_email: clean(f.business_email).toLowerCase() || undefined,
    website: clean(f.website) || undefined,
    first_name: clean(f.first_name) || undefined, last_name: clean(f.last_name) || undefined,
    rep_first_name: clean(f.first_name) || undefined, rep_last_name: clean(f.last_name) || undefined,
    rep_email: email || undefined, rep_phone: clean(f.owner_phone) || undefined,
    email: email || undefined,
    // the owner login is set up only when the agency invites them (the server and Firebase key on owner_email)
    owner_email: f.invite_owner !== false && email ? email : undefined,
    status: "active",
  };
  if (f.agency_id) out.agency_id = f.agency_id;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** `agencyName`: shown first when the person picked the agency (platform admins). */
export function reviewRows(f = {}, { agencyName = "" } = {}) {
  const address = [f.address, f.city, f.state, f.postal_code, f.country].map(clean).filter(Boolean).join(", ");
  const owner = [f.first_name, f.last_name].map(clean).filter(Boolean).join(" ");
  return [
    ["Agency", clean(agencyName)],
    ["Name", clean(f.name)],
    ["Business category", clean(f.business_niche)],
    ["Tags", (f.labels || []).join(", ")],
    ["Address", address],
    ["Time zone", clean(f.timezone)],
    ["Business phone", clean(f.phone)],
    ["Business e-mail", clean(f.business_email)],
    ["Website", clean(f.website)],
    ["Owner", owner],
    ["Owner e-mail", clean(f.email)],
    ["Owner phone", clean(f.owner_phone)],
    ["Invite the owner", f.invite_owner !== false ? "Yes, as the sub-account admin" : "No"],
  ].filter(([, v]) => v);
}

/** Google Places (place_changed) -> fields. Types like "dentist" become "Dentist". */
export function placeToForm(place = {}) {
  const comp = (type, short = false) => {
    const c = (place.address_components || []).find((x) => (x.types || []).includes(type));
    return c ? (short ? c.short_name : c.long_name) : "";
  };
  const street = [comp("street_number"), comp("route")].filter(Boolean).join(" ");
  const type = (place.types || []).find((t) => !["point_of_interest", "establishment", "store", "food", "health"].includes(t)) || "";
  const out = {
    name: place.name || "",
    address: street || "",
    city: comp("locality") || comp("postal_town") || comp("administrative_area_level_2"),
    state: comp("administrative_area_level_1"),
    postal_code: comp("postal_code"),
    country: comp("country"),
    country_code: comp("country", true),
    phone: place.international_phone_number || place.formatted_phone_number || "",
    website: place.website || "",
    business_niche: type ? type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "",
  };
  for (const k of Object.keys(out)) if (!out[k]) delete out[k];
  return out;
}

export function snapshotGroups(items = []) {
  const mine = [];
  const imported = [];
  const library = {};
  for (const s of items || []) {
    if (!s?.id) continue;
    if (s.is_prebuilt) (library[s.category || "Other"] ||= []).push(s);
    else if (s.imported_from || s.source === "import" || s.imported) imported.push(s);
    else mine.push(s);
  }
  return { mine, imported, library };
}

export const continueLabel = (snapshot) => (snapshot ? `Continue with ${snapshot.name || "this snapshot"}` : "Continue with a blank account");
