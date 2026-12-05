/**
 * The open sub-account's phone country and calling code (lib/phoneDefault.js: its phone country code setting, else
 * its country, else its time zone's): contact phone inputs start in that country, and a number stored without "+"
 * is read with that code (src/components/ui/phone-input.jsx), never the viewer's browser locale. Set by the
 * sub-account shell (SubAccountLayout) whenever the sub-account loads or changes; cleared when no sub-account is open.
 */
import { COUNTRIES } from "@/utils/countries";
import { subAccountPhoneCountry, subAccountDialCode } from "@/lib/phoneDefault";

let current = null;
let currentDial = null;

export function setAccountPhoneCountry(subAccount) {
  const code = subAccountPhoneCountry(subAccount);
  current = code && COUNTRIES.some((c) => c.code === code) ? code : null;
  currentDial = subAccount ? subAccountDialCode(subAccount, "") || null : null;
  return current;
}
export const clearAccountPhoneCountry = () => { current = null; currentDial = null; };
export const accountPhoneCountry = () => current;
/** The open sub-account's calling code ("1", "91"), or null when none is open / it has no location. */
export const accountDialCode = () => currentDial;
