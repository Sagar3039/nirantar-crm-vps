import React, { useEffect, useState } from 'react';
import { useAuth } from '@/lib/AuthContext';

const UserNotRegisteredError = () => {
  const { authError, claimFirstAdmin, logout, authConfig, requestAuthConfig } = useAuth();
  useEffect(() => { requestAuthConfig?.(); }, [requestAuthConfig]);
  // Only a brand-new install (no platform admin ever) offers "make me admin"; everyone else just waits.
  const canClaimAdmin = authConfig?.needsBootstrap === true;
  const status = authError?.status || 'pending';
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [claimed, setClaimed] = useState(false);

  const handleClaim = async () => {
    setClaiming(true);
    setClaimError('');
    try {
      await claimFirstAdmin();
      setClaimed(true);
      setTimeout(() => window.location.reload(), 600);
    } catch (err) {
      setClaimError(
        (err?.code === 'functions/already-exists' || err?.code === 'already-exists')
          ? "An admin is already set up for this app. Ask them to approve your account from the Team page."
          : (err?.message || 'Could not claim admin access.')
      );
    } finally {
      setClaiming(false);
    }
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-surface-2">
      <div className="max-w-md w-full p-8 bg-surface-1 rounded-lg shadow-lg border border-line">
        <div className="text-center">
          <div className="inline-flex items-center justify-center w-16 h-16 mb-6 rounded-full bg-orange-500/15">
            <svg className="w-8 h-8 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h1 className="text-3xl font-bold text-ink mb-4">
            {status === 'suspended' ? 'Access Suspended' : 'Access Pending'}
          </h1>
          <p className="text-ink-2 mb-6">
            {status === 'suspended'
              ? 'Your account access has been suspended. Contact an admin if you believe this is a mistake.'
              : 'Your account is signed in but has not been approved yet. Ask an existing admin to approve you from the Team page.'}
          </p>

          {status !== 'suspended' && !claimed && canClaimAdmin && (
            <div className="p-4 bg-blue-500/10 rounded-md text-sm text-left mb-4">
              <p className="text-ink-2 font-medium mb-2">Setting this app up for the first time?</p>
              <p className="text-ink-2 mb-3">
                If no one has approved an admin yet, you can claim admin access now. This only works once —
                it does nothing if an admin already exists.
              </p>
              <button
                onClick={handleClaim}
                disabled={claiming}
                className="w-full py-2 px-4 bg-blue-600 text-white rounded-md text-sm font-medium hover:bg-blue-700 disabled:opacity-60"
              >
                {claiming ? 'Checking…' : "I'm setting this up — make me admin"}
              </button>
              {claimError && <p className="text-red-400 text-xs mt-2">{claimError}</p>}
            </div>
          )}

          {claimed && (
            <div className="p-4 bg-green-500/10 rounded-md text-sm text-green-300 mb-4">
              You're approved as admin — reloading…
            </div>
          )}

          <button
            onClick={() => logout()}
            className="text-sm text-ink-3 hover:text-ink-2 underline"
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
};

export default UserNotRegisteredError;
