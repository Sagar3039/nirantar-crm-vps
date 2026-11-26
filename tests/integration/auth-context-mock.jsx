// Fixed stand-ins for the auth + plan providers so the real <App/> can be mounted without Firebase auth.
import React from 'react';
export const ROLES = { PLATFORM_ADMIN: 'platform_admin', AGENCY_OWNER: 'agency_owner', SUB_ACCOUNT_ADMIN: 'sub_account_admin', STAFF: 'staff', VIEWER: 'viewer' };
export const canPerform = () => true;
export const hasSubAccountAccess = () => true;
export const AuthProvider = ({ children }) => children;
const user = { uid: 'u1', email: 'owner@example.com', full_name: 'Test Owner', role: 'agency_owner', agency_id: 'ag1', status: 'active', isAgencyOwner: true, isPlatformAdmin: false, agency_access: true, hasAgencyAccess: true, assigned_subaccounts: [], permissions: {}, onboarding_completed: true };
// Which codes the platform can send (public auth config); tests flip these fields.
export const authConfig = { smsEnabled: false, emailCodeEnabled: false, needsBootstrap: false };
const requestAuthConfig = () => {};
const value = { user, authConfig, requestAuthConfig, isAuthenticated: true, isLoadingAuth: false, isLoadingPublicSettings: false, authError: null, activeAgencyId: 'ag1', logout() {}, refreshUserProfile: async () => {}, clearMustChangePassword() {}, navigateToLogin() {}, checkAppState() {} };
export const useAuth = () => value;
export const PENDING_INVITE_KEY = 'nirantar_pending_invite';
export const REFERRAL_KEY = 'nirantar_ref';
