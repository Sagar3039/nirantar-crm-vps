import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '@/lib/AuthContext';

/**
 * Platform Admin is the only role that can legitimately cross the agency
 * boundary - so the Agencies console is gated to platform_admin only.
 * Everyone else is bounced back to the agency dashboard.
 */
export default function PlatformAdminGuard() {
  const { user } = useAuth();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.isPlatformAdmin) {
    return <Outlet />;
  }

  return <Navigate to="/dashboard" replace />;
}
