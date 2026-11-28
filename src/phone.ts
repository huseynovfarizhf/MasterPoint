import {
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/max';

import { isMobileType } from '../shared/phonePolicy';

export type PhoneValue = { country: CountryCode; national: string };
export const defaultPhoneCountry: CountryCode = 'AZ';

export function readPhone(value?: string | null): PhoneValue {
  const parsed = value
    ? parsePhoneNumberFromString(value, { defaultCountry: defaultPhoneCountry, extract: false })
    : undefined;
  return parsed?.country && !parsed.ext
    ? { country: parsed.country, national: parsed.formatNational() }
    : { country: defaultPhoneCountry, national: value ?? '' };
}

export function parseSelectedPhone(value: PhoneValue, mobileOnly = false) {
  const input = value.national.trim();
  if (!input) return undefined;
  const parsed = parsePhoneNumberFromString(input, { defaultCountry: value.country, extract: false });
  if (!parsed?.isValid() || parsed.ext || parsed.country !== value.country) return undefined;
  if (mobileOnly && !isMobileType(parsed.getType())) return undefined;
  return parsed;
}

export function formatDialCode(country: CountryCode) {
  return '+' + getCountryCallingCode(country);
}
