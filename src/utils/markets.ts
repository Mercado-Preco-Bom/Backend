import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Padrões usados só para criar o primeiro mercado automaticamente (ver utils/bootstrap.ts)
export const DEFAULT_MARKET_NAME = process.env.DEFAULT_MARKET_NAME ?? 'Mercado Principal';
export const DEFAULT_LATITUDE = Number(process.env.BASE_LATITUDE ?? -24.49654209765161);
export const DEFAULT_LONGITUDE = Number(process.env.BASE_LONGITUDE ?? -47.84237988293177);
export const DEFAULT_RADIUS_M = Number(process.env.BASE_RADIUS_METERS ?? 50);

export interface GeoMarket {
  id: string | null;
  latitude: number;
  longitude: number;
  radiusMeters: number;
}
let cache: { at: number; list: GeoMarket[] } | null = null;
const CACHE_MS = 60 * 1000;

export function invalidateMarketsCache() {
  cache = null;
}

export async function getGeoMarkets(): Promise<GeoMarket[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.list;

  const rows = await prisma.market.findMany({
    select: { id: true, latitude: true, longitude: true, radiusMeters: true },
  });

  const list: GeoMarket[] =
    rows.length > 0
      ? rows
      : [
          {
            id: null,
            latitude: DEFAULT_LATITUDE,
            longitude: DEFAULT_LONGITUDE,
            radiusMeters: DEFAULT_RADIUS_M,
          },
        ];

  cache = { at: Date.now(), list };
  return list;
}
