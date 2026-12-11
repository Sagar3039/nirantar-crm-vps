/** States / provinces offered in an address form, by country name (src/utils/countries.js). No list: the field is typed. */
import { STATE_OPTIONS as INDIA } from "../lib/gstModel.js";

const US = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware",
  "District of Columbia", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky",
  "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi", "Missouri", "Montana",
  "Nebraska", "Nevada", "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio",
  "Oklahoma", "Oregon", "Pennsylvania", "Puerto Rico", "Rhode Island", "South Carolina", "South Dakota", "Tennessee",
  "Texas", "Utah", "Vermont", "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
];
const CANADA = [
  "Alberta", "British Columbia", "Manitoba", "New Brunswick", "Newfoundland and Labrador", "Northwest Territories",
  "Nova Scotia", "Nunavut", "Ontario", "Prince Edward Island", "Quebec", "Saskatchewan", "Yukon",
];
const AUSTRALIA = [
  "Australian Capital Territory", "New South Wales", "Northern Territory", "Queensland", "South Australia", "Tasmania",
  "Victoria", "Western Australia",
];
const BY_COUNTRY = {
  "United States": US,
  Canada: CANADA,
  Australia: AUSTRALIA,
  India: INDIA.map(([, name]) => name).filter((n) => n !== "Other Territory" && n !== "Daman and Diu"),
};

/** The states of a country ("India" -> [...]), or [] when there is no list for it. */
export const statesOf = (country) => BY_COUNTRY[String(country || "").trim()] || [];

/** The state to keep when the country changes: one that belongs to the old country's list is dropped. */
export function stateAfterCountryChange(state, from, to) {
  return state && statesOf(from).includes(state) && !statesOf(to).includes(state) ? "" : state || "";
}
