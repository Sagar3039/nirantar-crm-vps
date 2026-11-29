/** People and sub-accounts shaped like the Firestore Users / SubAccount documents, and a fake identity provider. */
export const SUBS = {
  S1: { id: "S1", agency_id: "A1", owner_uid: "owner1" },
  S2: { id: "S2", agency_id: "A2" },
  ORPHAN: { id: "ORPHAN" },
};

const active = (extra) => ({ status: "active", ...extra });

export const USERS = {
  platform: active({ role: "platform_admin" }),
  agencyOwner: active({ role: "agency_owner", agency_id: "A1" }),
  otherOwner: active({ role: "agency_owner", agency_id: "A2" }),
  owner1: active({ role: "staff", agency_id: "A1" }), // S1.owner_uid
  subAdmin: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "sub_account_admin" } } }),
  staff: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"] }),
  staffDelete: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "staff", permissions: { contacts: { delete_contacts: true } } } } }),
  staffLegacyDelete: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { delete: true } } }),
  staffNoEdit: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { edit_contacts: false } } }),
  staffNoImport: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { import_contacts: false } } }),
  staffNoBulk: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { bulk_actions: false } } }),
  staffModuleOff: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], permissions: { contacts: { enabled: false } } }),
  viewer: active({ role: "viewer", agency_id: "A1", assigned_subaccounts: ["S1"] }),
  scopedViewer: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], subaccount_access: { S1: { role: "viewer" } } }),
  outsider: active({ role: "staff", agency_id: "A2", assigned_subaccounts: ["S2"] }),
  invited: active({ role: "staff", agency_id: "A2", subaccount_access: { S1: { role: "staff" } } }),
  unassigned: active({ role: "staff", agency_id: "A1", assigned_subaccounts: [] }),
  pending: { status: "pending", role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"] },
  noRole: active({ agency_id: "A1", assigned_subaccounts: ["S1"] }),
  suspended: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], subaccount_access: { S1: { status: "suspended" } } }),
  restricted: active({ role: "staff", agency_id: "A1", assigned_subaccounts: ["S1"], restrict_assigned_data: true }),
};

/** tokens are "tok:<uid>"; "chat:<id>" is a website-chat token. state.locks / state.maintenance can be changed by tests. */
export function fakeIdentity(state = { locks: {}, maintenance: false }) {
  return {
    state,
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test` };
      if (t.startsWith("chat:")) return { uid: `chat_${t.slice(5)}`, chat_session: true };
      throw new Error("bad token");
    },
    async loadAccess(uid, accountId) {
      return {
        profile: USERS[uid] || null,
        subAccount: SUBS[accountId] || null,
        locks: state.locks[accountId] || {},
        maintenance: state.maintenance,
      };
    },
  };
}

export const auth = (uid) => ({ authorization: `Bearer tok:${uid}` });
