/**
 * The open sub-account's phone country (from its time zone, src/lib/timezoneRegion.js): contact phone inputs start in
 * that country instead of the viewer's (src/components/ui/phone-input.jsx). Set by the sub-account shell
 * (SubAccountLayout) whenever the sub-account loads or changes; cleared when no sub-account is open.
 */
import { COUNTRIES } from "@/utils/countries";
import { phoneCountryForSubAccount } from "@/lib/timezoneRegion";

let current = null;
const nameToCode = (name) => COUNTRIES.find((c) => c.name.toLowerCase() === String(name).toLowerCase())?.code || null;

export function setAccountPhoneCountry(subAccount) {
  const code = phoneCountryForSubAccount(subAccount, nameToCode);
  current = code && COUNTRIES.some((c) => c.code === code) ? code : null;
  return current;
}
export const clearAccountPhoneCountry = () => { current = null; };
export const accountPhoneCountry = () => current;
