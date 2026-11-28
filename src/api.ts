import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { communityRulesHeader, communityRulesVersion, isCommunitySubmission } from '../shared/community';
import { confirmCommunityRules } from './Terms';

export type OperatorPermission = 'registration.view' | 'registration.decide' | 'complaints.view' | 'complaints.decide';

export type User = {
  id: string;
  firstName: string;
  lastName: string;
  role: 'customer' | 'professional' | 'admin' | 'operator';
  status: 'pending' | 'approved' | 'rejected' | 'blocked';
  identifier?: string;
  method?: 'email' | 'phone';
  permissions?: OperatorPermission[];
  visibility?: 'online' | 'offline';
  online?: boolean;
  effectiveAvailability?: Availability | 'offline';
  activityAt?: number;
  idleExpiresAt?: number;
};

export type Session = { token: string; user: User };

export type Place = { id: string; name: string };
export type Catalog = {
  cities: Array<Place & { localities: Place[] }>;
  categories: Place[];
  packages: Array<{ id: string; extraSlots: number; price?: number | null }>;
};

export type Review = {
  id: string;
  firstName: string;
  lastName: string;
  cityId: string;
  localityId?: string | null;
  rating: number | null;
  comment: string;
  createdAt: string;
  guest: boolean;
};

export type Project = {
  id: string;
  professionalId: string;
  title: string;
  description: string;
  images: string[];
  reviews?: Review[];
};

export type Availability = 'online' | 'away' | 'busy';
export type Professional = {
  id: string;
  firstName: string;
  lastName: string;
  cityId: string;
  localityId: string | null;
  categoryId: string;
  bio: string;
  price: number | null;
  availability: Availability;
  effectiveAvailability?: Availability | 'offline';
  online: boolean;
  rating: number | null;
  reviewCount: number;
  avatar?: string | null;
  cover?: string | null;
  projects: Project[];
  reviews?: Review[];
};

const configuredOrigin = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/$/, '');
const developmentHost = Constants.expoConfig?.hostUri?.split(':')[0];
export const apiOrigin = configuredOrigin ?? (Platform.OS === 'web'
  ? ''
  : __DEV__ && developmentHost
    ? 'http://' + developmentHost + ':8787'
    : '');

export function imageUri(path: string): string {
  return path.startsWith('/') ? apiOrigin + path : path;
}

export class ApiError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code);
    this.name = 'ApiError';
  }
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
};

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (Platform.OS !== 'web' && !apiOrigin) {
    throw new ApiError('api_not_configured', 0);
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (isCommunitySubmission(options.method ?? 'GET', path)) {
    if (!await confirmCommunityRules()) throw new ApiError('community_rules_required', 400);
    headers[communityRulesHeader] = communityRulesVersion;
  }
  if (options.token) headers.Authorization = 'Bearer ' + options.token;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(apiOrigin + '/api' + path, {
    headers,
    method: options.method,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'omit',
    signal: options.signal,
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    throw new ApiError(data?.code ?? 'request_failed', response.status);
  }
  return data as T;
}
