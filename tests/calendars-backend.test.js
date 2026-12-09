/** The calendars backend flag, the token-link routing and the write bodies (src/lib/calendarsApiModel.js), and that the calendar screens route through it. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { calendarsBackendFor, tokenBackend, writeBody, publicBookingPath, publicAppointmentPath, COLLECTION_ROUTES } from "../src/lib/calendarsApiModel.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = (p) => readFileSync(path.join(root, p), "utf8");
const PG = { VITE_CALENDARS_BACKEND: "postgres", VITE_CRM_API_URL: "https://api.example.test" };

test("Firestore stays the default; postgres for all or the listed sub-accounts", () => {
  assert.equal(calendarsBackendFor("S1", {}), "firestore");
  assert.equal(calendarsBackendFor("S1", { VITE_CALENDARS_BACKEND: "postgres" }), "firestore", "no API URL -> no switch");
  assert.equal(calendarsBackendFor("S1", { VITE_CONTACTS_BACKEND: "postgres", VITE_CRM_API_URL: "https://x" }), "firestore", "the contacts flag alone does not move calendars");
  assert.equal(calendarsBackendFor("S1", PG), "postgres");
  const only = { ...PG, VITE_CALENDARS_PG_ACCOUNTS: "S1, S9" };
  assert.equal(calendarsBackendFor("S9", only), "postgres");
  assert.equal(calendarsBackendFor("S2", only), "firestore");
});

test("manage links (no sub-account in them): VPS, both (VPS then Firebase), or Firebase", () => {
  assert.equal(tokenBackend({}), "firestore");
  assert.equal(tokenBackend(PG), "postgres");
  assert.equal(tokenBackend({ ...PG, VITE_CALENDARS_PG_ACCOUNTS: "S1" }), "both");
});

test("writes never send server-kept fields (tokens, sync state, stamps)", () => {
  const body = writeBody({ id: "a", sub_account_id: "S1", title: "x", manage_token_hash: "h", manage_nonce: "n", sync_hash: "s", external_id: "e", updated_at: "t", status: "cancelled", reminders_sent: {}, gone: undefined });
  assert.deepEqual(body, { title: "x", status: "cancelled", reminders_sent: {} });
});

test("public paths: unknown sub-account is _, values encoded", () => {
  assert.equal(publicBookingPath("S1", "intro call", "/slots"), "/v1/public/booking/S1/intro%20call/slots");
  assert.equal(publicBookingPath(null, "intro"), "/v1/public/booking/_/intro");
  assert.equal(publicAppointmentPath("ab.c/d", "/cancel"), "/v1/public/appointments/ab.c%2Fd/cancel");
  assert.deepEqual(Object.keys(COLLECTION_ROUTES).sort(), ["Appointment", "BookingCalendar", "CalendarGroup"]);
});

test("the calendar screens and clients use the VPS only (Firebase is sign-in only)", () => {
  const page = src("src/pages/account/AccountCalendars.jsx");
  assert.doesNotMatch(page, /from "firebase\/(firestore|functions|storage)"/);
  assert.match(page, /calWatchAppointments\(/, "live appointments on PostgreSQL");
  assert.doesNotMatch(page, /_(getDocs|addDoc|updateDoc|deleteDoc)\("/, "every data call names its sub-account");
  const settings = src("src/components/settings/CalendarSettingsTab.jsx");
  assert.doesNotMatch(settings, /\b(getDocs|setDoc|updateDoc|deleteDoc|addDoc)\(/, "Settings > Calendars writes go through calendarsStore");
  assert.match(src("src/components/settings/calendar/CalendarEditorDialog.jsx"), /storeAdd\(accountId, "BookingCalendar"/);
  const booking = src("src/components/calendar/bookingApi.js");
  for (const fn of ["pubCalendar", "pubSlots", "pubBook", "pubAppointment", "pubReschedule", "pubCancel"]) assert.match(booking, new RegExp(`${fn}\\(`));
  assert.doesNotMatch(booking, /httpsCallable|@\/lib\/firebase/);
  const sync = src("src/lib/calendarSyncApi.js");
  assert.doesNotMatch(sync, /httpsCallable|@\/lib\/firebase/);
  for (const fn of ["pgListConnections", "pgStartOAuth", "pgSyncNow", "pgDisconnect", "pgCreateBooking", "pgBookingAvailability"]) assert.match(sync, new RegExp(`vps\\.${fn}\\(`));
});

test("appointment / calendar readers outside the calendars page go through appointmentsStore (VPS only)", () => {
  const store = src("src/lib/appointmentsStore.js");
  assert.match(store, /calList\(/);
  assert.doesNotMatch(store, /firestore\(\)/, "the Firestore callbacks are never called");
  const contact = src("src/pages/account/ContactDetail.jsx");
  // The contact page is VPS-only (Firebase for sign-in only): appointments go straight to the calendars API.
  assert.match(contact, /calList\(accountId, "Appointment", \{ contact_id: contactId \}\)/);
  // "Book appointment" (custom date / time) is shared with the Conversations rail panel: lib/contactAppointments.js
  assert.match(contact, /bookCustomAppointment\(accountId,/);
  assert.match(src("src/lib/contactAppointments.js"), /calAdd\(accountId, "Appointment",/);
  assert.match(contact, /calUpdate\(accountId, "Appointment", apptId,/);
  assert.match(contact, /calDelete\(accountId, "Appointment", apptId\)/);
  assert.doesNotMatch(contact, /_(getDocs|addDoc|updateDoc|deleteDoc)\("Appointment"/, "no Firestore appointment calls");
  assert.match(src("src/components/pipeline/modal/AppointmentsTab.jsx"), /contactAppointments\(accountId, contactId\)/);
  for (const f of ["src/components/search/GlobalSearchModal.jsx", "src/components/search/NavSearchBar.jsx"]) assert.match(src(f), /accountAppointments\(accountId,/, f);
  for (const f of ["src/components/automation/useWorkflowLookups.js", "src/components/automation/catalog/useScopedLookups.js", "src/components/sites/SiteEditor.jsx"]) assert.match(src(f), /bookingCalendars\(accountId[,)]/, f);
});
