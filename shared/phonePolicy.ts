// Some countries cannot reliably distinguish fixed-line numbers from mobiles.
export function isMobileType(type: string | undefined) {
  return type === undefined || type === 'MOBILE' || type === 'FIXED_LINE_OR_MOBILE';
}
