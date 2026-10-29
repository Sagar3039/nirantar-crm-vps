/**
 * Shared Merge Tags and Renderer for Email & SMS Templates.
 * Client-side implementation matching functions/src/lib/templateRender.js
 * Supports GoHighLevel dot notation (contact.first_name, contact.name, user.name, location.name)
 * as well as legacy shorthand notation (first_name, name, email, etc.).
 */

export const MERGE_TAGS = [
  // Contact tags (GoHighLevel format)
  { tag: "contact.name", label: "Contact Full Name" },
  { tag: "contact.first_name", label: "Contact First Name" },
  { tag: "contact.last_name", label: "Contact Last Name" },
  { tag: "contact.email", label: "Contact Email" },
  { tag: "contact.phone", label: "Contact Phone" },
  { tag: "contact.company_name", label: "Contact Company Name" },
  { tag: "contact.address", label: "Contact Address" },
  { tag: "contact.city", label: "Contact City" },
  { tag: "contact.state", label: "Contact State" },
  { tag: "contact.postal_code", label: "Contact Postal Code" },

  // Shorthand tags
  { tag: "first_name", label: "First Name" },
  { tag: "last_name", label: "Last Name" },
  { tag: "full_name", label: "Full Name" },
  { tag: "name", label: "Name" },
  { tag: "email", label: "Email" },
  { tag: "phone", label: "Phone" },
  { tag: "company", label: "Company" },
  { tag: "company_name", label: "Company Name" },
  { tag: "job_title", label: "Job Title" },

  // User / Agent tags
  { tag: "user.name", label: "User Name" },
  { tag: "user.first_name", label: "User First Name" },
  { tag: "user.last_name", label: "User Last Name" },
  { tag: "user.email", label: "User Email" },
  { tag: "user.phone", label: "User Phone" },

  // Location / Business tags
  { tag: "location.name", label: "Location Name" },
  { tag: "location.email", label: "Location Email" },
  { tag: "location.phone", label: "Location Phone" },
  { tag: "location.address", label: "Location Address" },
  { tag: "location.website", label: "Location Website" },

  // Date & Time tags
  { tag: "right_now.date", label: "Current Date" },
  { tag: "right_now.time", label: "Current Time" },
  { tag: "right_now.year", label: "Current Year" },
];

export const TAG_PATTERN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

export function mergeValue(context, tag) {
  if (!tag) return "";
  const key = String(tag).trim().toLowerCase();

  // Determine if context is a full context object { contact, user, location }
  // or a direct contact object
  let contact = {};
  let user = {};
  let location = {};

  if (context && (context.contact || context.user || context.location || context.subAccount)) {
    contact = context.contact || {};
    user = context.user || {};
    location = context.location || context.subAccount || {};
  } else if (context) {
    contact = context;
  }

  // Name resolution
  const fullName =
    `${contact.first_name || ""} ${contact.last_name || ""}`.trim() ||
    contact.name ||
    contact.full_name ||
    "";
  const firstName =
    contact.first_name ||
    (contact.name ? contact.name.trim().split(/\s+/)[0] : "") ||
    "";
  const lastName =
    contact.last_name ||
    (contact.name ? contact.name.trim().split(/\s+/).slice(1).join(" ") : "") ||
    "";

  // {{trigger_link.<key>}}: the real tracked URL is built by the server when the message is sent.
  if (key.startsWith("trigger_link.")) return `https://<tracked link: ${key.slice("trigger_link.".length)}>`;

  switch (key) {
    case "contact.name":
    case "contact.full_name":
    case "name":
    case "full_name":
      return fullName;

    case "contact.first_name":
    case "first_name":
      return firstName;

    case "contact.last_name":
    case "last_name":
      return lastName;

    case "contact.email":
    case "email":
      return contact.email || "";

    case "contact.phone":
    case "phone":
      return contact.phone || "";

    case "contact.company_name":
    case "contact.company":
    case "company":
    case "company_name":
      return contact.company || contact.company_name || "";

    case "contact.job_title":
    case "job_title":
      return contact.job_title || "";

    case "contact.address":
    case "address":
      return contact.address || "";

    case "contact.city":
    case "city":
      return contact.city || "";

    case "contact.state":
    case "state":
      return contact.state || "";

    case "contact.postal_code":
    case "postal_code":
      return contact.postal_code || "";

    // User tags
    case "user.name":
      return user.displayName || user.name || user.full_name || (user.email ? user.email.split("@")[0] : "Agent");
    case "user.first_name":
      return (user.displayName || user.name || "").split(" ")[0] || "Agent";
    case "user.last_name":
      return (user.displayName || user.name || "").split(" ").slice(1).join(" ") || "";
    case "user.email":
      return user.email || "";
    case "user.phone":
      return user.phone || "";

    // Location / Account tags
    case "location.name":
      return location.name || "Business";
    case "location.email":
      return location.email || "";
    case "location.phone":
      return location.phone || "";
    case "location.address":
      return location.address || "";
    case "location.website":
      return location.website || "";

    // Date & Time tags
    case "right_now.date":
    case "date":
      return new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    case "right_now.time":
    case "time":
      return new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    case "right_now.year":
    case "year":
      return String(new Date().getFullYear());

    default: {
      // Direct lookup on contact object (for custom fields or unprefixed tags)
      const cleanKey = key.replace(/^contact\./, "");
      if (contact[cleanKey] !== undefined && contact[cleanKey] !== null) {
        return String(contact[cleanKey]);
      }
      if (contact[key] !== undefined && contact[key] !== null) {
        return String(contact[key]);
      }
      // If tag is not recognized at all, return null so it stays untouched
      return null;
    }
  }
}

export function renderTemplate(text, context) {
  if (!text) return "";
  return String(text).replace(TAG_PATTERN, (match, rawKey) => {
    const value = mergeValue(context, rawKey);
    return value !== null ? value : match;
  });
}
