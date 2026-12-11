/**
 * The navbar and footer every public marketing page shares (home, product pages, pricing, FAQ, legal).
 * Plain HTML strings in the Taste kit's markup; MarketingPage wraps each page's <main> with them.
 * Every link here must point at a route in MARKETING_PAGES (src/pages/landing/pages.js), /login,
 * /signup or the help center (/help-desk, the public Help Center pages) - tests/landing-links.test.js checks that.
 */
import { BRAND, brandMarkSvg } from "../../lib/brand.js";
import { navLook } from "./nav.js";

const CHEV = '<svg class="chev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** The menu's little icons, drawn on a 20 x 20 grid. */
const svg = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  sites: svg('<rect x="2.5" y="3.5" width="15" height="13" rx="2.5"/><path d="M2.5 7.5h15M8 7.5v9"/>'),
  inbox: svg('<path d="M3 5.5A2.5 2.5 0 0 1 5.5 3h9A2.5 2.5 0 0 1 17 5.5v5a2.5 2.5 0 0 1-2.5 2.5H9l-4 3.5V13A2.2 2.2 0 0 1 3 10.8z"/><path d="M7 8h6"/>'),
  bookings: svg('<rect x="3" y="4" width="14" height="13" rx="2.5"/><path d="M3 8h14M7 2.5V5.5M13 2.5V5.5M7.5 12.5l2 2 3.5-3.5"/>'),
  marketing: svg('<path d="M17.5 2.5 2.5 8.5l5 2.5 2.5 6z"/><path d="m7.5 11 4-4"/>'),
  crm: svg('<rect x="2.5" y="3.5" width="4" height="13" rx="1.5"/><rect x="8" y="3.5" width="4" height="9" rx="1.5"/><rect x="13.5" y="3.5" width="4" height="6" rx="1.5"/>'),
  payments: svg('<path d="M4 2.5h12v15l-3-2-3 2-3-2-3 2z"/><path d="M7.5 7h5M7.5 10.5h3"/>'),
  documents: svg('<path d="M4.5 2.5h7l4 4v11h-11z"/><path d="M7 13.5c1.5-3 2.5-3 2.5-1s1.5 1.5 3.5-.5"/>'),
  reputation: svg('<path d="m10 2.5 2.300 4.900 5.2.7-3.8 3.700.9 5.2-4.600-2.5L5.400 17l.9-5.2L2.5 8.100l5.2-.7z"/>'),
  memberships: svg('<path d="m10 3.5 8 3.5-8 3.5L2 7z"/><path d="M5 9v4c0 1.5 2.5 2.5 5 2.5s5-1 5-2.5V9"/>'),
  workflows: svg('<circle cx="4.5" cy="5" r="2"/><circle cx="15.5" cy="10" r="2"/><circle cx="4.5" cy="15" r="2"/><path d="M6.5 5h3a3 3 0 0 1 3 3 2 2 0 0 0 1 2M6.5 15h3a3 3 0 0 0 3-3"/>'),
  ai: svg('<path d="M10 2.5v3M4 8h12v6.5a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 4 14.5zM4 8a2.5 2.5 0 0 1 2.5-2.5h7A2.5 2.5 0 0 1 16 8"/><path d="M8 11.5v1M12 11.5v1"/>'),
  reporting: svg('<path d="M3 17h14M5.5 14V9.5M10 14V5M14.5 14v-7"/>'),
  roles: svg('<circle cx="7.5" cy="7" r="3"/><path d="M2.5 16.5c.4-3 2.300-4.5 5-4.5s4.600 1.5 5 4.5M13 4.5a2.8 2.8 0 0 1 0 5M15 12.5c1.5.6 2.300 2 2.5 4"/>'),
  all: svg('<path d="M4 5.5h1M4 10h1M4 14.5h1M8.5 5.5H16M8.5 10H16M8.5 14.5H16"/>'),
};
/** One icon on its coloured square. */
const ic = (name, tone) => `<i class="mi mi--${tone}">${I[name]}</i>`;

