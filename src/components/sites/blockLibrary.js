/**
 * Funnels & websites: the section library and page/site factories. Pure JS, shared by the editor and the
 * public renderer. The server re-sanitises every section on publish (functions/src/sites/blocks.js).
 */
import { uid } from "./formModel.js";

export const PADDINGS = [
  { key: "none", label: "None" },
  { key: "sm", label: "Small" },
  { key: "md", label: "Medium" },
  { key: "lg", label: "Large" },
  { key: "xl", label: "Extra Large" },
];
export const FONTS = [
  { key: "sans", label: "Sans Serif", css: "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" },
  { key: "serif", label: "Serif", css: "Georgia, Cambria, 'Times New Roman', serif" },
  { key: "display", label: "Display", css: "'Trebuchet MS', 'Segoe UI', system-ui, sans-serif" },
  { key: "mono", label: "Monospace", css: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
];
export const WIDTHS = [
  { key: "narrow", label: "Narrow" },
  { key: "normal", label: "Normal" },
  { key: "wide", label: "Wide" },
];

export const fontCss = (key) => (FONTS.find((f) => f.key === key) || FONTS[0]).css;

/**
 * Every section type. `fields` drives the side-panel editor:
 *   { key, label, kind: "text"|"textarea"|"link"|"image"|"video"|"datetime"|"form"|"calendar"|"select"|"toggle"|"items", ... }
 * Items fields describe a repeatable list (features, testimonials, plans, FAQ, footer links).
 */
export const SECTION_LIBRARY = [
  {
    type: "hero",
    label: "Hero",
    description: "Headline, subheading and a button",
    props: { eyebrow: "", heading: "A clear headline that says what you offer", subheading: "One or two sentences on who it is for and why it helps.", button_text: "Get Started", button_link: "next", image_url: "", layout: "center" },
    style: { padding: "xl", align: "center" },
    fields: [
      { key: "eyebrow", label: "Eyebrow", kind: "text" },
      { key: "heading", label: "Heading", kind: "textarea" },
      { key: "subheading", label: "Subheading", kind: "textarea" },
      { key: "button_text", label: "Button text", kind: "text" },
      { key: "button_link", label: "Button link", kind: "link" },
      { key: "image_url", label: "Image", kind: "image" },
      { key: "layout", label: "Layout", kind: "select", options: [{ key: "center", label: "Centered" }, { key: "split", label: "Text left, image right" }] },
    ],
  },
  {
    type: "text",
    label: "Text",
    description: "Heading and paragraphs",
    props: { heading: "Section heading", body: "Write your paragraph here. Leave a blank line between paragraphs." },
    style: { padding: "lg", align: "left", width: "narrow" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "body", label: "Body", kind: "textarea", rows: 8 },
    ],
  },
  {
    type: "image",
    label: "Image",
    description: "One image with an optional caption",
    props: { image_url: "", alt: "", caption: "", link: "" },
    style: { padding: "md" },
    fields: [
      { key: "image_url", label: "Image", kind: "image" },
      { key: "alt", label: "Alt text", kind: "text", hint: "Describes the image for screen readers and search engines." },
      { key: "caption", label: "Caption", kind: "text" },
      { key: "link", label: "Link (optional)", kind: "link" },
    ],
  },
  {
    type: "video",
    label: "Video",
    description: "YouTube, Vimeo, Loom or Wistia",
    props: { heading: "", video_url: "" },
    style: { padding: "lg" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "video_url", label: "Video URL", kind: "video", hint: "Paste a YouTube, Vimeo, Loom or Wistia link." },
    ],
  },
  {
    type: "features",
    label: "Feature Grid",
    description: "Three or more benefits side by side",
    props: {
      heading: "Why customers choose us",
      subheading: "",
      columns: "3",
      items: [
        { title: "Fast setup", body: "Explain the first benefit in one sentence." },
        { title: "Real support", body: "Explain the second benefit in one sentence." },
        { title: "Clear pricing", body: "Explain the third benefit in one sentence." },
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "subheading", label: "Subheading", kind: "textarea" },
      { key: "columns", label: "Columns", kind: "select", options: [{ key: "2", label: "2" }, { key: "3", label: "3" }, { key: "4", label: "4" }] },
      { key: "items", label: "Features", kind: "items", itemLabel: "Feature", itemFields: [{ key: "title", label: "Title", kind: "text" }, { key: "body", label: "Text", kind: "textarea" }], newItem: { title: "New feature", body: "" } },
    ],
  },
  {
    type: "testimonials",
    label: "Testimonials",
    description: "Quotes from customers",
    props: {
      heading: "What our customers say",
      items: [
        { quote: "Add a short, specific quote from a real customer.", name: "Customer Name", role: "Company", avatar: "" },
        { quote: "A second quote that backs up a different benefit.", name: "Customer Name", role: "Company", avatar: "" },
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "items", label: "Testimonials", kind: "items", itemLabel: "Testimonial", itemFields: [{ key: "quote", label: "Quote", kind: "textarea" }, { key: "name", label: "Name", kind: "text" }, { key: "role", label: "Role / company", kind: "text" }, { key: "avatar", label: "Photo", kind: "image" }], newItem: { quote: "", name: "", role: "", avatar: "" } },
    ],
  },
  {
    type: "pricing",
    label: "Pricing",
    description: "Plans with features and a button",
    props: {
      heading: "Simple pricing",
      items: [
        { name: "Starter", price: "$49", period: "/month", features: "Feature one\nFeature two\nFeature three", button_text: "Choose Starter", button_link: "next", highlighted: false },
        { name: "Pro", price: "$99", period: "/month", features: "Everything in Starter\nFeature four\nFeature five", button_text: "Choose Pro", button_link: "next", highlighted: true },
      ],
    },
    style: { padding: "lg" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "items", label: "Plans", kind: "items", itemLabel: "Plan", itemFields: [{ key: "name", label: "Plan name", kind: "text" }, { key: "price", label: "Price", kind: "text" }, { key: "period", label: "Period", kind: "text" }, { key: "features", label: "Features (one per line)", kind: "textarea" }, { key: "button_text", label: "Button text", kind: "text" }, { key: "button_link", label: "Button link", kind: "link" }, { key: "highlighted", label: "Highlight this plan", kind: "toggle" }], newItem: { name: "Plan", price: "$0", period: "/month", features: "", button_text: "Choose Plan", button_link: "next", highlighted: false } },
    ],
  },
  {
    type: "faq",
    label: "FAQ",
    description: "Questions and answers",
    props: { heading: "Frequently asked questions", items: [{ q: "How does it work?", a: "Answer the question in two or three sentences." }, { q: "Can I cancel any time?", a: "Answer the question in two or three sentences." }] },
    style: { padding: "lg", align: "left", width: "narrow" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "items", label: "Questions", kind: "items", itemLabel: "Question", itemFields: [{ key: "q", label: "Question", kind: "text" }, { key: "a", label: "Answer", kind: "textarea" }], newItem: { q: "New question", a: "" } },
    ],
  },
  {
    type: "cta",
    label: "Call to Action",
    description: "Short pitch and one button",
    props: { heading: "Ready to get started?", body: "Tell visitors exactly what happens when they click.", button_text: "Book a Call", button_link: "next" },
    style: { padding: "xl" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "body", label: "Text", kind: "textarea" },
      { key: "button_text", label: "Button text", kind: "text" },
      { key: "button_link", label: "Button link", kind: "link" },
    ],
  },
  {
    type: "form",
    label: "Form",
    description: "Embed one of your forms",
    props: { heading: "", body: "", form_id: "", after_submit: "form" },
    style: { padding: "lg", width: "narrow" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "body", label: "Text", kind: "textarea" },
      { key: "form_id", label: "Form", kind: "form" },
      { key: "after_submit", label: "After submit", kind: "select", options: [{ key: "form", label: "Use the form's own setting" }, { key: "next", label: "Go to the next step" }] },
    ],
  },
  {
    type: "calendar",
    label: "Calendar",
    description: "Let visitors book a time",
    props: { heading: "Book a time", calendar_slug: "" },
    style: { padding: "lg" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "calendar_slug", label: "Booking calendar", kind: "calendar" },
    ],
  },
  {
    type: "countdown",
    label: "Countdown",
    description: "Timer to a date and time",
    props: { heading: "Offer ends in", target: "", expired_text: "This offer has ended." },
    style: { padding: "md" },
    fields: [
      { key: "heading", label: "Heading", kind: "text" },
      { key: "target", label: "Ends at", kind: "datetime" },
      { key: "expired_text", label: "Text after it ends", kind: "text" },
    ],
  },
  {
    type: "footer",
    label: "Footer",
    description: "Small print and links",
    props: { text: "© Your Business. All rights reserved.", items: [{ label: "Privacy Policy", url: "" }] },
    style: { padding: "md", background: "#0f172a", text: "#cbd5e1" },
    fields: [
      { key: "text", label: "Text", kind: "text" },
      { key: "items", label: "Links", kind: "items", itemLabel: "Link", itemFields: [{ key: "label", label: "Label", kind: "text" }, { key: "url", label: "URL", kind: "link" }], newItem: { label: "Link", url: "" } },
    ],
  },
];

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

