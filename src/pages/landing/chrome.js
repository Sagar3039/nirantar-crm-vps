/**
 * The navbar and footer every public marketing page shares (home, product pages, pricing, FAQ, legal).
 * Plain HTML strings in the Taste kit's markup; MarketingPage wraps each page's <main> with them.
 * Every link here must point at a route in MARKETING_PAGES (src/pages/landing/pages.js), /login,
 * /signup or the help center (/help-desk, the public Help Center pages) - tests/landing-links.test.js checks that.
 */
import { BRAND, brandMarkSvg } from "../../lib/brand.js";

const CHEV = '<svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export const NAV_HTML = `<header class="nav">
  <div class="wrap nav__bar">
    <a class="skip-link" href="#top">Skip to content</a>
    <a class="nav__logo" href="/">${brandMarkSvg({ size: 24 })}<span>${BRAND.name}</span></a>
    <nav class="nav__links" aria-label="Main">
      <div class="nav__item">
        <a class="nav__link" href="/features">Product ${CHEV}</a>
        <div class="nav__menu">
          <div class="wrap grid">
            <div class="menu-col span-3">
              <p class="t-label">Win leads</p>
              <a href="/product/sites">Sites and funnels<span>Pages, funnels and forms</span></a>
              <a href="/product/inbox">Inbox<span>SMS, WhatsApp, email and calls</span></a>
              <a href="/product/bookings">Bookings<span>A public page per calendar</span></a>
              <a href="/product/marketing">Marketing<span>Email and SMS campaigns</span></a>
            </div>
            <div class="menu-col span-3">
              <p class="t-label">Close and keep</p>
              <a href="/product/crm">CRM and pipelines<span>Contacts, deals and stages</span></a>
              <a href="/product/payments">Payments<span>Invoices and payment links</span></a>
              <a href="/product/documents">Documents<span>Proposals and e-signature</span></a>
              <a href="/product/reputation">Reputation<span>Review requests</span></a>
              <a href="/product/memberships">Memberships<span>Courses and a member portal</span></a>
            </div>
            <div class="menu-col span-3">
              <p class="t-label">Run the agency</p>
              <a href="/product/workflows">Workflows<span>Texts and emails on triggers</span></a>
              <a href="/product/ai-agents">AI agents<span>Answers SMS, WhatsApp and email</span></a>
              <a href="/product/reporting">Reporting<span>Leads, calls and sales per client</span></a>
              <a href="/product/team-roles">Team roles<span>Admin, staff or viewer</span></a>
              <a href="/features">All features<span>Everything in one list</span></a>
            </div>
            <a class="menu-card span-3 start-10" href="/product/saas-mode">
              <div class="panel">
                <div class="stage stage--fade-br"><div class="at-corner" style="--ax:24px;--ay:24px">
                  <div class="ui ui-notify" data-ui="notify" data-ui-still>
                    <ul class="ui-notify__list" data-notify-list>
                      <li class="ui-note"><span class="ui-avatar ui-note__av" data-tone="4">AP</span><span class="ui-note__text"><span class="ui-note__title">New plan sold<time>now</time></span><span class="ui-note__body">Growth plan, $149 a month</span></span></li>
                    </ul>
                  </div>
                </div></div>
              </div>
              <span class="t-card">SaaS mode</span>
              <span class="t-small muted">Sell your own plans</span>
            </a>
          </div>
        </div>
      </div>
      <div class="nav__item"><a class="nav__link" href="/integrations">Integrations</a></div>
      <div class="nav__item"><a class="nav__link" href="/pricing">Pricing</a></div>
      <div class="nav__item"><a class="nav__link" href="/compare">Compare</a></div>
      <div class="nav__item"><a class="nav__link" href="/faq">Questions</a></div>
    </nav>
    <div class="nav__actions">
      <a class="nav__link" href="/login">Sign in</a>
      <a class="btn btn--primary" href="/signup">Start a free trial</a>
    </div>
    <button class="nav__toggle" type="button" aria-expanded="false" aria-label="Menu">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 5h14M2 13h14" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    </button>
  </div>
