import { useEffect, useState, Suspense } from 'react';
import lazyWithRetry from '@/lib/lazyWithRetry';
import PageLoader from '@/components/PageLoader';
import { Toaster } from "@/components/ui/toaster"
import { Toaster as SonnerToaster } from "@/components/ui/sonner"
import { ConfirmHost } from "@/components/app/confirm"
import BackgroundImportPopup from "@/components/contacts/BackgroundImportPopup"
import PwaHost from "@/components/pwa/PwaHost"
import ThemeHost from "@/components/theme/ThemeHost"
import { t } from "@/i18n" // interface language: initialised before the first render
import LanguageHost from "@/components/i18n/LanguageHost"
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import Layout from './components/Layout';
import SubAccountLayout from './components/SubAccountLayout';
import { EntitlementsProvider, useEntitlements } from '@/lib/EntitlementsContext';
import AgencyGuard from './components/AgencyGuard';
import PlatformAdminGuard from './components/PlatformAdminGuard';
import PlatformLayout from './components/PlatformLayout';
import NoSubAccountAssigned from './components/NoSubAccountAssigned';
import FirstLoginPasswordModal from './components/auth/FirstLoginPasswordModal';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { useAppMotion } from '@/lib/motion/appMotion';
import '@/motion.css';
import { isVisitorPath, isMarketingPath, MARKETING_PATHS } from '@/lib/publicPaths';
import { rightAddress } from '@/lib/brandAddress';
import '@/lib/errorReportingIdentity';

