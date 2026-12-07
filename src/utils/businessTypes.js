import { ut } from "./utilsText.js";

/**
 * Single source of truth for the Business Type dropdown options.
 * Used by the sub-account create form and the account settings tab
 * so both stay in sync.
 */
export const BUSINESS_TYPES = [
  "Sole Proprietorship",
  "Partnership",
  "Limited Liability Company (LLC)",
  "Corporation (C-Corp)",
  "S-Corporation",
  "Non-Profit Corporation",
  "Cooperative",
  "Other",
];

/**
 * The onboarding wizard's "Industry" choices, saved as the sub-account's `business_industry` (one of the values the
 * Business Profile's "Business Industry" list offers). The wizard used to save its id in `business_type` (the legal
 * form above), so the account switcher showed "marketing_agency" under the name.
 * `label` is read in the person's language (utils:onboarding.industries.<id>); `id` and `industry` are saved values.
 */
export const ONBOARDING_INDUSTRIES = [
  { id: "marketing_agency", get label() { return ut("onboarding.industries.marketing_agency", {}, "Digital Marketing Agency"); }, industry: "Advertising & Marketing" },
  { id: "real_estate", get label() { return ut("onboarding.industries.real_estate", {}, "Real Estate & Property"); }, industry: "Real Estate & Property Management" },
  { id: "healthcare", get label() { return ut("onboarding.industries.healthcare", {}, "Healthcare & Clinics"); }, industry: "Healthcare & Medical" },
  { id: "legal_finance", get label() { return ut("onboarding.industries.legal_finance", {}, "Legal & Financial"); }, industry: "Legal Services" },
  { id: "local_services", get label() { return ut("onboarding.industries.local_services", {}, "Home & Local Services"); }, industry: "Home Services & Trades" },
  { id: "ecommerce", get label() { return ut("onboarding.industries.ecommerce", {}, "E-Commerce & Retail"); }, industry: "Retail & E-commerce" },
  { id: "general_sales", get label() { return ut("onboarding.industries.general_sales", {}, "General B2B / B2C Sales"); }, industry: "Other" },
];

/** A readable industry for a sub-account: its business_industry, else an old onboarding id left in business_type. */
export function industryOf(account = {}) {
  if (account?.business_industry) return account.business_industry;
  const legacy = ONBOARDING_INDUSTRIES.find((i) => i.id === account?.business_type);
  return legacy ? legacy.industry : "";
}

/** True for an onboarding industry id (as old wizard versions stored in business_type). */
export const isOnboardingIndustryId = (value) => ONBOARDING_INDUSTRIES.some((i) => i.id === value);
