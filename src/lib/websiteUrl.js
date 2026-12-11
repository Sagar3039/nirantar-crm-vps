/** A website as it is saved: "brightline.test" -> "https://brightline.test"; one that already has http(s):// stays as typed. */
export function withHttps(value) {
  const url = String(value || "").trim();
  if (!url || /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;
  return `https://${url.replace(/^\/+/, "")}`;
}