// Every page is its own chunk, downloaded the first time it is opened (see lazyWithRetry).
const Dashboard = lazyWithRetry(() => import('./pages/Dashboard'), 'agency/dashboard');
const AgencyLaunchpad = lazyWithRetry(() => import('./pages/AgencyLaunchpad'), 'agency/launchpad');
const Contacts = lazyWithRetry(() => import('./pages/Contacts'), 'agency/contacts');
const Pipelines = lazyWithRetry(() => import('./pages/Pipelines'), 'agency/pipelines');
const Campaigns = lazyWithRetry(() => import('./pages/Campaigns'), 'agency/campaigns');
const Automations = lazyWithRetry(() => import('./pages/Automations'), 'agency/automations');
const Reports = lazyWithRetry(() => import('./pages/Reports'), 'agency/reports');
const SubAccounts = lazyWithRetry(() => import('./pages/SubAccounts'), 'agency/sub-accounts');
const SubAccountConfig = lazyWithRetry(() => import('./pages/SubAccountConfig'));
const Settings = lazyWithRetry(() => import('./pages/Settings'), 'agency/settings');
const Launchpad = lazyWithRetry(() => import('./pages/account/Launchpad'), 'account/launchpad');
const AccountDashboard = lazyWithRetry(() => import('./pages/account/AccountDashboard'), 'account/dashboard');
const PowerDialer = lazyWithRetry(() => import('./pages/account/PowerDialer'), 'account/power-dialer');
const Conversations = lazyWithRetry(() => import('./pages/account/Conversations'), 'account/conversations');
const AccountCalendars = lazyWithRetry(() => import('./pages/account/AccountCalendars'), 'account/calendars');
const AccountContacts = lazyWithRetry(() => import('./pages/account/AccountContacts'), 'account/contacts');
const Opportunities = lazyWithRetry(() => import('./pages/account/Opportunities'), 'account/opportunities');
const AccountPayments = lazyWithRetry(() => import('./pages/account/AccountPayments'), 'account/payments');
const InvoiceEditorPage = lazyWithRetry(() => import('./pages/account/InvoiceEditorPage'));
const AccountDocuments = lazyWithRetry(() => import('./pages/account/AccountDocuments'), 'account/documents');
const DocumentEditorPage = lazyWithRetry(() => import('./components/documents/manage/DocumentEditorPage'));
const PublicPay = lazyWithRetry(() => import('./pages/PublicPay'));
const PublicBooking = lazyWithRetry(() => import('./pages/PublicBooking'));
const AppointmentManage = lazyWithRetry(() => import('./pages/public/AppointmentManage'));
const SignDocument = lazyWithRetry(() => import('./pages/public/SignDocument'));
const SocialConnectInvite = lazyWithRetry(() => import('./pages/public/SocialConnectInvite'));
const HelpDeskContact = lazyWithRetry(() => import('./pages/public/helpdesk/HelpDeskContact'));
const HelpDeskFeedback = lazyWithRetry(() => import('./pages/public/helpdesk/HelpDeskFeedback'));
const HelpCenter = lazyWithRetry(() => import('./pages/public/helpdesk/HelpCenter'));
const PublicForm = lazyWithRetry(() => import('./pages/public/sites/PublicForm'));
const PublicSitePage = lazyWithRetry(() => import('./pages/public/sites/PublicSitePage'));
const MemberPortal = lazyWithRetry(() => import('./pages/portal/MemberPortal'));
const CustomLinkFrame = lazyWithRetry(() => import('./components/settings/agency/CustomLinkFrame'));
const AccountAIAgents = lazyWithRetry(() => import('./pages/account/AccountAIAgents'), 'account/ai-agents');
const AccountMarketing = lazyWithRetry(() => import('./pages/account/AccountMarketing'), 'account/marketing');
const AccountAutomation = lazyWithRetry(() => import('./pages/account/AccountAutomation'), 'account/automation');
const AccountWorkflowBuilder = lazyWithRetry(() => import('./pages/account/AccountWorkflowBuilder'));
const AccountSites = lazyWithRetry(() => import('./pages/account/AccountSites'), 'account/sites');
const AccountReputation = lazyWithRetry(() => import('./pages/account/AccountReputation'), 'account/reputation');
const AccountReporting = lazyWithRetry(() => import('./pages/account/AccountReporting'), 'account/reporting');
const AccountSettings = lazyWithRetry(() => import('./pages/account/AccountSettings'), 'account/settings-account');
const ContactDetail = lazyWithRetry(() => import('./pages/account/ContactDetail'));
const ContactsImportPage = lazyWithRetry(() => import('./pages/account/ContactsImportPage'));
const AccountRecordings = lazyWithRetry(() => import('./pages/account/AccountRecordings'), 'account/recordings');
const AccountMemberships = lazyWithRetry(() => import('./pages/account/AccountMemberships'), 'account/memberships');
const AccountMediaStorage = lazyWithRetry(() => import('./pages/account/AccountMediaStorage'), 'account/media-storage');
const AccountAppMarketplace = lazyWithRetry(() => import('./pages/account/AccountAppMarketplace'), 'account/app-marketplace');
const AccountMobileApp = lazyWithRetry(() => import('./pages/account/AccountMobileApp'), 'account/mobile-app');
const AccountSnapshots = lazyWithRetry(() => import('./pages/AccountSnapshots'), 'agency/snapshots');
const Reselling = lazyWithRetry(() => import('./pages/Reselling'), 'agency/reselling');
const AddOns = lazyWithRetry(() => import('./pages/AddOns'), 'agency/add-ons');
const AffiliatePortal = lazyWithRetry(() => import('./pages/AffiliatePortal'), 'agency/affiliate');
const TemplateLibrary = lazyWithRetry(() => import('./pages/TemplateLibrary'), 'agency/templates');
const Ideas = lazyWithRetry(() => import('./pages/Ideas'), 'agency/ideas');
const AccountSuggestions = lazyWithRetry(() => import('./pages/account/AccountSuggestions'), 'account/suggestions');
const SuggestionLink = lazyWithRetry(() => import('./pages/SuggestionLink'));
const PlatformSuggestions = lazyWithRetry(() => import('./pages/platform/PlatformSuggestions'), 'platform/suggestions');
const SupportPage = lazyWithRetry(() => import('./pages/SupportPage'));
const SupportLink = lazyWithRetry(() => import('./pages/SupportLink'));
const PlatformSupport = lazyWithRetry(() => import('./pages/platform/PlatformSupport'), 'platform/support');
const SupportDesk = lazyWithRetry(() => import('./pages/platform/SupportDesk'), 'platform/support-desk');
const Notifications = lazyWithRetry(() => import('./pages/Notifications'));
const MarketingPage = lazyWithRetry(() => import('./pages/LandingPage').then((m) => ({ default: m.MarketingPage })));
const Login = lazyWithRetry(() => import('./pages/Login'));
const StatusPage = lazyWithRetry(() => import('./pages/StatusPage'));
const AcceptInvitation = lazyWithRetry(() => import('./pages/AcceptInvitation'));
const OnboardingWizard = lazyWithRetry(() => import('./components/onboarding/OnboardingWizard'));
const PlatformDashboard = lazyWithRetry(() => import('./pages/platform/PlatformDashboard'), 'platform/dashboard');
const PlatformAgencies = lazyWithRetry(() => import('./pages/PlatformAgencies'), 'platform/agencies');
const PlatformSubAccounts = lazyWithRetry(() => import('./pages/platform/PlatformSubAccounts'), 'platform/sub-accounts');
const PlatformUsers = lazyWithRetry(() => import('./pages/platform/PlatformUsers'), 'platform/users');
const PlatformSettings = lazyWithRetry(() => import('./pages/platform/PlatformSettings'), 'platform/settings');

