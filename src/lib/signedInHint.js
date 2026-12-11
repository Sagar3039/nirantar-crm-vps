/**
 * Who is signed in, for the public website's navbar. The website (inasuitcase.com) and the app (crm.inasuitcase.com)
 * are two origins, so the website cannot see the app's sign-in: the app leaves a small cookie on the shared parent
 * domain with the person's name and the app address they are signed in on. It is a label only: never a credential,
 * and nothing is allowed because of it (the app checks the real sign-in). Removed on sign-out.
 *
 * Kept free of app imports: the marketing pages load it without the app.
 */
export const HINT_COOKIE = "inasuitcase_account";
const PARENT = "inasuitcase.com";
const MAX_AGE_S = 30 * 24 * 60 * 60;

const domainOf = (hostname) => (hostname === PARENT || hostname.endsWith(`.${PARENT}`) ? `; domain=${PARENT}` : "");
const tail = (loc, age) => `; path=/; max-age=${age}; samesite=lax${domainOf(loc.hostname)}${loc.protocol === "https:" ? "; secure" : ""}`;

/** -> { name, origin } or null. An origin that is neither this one nor ours is ignored. */
export function readSignedIn(cookie = document.cookie, loc = window.location) {
  const raw = String(cookie || "").split("; ").find((c) => c.startsWith(`${HINT_COOKIE}=`));
  if (!raw) return null;
  try {
    const v = JSON.parse(decodeURIComponent(raw.slice(HINT_COOKIE.length + 1)));
    const name = String(v?.n || "").trim().slice(0, 80);
    const u = new URL(v?.o);
    if (u.hostname === PARENT) return null; // left from when people could sign in on the website's own address
    const ours = u.origin === loc.origin || (u.protocol === "https:" && domainOf(u.hostname) !== "" && domainOf(loc.hostname) !== "");
    return name && ours ? { name, origin: u.origin } : null;
  } catch {
    return null;
  }
}

export function rememberSignedIn(name, doc = document, loc = window.location) {
  // The CRM is only on its own address: a sign-in left on the website's from before must not replace the CRM's.
  if (loc.hostname === PARENT) return;
  const value = encodeURIComponent(JSON.stringify({ n: String(name || "").slice(0, 80), o: loc.origin }));
  doc.cookie = `${HINT_COOKIE}=${value}${tail(loc, MAX_AGE_S)}`;
}

/** Only the address that set it clears it: not being signed in here says nothing about the other address. */
export function forgetSignedIn(doc = document, loc = window.location) {
  const cur = readSignedIn(doc.cookie, loc);
  if (cur && cur.origin === loc.origin) doc.cookie = `${HINT_COOKIE}=${tail(loc, 0)}`;
}

/**
 * initAccountNav now and whenever the person comes back to this tab (they may have signed in or out in another one, or
 * pressed Back). -> stop()
 */
export function watchAccountNav(host, win = window) {
  let shown = readSignedIn(win.document.cookie, win.location)?.name || "";
  initAccountNav(host, readSignedIn(win.document.cookie, win.location));
  const again = () => {
    if (win.document.visibilityState === "hidden") return;
    const who = readSignedIn(win.document.cookie, win.location);
    const name = who?.name || "";
    if (name === shown) return;
    shown = name;
    if (who) initAccountNav(host, who);
    else win.location.reload(); // signed out: the page's own buttons are back
  };
  win.addEventListener("pageshow", again);
  win.document.addEventListener("visibilitychange", again);
  return () => { win.removeEventListener("pageshow", again); win.document.removeEventListener("visibilitychange", again); };
}

/** Navbar of the marketing pages: "Sign in / Start a free trial" become the person's name and "Open the app". */
export function initAccountNav(host, who = readSignedIn()) {
  const box = host.querySelector(".nav__actions");
  if (!box || !who) return;
  const href = who.origin === window.location.origin ? "/login" : `${who.origin}/login`;
  const doc = box.ownerDocument;
  const chip = doc.createElement("a");
  chip.className = "nav__link nav__account";
  chip.href = href;
  chip.setAttribute("aria-label", `Signed in as ${who.name}`);
  chip.title = `Signed in as ${who.name}`;
  const dot = doc.createElement("span");
  dot.className = "nav__avatar";
  dot.setAttribute("aria-hidden", "true");
  dot.textContent = [...who.name][0].toUpperCase();
  const label = doc.createElement("span");
  label.className = "nav__account-name";
  label.textContent = who.name;
  chip.append(dot, label);
  const open = doc.createElement("a");
  open.className = "btn btn--primary";
  open.href = href;
  open.textContent = "Open the app";
  box.replaceChildren(chip, open);
  // Every "start a trial" button on the page: this person already has an account.
  host.querySelectorAll("a[href^='/signup']").forEach((a) => {
    a.setAttribute("href", href);
    const word = [...a.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (word) word.textContent = "Open the app";
  });
  host.querySelectorAll("[data-new-accounts]").forEach((el) => { el.textContent = `You're signed in as ${who.name}. This offer is for new accounts.`; });
}