</header>`;

const ARROW = '<svg class="m-arrow" viewBox="0 0 12 12" aria-hidden="true"><path class="m-arrow__stem" d="M1 6h8"/><path class="m-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';

export const FOOTER_HTML = `<footer class="footer closing footer--statement" id="contact" aria-labelledby="close-h">
  <div class="wrap">
    <div class="closing__cta close--word">
      <div class="section-head--split">
        <div><h2 id="close-h">Start a free trial</h2><p class="t-lead">14 days on any package, $0 today.</p></div>
        <a class="btn btn--primary" href="/signup">Start a free trial${ARROW}</a>
      </div>
      <p class="close__word" aria-hidden="true">${BRAND.name}</p>
    </div>
    <div class="closing__links">
      <div class="grid">
        <div class="span-4 stack-4">
          <p class="footer__lede">CRM with a sub-account per client, for marketing agencies.</p>
        </div>
        <div class="span-2 footer__col"><h3>Product</h3><ul><li><a href="/product/sites">Sites and funnels</a></li><li><a href="/product/inbox">Inbox</a></li><li><a href="/product/bookings">Bookings</a></li><li><a href="/product/marketing">Marketing</a></li><li><a href="/product/crm">CRM and pipelines</a></li><li><a href="/product/payments">Payments</a></li><li><a href="/product/documents">Documents</a></li></ul></div>
        <div class="span-2 footer__col"><h3>Platform</h3><ul><li><a href="/product/reputation">Reputation</a></li><li><a href="/product/memberships">Memberships</a></li><li><a href="/product/workflows">Workflows</a></li><li><a href="/product/ai-agents">AI agents</a></li><li><a href="/product/reporting">Reporting</a></li><li><a href="/product/team-roles">Team roles</a></li><li><a href="/product/saas-mode">SaaS mode</a></li></ul></div>
        <div class="span-2 footer__col"><h3>Resources</h3><ul><li><a href="/features">All features</a></li><li><a href="/compare">Compare</a></li><li><a href="/integrations">Integrations</a></li><li><a href="/pricing">Pricing</a></li><li><a href="/holiday-offer">Holiday offer</a></li><li><a href="/pricing#usage">Usage prices</a></li><li><a href="/faq">Questions</a></li><li><a href="/help-desk">Help center</a></li></ul></div>
        <div class="span-2 footer__col"><h3>Account</h3><ul><li><a href="/login">Sign in</a></li><li><a href="/signup">Create an account</a></li></ul></div>
      </div>
      <div class="footer__legal">
        <span>&copy; 2026 ${BRAND.name}</span>
        <span class="t-small"><a href="/privacy">Privacy policy</a> &middot; <a href="/terms">Terms of service</a></span>
        <span class="t-small">Product names and logos are trademarks of their owners.</span>
      </div>
    </div>
  </div>
</footer>`;

/** The running offer, on every page but its own: under the navbar, gone by itself when the offer ends (initOffer). */
const OFFER_BAR_HTML = `<aside class="offer-bar" aria-label="Holiday offer" data-offer-ends="2027-01-01T08:00:00.000Z" data-offer-live><a class="wrap" href="/holiday-offer"><span><strong>Holiday offer: 2 months free</strong><span class="offer-bar__more"> on the Solo package. No card needed.</span></span><span class="offer-bar__end"><span class="offer-bar__left" data-offer-left></span><span class="offer-bar__go">See the offer</span></span></a></aside>`;

/** A page's markup between the navbar and footer: what MarketingPage shows and what the build prerenders. */
export function pageBody(path, html) {
  return `${NAV_HTML}${path === "/holiday-offer" ? "" : OFFER_BAR_HTML}<main id="top"${path === "/" ? "" : path === "/holiday-offer" ? ' class="page page--holiday"' : ' class="page"'}>${html}</main>${FOOTER_HTML}`;
}
