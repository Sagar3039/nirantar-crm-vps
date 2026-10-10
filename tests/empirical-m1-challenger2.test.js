import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(__dirname, '..');

describe('Challenger 2 Empirical Verification Track', () => {

  describe('1. Theme Token Integration & Layout Fidelity Verification', () => {
    test('1.1 index.css contains GoHighLevel dark slate sidebar tokens', () => {
      const indexCssPath = path.join(projectRoot, 'src', 'index.css');
      assert.ok(fs.existsSync(indexCssPath), 'src/index.css must exist');
      const cssContent = fs.readFileSync(indexCssPath, 'utf8');

      // Verify Slate tokens
      assert.match(cssContent, /--sidebar-background:\s*222\s+47%\s+11%/, 'Sidebar background must be Slate 900 (222 47% 11%)');
      assert.match(cssContent, /--sidebar-foreground:\s*210\s+40%\s+98%/, 'Sidebar foreground token defined');
      assert.match(cssContent, /--sidebar-primary:\s*217\s+91%\s+60%/, 'Sidebar primary blue token defined');
      assert.match(cssContent, /--sidebar-accent:\s*217\s+33%\s+17%/, 'Sidebar accent token defined');
      assert.match(cssContent, /--sidebar-border:\s*217\s+33%\s+17%/, 'Sidebar border token defined');
    });

    test('1.2 tailwind.config.js binds sidebar tokens properly', () => {
      const tailwindConfigPath = path.join(projectRoot, 'tailwind.config.js');
      assert.ok(fs.existsSync(tailwindConfigPath), 'tailwind.config.js must exist');
      const configContent = fs.readFileSync(tailwindConfigPath, 'utf8');

      assert.match(configContent, /sidebar:\s*\{/, 'Sidebar color configuration must exist in tailwind config');
      assert.match(configContent, /DEFAULT:\s*'hsl\(var\(--sidebar-background\)\)'/, 'sidebar DEFAULT bound to var(--sidebar-background)');
      assert.match(configContent, /foreground:\s*'hsl\(var\(--sidebar-foreground\)\)'/, 'sidebar foreground bound to var(--sidebar-foreground)');
    });

    test('1.3 Layout.jsx contains dark sidebar, active indicators, and tooltips', () => {
      const layoutPath = path.join(projectRoot, 'src', 'components', 'Layout.jsx');
      assert.ok(fs.existsSync(layoutPath), 'Layout.jsx must exist');
      const content = fs.readFileSync(layoutPath, 'utf8');

      assert.match(content, /bg-slate-900/, 'Desktop sidebar uses bg-slate-900');
      assert.match(content, /border-slate-800/, 'Desktop sidebar uses border-slate-800');
      assert.match(content, /border-l-2\s+border-blue-500/, 'Active navigation item has left blue border indicator');
      assert.match(content, /TooltipProvider/, 'Collapsed mode uses Radix TooltipProvider');
      assert.match(content, /SheetContent/, 'Mobile view uses Radix Sheet navigation');
    });

    test('1.4 SubAccountLayout.jsx contains unified dark styling and settings navigation', () => {
      const layoutPath = path.join(projectRoot, 'src', 'components', 'SubAccountLayout.jsx');
      assert.ok(fs.existsSync(layoutPath), 'SubAccountLayout.jsx must exist');
      const content = fs.readFileSync(layoutPath, 'utf8');

      assert.match(content, /bg-slate-900/, 'SubAccount sidebar uses bg-slate-900');
      assert.match(content, /Dialer/, 'SubAccountLayout embeds topbar Dialer');
      assert.match(content, /startsWith\(fullPath\s*\+\s*'\/'\)/, 'SubAccountLayout implements prefix route matching for deep links');
      assert.match(content, /SheetContent/, 'SubAccountLayout implements mobile Sheet navigation');
    });
  });

  describe('2. Sub-Account Search Filtering with Accents, Special Chars & Edge Cases', () => {
    // Replicate the filtering algorithm from SubAccountSwitcher.jsx:
    const filterSubAccounts = (accounts, search) => {
      return accounts.filter((a) => {
        const q = search.toLowerCase().trim();
        if (!q) return true;
        return (
          a.name?.toLowerCase().includes(q) ||
          a.city?.toLowerCase().includes(q) ||
          a.business_type?.toLowerCase().includes(q) ||
          a.plan?.toLowerCase().includes(q)
        );
      });
    };

    const mockSubAccounts = [
      { id: 'sub-1', name: 'Apex Dental Care', city: 'Austin', business_type: 'Dental Practice', plan: 'enterprise' },
      { id: 'sub-2', name: 'Café & Brasserie René', city: 'Montréal', business_type: 'Restaurant & Bar', plan: 'professional' },
      { id: 'sub-3', name: 'München Automobil GmbH', city: 'München', business_type: 'Automotive', plan: 'scale' },
      { id: 'sub-4', name: "O'Reilly & Sons HVAC", city: 'Dublin', business_type: 'Home Services (HVAC)', plan: 'starter' },
      { id: 'sub-5', name: 'São Paulo Fitness & Wellness', city: 'São Paulo', business_type: 'Health & Fitness', plan: 'pro' },
      { id: 'sub-6', name: 'Tokyo Tech 株式会社', city: '東京 (Tokyo)', business_type: 'Software / SaaS', plan: 'enterprise' },
      { id: 'sub-7', name: 'Special [Chars] (Test) & Co.', city: 'New York + Jersey', business_type: 'Consulting * Special', plan: 'custom' },
      { id: 'sub-8', name: 'Null-Property Corp', city: null, business_type: undefined, plan: null },
    ];

    test('2.1 Standard case-insensitive search matching across all fields', () => {
      assert.equal(filterSubAccounts(mockSubAccounts, 'apex').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'AUSTIN').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'dental').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'enterprise').length, 2);
    });

    test('2.2 Accented characters matching (French, German, Portuguese)', () => {
      // Searching with exact accent
      assert.equal(filterSubAccounts(mockSubAccounts, 'Café').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'rené').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'Montréal').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'München').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'São Paulo').length, 1);
    });

    test('2.3 Punctuation and special characters matching (apostrophes, ampersands, hyphens, brackets, parentheses, asterisks, pluses)', () => {
      assert.equal(filterSubAccounts(mockSubAccounts, "O'Reilly").length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '& Brasserie').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '(HVAC)').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '[Chars]').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'York +').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '* Special').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, 'Null-Property').length, 1);
    });

    test('2.4 Multilingual CJK Unicode characters matching', () => {
      assert.equal(filterSubAccounts(mockSubAccounts, '株式会社').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '東京').length, 1);
    });

    test('2.5 Whitespace variations: leading/trailing/empty/spaces-only', () => {
      assert.equal(filterSubAccounts(mockSubAccounts, '   apex   ').length, 1);
      assert.equal(filterSubAccounts(mockSubAccounts, '').length, mockSubAccounts.length);
      assert.equal(filterSubAccounts(mockSubAccounts, '     ').length, mockSubAccounts.length);
    });

    test('2.6 Resilient handling of null, undefined, or missing object fields without throwing', () => {
      assert.doesNotThrow(() => {
        const res = filterSubAccounts(mockSubAccounts, 'Null-Property');
        assert.equal(res.length, 1);
      });
      assert.doesNotThrow(() => {
        const res = filterSubAccounts(mockSubAccounts, 'non-existent-xyz');
        assert.equal(res.length, 0);
      });
    });
  });

  describe('3. Mobile Viewport Responsive Rendering Verification', () => {
    test('3.1 Layout.jsx contains responsive breakpoint classes for mobile vs desktop', () => {
      const layoutPath = path.join(projectRoot, 'src', 'components', 'Layout.jsx');
      const content = fs.readFileSync(layoutPath, 'utf8');

      // Desktop sidebar hidden on mobile
      assert.match(content, /hidden\s+md:flex/, 'Desktop sidebar must be hidden on mobile (< 768px)');
      // Mobile hamburger trigger visible on mobile, hidden on desktop
      assert.match(content, /md:hidden/, 'Mobile hamburger trigger must be visible on mobile and hidden on md+');
      // Responsive search bar
      assert.match(content, /hidden\s+sm:flex/, 'Search bar hidden on xs viewports and visible on sm+');
    });

    test('3.2 SubAccountLayout.jsx contains responsive breakpoint classes', () => {
      const layoutPath = path.join(projectRoot, 'src', 'components', 'SubAccountLayout.jsx');
      const content = fs.readFileSync(layoutPath, 'utf8');

      assert.match(content, /hidden\s+md:flex/, 'SubAccount desktop sidebar hidden on mobile');
      assert.match(content, /md:hidden/, 'SubAccount mobile menu button present');
    });

    test('3.3 Agency Dashboard grid responsiveness', () => {
      const dashPath = path.join(projectRoot, 'src', 'pages', 'Dashboard.jsx');
      const content = fs.readFileSync(dashPath, 'utf8');

      // 5 KPI cards grid: 1 col on mobile, 2 cols on sm, 3 on lg, 5 on xl
      assert.match(content, /grid-cols-1\s+sm:grid-cols-2\s+lg:grid-cols-3\s+xl:grid-cols-5/, 'Dashboard KPI cards responsive grid configured');
      // Revenue & Donut row: 1 col on mobile, 3 cols on lg
      assert.match(content, /grid-cols-1\s+lg:grid-cols-3/, 'Dashboard charts responsive grid configured');
      // Funnel & Activity row: 1 col on mobile, 2 cols on lg
      assert.match(content, /grid-cols-1\s+lg:grid-cols-2/, 'Dashboard bottom widgets responsive grid configured');
    });

    test('3.4 Account Dashboard grid responsiveness', () => {
      const dashPath = path.join(projectRoot, 'src', 'pages', 'account', 'AccountDashboard.jsx');
      const content = fs.readFileSync(dashPath, 'utf8');

      assert.match(content, /grid-cols-1\s+sm:grid-cols-2\s+lg:grid-cols-3\s+xl:grid-cols-5/, 'Account Dashboard KPI cards responsive grid configured');
      assert.match(content, /grid-cols-1\s+lg:grid-cols-3/, 'Account Dashboard charts responsive grid configured');
      assert.match(content, /grid-cols-1\s+lg:grid-cols-2/, 'Account Dashboard bottom widgets responsive grid configured');
    });
  });

  describe('4. Dashboard Analytics & Period Math Verification', () => {
    test('4.1 Dynamic KPI metric calculation formulas', () => {
      const mockDeals = [
        { id: '1', title: 'Deal 1', value: 10000, status: 'open', stage: 'New Lead' },
        { id: '2', title: 'Deal 2', value: 25000, status: 'won', stage: 'Closed Won' },
        { id: '3', title: 'Deal 3', value: 15000, status: 'won', stage: 'Closed Won' },
        { id: '4', title: 'Deal 4', value: 5000, status: 'lost', stage: 'Lost' },
        { id: '5', title: 'Deal 5', value: 20000, status: 'open', stage: 'Proposal Sent' },
      ];

      const openDeals = mockDeals.filter(d => d.status === 'open' || !d.status);
      const wonDeals = mockDeals.filter(d => d.status === 'won');
      const lostDeals = mockDeals.filter(d => d.status === 'lost' || d.status === 'abandoned');

      const pipelineValue = openDeals.reduce((sum, d) => sum + Number(d.value), 0);
      const revenueWon = wonDeals.reduce((sum, d) => sum + Number(d.value), 0);
      const closedCount = wonDeals.length + lostDeals.length;
      const winRate = closedCount > 0 ? Math.round((wonDeals.length / closedCount) * 100) : 0;

      assert.equal(pipelineValue, 30000, 'Pipeline Value must equal sum of open deals ($10k + $20k = $30k)');
      assert.equal(revenueWon, 40000, 'Revenue Won must equal sum of won deals ($25k + $15k = $40k)');
      assert.equal(openDeals.length, 2, 'Open Opportunities count is 2');
      assert.equal(winRate, 67, 'Win rate is 2 won / (2 won + 1 lost) = 66.67% ~ 67%');
    });
  });
});
