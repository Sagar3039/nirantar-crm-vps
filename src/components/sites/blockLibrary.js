/**
 * Funnels & websites: the section library and page/site factories. Pure JS, shared by the editor and the
 * public renderer. The server re-sanitises every section on publish (functions/src/sites/blocks.js).
 */
import { uid } from "./formModel.js";
import { labelled } from "./siteI18n.js";

/*
 * Editor labels (section names, field labels, hints, options, item names) are not written here: they are read from
 * the sites dictionary when shown (sites:blocks.*, see localizeLibrary below). `props` are the starter content saved
 * into the customer's page and shown to their visitors, so they stay as written (i18n-ignore).
 */
export const PADDINGS = ["none", "sm", "md", "lg", "xl"].map((key) => labelled({ key }, "label", `sites:blocks.paddings.${key}`));
export const FONTS = [
  { key: "sans", css: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" },
  { key: "serif", css: "Georgia, Cambria, 'Times New Roman', serif" },
  { key: "display", css: "'Trebuchet MS', 'Segoe UI', system-ui, sans-serif" },
  { key: "mono", css: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
].map((f) => labelled(f, "label", `sites:blocks.fonts.${f.key}`));
export const WIDTHS = ["narrow", "normal", "wide"].map((key) => labelled({ key }, "label", `sites:blocks.widths.${key}`));

export const fontCss = (key) => (FONTS.find((f) => f.key === key) || FONTS[0]).css;

/**
 * Every section type. `fields` drives the side-panel editor:
 *   { key, kind: "text"|"textarea"|"link"|"image"|"video"|"datetime"|"form"|"calendar"|"select"|"toggle"|"items", ... }
 * `hint: true` / `itemLabel: true` mark texts that exist in the dictionary; an option with its own `label` keeps it.
 * Items fields describe a repeatable list (features, testimonials, plans, FAQ, footer links).
 */
export const SECTION_LIBRARY = [
  {
    type: "hero",
    props: { eyebrow: "", heading: "A clear headline that says what you offer", subheading: "One or two sentences on who it is for and why it helps.", button_text: "Get Started", button_link: "next", image_url: "", layout: "center" }, // i18n-ignore
    style: { padding: "xl", align: "center" },
    fields: [
      { key: "eyebrow", kind: "text" },
      { key: "heading", kind: "textarea" },
      { key: "subheading", kind: "textarea" },
      { key: "button_text", kind: "text" },
      { key: "button_link", kind: "link" },
      { key: "image_url", kind: "image" },
      { key: "layout", kind: "select", options: [{ key: "center" }, { key: "split" }] },
    ],
  },
  {
    type: "text",
    props: { heading: "Section heading", body: "Write your paragraph here. Leave a blank line between paragraphs." }, // i18n-ignore
    style: { padding: "lg", align: "left", width: "narrow" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "body", kind: "textarea", rows: 8 },
    ],
  },
  {
    type: "image",
    props: { image_url: "", alt: "", caption: "", link: "" },
    style: { padding: "md" },
    fields: [
      { key: "image_url", kind: "image" },
      { key: "alt", kind: "text", hint: true },
      { key: "caption", kind: "text" },
      { key: "link", kind: "link" },
    ],
  },
  {
    type: "video",
    props: { heading: "", video_url: "" },
    style: { padding: "lg" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "video_url", kind: "video", hint: true },
    ],
  },
  {
    type: "features",
    props: {
      heading: "Why customers choose us", // i18n-ignore
      subheading: "",
      columns: "3",
      items: [
        { title: "Fast setup", body: "Explain the first benefit in one sentence." }, // i18n-ignore
        { title: "Real support", body: "Explain the second benefit in one sentence." }, // i18n-ignore
        { title: "Clear pricing", body: "Explain the third benefit in one sentence." }, // i18n-ignore
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "subheading", kind: "textarea" },
      { key: "columns", kind: "select", options: [{ key: "2", label: "2" }, { key: "3", label: "3" }, { key: "4", label: "4" }] },
      // i18n-ignore (newItem is saved content)
      { key: "items", kind: "items", itemLabel: true, itemFields: [{ key: "title", kind: "text" }, { key: "body", kind: "textarea" }], newItem: { title: "New feature", body: "" } },
    ],
  },
  {
    type: "testimonials",
    props: {
      heading: "What our customers say", // i18n-ignore
      items: [
        { quote: "Add a short, specific quote from a real customer.", name: "Customer Name", role: "Company", avatar: "" },
        { quote: "A second quote that backs up a different benefit.", name: "Customer Name", role: "Company", avatar: "" },
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "items", kind: "items", itemLabel: true, itemFields: [{ key: "quote", kind: "textarea" }, { key: "name", kind: "text" }, { key: "role", kind: "text" }, { key: "avatar", kind: "image" }], newItem: { quote: "", name: "", role: "", avatar: "" } },
    ],
  },
  {
    type: "pricing",
    props: {
      heading: "Simple pricing", // i18n-ignore
      items: [
        { name: "Starter", price: "$49", period: "/month", features: "Feature one\nFeature two\nFeature three", button_text: "Choose Starter", button_link: "next", highlighted: false },
        { name: "Pro", price: "$99", period: "/month", features: "Everything in Starter\nFeature four\nFeature five", button_text: "Choose Pro", button_link: "next", highlighted: true },
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "items", kind: "items", itemLabel: true, itemFields: [{ key: "name", kind: "text" }, { key: "price", kind: "text" }, { key: "period", kind: "text" }, { key: "features", kind: "textarea" }, { key: "button_text", kind: "text" }, { key: "button_link", kind: "link" }, { key: "highlighted", kind: "toggle" }], newItem: { name: "Plan", price: "$0", period: "/month", features: "", button_text: "Choose Plan", button_link: "next", highlighted: false } },
    ],
  },
  {
    type: "faq",
    props: { heading: "Frequently asked questions", items: [{ q: "How does it work?", a: "Answer the question in two or three sentences." }, { q: "Can I cancel any time?", a: "Answer the question in two or three sentences." }] }, // i18n-ignore
    style: { padding: "lg", align: "left", width: "narrow" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "items", kind: "items", itemLabel: true, itemFields: [{ key: "q", kind: "text" }, { key: "a", kind: "textarea" }], newItem: { q: "New question", a: "" } },
    ],
  },
  {
    type: "cta",
    props: { heading: "Ready to get started?", body: "Tell visitors exactly what happens when they click.", button_text: "Book a Call", button_link: "next" }, // i18n-ignore
    style: { padding: "xl" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "body", kind: "textarea" },
      { key: "button_text", kind: "text" },
      { key: "button_link", kind: "link" },
    ],
  },
  {
    type: "form",
    props: { heading: "", body: "", form_id: "", after_submit: "form" },
    style: { padding: "lg", width: "narrow" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "body", kind: "textarea" },
      { key: "form_id", kind: "form" },
      { key: "after_submit", kind: "select", options: [{ key: "form" }, { key: "next" }] },
    ],
  },
  {
    type: "calendar",
    props: { heading: "Book a time", calendar_slug: "" }, // i18n-ignore
    style: { padding: "lg" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "calendar_slug", kind: "calendar" },
    ],
  },
  {
    type: "countdown",
    props: { heading: "Offer ends in", target: "", expired_text: "This offer has ended." }, // i18n-ignore
    style: { padding: "md" },
    fields: [
      { key: "heading", kind: "text" },
      { key: "target", kind: "datetime" },
      { key: "expired_text", kind: "text" },
    ],
  },
  {
    type: "footer",
    props: { text: "© Your Business. All rights reserved.", items: [{ label: "Privacy Policy", url: "" }] }, // i18n-ignore
    style: { padding: "md", background: "#0f172a", text: "#cbd5e1" },
    fields: [
      { key: "text", kind: "text" },
      // i18n-ignore (newItem is saved content)
      { key: "items", kind: "items", itemLabel: true, itemFields: [{ key: "label", kind: "text" }, { key: "url", kind: "link" }], newItem: { label: "Link", url: "" } },
    ],
  },
];

