// Stand-in for @/lib/AuthContext on the sign-in, sign-up and invite pages: nobody signed in, and what the page asks
// of the auth layer is recorded (authState.calls). authState.config is the public auth config (which codes can be sent).
export const ROLES = { PLATFORM_ADMIN: 'platform_admin', AGENCY_OWNER: 'agency_owner', SUB_ACCOUNT_ADMIN: 'sub_account_admin', STAFF: 'staff', VIEWER: 'viewer' };
export const AuthProvider = ({ children }) => children;
export const PENDING_INVITE_KEY = 'nirantar_pending_invite';
export const REFERRAL_KEY = 'nirantar_ref';

export const authState = {
  config: { smsEnabled: true, emailCodeEnabled: true, needsBootstrap: false },
  calls: [],
  answers: {}, // name -> value or (...args) => value (throw to fail)
};
const record = (name) => async (...args) => {
  authState.calls.push({ name, args });
  const a = authState.answers[name];
  return typeof a === 'function' ? a(...args) : a;
};
const requestAuthConfig = () => {};
const fns = Object.fromEntries(['loginWithGoogle', 'sendOtp', 'loginWithOtp', 'sendEmailCode', 'loginWithEmailCode', 'loginWithEmail', 'signupWithEmail', 'linkUserPhoneNumber', 'refreshUserProfile']
  .map((n) => [n, record(n)]));

export const useAuth = () => ({
  user: null, isAuthenticated: false, isLoadingAuth: false, authError: null, authConfig: authState.config, requestAuthConfig,
  logout: async () => {}, clearMustChangePassword() {}, ...fns,
});
