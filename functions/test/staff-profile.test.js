const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeStaffProfile, normalizeStaffPermissions, scheduleToAvailability, availabilityToSchedule } = require("../src/auth");

describe("sanitizeStaffProfile (My Staff editor fields)", () => {
  it("keeps every editor tab's fields and drops unknown keys", () => {
    const out = sanitizeStaffProfile({
      extension: " 204 ",
      signature: "Thanks,\nMira",
      restrict_assigned_data: 1,
      call_settings: { inbound_number: "+15550100", voicemail: true },
      availability: { mon: [{ start: "09:00", end: "17:00" }] },
      notifications: { email: true },
      role: "platform_admin",
      agency_id: "other",
      assigned_subaccounts: ["x"],
    });
    assert.equal(out.extension, "204");
    assert.equal(out.signature, "Thanks,\nMira");
    assert.equal(out.restrict_assigned_data, true);
    assert.deepEqual(out.call_settings, { inbound_number: "+15550100", voicemail: true });
    assert.equal(out.availability, undefined, "availability lives in the booking schedule, not on the user");
    assert.equal(out.role, undefined, "role must not come through the profile");
    assert.equal(out.agency_id, undefined);
    assert.equal(out.assigned_subaccounts, undefined);
  });

  it("accepts a small image data URL or https avatar, rejects others", () => {
    assert.equal(sanitizeStaffProfile({ photo_url: "data:image/jpeg;base64,AAAA" }).photo_url, "data:image/jpeg;base64,AAAA");
    assert.equal(sanitizeStaffProfile({ avatar_url: "https://cdn.example.test/a.png" }).avatar_url, "https://cdn.example.test/a.png");
    assert.equal(sanitizeStaffProfile({ photo_url: "" }).photo_url, "");
    assert.throws(() => sanitizeStaffProfile({ photo_url: "javascript:alert(1)" }), /profile photo/);
    assert.throws(() => sanitizeStaffProfile({ photo_url: "data:image/svg+xml;base64,AAAA" }), /profile photo/);
    assert.throws(() => sanitizeStaffProfile({ photo_url: "data:image/png;base64," + "A".repeat(300000) }), /profile photo/);
  });

  it("caps oversized settings objects and long strings", () => {
    assert.throws(() => sanitizeStaffProfile({ notifications: { blob: "x".repeat(30000) } }), /too large/);
    assert.equal(sanitizeStaffProfile({ first_name: "a".repeat(500) }).first_name.length, 200);
    assert.equal(sanitizeStaffProfile({ signature: "s".repeat(9000) }).signature.length, 5000);
  });

  it("ignores non-object input", () => {
    assert.deepEqual(sanitizeStaffProfile(null), {});
    assert.deepEqual(sanitizeStaffProfile("x"), {});
  });
});

describe("normalizeStaffPermissions (Roles & Permissions -> keys the rules enforce)", () => {
  it("derives view/create/edit/delete from the editor's checkboxes", () => {
    const out = normalizeStaffPermissions({
      contacts: { enabled: true, view_contacts: true, edit_contacts: false, delete_contacts: true },
      opportunities: { enabled: false, view_deals: true, create_deals: true },
    });
    assert.equal(out.contacts.view, true);
    assert.equal(out.contacts.create, false, "unticked 'Create and edit contacts' must block creating");
    assert.equal(out.contacts.edit, false);
    assert.equal(out.contacts.delete, true, "ticked 'Delete contacts' must allow deleting");
    assert.equal(out.contacts.delete_contacts, true, "the checkbox itself is kept for the editor");
    for (const a of ["view", "create", "edit", "delete"]) assert.equal(out.opportunities[a], false, `module off -> ${a} off`);
  });

  it("modules without a granular map follow their on/off switch", () => {
    const out = normalizeStaffPermissions({ blogs: { enabled: true, write_posts: false }, audit_logs: { enabled: false } });
    assert.equal(out.blogs.edit, true);
    assert.equal(out.audit_logs.view, false);
  });

  it("keeps a legacy generic shape and drops junk", () => {
    const out = normalizeStaffPermissions({ marketing: { delete: true }, "bad key!": { enabled: true }, x: "nope", y: { enabled: "yes" } });
    assert.deepEqual(out.marketing, { delete: true });
    assert.equal(out["bad key!"], undefined);
    assert.equal(out.x, undefined);
    assert.deepEqual(out.y, {});
    assert.deepEqual(normalizeStaffPermissions(null), {});
    assert.deepEqual(normalizeStaffPermissions([1]), {});
  });
});

describe("User Availability <-> booking schedule (CalendarSchedule)", () => {
  it("round-trips days, hours and time zone in the schedule format the booking engine reads", () => {
    const sched = availabilityToSchedule({ days: ["Monday", "Wednesday"], start_time: "09:30", end_time: "17:00", timezone: "Asia/Kolkata" });
    assert.deepEqual(sched.weekly_hours.Mon, { enabled: true, slots: [{ start: "09:30 AM", end: "05:00 PM" }] });
    assert.deepEqual(sched.weekly_hours.Tue, { enabled: false, slots: [] });
    assert.equal(sched.timezone, "Asia/Kolkata");
    const back = scheduleToAvailability({ ...sched, timezone: "GMT+05:30 Asia/Kolkata (IST)" });
    assert.deepEqual(back, { days: ["Monday", "Wednesday"], start_time: "09:30", end_time: "17:00", timezone: "Asia/Kolkata", split: false });
  });
  it("flags split hours instead of flattening them, and rejects bad input", () => {
    const split = scheduleToAvailability({ weekly_hours: { Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "01:00 PM" }, { start: "02:00 PM", end: "06:00 PM" }] } } });
    assert.equal(split.split, true);
    assert.throws(() => availabilityToSchedule({ days: ["Monday"], start_time: "17:00", end_time: "09:00" }), /end time/);
    assert.throws(() => availabilityToSchedule({ days: ["Monday"], start_time: "09:00", end_time: "17:00", timezone: "Mars/Base" }), /time zone/);
  });
});
