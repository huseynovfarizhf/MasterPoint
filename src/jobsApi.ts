import { ApiError, type Catalog } from './api';
import type { Locale } from './i18n';
import type { T } from './theme';

export type JobTiming = 'asap' | 'this_week' | 'flexible';

export type Job = {
  id: string;
  categoryId: string;
  cityId: string;
  localityId: string | null;
  description: string;
  timing: JobTiming;
  budgetMin: number | null;
  budgetMax: number | null;
  createdAt: string;
  photoCount: number;
  status: 'open' | 'closed';
  quoteCount: number;
};

export type JobQuote = {
  professionalId: string;
  firstName: string;
  lastName: string;
  avatar: string | null;
  rating: number | null;
  reviewCount: number;
  price: number;
  availability: string;
  scope: string;
  createdAt: string;
};

export type JobDetail = Job & { photos: string[]; quotes: JobQuote[] };

export type JobDraft = {
  categoryId: string;
  cityId: string;
  localityId: string;
  description: string;
  timing: JobTiming;
  budgetMin: string;
  budgetMax: string;
  photos: string[];
  clientRequestId?: string;
};

export const emptyJobDraft: JobDraft = {
  categoryId: '', cityId: '', localityId: '', description: '', timing: 'asap',
  budgetMin: '', budgetMax: '', photos: [],
};

const timingLabels = { asap: 'jobs.asap', this_week: 'jobs.thisWeek', flexible: 'jobs.flexible' } as const;

export function timingOptions(t: T) {
  return (Object.keys(timingLabels) as JobTiming[]).map((id) => ({ id, name: t(timingLabels[id]) }));
}

export function timingLabel(timing: JobTiming, t: T) {
  return t(timingLabels[timing]);
}

export function jobArea(catalog: Catalog, cityId: string, localityId?: string | null) {
  const city = catalog.cities.find(({ id }) => id === cityId);
  const locality = city?.localities.find(({ id }) => id === localityId);
  return [locality?.name, city?.name].filter(Boolean).join(', ');
}

export function formatPrice(amount: number, locale: Locale) {
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'AZN', currencyDisplay: 'code', minimumFractionDigits: 0,
  }).format(amount);
}

export function budgetLabel(min: number | null, max: number | null, locale: Locale, t: T) {
  if (min != null && max != null && min !== max) return formatPrice(min, locale) + ' – ' + formatPrice(max, locale);
  if (min != null && max == null) return t('jobs.budgetFrom', { price: formatPrice(min, locale) });
  if (max != null && min == null) return t('jobs.budgetUpTo', { price: formatPrice(max, locale) });
  return min == null ? t('jobs.noBudget') : formatPrice(min, locale);
}

export function parsePrice(value: string) {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(text)) return NaN;
  const amount = Number(text.replace(',', '.'));
  return amount > 0 && amount <= 1_000_000 ? amount : NaN;
}

export function jobError(error: unknown, t: T, fallback: string) {
  if (error instanceof ApiError) {
    if (error.code === 'community_rules_required') return t('error.communityRulesRequired');
    if (error.code === 'job_closed') return t('jobs.requestClosed');
  }
  return t(fallback);
}
