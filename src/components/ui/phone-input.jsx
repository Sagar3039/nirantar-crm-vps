import React, { useState, useEffect, useMemo, useRef } from "react";
import { COUNTRIES, getDialCodeForCountry } from "@/utils/countries";
import { cn } from "@/lib/utils";
import { ChevronDown, Search } from "lucide-react";
import { guessCountryCode, phoneExample } from "@/lib/localeDefaults";
import { accountPhoneCountry } from "@/lib/accountPhoneCountry";
import { normalizePhoneWithDefault } from "@/lib/phoneDefault";
import { useTranslation } from "@/i18n/react";
import { formatRegion, isEnglish } from "@/i18n/format";

// New numbers start in the viewer's country (India for Indian agencies, not the US); a pasted "+..." number still
// picks its own country.
const DEFAULT_COUNTRY = (() => {
  const code = guessCountryCode();
  return COUNTRIES.some((c) => c.code === code) ? code : "IN";
})();

// Convert 2-letter ISO country code to flag emoji
export function getCountryFlag(countryCode) {
  if (!countryCode || countryCode.length !== 2) return "🌐";
  try {
    return countryCode
      .toUpperCase()
      .split("")
      .map((char) => String.fromCodePoint(127397 + char.charCodeAt(0)))
      .join("");
  } catch {
    return "🌐";
  }
}

// Popular country codes prioritized at the top of list
const POPULAR_CODES = ["US", "IN", "GB", "CA", "AU", "AE", "SG", "DE", "FR", "ZA", "NZ"];

const SORTED_COUNTRIES = (() => {
  const popular = [];
  const others = [];
  const seen = new Set();

  POPULAR_CODES.forEach((code) => {
    const found = COUNTRIES.find((c) => c.code.toUpperCase() === code);
    if (found && !seen.has(found.code)) {
      popular.push(found);
      seen.add(found.code);
    }
  });

  COUNTRIES.forEach((c) => {
    if (!seen.has(c.code)) {
      others.push(c);
      seen.add(c.code);
    }
  });

  return { popular, others, all: [...popular, ...others] };
})();

/**
 * PhoneInput component
 *
 * Props:
 * - value: string (e.g. "+91 9876543210", "+1 (555) 000-0000", or "9876543210")
 * - onChange: (e: { target: { value: string, name: string } }, rawValue: string) => void
 * - defaultCountry: string (e.g. "US" or "IN"; default: the open sub-account's country (src/lib/accountPhoneCountry.js),
 *   else the viewer's country, see localeDefaults.guessCountryCode). A stored number WITHOUT "+" is read with this
 *   country's code (lib/phoneDefault.js: "13174134633" in a US sub-account shows the US flag and 3174134633, never
 *   "+1 13174134633"); a number with "+" shows its own flag. The user can still pick another country.
 * - placeholder: string (default: an example number for the selected country, e.g. "98765 43210" for India)
 * - disabled: boolean
 * - required: boolean
 * - className: string
 * - id: string
 * - name: string
 * - error: boolean | string
 * - size: "sm" | "md" | "lg"
 */
