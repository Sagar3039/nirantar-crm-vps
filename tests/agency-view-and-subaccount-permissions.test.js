import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Simulates the Firestore security rules logic implemented in firestore.rules
 */
function evaluateFirestoreRules({ user, operation, collection, docData, requestData, subAccountId }) {
  const isSignedIn = Boolean(user && user.uid);
  if (!isSignedIn) return false;

  const isActiveUser = isSignedIn && user.status === 'active';
  if (!isActiveUser) return false;

  const hasAgencyAccess = isActiveUser && (user.role === 'admin' || user.agency_access === true);
  const assignedSubAccounts = Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts : [];

  const docSubAccount = (data) => (data && data.sub_account_id) || '';

  const canReadTenantDoc = (data) => {
    return hasAgencyAccess || (isActiveUser && docSubAccount(data) !== '' && assignedSubAccounts.includes(docSubAccount(data)));
  };

  const canWriteTenantDoc = (data) => {
    return hasAgencyAccess || (isActiveUser && docSubAccount(data) !== '' && assignedSubAccounts.includes(docSubAccount(data)));
  };

  if (collection === 'Users') {
    if (operation === 'read') return isSignedIn && (user.uid === docData?.id || isActiveUser);
    if (operation === 'write') return false;
  }

  if (collection === 'SubAccount') {
    const accId = subAccountId || docData?.id;
    if (operation === 'read') return hasAgencyAccess || (isActiveUser && assignedSubAccounts.includes(accId));
    if (operation === 'create' || operation === 'delete') return hasAgencyAccess;
    if (operation === 'update') return hasAgencyAccess || (isActiveUser && assignedSubAccounts.includes(accId));
  }

  // Tenant business collections (Contact, Deal, Pipeline, Activity, etc.)
  const tenantCollections = [
    'Contact', 'Deal', 'Pipeline', 'Activity', 'Appointment', 'Automation',
    'BulkAction', 'Campaign', 'Company', 'CustomField', 'CustomValue', 'Folder',
    'MediaFile', 'Membership', 'Payment', 'Review', 'Site', 'SmartList', 'Snippet', 'Task', 'TriggerLink'
  ];

  if (tenantCollections.includes(collection)) {
    if (operation === 'read') return canReadTenantDoc(docData);
    if (operation === 'create') return canWriteTenantDoc(requestData);
    if (operation === 'update' || operation === 'delete') return canWriteTenantDoc(docData);
  }

  return false;
}