/** Old GoHighLevel-style import URL. It used to render with no layout (no sidebar); the real page lives under the sub-account layout. */
const LocationImportRedirect = () => {
  const { accountId } = useParams();
  const { search } = useLocation();
  return <Navigate to={`/account/${accountId}/contacts/import${search}`} replace />;
};

/** Old sub-account addresses (/settings, /phone-system) open the Settings page, on the tab they mean. */
const AccountSettingsRedirect = ({ tab = '' }) => {
  const { accountId } = useParams();
  const { search } = useLocation();
  const query = new URLSearchParams(search);
  if (tab && !query.get('tab')) query.set('tab', tab);
  const q = query.toString();
  return <Navigate to={`/account/${accountId}/settings-account${q ? `?${q}` : ''}`} replace />;
};

/** The agency onboarding wizard waits until the agency has a card on file and its trial has started (GHL order). */
const OnboardingGate = ({ show, onDone }) => {
  const ent = useEntitlements();
  if (!show || !ent.ready || ent.state === 'setup_required') return null;
  return (
    <Suspense fallback={null}>
      <OnboardingWizard onComplete={onDone} onDismiss={onDone} />
    </Suspense>
  );
};

/** The CRM is on crm.inasuitcase.com and the website on inasuitcase.com: a page opened on the other one moves. */
const OnRightAddress = ({ children }) => {
  const { pathname, search, hash } = useLocation();
  const target = rightAddress({ hostname: window.location.hostname, pathname, search, hash });
  // "/" on the CRM's address is its own sign-in page: no need to load the app again for it.
  const here = target && target.startsWith(`${window.location.origin}/`);
  useEffect(() => { if (target && !here) window.location.replace(target); }, [target, here]);
  if (here) return <Navigate to={target.slice(window.location.origin.length)} replace />;
  return target ? <PageLoader fullScreen /> : children;
};

