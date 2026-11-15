const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeStaffProfile } = require("../src/auth");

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
    assert.ok(out.availability.mon);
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