/** Editor texts of the library, from sites:blocks.sections.<type>.* (tests/sites-model.test.js checks they all exist). */
function localizeLibrary(library) {
  for (const def of library) {
    const base = `sites:blocks.sections.${def.type}`;
    labelled(def, "label", `${base}.label`);
    labelled(def, "description", `${base}.description`);
    for (const f of def.fields) {
      labelled(f, "label", `${base}.fields.${f.key}`);
      if (f.hint) labelled(f, "hint", `${base}.hints.${f.key}`);
      if (f.itemLabel) labelled(f, "itemLabel", `${base}.item`);
      for (const o of f.options || []) if (!("label" in o)) labelled(o, "label", `${base}.options.${f.key}.${o.key}`);
      for (const i of f.itemFields || []) labelled(i, "label", `${base}.item_fields.${i.key}`);
    }
  }
  return library;
}
localizeLibrary(SECTION_LIBRARY);

export const sectionDef = (type) => SECTION_LIBRARY.find((s) => s.type === type);

const clone = (v) => JSON.parse(JSON.stringify(v));

export function newSection(type) {
  const def = sectionDef(type);
  if (!def) throw new Error(`Unknown section type ${type}`);
  return {
    id: uid("s"),
    type,
    props: clone(def.props),
    style: { background: "", text: "", accent: "", padding: "lg", align: "center", font: "", width: "normal", ...clone(def.style || {}) },
  };
}

