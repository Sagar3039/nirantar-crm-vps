import React, { useState } from 'react';
import { useAuth } from '@/lib/AuthContext';
import { Building2, LogOut, RefreshCw, UserCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';

export default function NoSubAccountAssigned() {
  const { user, logout, refreshUserProfile } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    setRefreshing(true);
    await refreshUserProfile();
    setTimeout(() => setRefreshing(false), 500);
  };

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-surface-2 text-ink p-4">
      <div className="max-w-md w-full p-8 bg-surface-3 border border-line-2 rounded-2xl shadow-2xl text-center space-y-6">
        <div className="w-16 h-16 bg-blue-500/10 border border-blue-500/30 rounded-2xl flex items-center justify-center mx-auto text-blue-400">
          <Building2 aria-hidden="true" className="w-8 h-8" />
        </div>

        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">No Sub-Accounts Assigned</h1>
          <p className="text-sm text-ink-3 mt-2">
            Your account is active, but an administrator has not assigned you to any sub-accounts yet.
          </p>
        </div>

        <div className="p-4 bg-surface-2/60 border border-line-2/60 rounded-xl text-left space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-3">Signed in as:</span>
            <span className="text-ink-2 font-medium truncate max-w-[200px]">{user?.email}</span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-3">Account status:</span>
            <span className="text-emerald-400 font-medium flex items-center gap-1">
              <UserCheck aria-hidden="true" className="w-3.5 h-3.5" /> Approved ({user?.role || 'staff'})
            </span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-3">Agency View Access:</span>
            <span className="text-amber-400 font-medium">Restricted</span>
          </div>
        </div>

        <p className="text-xs text-ink-3 leading-relaxed">
          Please contact your agency administrator to assign you to your client account(s). Once assigned, your access will update automatically.
        </p>

        <div className="flex flex-col sm:flex-row gap-3 pt-2">
          <Button
            variant="outline"
            onClick={handleRefresh}
            disabled={refreshing}
            className="flex-1 rounded-xl border-line-2 hover:bg-surface-4 text-ink-2 gap-2 text-xs"
          >
            <RefreshCw aria-hidden="true" className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Checking…' : 'Check For Access'}
          </Button>
          <Button
            variant="ghost"
            onClick={() => logout()}
            className="rounded-xl text-ink-3 hover:text-white hover:bg-surface-4 text-xs gap-1.5"
          >
            <LogOut aria-hidden="true" className="w-3.5 h-3.5" />
            Sign Out
          </Button>
        </div>
      </div>
    </div>
  );
}
