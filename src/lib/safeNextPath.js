/**
 * The in-app path to open after sign-in (?next= or router state), or "" for anything that could leave the app.
 * Browsers read "\" as "/" and drop tabs / newlines inside a URL, so "/\evil.example" or "/\t/evil.example" mean
 * "//evil.example": another site. React Router (6 and 7) answers a push there with a full-page navigation to that site, and
 * a replace (what the login page does) with a SecurityError that breaks the page.
 */
export function safeNextPath(next) {
  const path = typeof next === 'string' ? next : '';
  return /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(path) ? path : '';
}
