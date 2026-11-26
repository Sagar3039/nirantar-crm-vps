/**
 * Seeds the e2e emulators: one agency (ag1) on the Agency Pro plan, one sub-account (acc1), an owner and a staff
 * login, call recordings, a course with lessons and a free offer.
 * Uses the Admin SDK that the Cloud Functions already depend on (functions/node_modules).
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT, PROJECT_ID, HOST, PORTS, USERS, ACCOUNT_ID, AGENCY_ID, SUB_ACCOUNT_NAME } from './env.mjs';

// Pinned to the e2e emulators whatever the caller's environment says: this script must never see another project.
process.env.FIRESTORE_EMULATOR_HOST = `${HOST}:${PORTS.firestore}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = `${HOST}:${PORTS.auth}`;
delete process.env.GOOGLE_APPLICATION_CREDENTIALS;

const admin = createRequire(path.join(REPO_ROOT, 'functions', 'package.json'))('firebase-admin');

const DAY = 86_400_000;

const RECORDINGS = [
  { id: 'RE1', kind: 'call', direction: 'inbound', from_number: '+15550101234', to_number: '+15559990000', contact_name: 'Jane Cooper', duration_seconds: 125, daysAgo: 0.1 },
  { id: 'RE2', kind: 'call', direction: 'outbound', from_number: '+15559990000', to_number: '+15550105678', contact_name: 'Raj Patel', duration_seconds: 342, daysAgo: 2 },
  { id: 'RE3', kind: 'voicemail', direction: 'inbound', from_number: '+15550109999', to_number: '+15559990000', contact_name: '', duration_seconds: 31, daysAgo: 25 },
  { id: 'RE4', kind: 'call', direction: 'outbound', from_number: '+15559990000', to_number: '+15550104444', contact_name: 'Old Call', duration_seconds: 60, daysAgo: 27 },
];
const COURSE = { id: 'c1', title: 'Getting Started' };
const OFFER = { id: 'o1', name: 'Free Starter' };

export async function seed() {
  const app = admin.initializeApp({ projectId: PROJECT_ID }, `e2e-seed-${Date.now()}`);
  const db = app.firestore();
  const auth = app.auth();
  const now = Date.now();
  const iso = new Date(now).toISOString();

  const createUser = async ({ email, password, name, phone, unverified = false }) => {
    const login = { password, displayName: name, emailVerified: !unverified, ...(phone ? { phoneNumber: phone } : {}) };
    const existing = await auth.getUserByEmail(email).catch(() => null);
    if (existing) return (await auth.updateUser(existing.uid, login)).uid;
    return (await auth.createUser({ email, ...login })).uid;
  };
  const ownerUid = await createUser(USERS.owner);
  const staffUid = await createUser(USERS.staff);
  const resetUid = await createUser(USERS.reset);
  const verifyUid = await createUser(USERS.unverified);

  const batch = db.batch();
  const set = (docPath, data) => batch.set(db.doc(docPath), data);

  set(`Agency/${AGENCY_ID}`, { name: 'Emu Agency', owner_uid: ownerUid, owner_email: USERS.owner.email, created_at: iso });
  set(`BillingAccount/agency_${AGENCY_ID}`, { key: `agency_${AGENCY_ID}`, kind: 'agency', agency_id: AGENCY_ID, status: 'active', plan_id: 'agency_pro', created_at: now });
  set(`SubAccount/${ACCOUNT_ID}`, {
    name: SUB_ACCOUNT_NAME, agency_id: AGENCY_ID, status: 'active', timezone: 'Asia/Kolkata', created_at: iso,
    settings: { call_recording_retention_days: 30, call_recording_mode: 'all', call_recording_notice: true },
  });

  set(`Users/${ownerUid}`, {
    // A phone on file: with texted codes on (the emulators' outbox), agency owners without one are asked to verify one first.
    email: USERS.owner.email, phone_number: '+919000000001', full_name: USERS.owner.name, role: 'agency_owner', agency_id: AGENCY_ID, agency_access: true,
    status: 'active', assigned_subaccounts: [ACCOUNT_ID], onboarding_completed: true, created_at: iso,
  });
  // Staff: Payments switched off (shown locked, with "ask for access"), contacts allowed without import / export.
  set(`Users/${staffUid}`, {
    email: USERS.staff.email, full_name: USERS.staff.name, role: 'staff', agency_id: AGENCY_ID, status: 'active',
    assigned_subaccounts: [ACCOUNT_ID], onboarding_completed: true, created_at: iso,
    permissions: { payments: { enabled: false }, contacts: { enabled: true, export_contacts: false, import_contacts: false } },
  });

  // Signs in by password, emailed code and texted code, and resets its password (password-reset.spec.js).
  set(`Users/${resetUid}`, {
    email: USERS.reset.email, phone_number: USERS.reset.phone, full_name: USERS.reset.name, display_name: USERS.reset.name, role: 'staff', agency_id: AGENCY_ID,
    status: 'active', assigned_subaccounts: [ACCOUNT_ID], onboarding_completed: true, created_at: iso,
  });

  // Neither email nor phone verified (contact-verification.spec.js): the reminder banner, then both verified.
  set(`Users/${verifyUid}`, {
    email: USERS.unverified.email, full_name: USERS.unverified.name, display_name: USERS.unverified.name, role: 'staff', agency_id: AGENCY_ID,
    status: 'active', assigned_subaccounts: [ACCOUNT_ID], onboarding_completed: true, created_at: iso,
  });

  for (const { daysAgo, ...rec } of RECORDINGS) {
    set(`CallRecording/${rec.id}`, {
      ...rec, recording_sid: rec.id, sub_account_id: ACCOUNT_ID, agency_id: AGENCY_ID, status: 'completed', trigger: 'auto',
      recording_notice: true, legal_hold: false, channels: 2,
      phone_keys: [rec.from_number, rec.to_number].map((n) => n.replace(/[^0-9]/g, '').slice(-10)),
      created_date: new Date(now - daysAgo * DAY).toISOString(),
    });
  }

  set(`Course/${COURSE.id}`, { sub_account_id: ACCOUNT_ID, agency_id: AGENCY_ID, title: COURSE.title, description: 'Intro course', status: 'published', order: 0, created_at: iso });
  set('CourseModule/m1', { sub_account_id: ACCOUNT_ID, course_id: COURSE.id, title: 'Welcome', order: 0 });
  set('Lesson/l1', { sub_account_id: ACCOUNT_ID, course_id: COURSE.id, module_id: 'm1', title: 'Hello', body: 'Welcome **aboard**', body_format: 'markdown', order: 0 });
  set('Lesson/l2', { sub_account_id: ACCOUNT_ID, course_id: COURSE.id, module_id: 'm1', title: 'Next steps', body: 'Plain text lesson', order: 1 });
  set(`Offer/${OFFER.id}`, { sub_account_id: ACCOUNT_ID, agency_id: AGENCY_ID, name: OFFER.name, type: 'free', price_type: 'free', price: 0, status: 'active', course_ids: [COURSE.id], created_at: iso });

  await batch.commit();
  await app.delete();
  return { ownerUid, staffUid, resetUid, verifyUid };
}

// `node tests/e2e/seed.mjs` seeds emulators started by hand (FIRESTORE / AUTH ports from firebase.e2e.json).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed().then((ids) => { console.log('e2e seed done', ids); }).catch((err) => { console.error(err); process.exit(1); });
}
