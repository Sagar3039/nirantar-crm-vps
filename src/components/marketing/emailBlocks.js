/**
 * Block-based email model (pure, no React) shared by the EmailBuilder, campaigns and email templates.
 *
 * A design is { blocks: Block[], design: { background, content_bg, text_color, accent, font, width } }.
 * renderBlocksToHtml() turns it into table-based, inline-styled HTML that renders in Gmail / Outlook / Apple
 * Mail. Every text is HTML-escaped and only http(s) / mailto links (or merge tags such as
 * {{unsubscribe_link}}) are allowed in href / src, so a pasted "javascript:" link can never reach an inbox.
 */

export const DEFAULT_DESIGN = Object.freeze({
  background: "#f4f5f7",
  content_bg: "#ffffff",
  text_color: "#1f2937",
  accent: "#2563eb",
  font: "Arial, Helvetica, sans-serif",
  width: 600,
});

export const BLOCK_TYPES = Object.freeze([
  { type: "heading", label: "Heading" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "text", label: "Text" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "image", label: "Image" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "button", label: "Button" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "divider", label: "Divider" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "columns", label: "Two Columns" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "social", label: "Social Links" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
  { type: "footer", label: "Footer" }, // i18n-ignore: English fallback; shown through marketing:builder.blockTypes
]);

export const SOCIAL_NETWORKS = Object.freeze(["facebook", "instagram", "x", "linkedin", "youtube", "tiktok", "website"]);

let seq = 0;
export function blockId() {
  seq += 1;
  return `b${Date.now().toString(36)}${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function createBlock(type) {
  const id = blockId();
  switch (type) {
    case "heading": return { id, type, text: "Your headline", level: 1, align: "left" };
    case "text": return { id, type, text: "Hi {{first_name}},\n\nWrite your message here.", align: "left" };
    case "image": return { id, type, url: "", alt: "", link: "", width: 100 };
    case "button": return { id, type, label: "Learn More", url: "https://", align: "center", color: "" }; // i18n-ignore: starter content of the email (customer data), not interface text
    case "divider": return { id, type };
    case "columns": return { id, type, left: { kind: "text", text: "Left column", url: "", alt: "" }, right: { kind: "text", text: "Right column", url: "", alt: "" } };
    case "social": return { id, type, links: [{ network: "facebook", url: "" }, { network: "instagram", url: "" }], align: "center" };
    case "footer": return { id, type, text: "Your Business Name, Street Address, City\nYou are receiving this email because you signed up with us.", show_unsubscribe: true };
    default: throw new Error(`Unknown block type "${type}".`);
  }
}

export function duplicateBlock(block) {
  return { ...JSON.parse(JSON.stringify(block)), id: blockId() };
}

export function moveBlock(blocks, index, delta) {
  const to = index + delta;
  if (to < 0 || to >= blocks.length) return blocks;
  const next = [...blocks];
  const [b] = next.splice(index, 1);
  next.splice(to, 0, b);
  return next;
}

export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Allowed in href / src: http(s), mailto, or a single merge tag like {{unsubscribe_link}} / {{trigger_link.key}}. */
export function safeUrl(raw, { allowMailto = true } = {}) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (/^\{\{\s*[A-Za-z0-9_.]+\s*\}\}$/.test(v)) return v;
  if (allowMailto && /^mailto:[^\s<>"']+$/i.test(v)) return v;
  try {
    const u = new URL(v);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch {
    return "";
  }
}

const safeColor = (v, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(v || "").trim()) ? String(v).trim() : fallback);
const align = (v) => (["left", "center", "right"].includes(v) ? v : "left");
const textHtml = (t) => esc(t).replace(/\r?\n/g, "<br>");

function imageHtml({ url, alt, link, width }, maxWidth) {
  const src = safeUrl(url, { allowMailto: false });
  if (!src) return "";
  const pct = Math.min(100, Math.max(10, Number(width) || 100));
  const px = Math.round((maxWidth * pct) / 100);
  const img = `<img src="${esc(src)}" alt="${esc(alt)}" width="${px}" style="display:block;width:100%;max-width:${px}px;height:auto;border:0;margin:0 auto">`;
  const href = safeUrl(link);
  return href ? `<a href="${esc(href)}" target="_blank">${img}</a>` : img;
}

function cell(inner, d, pad = "12px 32px") {
  return `<tr><td style="padding:${pad};font-family:${d.font};color:${d.text_color};font-size:15px;line-height:1.6">${inner}</td></tr>`;
}

const SOCIAL_LABEL = { facebook: "Facebook", instagram: "Instagram", x: "X", linkedin: "LinkedIn", youtube: "YouTube", tiktok: "TikTok", website: "Website" };

function renderBlock(b, d) {
  const inner = d.width - 64;
  switch (b?.type) {
    case "heading": {
      const size = b.level === 2 ? 20 : b.level === 3 ? 17 : 26;
      return cell(`<h${b.level === 2 ? 2 : b.level === 3 ? 3 : 1} style="margin:0;font-size:${size}px;line-height:1.3;font-weight:700;text-align:${align(b.align)};color:${d.text_color}">${textHtml(b.text)}</h${b.level === 2 ? 2 : b.level === 3 ? 3 : 1}>`, d);
    }
    case "text":
      return cell(`<p style="margin:0;text-align:${align(b.align)}">${textHtml(b.text)}</p>`, d);
    case "image": {
      const html = imageHtml(b, inner);
      return html ? cell(html, d) : "";
    }
    case "button": {
      const href = safeUrl(b.url);
      if (!href || !String(b.label || "").trim()) return "";
      const color = safeColor(b.color, d.accent);
      return cell(`<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align(b.align)}" style="margin:${b.align === "center" ? "0 auto" : "0"}"><tr><td style="border-radius:6px;background:${color}"><a href="${esc(href)}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${d.font};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:6px">${esc(b.label)}</a></td></tr></table>`, d);
    }
    case "divider":
      return cell(`<hr style="border:0;border-top:1px solid #e5e7eb;margin:0">`, d);
    case "columns": {
      const col = (c) => (c?.kind === "image" ? imageHtml({ url: c.url, alt: c.alt, link: c.link, width: 100 }, Math.floor(inner / 2) - 8) : `<p style="margin:0">${textHtml(c?.text)}</p>`);
      return cell(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="50%" valign="top" style="padding-right:8px;font-family:${d.font};color:${d.text_color};font-size:15px;line-height:1.6">${col(b.left)}</td><td width="50%" valign="top" style="padding-left:8px;font-family:${d.font};color:${d.text_color};font-size:15px;line-height:1.6">${col(b.right)}</td></tr></table>`, d);
    }
    case "social": {
      const links = (Array.isArray(b.links) ? b.links : []).map((l) => ({ ...l, href: safeUrl(l.url, { allowMailto: false }) })).filter((l) => l.href);
      if (!links.length) return "";
      const items = links.map((l) => `<a href="${esc(l.href)}" target="_blank" style="color:${d.accent};text-decoration:none;font-weight:700;margin:0 8px">${esc(SOCIAL_LABEL[l.network] || l.network || "Link")}</a>`).join(" ");
      return cell(`<p style="margin:0;text-align:${align(b.align)};font-size:14px">${items}</p>`, d);
    }
    case "footer": {
      const unsub = b.show_unsubscribe !== false ? `<br><a href="{{unsubscribe_link}}" style="color:#6b7280;text-decoration:underline">Unsubscribe</a>` : "";
      return cell(`<p style="margin:0;text-align:center;font-size:12px;line-height:1.5;color:#6b7280">${textHtml(b.text)}${unsub}</p>`, d, "24px 32px");
    }
    default:
      return "";
  }
}

export function normalizeDesign(design) {
  const d = { ...DEFAULT_DESIGN, ...(design || {}) };
  return {
    background: safeColor(d.background, DEFAULT_DESIGN.background),
    content_bg: safeColor(d.content_bg, DEFAULT_DESIGN.content_bg),
    text_color: safeColor(d.text_color, DEFAULT_DESIGN.text_color),
    accent: safeColor(d.accent, DEFAULT_DESIGN.accent),
    font: /^[A-Za-z0-9 ,'"-]{1,80}$/.test(d.font) ? d.font.replace(/"/g, "'") : DEFAULT_DESIGN.font,
    width: Math.min(800, Math.max(480, Number(d.width) || 600)),
  };
}

/** Full HTML document for the blocks. */
export function renderBlocksToHtml(blocks, design) {
  const d = normalizeDesign(design);
  const rows = (Array.isArray(blocks) ? blocks : []).map((b) => renderBlock(b, d)).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:${d.background}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${d.background}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="${d.width}" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:${d.width}px;background:${d.content_bg};border-radius:8px"><tr><td style="padding:12px 0">${rows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>` : ""}</td></tr></table></td></tr></table></body></html>`;
}

/** Starter layout for a new block email. */
export function starterBlocks() {
  return ["heading", "text", "button", "divider", "footer"].map(createBlock);
}
