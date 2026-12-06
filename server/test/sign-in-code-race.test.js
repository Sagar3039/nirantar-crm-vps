/**
 * Emailed sign-in / reset codes (src/admin/signIn.js redeemCode): five wrong codes lock the code. The check used to read
 * `tries` and write `tries + 1` without locking the row, so guesses sent in parallel all counted as the first one and
 * the lock never closed: a 6-digit code could be brute-forced in bursts. This test sends a burst of wrong guesses at
 * once and then the right code: at most five guesses may be checked, and the right code must then be refused (locked).
 * The pool handed to signIn holds plain (unlocked) reads of a code row until six are in flight, which is the
 * interleaving a burst from many networks gets on a busy server; a locked read (FOR UPDATE in a transaction) is not
 * held, because it goes through pool.connect().
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { createSignIn } from "../src/admin/signIn.js";
import { createFakeAuthAdmin } from "../src/auth/firebaseAdmin.js";

let db;
let signIn;
const mails = [];
const fake = createFakeAuthAdmin();
const EMAIL = "race.target@example.test";

before(async () => {
  db = await startPg();
  await fake.createUser({ email: EMAIL, emailVerified: true });
  const held = [];
  const racyPool = {
    connect: () => db.pool.connect(),
    query(text, params) {
      if (!/FROM verification_codes WHERE key/.test(String(text)) || !/^\s*SELECT/i.test(String(text))) return db.pool.query(text, params);
      return new Promise((resolve) => {
        held.push(resolve);
        const release = () => held.splice(0).forEach((r) => r());
        if (held.length >= 6) release();
        else setTimeout(release, 1500);
      }).then(() => db.pool.query(text, params));
    },
  };
  signIn = createSignIn({ pool: racyPool, authAdmin: fake, mail: async (m) => { mails.push(m); return { id: "m" }; } });
});
after(async () => { await db?.stop(); });

const req = (n) => ({ ip: `198.51.100.${n % 250}`, headers: {} });
const codeOf = (m) => /(\d{6})/.exec(`${m?.text || ""} ${m?.html || ""}`)?.[1];

test("a burst of parallel wrong codes locks the emailed code; the right code is then refused", async () => {
  await signIn.sendOtp(req(1), { channel: "email", email: EMAIL, mode: "login" });
  const code = codeOf(mails.at(-1));
  assert.match(code || "", /^\d{6}$/, "the sign-in code was emailed");
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, "0");

  const burst = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => signIn.verifyOtp(req(i + 2), { channel: "email", email: EMAIL, code: wrong })));
  assert.equal(burst.filter((r) => r.status === "fulfilled").length, 0, "no wrong code signs in");
  // Only MAX_TRIES (5) guesses may be compared with the code; every later one must be refused by the lock.
  const checked = burst.filter((r) => r.reason?.code !== "resource-exhausted").length;
  assert.ok(checked <= 5, `${checked} of 12 parallel guesses were checked against the code; at most 5 may be`);

  const { rows } = await db.pool.query("SELECT tries, locked_until FROM verification_codes WHERE key = $1", [`email_login|${EMAIL}`]);
  assert.ok(rows[0], "the code row is still there");
  assert.ok(rows[0].tries >= 5, `every wrong guess counted (tries = ${rows[0].tries})`);
  assert.ok(rows[0].locked_until && new Date(rows[0].locked_until) > new Date(), "the code is locked");

  await assert.rejects(signIn.verifyOtp(req(99), { channel: "email", email: EMAIL, code }), (err) => err?.code === "resource-exhausted");
});