const AuthenticatedApp = () => {
  const { isAuthenticated, isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin, user } = useAuth();
  const location = useLocation();
  const [dismissedOnboarding, setDismissedOnboarding] = useState(false);
  // Invite links manage their own sign-in / sign-up, so they stay mounted through auth changes
  // (replacing them with a spinner used to throw away the page mid sign-up).
  const isInviteRoute = location.pathname.startsWith('/join/') || location.pathname.startsWith('/invite/');
  // Public pages for customers / visitors (hosted checkout, booking, appointment manage links, forms, published
  // sites, the member portal). None of them depend on the staff login state. (src/main.jsx renders them without
  // this file at all on a direct visit; these routes are used when the app is already running.)
  const isVisitorRoute = isVisitorPath(location.pathname);
  const isPortalRoute = location.pathname.startsWith('/portal/');
  // The landing page and the visitor pages never read the login state, so they render straight away instead of
  // waiting behind a spinner for Firebase Auth to start.
  // The status page has to show even when signing in is the part that is broken.
  const isStatusRoute = location.pathname === '/status' || location.pathname === '/status/';
  const isStaticPublicRoute = isMarketingPath(location.pathname) || isVisitorRoute || isStatusRoute;

  useAppMotion(!isStaticPublicRoute && !isPortalRoute && !isInviteRoute);

  // The CRM's outline while checking app public settings or auth
  if ((isLoadingPublicSettings || isLoadingAuth) && !isInviteRoute && !isStaticPublicRoute) {
    return <PageLoader fullScreen />;
  }

  // Handle authentication errors
  if (authError && !isInviteRoute && !isStaticPublicRoute) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    }
    if (authError.type === 'profile_error') {
      return (
        <div className="fixed inset-0 flex flex-col items-center justify-center gap-3 bg-surface-1 text-ink-2 p-6 text-center">
          <p className="text-lg font-semibold">{t("common:errors.load_account")}</p>
          <p className="text-sm text-ink-3 max-w-md">{authError.message}</p>
          <button className="px-4 py-2 rounded-md bg-blue-600 text-white text-sm" onClick={() => window.location.reload()}>{t("common:actions.try_again")}</button>
        </div>
      );
    }
  }

  // Public routes allowed without login: landing page (/), login (/login), signup (/signup), hosted checkout (/pay/), and public calendar booking (/book/, /booking/)
  const isPublicRoute =
    isMarketingPath(location.pathname) ||
    location.pathname === '/login' ||
    location.pathname === '/signup' ||
    isVisitorRoute ||
    isInviteRoute ||
    isStatusRoute;

  if (!isAuthenticated && !isPublicRoute) {
    // Remember where they were going so login can bring them back.
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }

  // Only an agency owner whose login has neither an email nor a phone must add a phone (src/lib/phoneVerification.js):
  // email sign-up needs no phone. Invited team members are never forced through SMS.
  if (isAuthenticated && user?.needsPhoneVerification && location.pathname !== '/login' && !isInviteRoute && !isVisitorRoute && !isStatusRoute) {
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
    {!isVisitorRoute && !isPortalRoute && <FirstLoginPasswordModal />}
    <EntitlementsProvider>
    <OnboardingGate show={showOnboarding} onDone={() => setDismissedOnboarding(true)} />
    <Suspense fallback={<PageLoader fullScreen />}>
    <Routes>
      {MARKETING_PATHS.map((p) => <Route key={p} path={p} element={<MarketingPage key={p} path={p} />} />)}
      <Route path="/login" element={<Login defaultMode="login" />} />
      <Route path="/signup" element={<Login defaultMode="signup" />} />
      <Route path="/join/:token" element={<AcceptInvitation />} />
      <Route path="/invite/:token" element={<AcceptInvitation />} />
      <Route path="/pay/:type/:token" element={<PublicPay />} />
      <Route path="/sign/:token" element={<SignDocument />} />
      <Route path="/social-connect/:token" element={<SocialConnectInvite />} />
      <Route path="/help-desk/contact" element={<HelpDeskContact />} />
      <Route path="/help-desk/feedback/:token" element={<HelpDeskFeedback />} />
      <Route path="/help-desk" element={<HelpCenter view="home" />} />
      <Route path="/help-desk/search" element={<HelpCenter view="search" />} />
      <Route path="/help-desk/categories/:slug" element={<HelpCenter view="category" />} />
      <Route path="/help-desk/articles/:slug" element={<HelpCenter view="article" />} />
      <Route path="/book/:accountId/:slug" element={<PublicBooking />} />
      <Route path="/book/:slug" element={<PublicBooking />} />
      <Route path="/booking/:accountId/:slug" element={<PublicBooking />} />
      <Route path="/booking/:slug" element={<PublicBooking />} />
      <Route path="/appointment/:token" element={<AppointmentManage />} />
      <Route path="/f/:accountId/:formId" element={<PublicForm />} />
      <Route path="/s/:accountId/:siteSlug" element={<PublicSitePage />} />
      <Route path="/s/:accountId/:siteSlug/:pageSlug" element={<PublicSitePage />} />
      <Route path="/portal/:accountId" element={<MemberPortal />} />
      <Route path="/no-access" element={<NoSubAccountAssigned />} />
      <Route path="/status" element={<StatusPage />} />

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
          <Route path="suggestions" element={<PlatformSuggestions />} />
          <Route path="support" element={<PlatformSupport />} />
          <Route path="support-desk" element={<SupportDesk />} />
          <Route path="settings" element={<PlatformSettings />} />
        </Route>
      </Route>

      {/* =========================================================================
          TIER 2: AGENCY VIEW (Agency Owner & Agency Staff)
          Strictly scoped to managing the active agency's locations and team.
         ========================================================================= */}
      <Route element={<AgencyGuard />}>
        <Route element={<Layout />}>
          <Route path="/launchpad" element={<AgencyLaunchpad />} />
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
          <Route path="/snapshots" element={<AccountSnapshots />} />
          <Route path="/reselling" element={<Reselling />} />
          <Route path="/add-ons" element={<AddOns />} />
          <Route path="/affiliate" element={<AffiliatePortal />} />
          <Route path="/templates" element={<TemplateLibrary />} />
          <Route path="/ideas" element={<Ideas />} />
          <Route path="/support" element={<SupportPage />} />
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/custom/:linkId" element={<CustomLinkFrame />} />
          {/* Removed placeholder pages: old bookmarks land on the dashboard. */}
          {['/prospecting', '/partners', '/university', '/mobile-app', '/desktop-app', '/marketplace'].map((p) => (
            <Route key={p} path={p} element={<Navigate to="/dashboard" replace />} />
          ))}
        </Route>
      </Route>

      {/* Sub-account scoped routes */}
      <Route path="/account/:accountId" element={<SubAccountLayout />}>
        <Route path="launchpad" element={<Launchpad />} />
        <Route path="dashboard" element={<AccountDashboard />} />
        <Route path="conversations" element={<Conversations />} />
        <Route path="power-dialer" element={<PowerDialer />} />
        <Route path="calendars" element={<AccountCalendars />} />
        <Route path="contacts" element={<AccountContacts />} />
        <Route path="contacts/import" element={<ContactsImportPage />} />
        <Route path="opportunities" element={<Opportunities />} />
        <Route path="payments" element={<AccountPayments />} />
        <Route path="payments/:kind/:docId" element={<InvoiceEditorPage />} />
        <Route path="documents" element={<AccountDocuments />} />
        <Route path="documents/templates" element={<AccountDocuments />} />
        <Route path="documents/templates/:templateId" element={<DocumentEditorPage />} />
        <Route path="documents/:documentId" element={<DocumentEditorPage />} />
        <Route path="ai-agents" element={<AccountAIAgents />} />
        <Route path="marketing" element={<AccountMarketing />} />
        <Route path="automation" element={<AccountAutomation />} />
        <Route path="automation/:workflowId" element={<AccountWorkflowBuilder />} />
        <Route path="sites" element={<AccountSites />} />
        <Route path="reputation" element={<AccountReputation />} />
        <Route path="reporting" element={<AccountReporting />} />
        <Route path="settings-account" element={<AccountSettings />} />
        <Route path="settings" element={<AccountSettingsRedirect />} />
        <Route path="contacts/:contactId" element={<ContactDetail />} />
        <Route path="phone-system" element={<AccountSettingsRedirect tab="phone" />} />
        <Route path="recordings" element={<AccountRecordings />} />
        <Route path="recordings/:recordingId" element={<AccountRecordings />} />
        <Route path="memberships" element={<AccountMemberships />} />
        <Route path="media-storage" element={<AccountMediaStorage />} />
        <Route path="app-marketplace" element={<AccountAppMarketplace />} />
        <Route path="mobile-app" element={<AccountMobileApp />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="suggestions" element={<AccountSuggestions />} />
        <Route path="support" element={<SupportPage />} />
        <Route path="custom/:linkId" element={<CustomLinkFrame />} />
      </Route>
      {/* Share links and notifications about a suggestion: opens the board of whoever follows it */}
      <Route path="/suggestions" element={<SuggestionLink />} />
      <Route path="/suggestions/:ideaId" element={<SuggestionLink />} />
      {/* Notifications about a support request: opens the reader's own support page */}
      <Route path="/support/:requestId" element={<SupportLink />} />
      {/* Exact GoHighLevel URL format support */}
      <Route path="/v2/location/:accountId/contacts/import" element={<LocationImportRedirect />} />
      <Route path="*" element={<PageNotFound />} />
    </Routes>
    </Suspense>
    </EntitlementsProvider>
    </>
  );
};


function App() {

  return (
    <AuthProvider>
      <QueryClientProvider client={queryClientInstance}>
        <Router>
          <ThemeHost />
          <LanguageHost />
          <OnRightAddress><AuthenticatedApp /></OnRightAddress>
          <PwaHost />
        </Router>
        <Toaster />
        <SonnerToaster richColors position="top-right" />
        <BackgroundImportPopup />
        <ConfirmHost />
      </QueryClientProvider>
    </AuthProvider>
  )
}

export default App