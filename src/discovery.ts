import type { Availability, Catalog, Professional } from './api';
import type { T } from './theme';

export type Sort = 'rating' | 'priceAsc' | 'priceDesc';
export type Filters = { q: string; city: string; locality: string; category: string; sort: Sort };
export const allFilters: Filters = { q: '', city: '', locality: '', category: '', sort: 'rating' };

export const availabilityColors: Record<Availability, { ink: string; background: string; dot: string }> = {
  online: { ink: '#197046', background: '#E8F8ED', dot: '#28A765' },
  away: { ink: '#875810', background: '#FFF5DB', dot: '#E9A724' },
  busy: { ink: '#AD3445', background: '#FFF0F2', dot: '#DE5C6E' },
  offline: { ink: '#465571', background: '#EEF1F7', dot: '#8190AB' },
};

export function categoryName(id: string, catalog: Catalog, t: T) {
  const key = 'category.' + id;
  const name = t(key);
  return name !== key ? name : catalog.categories.find((item) => item.id === id)?.name ?? id;
}

export function professionalArea(item: Professional, catalog: Catalog) {
  const city = catalog.cities.find((option) => option.id === item.cityId);
  if (!city) return '';
  const locality = city.localities.find((option) => option.id === item.localityId);
  return locality ? city.name + ', ' + locality.name : city.name;
}

export function discoveryQuery(filters: Filters, page: number) {
  const query = new URLSearchParams({ sort: filters.sort, page: String(page) });
  for (const key of ['q', 'city', 'locality', 'category'] as const) {
    if (filters[key].trim()) query.set(key, filters[key].trim());
  }
  return '/professionals?' + query.toString();
}
