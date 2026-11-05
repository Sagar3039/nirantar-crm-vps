import { useState } from 'react';
import { Toaster } from "@/components/ui/toaster"
import { Toaster as SonnerToaster } from "@/components/ui/sonner"
import BackgroundImportPopup from "@/components/contacts/BackgroundImportPopup"
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Contacts from './pages/Contacts';
import Pipelines from './pages/Pipelines';
import Campaigns from './pages/Campaigns';
import Automations from './pages/Automations';
import Reports from './pages/Reports';
import SubAccounts from './pages/SubAccounts';
import SubAccountConfig from './pages/SubAccountConfig';
import Settings from './pages/Settings';
import SubAccountLayout from './components/SubAccountLayout';
import Launchpad from './pages/account/Launchpad';
import AccountDashboard from './pages/account/AccountDashboard';
import Conversations from './pages/account/Conversations';
import AccountCalendars from './pages/account/AccountCalendars';
import AccountContacts from './pages/account/AccountContacts';
import Opportunities from './pages/account/Opportunities';
import AccountPayments from './pages/account/AccountPayments';
import PublicPay from './pages/PublicPay';
import PublicBooking from './pages/PublicBooking';
import { EntitlementsProvider } from '@/lib/EntitlementsContext';
import AccountAIAgents from './pages/account/AccountAIAgents';
import AccountMarketing from './pages/account/AccountMarketing';
import AccountAutomation from './pages/account/AccountAutomation';
import AccountWorkflowBuilder from './pages/account/AccountWorkflowBuilder';
import AccountSites from './pages/account/AccountSites';
import AccountReputation from './pages/account/AccountReputation';
import AccountReporting from './pages/account/AccountReporting';
import AccountSettings from './pages/account/AccountSettings';
import ContactDetail from './pages/account/ContactDetail';
import ContactsImportPage from './pages/account/ContactsImportPage';
import AccountPhoneSystem from './pages/account/AccountPhoneSystem';
import AccountRecordings from './pages/account/AccountRecordings';

import AccountMemberships from './pages/account/AccountMemberships';
import AccountMediaStorage from './pages/account/AccountMediaStorage';
import AccountAppMarketplace from './pages/account/AccountAppMarketplace';
import AccountMobileApp from './pages/account/AccountMobileApp';
import Prospecting from './pages/Prospecting';
import AccountSnapshots from './pages/AccountSnapshots';
import Reselling from './pages/Reselling';
import AddOns from './pages/AddOns';
import AffiliatePortal from './pages/AffiliatePortal';
import TemplateLibrary from './pages/TemplateLibrary';
import Partners from './pages/Partners';
import University from './pages/University';
import Ideas from './pages/Ideas';
import MobileApp from './pages/MobileApp';
import DesktopApp from './pages/DesktopApp';
import AppMarketplace from './pages/AppMarketplace';
import LandingPage from './pages/LandingPage';
import Login from './pages/Login';
import AcceptInvitation from './pages/AcceptInvitation';
import OnboardingWizard from './components/onboarding/OnboardingWizard';
import AgencyGuard from './components/AgencyGuard';
import PlatformAdminGuard from './components/PlatformAdminGuard';
import PlatformLayout from './components/PlatformLayout';
import PlatformDashboard from './pages/platform/PlatformDashboard';
import PlatformAgencies from './pages/PlatformAgencies';
import PlatformSubAccounts from './pages/platform/PlatformSubAccounts';
import PlatformUsers from './pages/platform/PlatformUsers';
import PlatformSettings from './pages/platform/PlatformSettings';
import NoSubAccountAssigned from './components/NoSubAccountAssigned';
import FirstLoginPasswordModal from './components/auth/FirstLoginPasswordModal';
import { Navigate, useLocation } from 'react-router-dom';

