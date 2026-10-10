import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '@/lib/AuthContext';
import NoSubAccountAssigned from './NoSubAccountAssigned';

/**
 * Ensures only users who have agency-wide access (Platform Admin or
 * Agency Owner) can reach agency-tier routes. Sub-Account Admin / Staff
 * / Viewer users - who only ever have access to their assigned
 * sub-account(s), never the agency shell - are redirected straight to
 * their first assigned sub-account (or the NoSubAccountAssigned screen).
 */
export default function AgencyGuard() {
  const { user } = useAuth();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (user.hasAgencyAccess) {
    return <Outlet />;
  }

  const assigned = Array.isArray(user.assigned_subaccounts) ? user.assigned_subaccounts : [];

  if (assigned.length > 0) {
    return <Navigate to={`/account/${assigned[0]}/dashboard`} replace />;
  }

  return <NoSubAccountAssigned />;
}