export default function PhoneInput({
  value = "",
  onChange,
  defaultCountry: defaultCountryProp,
  placeholder,
  disabled = false,
  required = false,
  className = "",
  id,
  name = "phone",
  error,
  size = "md",
  autoFocus = false,
  "aria-label": ariaLabel,
}) {
  const { t, i18n } = useTranslation("common");
  const english = isEnglish(i18n.resolvedLanguage || i18n.language);
  const countryName = (c) => (english ? c.name : formatRegion(c.code) || c.name); // the English list keeps its wording
  const defaultCountry = defaultCountryProp || accountPhoneCountry() || DEFAULT_COUNTRY;
  // Parse initial country and national number from value
  const parseValue = (val, country = defaultCountry) => {
    if (!val || typeof val !== "string") {
      return { countryCode: country, nationalNumber: "" };
    }
    let trimmed = val.trim();
    if (!trimmed.startsWith("+")) {
      // No "+": read with the default country's code (trunk 0 dropped, "1..." / "91..." prefixes recognised).
      const dial = SORTED_COUNTRIES.all.find((c) => c.code === country)?.dialCode || "";
      const e164 = normalizePhoneWithDefault(trimmed, dial);
      if (e164 && dial && e164.startsWith(`+${dial}`)) return { countryCode: country, nationalNumber: e164.slice(1 + dial.length) };
      if (e164) trimmed = e164;
    }
    if (trimmed.startsWith("+")) {
      const digitsOnly = trimmed.slice(1).replace(/\D/g, "");
      // Try matching 3-digit, 2-digit, 1-digit dial codes
      for (const len of [3, 2, 1]) {
        if (digitsOnly.length >= len) {
          const prefix = digitsOnly.slice(0, len);
          const matched = SORTED_COUNTRIES.all.find((c) => c.dialCode === prefix);
          if (matched) {
            const rest = digitsOnly.slice(len);
            return { countryCode: matched.code, nationalNumber: rest };
          }
        }
      }
    }
    return { countryCode: country, nationalNumber: trimmed.replace(/\D/g, "") };
  };

  const initial = useMemo(() => parseValue(value), []);
  const [selectedCountry, setSelectedCountry] = useState(initial.countryCode);
  const [nationalNumber, setNationalNumber] = useState(initial.nationalNumber);
  // The country follows `defaultCountry` (e.g. the country picked a step earlier) until the person picks one here or
  // types / pastes a "+" number; a value that came with its own "+code" counts as picked.
  const picked = useRef(Boolean(value && String(value).trim().startsWith("+")));
  useEffect(() => {
    if (picked.current || !defaultCountryProp || defaultCountryProp === selectedCountry) return;
    if (!SORTED_COUNTRIES.all.some((c) => c.code === defaultCountryProp)) return;
    const stored = typeof value === "string" ? value.trim() : "";
    if (stored && !stored.startsWith("+")) {
      // A stored number without "+" (e.g. the sub-account loaded after the page): read again with the new default,
      // shown only - nothing is saved until the person edits it.
      const parsed = parseValue(stored, defaultCountryProp);
      setSelectedCountry(parsed.countryCode);
      setNationalNumber(parsed.nationalNumber);
      return;
    }
    setSelectedCountry(defaultCountryProp);
    if (nationalNumber) emitChange(defaultCountryProp, nationalNumber);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultCountryProp]);

  // Sync if value prop changes externally
  useEffect(() => {
    if (value === undefined || value === null) return;
    const strVal = String(value).trim();
    if (strVal.startsWith("+")) {
      const parsed = parseValue(strVal);
      if (parsed.countryCode !== selectedCountry) {
        setSelectedCountry(parsed.countryCode);
      }
      if (parsed.nationalNumber !== nationalNumber) {
        setNationalNumber(parsed.nationalNumber);
      }
    } else if (strVal) {
      // Read with the country shown now (the sub-account's by default, or the one the user picked).
      const parsed = parseValue(strVal, selectedCountry);
      if (parsed.countryCode !== selectedCountry) setSelectedCountry(parsed.countryCode);
      if (parsed.nationalNumber !== nationalNumber) setNationalNumber(parsed.nationalNumber);
    } else if (nationalNumber) {
      setNationalNumber("");
    }
  }, [value]);

  const currentCountryObj = useMemo(() => {
    return (
      SORTED_COUNTRIES.all.find((c) => c.code === selectedCountry) ||
      SORTED_COUNTRIES.all[0]
    );
  }, [selectedCountry]);

  // Notify parent with clean E.164 phone number without spaces
  const emitChange = (newCountryCode, newNumber) => {
    const cObj = SORTED_COUNTRIES.all.find((c) => c.code === newCountryCode) || currentCountryObj;
    const cleanDigits = (newNumber || "").replace(/\D/g, "");
    const fullVal = cleanDigits ? `+${cObj.dialCode}${cleanDigits}` : "";

    if (typeof onChange === "function") {
      const syntheticEvent = {
        target: { value: fullVal, name },
        currentTarget: { value: fullVal, name },
        preventDefault: () => {},
        stopPropagation: () => {},
      };
      onChange(syntheticEvent, fullVal);
    }
  };

  const handleCountryChange = (e) => {
    const newCode = e.target.value;
    picked.current = true;
    setSelectedCountry(newCode);
    emitChange(newCode, nationalNumber);
  };

  const handleNumberChange = (e) => {
    const raw = e.target.value;
    // If user types or pastes a +country code directly into the input
    if (raw.trim().startsWith("+")) {
      const parsed = parseValue(raw);
      picked.current = true;
      setSelectedCountry(parsed.countryCode);
      setNationalNumber(parsed.nationalNumber);
      emitChange(parsed.countryCode, parsed.nationalNumber);
    } else {
      const clean = raw.replace(/\D/g, "");
      setNationalNumber(clean);
      emitChange(selectedCountry, clean);
    }
  };

  const heightClass = size === "sm" ? "h-8 text-xs" : size === "lg" ? "h-11 text-sm" : "h-10 text-xs sm:text-sm";

  return (
    <div
      className={cn(
        "flex items-center rounded-xl border bg-surface-1 transition-[border-color,box-shadow] overflow-hidden focus-within:ring-2 focus-within:ring-blue-500/20 focus-within:border-blue-500",
        error ? "border-red-400 focus-within:ring-red-500/20 focus-within:border-red-500" : "border-line hover:border-line-2",
        disabled && "opacity-60 bg-surface-2 cursor-not-allowed",
        heightClass,
        className
      )}
    >
      {/* Country Code Dropdown */}
      <div className="relative flex items-center bg-surface-2/70 hover:bg-surface-3/80 transition-colors border-r border-line px-2.5 h-full flex-shrink-0 cursor-pointer">
        <span className="text-base select-none mr-1.5 leading-none">
          {getCountryFlag(currentCountryObj?.code)}
        </span>
        <span className="text-xs font-semibold text-ink-2 select-none mr-1">
          +{currentCountryObj?.dialCode}
        </span>
        <ChevronDown aria-hidden="true" className="w-3 h-3 text-ink-3 pointer-events-none" />

        {/* Native Select overlaid invisibly for full cross-browser & mobile keyboard support */}
        <select
          value={selectedCountry}
          onChange={handleCountryChange}
          disabled={disabled}
          aria-label={t("phone.country_code")}
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer text-ink bg-surface-1"
        >
          <optgroup label={t("phone.popular_countries")}>
            {SORTED_COUNTRIES.popular.map((c) => (
              <option key={c.code} value={c.code}>
                {getCountryFlag(c.code)} {countryName(c)} (+{c.dialCode})
              </option>
            ))}
          </optgroup>
          <optgroup label={t("phone.all_countries")}>
            {SORTED_COUNTRIES.others.map((c) => (
              <option key={c.code} value={c.code}>
                {getCountryFlag(c.code)} {countryName(c)} (+{c.dialCode})
              </option>
            ))}
          </optgroup>
        </select>
      </div>

      {/* Phone Number Input */}
      <input
        id={id}
        aria-label={ariaLabel || (id ? undefined : t("phone.number"))}
        name={name}
        type="tel"
        inputMode="tel"
        value={nationalNumber}
        onChange={handleNumberChange}
        disabled={disabled}
        required={required}
        autoFocus={autoFocus}
        placeholder={placeholder ?? phoneExample(selectedCountry)}
        className="w-full h-full bg-transparent px-3 text-ink outline-none placeholder:text-ink-4 font-medium text-inherit"
      />
    </div>
  );
}