const AuthenticatedApp = () => {
  const { isAuthenticated, isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin, user } = useAuth();
  const location = useLocation();
  const [dismissedOnboarding, setDismissedOnboarding] = useState(false);

  // Show loading spinner while checking app public settings or auth
  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-slate-950">
        <div className="w-8 h-8 border-4 border-slate-700 border-t-blue-500 rounded-full animate-spin"></div>
      </div>
    );
  }

  // Handle authentication errors
  if (authError) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    }
    if (authError.type === 'profile_error') {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950 text-slate-200 p-6 text-center">
          <p className="text-lg font-semibold">We couldn't load your account</p>
          <p className="text-sm text-slate-400 max-w-md">{authError.message}</p>
          <button className="px-4 py-2 rounded-md bg-blue-600 text-white text-sm" onClick={() => window.location.reload()}>Try again</button>
        </div>
      );
    }
  }

  // Public routes allowed without login: landing page (/), login (/login), signup (/signup), hosted checkout (/pay/), and public calendar booking (/book/, /booking/)
  const isPublicRoute =
    location.pathname === '/' ||
    location.pathname === '/login' ||
    location.pathname === '/signup' ||
    location.pathname.startsWith('/pay/') ||
    location.pathname.startsWith('/book/') ||
    location.pathname.startsWith('/booking/');

  if (!isAuthenticated && !isPublicRoute) {
    return <Navigate to="/login" replace />;
  }

  // If user is authenticated (e.g. via Google) but hasn't verified their phone number, require verification
  if (isAuthenticated && user?.needsPhoneVerification && location.pathname !== '/login') {
    return <Navigate to="/login" replace />;
  }

  // Show interactive onboarding wizard for first-time active users (Agency Owners ONLY)
  // CRITICAL: Staff, Sub-Account Admins, and Viewers invited by admins must NEVER see Agency Onboarding
  const isAgencyOwner = user?.role === 'agency_owner' || user?.isAgencyOwner;
  const showOnboarding =
    isAuthenticated &&
    isAgencyOwner &&
    !user?.needsPhoneVerification &&
    user?.status === 'active' &&
    user?.onboarding_completed !== true &&
    !dismissedOnboarding &&
    !isPublicRoute &&
    location.pathname !== '/no-access';

  // Render the main app
  return (
    <>
    <FirstLoginPasswordModal />
    {showOnboarding && (
      <OnboardingWizard
        onComplete={() => setDismissedOnboarding(true)}
        onDismiss={() => setDismissedOnboarding(true)}
      />
    )}
    <EntitlementsProvider>
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={<Login defaultMode="login" />} />
      <Route path="/signup" element={<Login defaultMode="signup" />} />
      <Route path="/join/:token" element={<AcceptInvitation />} />
      <Route path="/invite/:token" element={<AcceptInvitation />} />
      <Route path="/pay/:type/:token" element={<PublicPay />} />
      <Route path="/book/:accountId/:slug" element={<PublicBooking />} />
      <Route path="/book/:slug" element={<PublicBooking />} />
      <Route path="/booking/:accountId/:slug" element={<PublicBooking />} />
      <Route path="/booking/:slug" element={<PublicBooking />} />
      <Route path="/no-access" element={<NoSubAccountAssigned />} />

      {/* =========================================================================
          TIER 1: PLATFORM VIEW (Platform Owner / Platform Admin ONLY)
          Independent, elevated governance console for managing all agencies & users.
         ========================================================================= */}
      <Route element={<PlatformAdminGuard />}>
        <Route path="/platform" element={<PlatformLayout />}>
          <Route index element={<PlatformDashboard />} />
          <Route path="dashboard" element={<PlatformDashboard />} />
          <Route path="agencies" element={<PlatformAgencies />} />
          <Route path="sub-accounts" element={<PlatformSubAccounts />} />
          <Route path="users" element={<PlatformUsers />} />
          <Route path="settings" element={<PlatformSettings />} />
        </Route>
      </Route>

      {/* =========================================================================
          TIER 2: AGENCY VIEW (Agency Owner & Agency Staff)
          Strictly scoped to managing the active agency's locations and team.
         ========================================================================= */}
      <Route element={<AgencyGuard />}>
        <Route element={<Layout />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/contacts/import" element={<ContactsImportPage />} />
          <Route path="/pipelines" element={<Pipelines />} />
          <Route path="/campaigns" element={<Campaigns />} />
          <Route path="/automations" element={<Automations />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/sub-accounts" element={<SubAccounts />} />
          <Route path="/sub-accounts/:accountId/config" element={<SubAccountConfig />} />
          <Route path="/team" element={<Navigate to="/settings?tab=team" replace />} />
          <Route path="/prospecting" element={<Prospecting />} />
          <Route path="/snapshots" element={<AccountSnapshots />} />
          <Route path="/reselling" element={<Reselling />} />
          <Route path="/add-ons" element={<AddOns />} />
          <Route path="/affiliate" element={<AffiliatePortal />} />
          <Route path="/templates" element={<TemplateLibrary />} />
          <Route path="/partners" element={<Partners />} />
          <Route path="/university" element={<University />} />
          <Route path="/ideas" element={<Ideas />} />
          <Route path="/mobile-app" element={<MobileApp />} />
          <Route path="/desktop-app" element={<DesktopApp />} />
          <Route path="/marketplace" element={<AppMarketplace />} />
        </Route>
        <Route path="/settings" element={<Settings />} />
      </Route>

      {/* Sub-account scoped routes */}
      <Route path="/account/:accountId" element={<SubAccountLayout />}>
        <Route path="launchpad" element={<Launchpad />} />
        <Route path="dashboard" element={<AccountDashboard />} />
        <Route path="conversations" element={<Conversations />} />
        <Route path="calendars" element={<AccountCalendars />} />
        <Route path="contacts" element={<AccountContacts />} />
        <Route path="contacts/import" element={<ContactsImportPage />} />
        <Route path="opportunities" element={<Opportunities />} />
        <Route path="payments" element={<AccountPayments />} />
        <Route path="ai-agents" element={<AccountAIAgents />} />
        <Route path="marketing" element={<AccountMarketing />} />
        <Route path="automation" element={<AccountAutomation />} />
        <Route path="automation/:workflowId" element={<AccountWorkflowBuilder />} />
        <Route path="sites" element={<AccountSites />} />
        <Route path="reputation" element={<AccountReputation />} />
        <Route path="reporting" element={<AccountReporting />} />
        <Route path="settings-account" element={<AccountSettings />} />
        <Route path="contacts/:contactId" element={<ContactDetail />} />
        <Route path="phone-system" element={<AccountPhoneSystem />} />
        <Route path="recordings" element={<AccountRecordings />} />
        <Route path="memberships" element={<AccountMemberships />} />
        <Route path="media-storage" element={<AccountMediaStorage />} />
        <Route path="app-marketplace" element={<AccountAppMarketplace />} />
        <Route path="mobile-app" element={<AccountMobileApp />} />
      </Route>
      {/* Exact GoHighLevel URL format support */}
      <Route path="/v2/location/:accountId/contacts/import" element={<ContactsImportPage />} />
      <Route path="*" element={<PageNotFound />} />
    </Routes>
    </EntitlementsProvider>
    </>
  );
};


function App() {

  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <Router>
          <AuthenticatedApp />
        </Router>
        <Toaster />
        <SonnerToaster richColors position="top-right" />
        <BackgroundImportPopup />
      </QueryClientProvider>
    </AuthProvider>
  )
}

export default App