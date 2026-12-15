interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const DASHBOARD_TTL_MS = 30 * 1000;
const DELIVERIES_LIST_TTL_MS = 20 * 1000;
const TRACK_INVALIDATE_MIN_INTERVAL_MS = 10 * 1000;

const dashboardCache = new Map<string, CacheEntry<unknown>>();
const deliveriesListCache = new Map<string, CacheEntry<unknown>>();
let lastTrackInvalidationAt = 0;

export function getCachedDashboard<T>(key: string): T | null {
  const entry = dashboardCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    dashboardCache.delete(key);
    return null;
  }
  return entry.data as T;
}

export function setCachedDashboard<T>(key: string, data: T): void {
  if (dashboardCache.size > 50) {
    dashboardCache.clear();
  }
  dashboardCache.set(key, {
    data,
    expiresAt: Date.now() + DASHBOARD_TTL_MS,
  });
}

export function getCachedDeliveriesList<T>(key: string): T | null {
  const entry = deliveriesListCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    deliveriesListCache.delete(key);
    return null;
  }
  return entry.data as T;
}

export function setCachedDeliveriesList<T>(key: string, data: T): void {
  if (deliveriesListCache.size > 50) {
    deliveriesListCache.clear();
  }
  deliveriesListCache.set(key, {
    data,
    expiresAt: Date.now() + DELIVERIES_LIST_TTL_MS,
  });
}

export function invalidateOperationalCache(): void {
  dashboardCache.clear();
  deliveriesListCache.clear();
}

export function invalidateDashboardOnTrack(): void {
  const now = Date.now();
  if (now - lastTrackInvalidationAt < TRACK_INVALIDATE_MIN_INTERVAL_MS) {
    return;
  }
  lastTrackInvalidationAt = now;
  dashboardCache.clear();
}
