/**
 * Contact Form, Data Validation and Deduplication Utility
 */
import { canonicalTagText, cleanTagName, tagKey } from "../lib/tagNames.js";

/**
 * Validates a contact form object.
 * @param {object} form
 * @returns {{ isValid: boolean, errors: Record<string, string> }}
 */
export function validateContactForm(form) {
  const errors = {};

  // First name is required and cannot be empty or whitespace only
  if (!form.first_name || !String(form.first_name).trim()) {
    errors.first_name = "First name is required";
  }

  // Email format validation (RFC 5322 standard simple pattern)
  if (form.email && String(form.email).trim()) {
    const emailStr = String(form.email).trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(emailStr)) {
      errors.email = "Please enter a valid email address";
    }
  }

  // Phone validation (min 7 digits, allowed telephone chars)
  if (form.phone && String(form.phone).trim()) {
    const phoneStr = String(form.phone).trim();
    const digitsOnly = phoneStr.replace(/\D/g, "");
    if (digitsOnly.length < 7 || !/^[+]?[0-9\s().-]+$/.test(phoneStr)) {
      errors.phone = "Please enter a valid phone number (min 7 digits)";
    }
  }

  // Additional emails validation
  if (Array.isArray(form.additional_emails)) {
    form.additional_emails.forEach((em, idx) => {
      const emailStr = String(em || "").trim();
      if (emailStr) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(emailStr)) {
          errors[`additional_email_${idx}`] = "Please enter a valid email address";
        }
      }
    });
  }

  // Additional phones validation
  if (Array.isArray(form.additional_phones)) {
    form.additional_phones.forEach((ph, idx) => {
      const phoneStr = String(ph || "").trim();
      if (phoneStr) {
        const digitsOnly = phoneStr.replace(/\D/g, "");
        if (digitsOnly.length < 7 || !/^[+]?[0-9\s().-]+$/.test(phoneStr)) {
          errors[`additional_phone_${idx}`] = "Please enter a valid phone number (min 7 digits)";
        }
      }
    });
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * Normalizes and deduplicates a new tag against existing tags list (case-insensitive).
 * @param {string} tagInput - Raw input string (can be comma-delimited)
 * @param {Array<string>} existingTags - Existing tags
 * @returns {Array<string>} Updated tags array
 */
export function addTagsCaseInsensitive(tagInput, existingTags = []) {
  if (!tagInput) return existingTags;

  // "Lead", "lead " and "LEAD" are one tag (lib/tagNames.js tagKey): the first spelling stays.
  const rawTags = String(tagInput).split(/[,;]/).map(cleanTagName).filter(Boolean);
  const result = [...existingTags];
  const existingLower = new Set(existingTags.map(tagKey));

  for (const t of rawTags) {
    if (!existingLower.has(tagKey(t))) {
      existingLower.add(tagKey(t));
      result.push(t);
    }
  }

  return result;
}

/**
 * The tags to save when a form is submitted: the confirmed chips plus whatever is still typed in the tag box (a
 * tag typed without pressing Enter used to be dropped silently on save).
 * @param {string[]} tags - confirmed tags
 * @param {string} pendingInput - text still in the tag input
 * @param {Array<string|{name:string}>} [knownTags] - the sub-account's tags (their spelling wins)
 * @returns {string[]}
 */
export function withPendingTag(tags, pendingInput, knownTags = null) {
  const base = Array.isArray(tags) ? tags : [];
  if (!String(pendingInput || "").trim()) return base;
  // Typed as an existing tag in another case ("lead " for "Lead"): saved the way the sub-account spells it.
  return addTagsCaseInsensitive(Array.isArray(knownTags) ? canonicalTagText(pendingInput, knownTags) : pendingInput, base);
}

/**
 * Normalizes a phone number to digits only for accurate duplicate matching.
 * @param {string} phone
 * @returns {string}
 */
export function normalizePhoneNumber(phone) {
  if (!phone) return "";
  return String(phone).replace(/\D/g, "");
}

/**
 * Checks whether a contact's phone or email conflicts with an existing contact in the sub-account,
 * according to GoHighLevel Contact Deduplication Preferences.
 *
 * @param {object} params
 * @param {string} params.phone - Phone number to check
 * @param {string} params.email - Email address to check
 * @param {string} [params.excludeContactId] - Optional contact ID to exclude (e.g. when editing current contact)
 * @param {Array<object>} params.contacts - Existing contacts list in this sub-account
 * @param {object} [params.deduplicationSettings] - SubAccount deduplication preferences
 * @param {boolean} [params.deduplicationSettings.allow_duplicates] - Whether duplicates are permitted
 * @param {string} [params.deduplicationSettings.primary_preference] - 'Email' | 'Phone' | 'Email or Phone'
 * @param {string} [params.deduplicationSettings.secondary_preference] - 'Phone' | 'Email' | 'None'
 * @returns {{ hasDuplicate: boolean, type?: 'phone' | 'email' | 'both', message?: string, duplicateContact?: object }}
 */
export function checkContactDuplicates({
  phone,
  email,
  excludeContactId = null,
  contacts = [],
  deduplicationSettings = null
}) {
  // If explicitly allowed in sub-account settings, don't flag as duplicate
  if (deduplicationSettings?.allow_duplicates === true) {
    return { hasDuplicate: false };
  }

  const cleanPhone = normalizePhoneNumber(phone);
  const cleanEmail = String(email || "").trim().toLowerCase();

  // If both phone and email are empty, cannot check duplicates
  if (!cleanPhone && !cleanEmail) {
    return { hasDuplicate: false };
  }

  for (const c of contacts) {
    if (excludeContactId && (c.id === excludeContactId || c._id === excludeContactId)) {
      continue;
    }

    const otherEmail = String(c.email || "").trim().toLowerCase();
    const otherPhone = normalizePhoneNumber(c.phone);

    // Phone match: exact digits match, or match on last 10 digits (ignoring country code prefixes)
    const isPhoneMatch = Boolean(
      cleanPhone &&
      otherPhone &&
      (cleanPhone === otherPhone ||
        (cleanPhone.length >= 7 &&
          otherPhone.length >= 7 &&
          (cleanPhone.endsWith(otherPhone.slice(-10)) || otherPhone.endsWith(cleanPhone.slice(-10)))))
    );

    // Email match: case-insensitive trimmed equality
    const isEmailMatch = Boolean(cleanEmail && otherEmail && cleanEmail === otherEmail);

    const contactName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.company || "Existing Contact";

    if (isPhoneMatch && isEmailMatch) {
      return {
        hasDuplicate: true,
        type: "both",
        message: `A contact with phone '${phone}' and email '${email}' already exists: ${contactName}`,
        duplicateContact: c
      };
    }

    if (isPhoneMatch) {
      return {
        hasDuplicate: true,
        type: "phone",
        message: `A contact with phone number '${phone}' already exists: ${contactName}`,
        duplicateContact: c
      };
    }

    if (isEmailMatch) {
      return {
        hasDuplicate: true,
        type: "email",
        message: `A contact with email '${email}' already exists: ${contactName}`,
        duplicateContact: c
      };
    }
  }

  return { hasDuplicate: false };
}