export const SITE_TEMPLATES = [
  {
    id: "lead_gen_funnel",
    type: "funnel",
    name: "Lead Generation Funnel",
    desc: "Opt-in page with social proof, FAQ, and an instant thank-you delivery step.",
  },
  {
    id: "consultation_funnel",
    type: "funnel",
    name: "Consultation & Booking Funnel",
    desc: "High-ticket qualification funnel with embedded calendar booking.",
  },
  {
    id: "agency_website",
    type: "website",
    name: "Agency & Professional Services",
    desc: "Complete 3-page website: Home, About Us, and Contact with inquiry forms.",
  },
  {
    id: "local_biz_website",
    type: "website",
    name: "Local Business & Real Estate",
    desc: "Modern local business presence with customer reviews, features, and call to action.",
  },
  {
    id: "saas_launch_site",
    type: "website",
    name: "SaaS & Product Launch",
    desc: "Tech product landing with pricing tiers, countdown timer, and feature highlights.",
  },
];

export function templateSite(templateId, name) {
  const theme = { font: "sans", primary: "#2563eb", background: "#ffffff", text: "#0f172a" };
  if (templateId === "consultation_funnel") {
    const booking = newPage("Book Call", [
      newSection("hero"),
      { ...newSection("calendar"), props: { ...sectionDef("calendar").props, heading: "Schedule Your Free Strategy Session" } },
      newSection("testimonials"),
      newSection("faq"),
      newSection("footer")
    ]);
    const confirmed = newPage("Confirmed", [
      { ...newSection("text"), props: { heading: "You're Scheduled!", body: "We sent calendar invitations and details to your email." }, style: { ...newSection("text").style, align: "center" } },
      newSection("footer")
    ]);
    return { type: "funnel", name, slug: slugify(name, "booking-funnel"), status: "draft", theme, pages: [booking, confirmed], domain: { name: "" } };
  }
  if (templateId === "lead_gen_funnel") {
    const optin = newPage("Free Guide", [
      newSection("hero"),
      { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Download Free Growth Playbook", after_submit: "next" } },
      newSection("testimonials"),
      newSection("faq"),
      newSection("footer")
    ]);
    const thanks = newPage("Thank You", [
      { ...newSection("text"), props: { heading: "Download Link Sent!", body: "Check your email for your guide. We also added a special welcome bonus inside." }, style: { ...newSection("text").style, align: "center" } },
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
      { ...newSection("text"), props: { heading: "Our Mission & Team", body: "We help growing businesses automate client acquisition and scale revenue with proven digital systems." } },
      newSection("features"),
      newSection("footer")
    ]);
    const contact = newPage("Contact", [
      { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Get in Touch with Our Specialists" } },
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
    const optin = newPage("Opt In", [newSection("hero"), { ...newSection("form"), props: { ...sectionDef("form").props, heading: "Get instant access", after_submit: "next" } }, newSection("footer")]);
    const thanks = newPage("Thank You", [{ ...newSection("text"), props: { heading: "You're in!", body: "Check your inbox for the next step." }, style: { ...newSection("text").style, align: "center" } }, newSection("footer")]);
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