export const NAV_HTML = `<header class="nav">
  <div class="wrap nav__bar">
    <a class="skip-link" href="#top">Skip to content</a>
    <a class="nav__logo" href="/">${brandMarkSvg({ size: 26 })}<span>${BRAND.name}</span></a>
    <nav class="nav__links" aria-label="Main">
      <div class="nav__item">
        <a class="nav__link" href="/features">Product ${CHEV}</a>
        <div class="nav__menu">
          <div class="wrap grid">
            <div class="menu-col span-3">
              <p class="t-label">Win leads</p>
              <a href="/product/sites">${ic("sites", "blue")}Sites and funnels<span>Pages, funnels and forms</span></a>
              <a href="/product/inbox">${ic("inbox", "amber")}Inbox<span>SMS, WhatsApp, email and calls</span></a>
              <a href="/product/bookings">${ic("bookings", "pine")}Bookings<span>A public page per calendar</span></a>
              <a href="/product/marketing">${ic("marketing", "clay")}Marketing<span>Email and SMS campaigns</span></a>
            </div>
            <div class="menu-col span-3">
              <p class="t-label">Close and keep</p>
              <a href="/product/crm">${ic("crm", "amber")}CRM and pipelines<span>Contacts, deals and stages</span></a>
              <a href="/product/payments">${ic("payments", "pine")}Payments<span>Invoices and payment links</span></a>
              <a href="/product/documents">${ic("documents", "blue")}Documents<span>Proposals and e-signature</span></a>
              <a href="/product/reputation">${ic("reputation", "clay")}Reputation<span>Review requests</span></a>
              <a href="/product/memberships">${ic("memberships", "night")}Memberships<span>Courses and a member portal</span></a>
            </div>
            <div class="menu-col span-3">
              <p class="t-label">Run the agency</p>
              <a href="/product/workflows">${ic("workflows", "blue")}Workflows<span>Texts and emails on triggers</span></a>
              <a href="/product/ai-agents">${ic("ai", "night")}AI agents<span>Answers SMS, WhatsApp and email</span></a>
              <a href="/product/reporting">${ic("reporting", "amber")}Reporting<span>Leads, calls and sales per client</span></a>
              <a href="/product/team-roles">${ic("roles", "pine")}Team roles<span>Admin, staff or viewer</span></a>
              <a href="/features">${ic("all", "clay")}All features<span>Everything in one list</span></a>
            </div>
            <a class="menu-card span-3 start-10" href="/product/saas-mode">
              <span class="menu-card__art" aria-hidden="true"><span class="bag" style="--c:#f59e0b;--w:150px;--h:104px"><em>Your name</em></span></span>
              <span class="t-card">SaaS mode</span>
              <span class="t-small">Put your own name on it and sell your own plans</span>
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
      <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path class="nav__line" d="M3 7h14"/><path class="nav__line" d="M3 13h14"/></svg>
    </button>
  </div>
</header>`;

const ARROW = '<svg class="m-arrow" viewBox="0 0 12 12" aria-hidden="true"><path class="m-arrow__stem" d="M1 6h8"/><path class="m-arrow__head" d="M4.5 2.5 8 6l-3.5 3.5"/></svg>';

/** Suitcases riding a baggage belt: [label, colour, label ...]. The row is drawn twice so it can run round for ever. */
const BAGS = [["Inbox", "#2563eb", 108, 74], ["Bookings", "#14171c", 124, 66], ["Invoices", "#0f3a2b", 96, 82], ["Websites", "#f7f1e1", 132, 72], ["Pipelines", "#b4460f", 112, 78], ["Reviews", "#2563eb", 100, 66], ["Workflows", "#14171c", 128, 80], ["Contracts", "#f7f1e1", 104, 70], ["Campaigns", "#0f3a2b", 126, 74], ["Reports", "#b4460f", 100, 80]];
export const beltHtml = (bags = BAGS) => {
  const row = bags.map(([label, c, w, h]) => `<span class="belt__slot"><span class="bag" style="--c:${c};--w:${w}px;--h:${h}px"><em>${label}</em></span></span>`).join("");
  return `<div class="belt" aria-hidden="true" style="--slots:${bags.length}"><div class="belt__track">${row}${row}</div><div class="belt__floor"></div></div>`;
};