export function duplicateSection(sec) {
  return { ...clone(sec), id: uid("s") };
}

export function slugify(v, fallback = "") {
  const s = String(v || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return s || fallback;
}

export function newPage(name, sections = []) {
  return { id: uid("p"), name, slug: slugify(name, "page"), seo: { title: "", description: "", og_image: "" }, sections };
}

/** Starting points in "New Funnel" / "New Website"; name and description from sites:blocks.templates.<id>. */
export const SITE_TEMPLATES = [
  { id: "lead_gen_funnel", type: "funnel" },
  { id: "consultation_funnel", type: "funnel" },
  { id: "agency_website", type: "website" },
  { id: "local_biz_website", type: "website" },
  { id: "saas_launch_site", type: "website" },
].map((tmpl) => labelled(labelled(tmpl, "name", `sites:blocks.templates.${tmpl.id}.name`), "desc", `sites:blocks.templates.${tmpl.id}.desc`));

/* Template pages and their texts are saved into the customer's site (shown to visitors): they stay as written. */
export function templateSite(templateId, name) {
  const theme = { font: "sans", primary: "#2563eb", background: "#ffffff", text: "#0f172a" };
  if (templateId === "consultation_funnel") {
    const booking = newPage("Book Call", [
      newSection("hero"),
      { ...newSection("calendar"), props: { ...sectionDef("calendar").props, heading: "Schedule Your Free Strategy Session" } }, // i18n-ignore
      newSection("testimonials"),
      newSection("faq"),
      newSection("footer")
    ]);
    const confirmed = newPage("Confirmed", [
      { ...newSection("text"), props: { heading: "You're Scheduled!", body: "We sent calendar invitations and details to your email." }, style: { ...newSection("text").style, align: "center" } }, // i18n-ignore
      newSection("footer")
    ]);
    return { type: "funnel", name, slug: slugify(name, "booking-funnel"), status: "draft", theme, pages: [booking, confirmed], domain: { name: "" } };
  }
  if (templateId === "lead_gen_funnel") {
    const optin = newPage("Free Guide", [
      newSection("hero"),
      { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Download Free Growth Playbook", after_submit: "next" } }, // i18n-ignore
      newSection("testimonials"),
      newSection("faq"),
      newSection("footer")
    ]);
    const thanks = newPage("Thank You", [
      { ...newSection("text"), props: { heading: "Download Link Sent!", body: "Check your email for your guide. We also added a special welcome bonus inside." }, style: { ...newSection("text").style, align: "center" } }, // i18n-ignore
      newSection("footer")
    ]);
    return { type: "funnel", name, slug: slugify(name, "lead-funnel"), status: "draft", theme, pages: [optin, thanks], domain: { name: "" } };
  }
  if (templateId === "agency_website") {
    const home = newPage("Home", [
      newSection("hero"),
      newSection("features"),
      newSection("testimonials"),
      newSection("pricing"),
      newSection("cta"),
      newSection("footer")
    ]);
    const about = newPage("About Us", [
      { ...newSection("text"), props: { heading: "Our Mission & Team", body: "We help growing businesses automate client acquisition and scale revenue with proven digital systems." } }, // i18n-ignore
      newSection("features"),
      newSection("footer")
    ]);
    const contact = newPage("Contact", [
      { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Get in Touch with Our Specialists" } }, // i18n-ignore
      newSection("footer")
    ]);
    return { type: "website", name, slug: slugify(name, "agency-site"), status: "draft", theme, pages: [home, about, contact], domain: { name: "" } };
  }
  if (templateId === "saas_launch_site") {
    const home = newPage("Home", [
      newSection("hero"),
      newSection("features"),
      newSection("countdown"),
      newSection("pricing"),
      newSection("faq"),
      newSection("cta"),
      newSection("footer")
    ]);
    return { type: "website", name, slug: slugify(name, "saas-site"), status: "draft", theme, pages: [home], domain: { name: "" } };
  }
  return defaultSite(templateId === "funnel" ? "funnel" : "website", name);
}

/** Starter pages for a new funnel / website: real sections the user edits, not placeholders to delete. */
export function defaultSite(type, name) {
  const theme = { font: "sans", primary: "#2563eb", background: "#ffffff", text: "#0f172a" };
  if (type === "funnel") {
    const optin = newPage("Opt In", [newSection("hero"), { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Get instant access", after_submit: "next" } }, newSection("footer")]); // i18n-ignore
    const thanks = newPage("Thank You", [{ ...newSection("text"), props: { heading: "You're in!", body: "Check your inbox for the next step." }, style: { ...newSection("text").style, align: "center" } }, newSection("footer")]); // i18n-ignore
    return { type, name, slug: slugify(name, "funnel"), status: "draft", theme, pages: [optin, thanks], domain: { name: "" } };
  }
  const home = newPage("Home", [newSection("hero"), newSection("features"), newSection("testimonials"), newSection("cta"), newSection("footer")]);
  return { type, name, slug: slugify(name, "website"), status: "draft", theme, pages: [home], domain: { name: "" } };
}

function isHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function safeImage(v) {
  return isHttpUrl(v) ? String(v) : "";
}

/** Same rules as the server: YouTube / Vimeo / Loom / Wistia only. */
export function videoEmbedUrl(v) {
  const s = String(v || "").trim();
  if (!isHttpUrl(s)) return "";
  const u = new URL(s);
  const host = u.hostname.replace(/^www\./, "");
  let m;
  if (host === "youtu.be" && (m = u.pathname.match(/^\/([A-Za-z0-9_-]{6,20})/))) return `https://www.youtube-nocookie.com/embed/${m[1]}`;
  if (host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")) {
    const id = u.searchParams.get("v") || (u.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{6,20})/) || [])[1];
    if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}`;
  }
  if (host === "vimeo.com" && (m = u.pathname.match(/^\/(\d{5,12})/))) return `https://player.vimeo.com/video/${m[1]}`;
  if (host === "player.vimeo.com" && (m = u.pathname.match(/^\/video\/(\d{5,12})/))) return `https://player.vimeo.com/video/${m[1]}`;
  if (host === "loom.com" && (m = u.pathname.match(/^\/(?:share|embed)\/([a-f0-9]{16,40})/))) return `https://www.loom.com/embed/${m[1]}`;
  if (host.endsWith("wistia.com") && (m = u.pathname.match(/\/medias\/([a-z0-9]{6,20})/))) return `https://fast.wistia.net/embed/iframe/${m[1]}`;
  return "";
}

/**
 * Resolves a section link to an href. "next" -> the next funnel step, "step:<slug>" -> that page,
 * anchors/mailto/tel/http(s) pass through, anything else -> null (rendered as a non-link).
 */
export function resolveLink(link, { basePath, nextSlug } = {}) {
  const s = String(link || "").trim();
  if (!s) return null;
  const hasBase = typeof basePath === "string"; // "" on a custom domain, "/s/<acc>/<site>" otherwise
  if (s === "next") return nextSlug && hasBase ? `${basePath}/${nextSlug}` : null;
  if (s.startsWith("step:")) return hasBase ? `${basePath}/${s.slice(5)}` : null;
  if (/^#[A-Za-z0-9_-]+$/.test(s)) return s;
  if (/^(mailto|tel):/i.test(s)) return s;
  return isHttpUrl(s) ? s : null;
}

/** Published URL path of a site page. */
export function sitePath(accountId, siteSlug, pageSlug) {
  return `/s/${accountId}/${siteSlug}${pageSlug ? `/${pageSlug}` : ""}`;
}

/** Legacy bookmark entries in the Site collection (name + url, no type). */
export const isExternalLink = (site) => !site?.type || site.type === "link";