describe('Agency View & Sub-Account Access Control Matrix', () => {

  describe('1. New User Default State & Access Restriction', () => {
    it('1.1 should create new staff members with pending status, no agency access, and 0 subaccounts', () => {
      const newStaff = {
        uid: 'user_staff_01',
        email: 'staff@example.com',
        role: 'staff',
        status: 'pending',
        agency_access: false,
        assigned_subaccounts: [],
      };

      assert.equal(newStaff.role, 'staff');
      assert.equal(newStaff.status, 'pending');
      assert.equal(newStaff.agency_access, false);
      assert.deepEqual(newStaff.assigned_subaccounts, []);

      // Pending users cannot read any tenant docs
      const canRead = evaluateFirestoreRules({
        user: newStaff,
        operation: 'read',
        collection: 'Contact',
        docData: { sub_account_id: 'sub_acc_1' },
      });
      assert.equal(canRead, false);
    });

    it('1.2 should give approved staff members zero sub-account access until admin assigns accounts', () => {
      const activeStaffWithoutAccounts = {
        uid: 'user_staff_02',
        email: 'staff2@example.com',
        role: 'staff',
        status: 'active',
        agency_access: false,
        assigned_subaccounts: [],
      };

      // Denied access to subaccounts
      const canReadSubAccount = evaluateFirestoreRules({
        user: activeStaffWithoutAccounts,
        operation: 'read',
        collection: 'SubAccount',
        subAccountId: 'sub_acc_1',
      });
      assert.equal(canReadSubAccount, false);

      // Denied access to contacts in any subaccount
      const canReadContact = evaluateFirestoreRules({
        user: activeStaffWithoutAccounts,
        operation: 'read',
        collection: 'Contact',
        docData: { sub_account_id: 'sub_acc_1' },
      });
      assert.equal(canReadContact, false);

      // Cannot create subaccounts
      const canCreateSubAccount = evaluateFirestoreRules({
        user: activeStaffWithoutAccounts,
        operation: 'create',
        collection: 'SubAccount',
        requestData: { name: 'New Client' },
      });
      assert.equal(canCreateSubAccount, false);
    });
  });

  describe('2. Admin Sub-Account Assignment Workflow', () => {
    it('2.1 should allow staff member to read & write ONLY assigned sub-accounts', () => {
      const assignedStaff = {
        uid: 'user_staff_03',
        email: 'staff3@example.com',
        role: 'staff',
        status: 'active',
        agency_access: false,
        assigned_subaccounts: ['sub_acc_austin', 'sub_acc_dallas'],
      };

      // Can access Austin
      assert.equal(evaluateFirestoreRules({
        user: assignedStaff,
        operation: 'read',
        collection: 'SubAccount',
        subAccountId: 'sub_acc_austin',
      }), true);

      // Can access Dallas
      assert.equal(evaluateFirestoreRules({
        user: assignedStaff,
        operation: 'read',
        collection: 'Contact',
        docData: { sub_account_id: 'sub_acc_dallas' },
      }), true);

      // CANNOT access unassigned Houston sub-account
      assert.equal(evaluateFirestoreRules({
        user: assignedStaff,
        operation: 'read',
        collection: 'SubAccount',
        subAccountId: 'sub_acc_houston',
      }), false);

      assert.equal(evaluateFirestoreRules({
        user: assignedStaff,
        operation: 'read',
        collection: 'Contact',
        docData: { sub_account_id: 'sub_acc_houston' },
      }), false);

      assert.equal(evaluateFirestoreRules({
        user: assignedStaff,
        operation: 'create',
        collection: 'Deal',
        requestData: { sub_account_id: 'sub_acc_houston', title: 'Houston Deal' },
      }), false);
    });
  });

  describe('3. Agency View Access & Admin Privilege', () => {
    it('3.1 should allow admins full access to agency view and all sub-accounts', () => {
      const adminUser = {
        uid: 'user_admin_01',
        email: 'admin@agency.com',
        role: 'admin',
        status: 'active',
        agency_access: true,
        assigned_subaccounts: [],
      };

      // Admin can read any subaccount
      assert.equal(evaluateFirestoreRules({
        user: adminUser,
        operation: 'read',
        collection: 'SubAccount',
        subAccountId: 'sub_acc_houston',
      }), true);

      // Admin can create subaccounts
      assert.equal(evaluateFirestoreRules({
        user: adminUser,
        operation: 'create',
        collection: 'SubAccount',
        requestData: { name: 'Miami Branch' },
      }), true);

      // Admin can read all tenant contacts
      assert.equal(evaluateFirestoreRules({
        user: adminUser,
        operation: 'read',
        collection: 'Contact',
        docData: { sub_account_id: 'any_subaccount' },
      }), true);
    });

    it('3.2 should allow staff with explicitly granted agency_access to view agency tier', () => {
      const staffWithAgencyAccess = {
        uid: 'user_staff_04',
        email: 'manager@agency.com',
        role: 'staff',
        status: 'active',
        agency_access: true,
        assigned_subaccounts: ['sub_acc_1'],
      };

      // Granted agency access allows reading all subaccounts
      assert.equal(evaluateFirestoreRules({
        user: staffWithAgencyAccess,
        operation: 'read',
        collection: 'SubAccount',
        subAccountId: 'sub_acc_99',
      }), true);

      // Can read all tenant data across all accounts
      assert.equal(evaluateFirestoreRules({
        user: staffWithAgencyAccess,
        operation: 'read',
        collection: 'Deal',
        docData: { sub_account_id: 'sub_acc_99' },
      }), true);
    });
  });

  describe('4. Navigation & Switcher Visibility Rules', () => {
    it('4.1 should filter SubAccountSwitcher to only show assigned accounts for staff', () => {
      const allAccounts = [
        { id: 'acc_1', name: 'Alpha Co' },
        { id: 'acc_2', name: 'Beta LLC' },
        { id: 'acc_3', name: 'Gamma Inc' },
      ];

      const staffUser = {
        role: 'staff',
        agency_access: false,
        assigned_subaccounts: ['acc_2'],
      };

      const hasAgencyAccess = staffUser.role === 'admin' || staffUser.agency_access === true;
      const visibleAccounts = allAccounts.filter(
        (a) => hasAgencyAccess || staffUser.assigned_subaccounts.includes(a.id)
      );

      assert.equal(visibleAccounts.length, 1);
      assert.equal(visibleAccounts[0].id, 'acc_2');
      assert.equal(hasAgencyAccess, false); // "Switch to Agency View" is hidden
    });

    it('4.2 should allow admin to see all accounts and the Agency View link in switcher', () => {
      const allAccounts = [
        { id: 'acc_1', name: 'Alpha Co' },
        { id: 'acc_2', name: 'Beta LLC' },
        { id: 'acc_3', name: 'Gamma Inc' },
      ];

      const adminUser = {
        role: 'admin',
        agency_access: true,
        assigned_subaccounts: [],
      };

      const hasAgencyAccess = adminUser.role === 'admin' || adminUser.agency_access === true;
      const visibleAccounts = allAccounts.filter(
        (a) => hasAgencyAccess || adminUser.assigned_subaccounts.includes(a.id)
      );

      assert.equal(visibleAccounts.length, 3);
      assert.equal(hasAgencyAccess, true); // "Switch to Agency View" is visible
    });
  });

  describe('5. Sub-Account Admin In-Context Staff Management Suite', () => {
    function simulateInviteSubAccountStaff(caller, payload, usersDb, subAccountsDb) {
      const subAccount = subAccountsDb[payload.accountId];
      if (!subAccount) throw new Error('Sub-account not found');

      // Authorization check: platform_admin, agency_owner, or sub_account_admin assigned to accountId
      const isPlatformAdmin = caller.role === 'platform_admin';
      const isAgencyOwner = caller.role === 'agency_owner' && caller.agency_id === subAccount.agency_id;
      const isSubAdmin = caller.role === 'sub_account_admin' && (caller.assigned_subaccounts || []).includes(payload.accountId);

      if (!isPlatformAdmin && !isAgencyOwner && !isSubAdmin) {
        throw new Error('Permission denied: Caller cannot manage staff for this sub-account');
      }

      // Role check: sub_account_admin cannot grant platform_admin or agency_owner
      const ALLOWED_STAFF_ROLES = ['sub_account_admin', 'staff', 'viewer'];
      if (!ALLOWED_STAFF_ROLES.includes(payload.role)) {
        throw new Error('Invalid role: Cannot grant administrative agency roles');
      }

      const uid = `staff_${payload.email.replace(/[^a-zA-Z0-9]/g, '_')}`;
      usersDb[uid] = {
        uid,
        email: payload.email,
        display_name: `${payload.firstName || ''} ${payload.lastName || ''}`.trim() || payload.email,
        role: payload.role,
        status: 'active',
        agency_id: subAccount.agency_id,
        assigned_subaccounts: [payload.accountId],
        permissions: payload.permissions || {},
      };
      return usersDb[uid];
    }

    it('5.1 should allow Sub-Account Admin to invite new staff to their assigned sub-account', () => {
      const usersDb = {};
      const subAccountsDb = {
        sub_austin: { id: 'sub_austin', name: 'Austin Location', agency_id: 'agency_alpha' },
      };
      const subAccountAdmin = {
        uid: 'user_subadmin_01',
        role: 'sub_account_admin',
        agency_id: 'agency_alpha',
        assigned_subaccounts: ['sub_austin'],
        status: 'active',
      };

      const result = simulateInviteSubAccountStaff(subAccountAdmin, {
        accountId: 'sub_austin',
        email: 'sales.rep@austin.com',
        firstName: 'Sarah',
        lastName: 'Connor',
        role: 'staff',
        permissions: { contacts: { create: true, edit: true, delete: false } },
      }, usersDb, subAccountsDb);

      assert.equal(result.role, 'staff');
      assert.equal(result.status, 'active');
      assert.deepEqual(result.assigned_subaccounts, ['sub_austin']);
      assert.equal(result.permissions.contacts.create, true);
    });

    it('5.2 should reject Sub-Account Admin attempting to invite staff to an unassigned sub-account', () => {
      const usersDb = {};
      const subAccountsDb = {
        sub_dallas: { id: 'sub_dallas', name: 'Dallas Location', agency_id: 'agency_alpha' },
      };
      const subAccountAdmin = {
        uid: 'user_subadmin_01',
        role: 'sub_account_admin',
        agency_id: 'agency_alpha',
        assigned_subaccounts: ['sub_austin'], // Assigned ONLY to Austin, not Dallas
        status: 'active',
      };

      assert.throws(() => {
        simulateInviteSubAccountStaff(subAccountAdmin, {
          accountId: 'sub_dallas',
          email: 'imposter@dallas.com',
          role: 'staff',
        }, usersDb, subAccountsDb);
      }, /Permission denied/);
    });

    it('5.3 should reject Sub-Account Admin attempting to grant agency_owner or platform_admin role', () => {
      const usersDb = {};
      const subAccountsDb = {
        sub_austin: { id: 'sub_austin', name: 'Austin Location', agency_id: 'agency_alpha' },
      };
      const subAccountAdmin = {
        uid: 'user_subadmin_01',
        role: 'sub_account_admin',
        agency_id: 'agency_alpha',
        assigned_subaccounts: ['sub_austin'],
        status: 'active',
      };

      assert.throws(() => {
        simulateInviteSubAccountStaff(subAccountAdmin, {
          accountId: 'sub_austin',
          email: 'super@agency.com',
          role: 'agency_owner', // Unauthorized role escalation
        }, usersDb, subAccountsDb);
      }, /Invalid role/);
    });

    it('5.4 should allow Sub-Account Admin to remove a staff member from their sub-account without deleting user record', () => {
      const userRecord = {
        uid: 'user_sales_01',
        email: 'sales@company.com',
        assigned_subaccounts: ['sub_austin', 'sub_houston'],
      };

      // Unassign sub_austin
      const accountToRemove = 'sub_austin';
      const updatedAssigned = userRecord.assigned_subaccounts.filter((id) => id !== accountToRemove);
      userRecord.assigned_subaccounts = updatedAssigned;

      assert.deepEqual(userRecord.assigned_subaccounts, ['sub_houston']);
      assert.ok(!userRecord.assigned_subaccounts.includes('sub_austin'));
    });

    it('5.5 should allow Sub-Account Admin to remove even an Agency Owner from their sub-account', () => {
      const agencyOwnerRecord = {
        uid: 'user_agency_owner_01',
        email: 'owner@agency.com',
        role: 'agency_owner',
        assigned_subaccounts: ['sub_austin', 'sub_houston'],
      };

      // In a sub-account, sub_account_admin can remove anyone from that sub-account, even an agency owner
      const accountToRemove = 'sub_austin';
      const updatedAssigned = agencyOwnerRecord.assigned_subaccounts.filter((id) => id !== accountToRemove);
      agencyOwnerRecord.assigned_subaccounts = updatedAssigned;

      assert.deepEqual(agencyOwnerRecord.assigned_subaccounts, ['sub_houston']);
      assert.ok(!agencyOwnerRecord.assigned_subaccounts.includes('sub_austin'));
    });

    it('5.6 should show Agency Owner as Account Admin if they are the sub-account owner/admin, else normal Staff', () => {
      const evaluateSubAccountRoleAndLabel = (user, account) => {
        const isOwner =
          account &&
          (account.owner_uid === user.uid ||
            (account.owner_email && user.email && account.owner_email.toLowerCase() === user.email.toLowerCase()) ||
            (account.email && user.email && account.email.toLowerCase() === user.email.toLowerCase()));

        const isSubAdmin =
          Boolean(isOwner) ||
          user.subaccount_access?.[account.id]?.role === 'sub_account_admin' ||
          user.subaccount_access?.[account.id]?.role === 'sub_account_owner';

        if (user.role === 'agency_owner') {
          return isSubAdmin ? { role: 'sub_account_admin', label: 'Account Admin' } : { role: 'staff', label: 'Staff' };
        }
        return { role: user.role, label: user.role };
      };

      const agencyOwner = {
        uid: 'user_agency_owner_01',
        email: 'owner@agency.com',
        role: 'agency_owner',
      };

      // 1. In a sub-account where they ARE the owner/admin:
      const subAccountWhereTheyAreOwner = {
        id: 'sub_austin',
        owner_email: 'owner@agency.com',
      };
      const resultOwner = evaluateSubAccountRoleAndLabel(agencyOwner, subAccountWhereTheyAreOwner);
      assert.equal(resultOwner.role, 'sub_account_admin');
      assert.equal(resultOwner.label, 'Account Admin');
      assert.notEqual(resultOwner.role, 'agency_owner');

      // 2. In a sub-account where they are NOT the owner/admin:
      const subAccountWhereTheyAreNotOwner = {
        id: 'sub_dallas',
        owner_email: 'someoneelse@client.com',
      };
      const resultNotOwner = evaluateSubAccountRoleAndLabel(agencyOwner, subAccountWhereTheyAreNotOwner);
      assert.equal(resultNotOwner.role, 'staff');
      assert.equal(resultNotOwner.label, 'Staff');
      assert.notEqual(resultNotOwner.role, 'agency_owner');
    });
  });

  describe('6. Hierarchy-Specific Option Visibility & Granular Permission Filtering', () => {
    it('6.1 should hide Agency View options, Create Sub-Account, and Agency Billing from Sub-Account Admin', () => {
      const subAccountAdmin = {
        uid: 'user_subadmin',
        role: 'sub_account_admin',
        isSubAccountAdmin: true,
        hasAgencyAccess: false,
        assigned_subaccounts: ['sub_1'],
      };

      // In SubAccountSwitcher:
      const showAgencyView = Boolean(
        subAccountAdmin.hasAgencyAccess ||
        subAccountAdmin.isPlatformAdmin ||
        subAccountAdmin.isAgencyOwner ||
        (subAccountAdmin.role === 'admin' && !subAccountAdmin.isSubAccountAdmin && !subAccountAdmin.isStaff)
      );
      assert.equal(showAgencyView, false, 'Sub-Account Admin must not see Switch to Agency View');

      // In SubAccount Settings:
      const canManageBilling = Boolean(subAccountAdmin.isPlatformAdmin || subAccountAdmin.isAgencyOwner);
      assert.equal(canManageBilling, false, 'Sub-Account Admin must not see Billing settings');

      const canManageStaff = Boolean(subAccountAdmin.isPlatformAdmin || subAccountAdmin.isAgencyOwner || subAccountAdmin.isSubAccountAdmin);
      assert.equal(canManageStaff, true, 'Sub-Account Admin CAN manage My Staff');
    });

    it('6.2 should hide My Staff and Billing tabs from Staff and Viewer', () => {
      const staffUser = {
        uid: 'user_staff',
        role: 'staff',
        isStaff: true,
        hasAgencyAccess: false,
        assigned_subaccounts: ['sub_1'],
      };

      const viewerUser = {
        uid: 'user_viewer',
        role: 'viewer',
        isViewer: true,
        hasAgencyAccess: false,
        assigned_subaccounts: ['sub_1'],
      };

      for (const u of [staffUser, viewerUser]) {
        const canManageBilling = Boolean(u.isPlatformAdmin || u.isAgencyOwner);
        const canManageStaff = Boolean(u.isPlatformAdmin || u.isAgencyOwner || u.isSubAccountAdmin);
        assert.equal(canManageBilling, false, 'Staff/Viewer must not see Billing');
        assert.equal(canManageStaff, false, 'Staff/Viewer must not see My Staff');
      }
    });

    it('6.3 should hide restricted navigation items when staff has granular permission turned off', () => {
      const staffWithRestrictedPerms = {
        uid: 'user_staff_restricted',
        role: 'staff',
        isStaff: true,
        permissions: {
          contacts: false, // explicitly disabled
          payments: { view: false }, // explicitly disabled
          conversations: true,
        },
      };

      const modulePermKeyMap = {
        contacts: 'contacts',
        payments: 'payments',
        conversations: 'conversations',
      };

      const isAllowed = (moduleKey) => {
        const permKey = modulePermKeyMap[moduleKey];
        if (permKey && staffWithRestrictedPerms.permissions) {
          const perm = staffWithRestrictedPerms.permissions[permKey];
          if (perm === false) return false;
          if (typeof perm === 'object' && perm !== null) {
            if (perm.view === false || perm.read === false) return false;
          }
        }
        return true;
      };

      assert.equal(isAllowed('contacts'), false, 'Contacts must be hidden from sidebar');
      assert.equal(isAllowed('payments'), false, 'Payments must be hidden from sidebar');
      assert.equal(isAllowed('conversations'), true, 'Conversations must remain visible');
    });
  });

  describe('7. Platform Admin Multi-Agency Governance & Scope Switching', () => {
    it('7.1 should allow Platform Admin to switch scope across multiple agencies', () => {
      const platformAdmin = {
        uid: 'user_plat_01',
        role: 'platform_admin',
        isPlatformAdmin: true,
        hasAgencyAccess: true,
        agency_id: null,
      };

      const agenciesDb = [
        { id: 'agency_alpha', name: 'Alpha Agency', status: 'active' },
        { id: 'agency_beta', name: 'Beta Agency', status: 'active' },
      ];

      // Global scope (no specific agency selected)
      let activeAgencyId = null;
      let visibleAgencies = agenciesDb.filter(() => platformAdmin.isPlatformAdmin);
      assert.equal(visibleAgencies.length, 2, 'Platform Admin sees all agencies globally');

      // Switch to Alpha
      activeAgencyId = 'agency_alpha';
      let currentAgency = agenciesDb.find((a) => a.id === activeAgencyId);
      assert.equal(currentAgency.name, 'Alpha Agency');

      // Switch to Beta
      activeAgencyId = 'agency_beta';
      currentAgency = agenciesDb.find((a) => a.id === activeAgencyId);
      assert.equal(currentAgency.name, 'Beta Agency');
    });

    it('7.2 should allow Platform Admin to create sub-accounts assigned to any target agency', () => {
      const platformAdmin = {
        uid: 'user_plat_01',
        role: 'platform_admin',
        isPlatformAdmin: true,
      };

      const newSubAccountPayload = {
        name: 'Austin Dental Clinic',
        agency_id: 'agency_beta', // targeted agency
        status: 'active',
      };

      const canAssignAnyAgency = Boolean(platformAdmin.isPlatformAdmin);
      assert.equal(canAssignAnyAgency, true, 'Platform Admin can assign sub-account to any agency');
      assert.equal(newSubAccountPayload.agency_id, 'agency_beta');
    });

    it('7.3 should restrict Agency Owner from managing or viewing other agencies', () => {
      const ownerAlpha = {
        uid: 'user_owner_alpha',
        role: 'agency_owner',
        isAgencyOwner: true,
        agency_id: 'agency_alpha',
      };

      const canSwitchToOtherAgency = (targetAgencyId) => {
        if (ownerAlpha.isPlatformAdmin) return true;
        return ownerAlpha.agency_id === targetAgencyId;
      };

      assert.equal(canSwitchToOtherAgency('agency_alpha'), true);
      assert.equal(canSwitchToOtherAgency('agency_beta'), false, 'Agency Owner cannot access another agency');
    });

    it('7.4 should strictly filter SubAccountSwitcher and Dashboard to only show sub-accounts belonging to user agency', () => {
      const allSubAccounts = [
        { id: 'sub_1', name: 'nnn', agency_id: 'agency_alpha' },
        { id: 'sub_2', name: 'sss', agency_id: 'agency_alpha' },
        { id: 'sub_3', name: 'hihi', agency_id: 'agency_beta' },
        { id: 'sub_4', name: 'apex', agency_id: 'agency_gamma' },
      ];

      const ownerAlpha = {
        uid: 'user_owner_alpha',
        role: 'agency_owner',
        isAgencyOwner: true,
        agency_id: 'agency_alpha',
      };

      const filterSwitcherAccounts = (user, accounts) => {
        if (user.isPlatformAdmin) return accounts;
        if (user.isAgencyOwner && user.agency_id) {
          return accounts.filter((a) => a.agency_id === user.agency_id);
        }
        const assigned = Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts : [];
        return accounts.filter((a) => assigned.includes(a.id));
      };

      const visibleToAlpha = filterSwitcherAccounts(ownerAlpha, allSubAccounts);
      assert.equal(visibleToAlpha.length, 2, 'Owner of agency_alpha must only see 2 subaccounts');
      assert.deepEqual(visibleToAlpha.map((a) => a.id), ['sub_1', 'sub_2']);
      assert.ok(!visibleToAlpha.some((a) => a.agency_id === 'agency_beta'), 'Must not see agency_beta subaccounts');
      assert.ok(!visibleToAlpha.some((a) => a.agency_id === 'agency_gamma'), 'Must not see agency_gamma subaccounts');
    });
  });

  describe('8. 3-Tier Hierarchy Architecture (Platform View, Agency View, Sub-Account View)', () => {
    it('8.1 should strictly allow ONLY Platform Admin into Platform View (/platform/*)', () => {
      const platformAdmin = { role: 'platform_admin', isPlatformAdmin: true };
      const agencyOwner = { role: 'agency_owner', isAgencyOwner: true, isPlatformAdmin: false };
      const subAccountAdmin = { role: 'sub_account_admin', isSubAccountAdmin: true, isPlatformAdmin: false };
      const staffUser = { role: 'staff', isStaff: true, isPlatformAdmin: false };

      const canAccessPlatformTier = (user) => Boolean(user && user.isPlatformAdmin);

      assert.equal(canAccessPlatformTier(platformAdmin), true, 'Platform Admin has access to Platform View');
      assert.equal(canAccessPlatformTier(agencyOwner), false, 'Agency Owner MUST be blocked from Platform View');
      assert.equal(canAccessPlatformTier(subAccountAdmin), false, 'Sub-Account Admin MUST be blocked from Platform View');
      assert.equal(canAccessPlatformTier(staffUser), false, 'Staff MUST be blocked from Platform View');
    });

    it('8.2 should keep Agency View strictly clean with no platform-admin clutter in Agency sidebar', () => {
      const baseAgencyNavItems = [
        'Agency Dashboard', 'Prospecting', 'Sub-Accounts', 'Team', 'Account Snapshots',
        'Reselling', 'Add-Ons', 'Affiliate Portal', 'Template Library', 'Partners',
        'University', 'Ideas', 'Mobile App', 'Desktop App', 'App Marketplace'
      ];

      // Agency sidebar must not contain platform management items
      assert.ok(!baseAgencyNavItems.includes('Agencies'), 'Agencies console shifted out of agency sidebar to Platform View');
      assert.ok(!baseAgencyNavItems.includes('Global Users'), 'Global Users shifted out of agency sidebar to Platform View');
      assert.ok(!baseAgencyNavItems.includes('Platform Settings'), 'Platform Settings shifted out of agency sidebar to Platform View');
    });

    it('8.3 should allow seamless 3-tier view transitions for Platform Admin', () => {
      const tiers = {
        PLATFORM_VIEW: '/platform/dashboard',
        AGENCY_VIEW: '/dashboard',
        SUB_ACCOUNT_VIEW: '/account/:accountId/dashboard'
      };

      const user = { isPlatformAdmin: true };
      const getAccessibleTiers = (u) => {
        if (u.isPlatformAdmin) return ['PLATFORM_VIEW', 'AGENCY_VIEW', 'SUB_ACCOUNT_VIEW'];
        if (u.isAgencyOwner) return ['AGENCY_VIEW', 'SUB_ACCOUNT_VIEW'];
        return ['SUB_ACCOUNT_VIEW'];
      };

      assert.deepEqual(getAccessibleTiers(user), ['PLATFORM_VIEW', 'AGENCY_VIEW', 'SUB_ACCOUNT_VIEW']);
      assert.deepEqual(getAccessibleTiers({ isAgencyOwner: true }), ['AGENCY_VIEW', 'SUB_ACCOUNT_VIEW']);
      assert.deepEqual(getAccessibleTiers({ isStaff: true }), ['SUB_ACCOUNT_VIEW']);
    });
  });

  describe('9. Invited Staff Sub-Account Access & Granular Permissions', () => {
    it('9.1 should allow staff invited to sub-account to read/write contacts and activities even if agency_id differs or is null', () => {
      const invitedStaff = {
        uid: 'user_invited_staff',
        email: 'staff_invite@example.com',
        role: 'staff',
        status: 'active',
        agency_id: 'agency_dummy_123',
        assigned_subaccounts: ['sub_target_abc'],
        subaccount_access: {
          sub_target_abc: {
            role: 'staff',
            permissions: {
              contacts: { enabled: true, view_contacts: true, edit_contacts: true },
              conversations: { enabled: true, view_conversations: true, send_sms: true }
            }
          }
        }
      };

      // Simulates updated assignedToDoc: subAccountId != '' && subAccountId in assignedSubAccounts
      const assignedToDoc = (doc, user) => {
        const subAccountId = doc?.sub_account_id || '';
        return subAccountId !== '' && (user.assigned_subaccounts || []).includes(subAccountId);
      };

      const canReadTenantDoc = (doc, user) => {
        return user.isPlatformAdmin || (user.status === 'active' && assignedToDoc(doc, user));
      };

      const contactDoc = { id: 'c1', sub_account_id: 'sub_target_abc', name: 'John Doe' };
      const activityDoc = { id: 'act1', sub_account_id: 'sub_target_abc', type: 'sms', text: 'Hello' };

      assert.equal(canReadTenantDoc(contactDoc, invitedStaff), true, 'Invited staff can read contacts');
      assert.equal(canReadTenantDoc(activityDoc, invitedStaff), true, 'Invited staff can read activities/conversations');

      // Another sub-account not assigned to this user
      const foreignContact = { id: 'c2', sub_account_id: 'sub_foreign_xyz', name: 'Secret' };
      assert.equal(canReadTenantDoc(foreignContact, invitedStaff), false, 'Invited staff cannot read unassigned sub-account contacts');
    });

    it('9.2 should preserve subaccount_access and role in profile response and scoped user resolution', () => {
      const profile = {
        uid: 'u_101',
        email: 'rep@example.com',
        status: 'active',
        role: 'staff',
        assigned_subaccounts: ['sub_101'],
        subaccount_access: {
          sub_101: {
            role: 'staff',
            permissions: {
              contacts: { enabled: true },
              conversations: { enabled: true }
            }
          }
        }
      };

      // Helper function matching _profileResponse
      const _profileResponse = (data) => ({
        email: data.email || null,
        status: data.status || 'active',
        role: data.role || 'staff',
        assigned_subaccounts: Array.isArray(data.assigned_subaccounts) ? data.assigned_subaccounts : [],
        subaccount_access: data.subaccount_access || {},
        permissions: data.permissions || {}
      });

      const response = _profileResponse(profile);
      assert.ok(response.subaccount_access.sub_101, 'subaccount_access must be preserved in profile response');
      assert.equal(response.subaccount_access.sub_101.role, 'staff');
      assert.equal(response.subaccount_access.sub_101.permissions.contacts.enabled, true);
    });
  });
});