export const FOOTER_HTML = `<footer class="footer closing footer--statement" id="contact" aria-labelledby="close-h">
  <div class="wrap">
    <div class="closing__cta close--word">
      <div class="section-head--split">
        <div><h2 id="close-h">Start a free trial</h2><p class="t-lead">14 days on any package, $0 today.</p></div>
        <a class="btn btn--primary" href="/signup">Start a free trial${ARROW}</a>
      </div>
      <p class="close__word" aria-hidden="true">${[...BRAND.name].map((c, i) => `<span style="--i:${i}">${c}</span>`).join("")}</p>
    </div>
    ${beltHtml()}
    <div class="closing__links">
      <div class="grid">
        <div class="span-4 footer__brand">
          <a class="footer__logo" href="/">${brandMarkSvg({ size: 34 })}<span>${BRAND.name}</span></a>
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

/** A wrapped present whose lid hops now and then. */
const GIFT = '<svg class="gift" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="12" width="16" height="9.5" rx="1.8" fill="#f59e0b"/><rect x="10.3" y="12" width="3.4" height="9.5" fill="#e2453a"/><g class="gift__lid"><path d="M12 7C9.5 2.5 5.5 3 6 5.5 6.3 7 9 7 12 7zM12 7c2.5-4.5 6.5-4 6-1.5C17.7 7 15 7 12 7z" fill="#e2453a"/><rect x="2.5" y="7" width="19" height="4.5" rx="1.4" fill="#f59e0b"/><rect x="10.3" y="7" width="3.4" height="4.5" fill="#e2453a"/></g></svg>';
/** When the running offer ends: initOffer hides these by itself after that. */
const OFFER = 'data-offer-ends="2027-01-01T08:00:00.000Z" data-offer-live';
/** The offer in the navbar, on every page but its own (on the home page once the pill above the headline scrolls away). */
const OFFER_NAV = `<a class="nav__gift" href="/holiday-offer" aria-label="Holiday offer: 2 months free on the Solo package" ${OFFER}>${GIFT}<span>2 months free</span></a>`;
/** The offer as a pill above a headline: the home page, and every other page on a phone, where the navbar has no room. */
export const offerPill = (words, cls = "") => `<a class="offer-pill${cls}" href="/holiday-offer" ${OFFER}>${GIFT}<span>${words}</span><span class="offer-pill__left" data-offer-left></span>${ARROW}</a>`;

/** The grounds a page can open on (.pg-g--x in pages.css), so the navbar has its colour before nav.js runs. */
const GROUNDS = {
  paper: [245, 236, 218], white: [246, 247, 249], sky: [219, 230, 255], night: [14, 16, 19], blue: [33, 88, 218],
  pine: [15, 58, 43], clay: [180, 70, 15], amber: [245, 158, 11], plum: [69, 25, 77],
};
function navHtml(path, html) {
  const nav = path === "/holiday-offer" ? NAV_HTML : NAV_HTML.replace('<div class="nav__actions">', `${OFFER_NAV}\n    <div class="nav__actions">`);
  const ground = GROUNDS[/^\s*(?:<!--[\s\S]*?-->\s*)*<section class="[^"]*\bpg-g--(\w+)/.exec(html)?.[1]];
  if (!ground) return nav;
  const { tone, c, ink, cta, ctaInk } = navLook(ground);
  return nav.replace('<header class="nav">', `<header class="nav" data-tone="${tone}" style="--nav-c: ${c}; --nav-ink: ${ink}; --nav-cta: ${cta}; --nav-cta-ink: ${ctaInk}">`);
}

/** A page's markup between the navbar and footer: what MarketingPage shows and what the build prerenders. */
export function pageBody(path, html) {
  const main = path === "/" ? "" : path === "/holiday-offer" ? ' class="page page--holiday"' : ' class="page"';
  const body = path === "/" ? html.replace("<!--offer-->", offerPill("<b>2 months free</b>, then $49 a month"))
    : /^\/(privacy|terms)$/.test(path) ? html : html.replace('<div class="pg-hero__words">', `<div class="pg-hero__words">${offerPill("<b>2 months free</b> on Solo", " offer-pill--phone")}`);
  return `${navHtml(path, html)}<main id="top"${main}>${body}</main>${FOOTER_HTML}`;
}
