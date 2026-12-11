/** The agency plan's contacts per sub-account (billing/contactLimit.js) and the four packages' billing periods. */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { core } from "../src/billing/core.js";
import { makeBook } from "../src/billing/accounts.js";
import { contactRoom, assertContactRoom, contactLimitMessage, ContactLimitError } from "../src/billing/contactLimit.js";

/** A db with one agency billing account on `planId` and a sub-account holding `contacts` live contacts. */
function fakeDb({ planId, status = "active", contacts = 0, agency = "A1" }) {
  const seen = [];
  return {
    seen,
    async query(sql, params) {
      seen.push({ sql, params });
      if (sql.includes("FROM billing_accounts")) {
        return { rows: planId ? [{ id: params[0], scope: "agency", agency_id: agency, owner_id: agency, status, plan_kind: "platform", plan_id: planId, doc: {} }] : [] };
      }
      if (sql.includes("FROM sub_accounts")) return { rows: [{ agency_id: agency }] };
      if (sql.includes("FROM contacts")) return { rows: [{ n: Math.min(contacts, params[1]) }] };
      throw new Error(`unexpected query ${sql}`);
    },
  };
}

describe("the four packages", () => {
  test("prices per month: yearly < quarterly < monthly; each period bills its months", () => {
    const want = { package_1: [69, 59, 49], package_2: [119, 109, 99], package_3: [239, 219, 199], package_4: [499, 449, 399] };
    assert.deepEqual(core.sellablePlans().map((p) => p.id), Object.keys(want));
    for (const p of core.sellablePlans()) {
      const perMonth = core.INTERVALS.map((i) => core.planPrice(p, i) / core.intervalMonths(i) / 100);
      assert.deepEqual(perMonth, want[p.id], p.id);
    }
    assert.equal(core.planPrice(core.getPlan("package_1"), "yearly"), 58800);
    assert.equal(core.planPrice(core.getPlan("package_1"), "quarterly"), 17700);
  });

  test("limits: sub-accounts and contacts per sub-account; users unlimited", () => {
    const lim = (id) => core.getPlan(id).limits;
    assert.deepEqual([1, 2, 3, 4].map((n) => [lim(`package_${n}`).sub_accounts, lim(`package_${n}`).contacts, lim(`package_${n}`).users]),
      [[2, 100000, -1], [5, 200000, -1], [20, -1, -1], [-1, -1, -1]]);
  });

  test("the earlier plans are retired but still priced for the agencies on them", () => {
    for (const id of ["starter", "unlimited", "agency_pro"]) {
      const p = core.getPlan(id);
      assert.equal(p.retired, true, id);
      assert.equal(core.planPrice(p, "quarterly"), p.price_monthly * 3, id);
    }
    assert.equal(core.getPlan(core.DEFAULT_TRIAL_PLAN).retired, undefined);
  });

  test("a quarter is three months", () => {
    const t = Date.UTC(2026, 0, 15);
    assert.equal(core.addPeriod(t, "quarterly"), Date.UTC(2026, 3, 15));
    assert.equal(core.addPeriod(t, "monthly"), Date.UTC(2026, 1, 15));
    assert.equal(core.addPeriod(t, "yearly"), Date.UTC(2027, 0, 15));
    assert.equal(core.isInterval("quarterly"), true);
    assert.equal(core.isInterval("weekly"), false);
  });

  test("a currency price book reads the quarter's price and refuses a missing one", () => {
    const book = makeBook("inr", { package_1: { month: 500000, quarter: 1300000, year: 4800000 } });
    assert.equal(book.plan("package_1", "quarterly"), 1300000);
    assert.equal(book.plan("package_1", "yearly"), 4800000);
    assert.throws(() => makeBook("inr", { package_1: { month: 500000 } }).plan("package_1", "quarterly"), /not set yet/);
  });
});

describe("contacts per sub-account", () => {
  test("an unlimited plan never counts contacts", async () => {
    const db = fakeDb({ planId: "package_3", contacts: 5_000_000 });
    const r = await contactRoom(db, "S1", "A1");
    assert.equal(r.room, Infinity);
    assert.equal(db.seen.some((q) => q.sql.includes("FROM contacts")), false);
  });

  test("no billing account: no cap", async () => {
    assert.equal((await contactRoom(fakeDb({ planId: null }), "S1", "A1")).room, Infinity);
  });

  test("Package 1: room until 100,000; the count reads at most limit + 1 rows", async () => {
    const db = fakeDb({ planId: "package_1", contacts: 99_998 });
    const r = await contactRoom(db, "S1", "A1");
    assert.deepEqual([r.limit, r.used, r.room, r.planName], [100000, 99998, 2, "Package 1"]);
    assert.equal(db.seen.find((q) => q.sql.includes("FROM contacts")).params[1], 100001);
    await assertContactRoom(fakeDb({ planId: "package_1", contacts: 99_999 }), "S1", "A1");
  });

  test("at the limit: refused with a plain sentence (403)", async () => {
    await assert.rejects(assertContactRoom(fakeDb({ planId: "package_2", contacts: 200_000 }), "S1", "A1"), (err) => {
      assert.ok(err instanceof ContactLimitError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.message, "This sub-account has reached the 200,000 contacts its Package 2 plan allows. Upgrade the agency's plan in Settings → Billing to add more.");
      assert.equal(err.message, contactLimitMessage({ limit: 200000, planName: "Package 2" }));
      return true;
    });
  });

  test("the agency is looked up from the sub-account when it is not given", async () => {
    const db = fakeDb({ planId: "package_1", contacts: 10 });
    assert.equal((await contactRoom(db, "S1")).room, 99990);
    assert.ok(db.seen.some((q) => q.sql.includes("FROM sub_accounts")));
  });

  test("message without a plan name", () => {
    assert.match(contactLimitMessage({ limit: 5, planName: null }), /5 contacts its current plan allows/);
  });
});
