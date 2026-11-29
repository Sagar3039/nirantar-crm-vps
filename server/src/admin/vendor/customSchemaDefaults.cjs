/* Vendored unchanged from functions/src/customSchema/defaults.js (only require paths differ). Re-copy when the Firebase file changes. */
/**
 * What Settings > Custom Fields starts with in a sub-account that has none yet (service.js seedDefaults). These copies
 * of standard fields (First Name, Email, ...) are the only new custom fields that may carry a standard name.
 */
const DEFAULT_FIELDS = [
  // Contact (23)
  { field_name: "First Name", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Last Name", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Email", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Phone", field_type: "text", folder: "Contact", object_type: "Contact" },
  { field_name: "Date Of Birth", field_type: "date", folder: "Contact", object_type: "Contact" },
  { field_name: "Contact Source", field_type: "dropdown", folder: "Contact", object_type: "Contact" },
  { field_name: "Contact Type", field_type: "dropdown", folder: "Contact", object_type: "Contact" },
  { field_name: "Company LinkedIn URL", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Company Size", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Experience", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Socials", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Other URL", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Industry", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "Designation", field_type: "text", folder: "Additional Info", object_type: "Contact" },
  { field_name: "LinkedIn URL", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Tags", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Notes", field_type: "textarea", folder: "General Info", object_type: "Contact" },
  { field_name: "Address", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "City", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "State", field_type: "text", folder: "General Info", object_type: "Contact" },
  { field_name: "Country", field_type: "dropdown", folder: "Company Info", object_type: "Contact" },
  { field_name: "Postal Code", field_type: "text", folder: "Company Info", object_type: "Contact" },
  { field_name: "Website", field_type: "text", folder: "Company Info", object_type: "Contact" },
  // Opportunity (10)
  { field_name: "Deal Value", field_type: "number", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Probability", field_type: "number", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Close Date", field_type: "date", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Stage", field_type: "dropdown", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Source", field_type: "dropdown", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Lost Reason", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Campaign", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Assigned To", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Created By", field_type: "text", folder: "Opportunity Details", object_type: "Opportunity" },
  { field_name: "Opportunity Notes", field_type: "textarea", folder: "Opportunity Details", object_type: "Opportunity" },
  // Business (10)
  { field_name: "Business Name", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Industry", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Employee Count", field_type: "number", folder: "Company Info", object_type: "Business" },
  { field_name: "Annual Revenue", field_type: "number", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Website", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Country", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Postal Code", field_type: "text", folder: "Company Info", object_type: "Business" },
  { field_name: "Time Zone", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Currency", field_type: "dropdown", folder: "Company Info", object_type: "Business" },
  { field_name: "Business Description", field_type: "textarea", folder: "Company Info", object_type: "Business" },
];

const DEFAULT_FOLDERS = [
  { name: "Contact", object_type: "Contact" },
  { name: "Opportunity Details", object_type: "Opportunity" },
  { name: "General Info", object_type: "Contact" },
  { name: "Additional Info", object_type: "Contact" },
  { name: "Company Info", object_type: "Contact" },
];

module.exports = { DEFAULT_FIELDS, DEFAULT_FOLDERS };
