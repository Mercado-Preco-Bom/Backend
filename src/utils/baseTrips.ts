import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { Coords } from './location';
import { getGeoMarkets } from './markets';

const EXIT_MARGIN_M = 35;
const MAX_ACCURACY_M = 50;
const NOISE_TRIP_SECONDS = 90;

const EARTH_RADIUS_M = 6371000;
const toRad = (v: number) => (v * Math.PI) / 180;

export function distanceMeters(a: Coords, b: Coords): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

type Tx = Prisma.TransactionClient;

async function closeTrip(tx: Tx, trip: { id: string; leftAt: Date }, at: Date) {
  const returnedAt = at.getTime() < trip.leftAt.getTime() ? trip.leftAt : at;
  const seconds = (returnedAt.getTime() - trip.leftAt.getTime()) / 1000;

  const [linked, activeStarted] = await Promise.all([
    tx.delivery.count({ where: { tripId: trip.id } }),
    tx.delivery.count({
      where: {
        tripId: trip.id,
        status: 'IN_TRANSIT',
        startedAt: { not: null },
      },
    }),
  ]);

  if (activeStarted > 0) return;

  if (seconds < NOISE_TRIP_SECONDS) {
    if (linked === 0) {
      await tx.driverTrip.delete({ where: { id: trip.id } });
    }
    return;
  }

  await tx.driverTrip.update({ where: { id: trip.id }, data: { returnedAt } });
}

export async function processDriverPosition(
  driverId: string,
  coords: Coords,
  at: Date,
  accuracy?: number | null,
) {
  if (accuracy != null && accuracy > MAX_ACCURACY_M) return;

  const markets = await getGeoMarkets();
  if (markets.length === 0) return;

  let insideMarketId: string | null = null;
  let insideDistance = Infinity;
  let outside = true;

  for (const m of markets) {
    const d = distanceMeters(coords, { latitude: m.latitude, longitude: m.longitude });
    if (d <= m.radiusMeters && d < insideDistance) {
      insideDistance = d;
      insideMarketId = m.id;
    }
    if (d <= m.radiusMeters + EXIT_MARGIN_M) outside = false;
  }

  const inside = insideDistance !== Infinity;
  if (!inside && !outside) return;

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${driverId}))`;

    const driver = await tx.user.findUnique({
      where: { id: driverId },
      select: { atBase: true, atBaseSince: true, atMarketId: true },
    });
    if (!driver) return;

    const openTrip = await tx.driverTrip.findFirst({
      where: { driverId, returnedAt: null },
      orderBy: { leftAt: 'desc' },
    });

    if (inside) {
      if (openTrip && at.getTime() >= openTrip.leftAt.getTime()) {
        await closeTrip(tx, openTrip, at);
      }

      if (!driver.atBaseSince || at.getTime() >= driver.atBaseSince.getTime()) {
        if (driver.atBase !== true || driver.atMarketId !== insideMarketId) {
          await tx.user.update({
            where: { id: driverId },
            data: {
              atBase: true,
              atMarketId: insideMarketId,
              ...(driver.atBase !== true ? { atBaseSince: at } : {}),
            },
          });
        }
      }
      return;
    }

    if (openTrip) {
      await tx.delivery.updateMany({
        where: {
          driverId,
          tripId: null,
          status: 'IN_TRANSIT',
          startedAt: { not: null },
        },
        data: { tripId: openTrip.id },
      });

      if (
        driver.atBase !== false &&
        (!driver.atBaseSince || at.getTime() >= driver.atBaseSince.getTime())
      ) {
        await tx.user.update({
          where: { id: driverId },
          data: { atBase: false, atBaseSince: at, atMarketId: null },
        });
      }
      return;
    }

    const startedDelivery = await tx.delivery.findFirst({
      where: {
        driverId,
        status: 'IN_TRANSIT',
        startedAt: { not: null },
      },
      orderBy: { startedAt: 'asc' },
      select: { startedAt: true },
    });

    if (startedDelivery?.startedAt) {
      const leftAt = driver.atBase === true ? at : startedDelivery.startedAt;
      const estimated = driver.atBase !== true;
      const leftMarketId = driver.atBase === true ? (driver.atMarketId ?? null) : null;

      const trip = await tx.driverTrip.create({
        data: { driverId, leftAt, estimated, marketId: leftMarketId },
      });

      await tx.delivery.updateMany({
        where: {
          driverId,
          tripId: null,
          status: 'IN_TRANSIT',
          startedAt: { not: null },
        },
        data: { tripId: trip.id },
      });
    }

    if (!driver.atBaseSince || at.getTime() >= driver.atBaseSince.getTime()) {
      await tx.user.update({
        where: { id: driverId },
        data: { atBase: false, atBaseSince: at, atMarketId: null },
      });
    }
  });
}

export async function getOpenTrip(driverId: string) {
  return prisma.driverTrip.findFirst({
    where: { driverId, returnedAt: null },
    orderBy: { leftAt: 'desc' },
  });
}

export async function currentTripIdFor(
  driverId: string | null | undefined,
): Promise<string | null> {
  if (!driverId) return null;
  const trip = await getOpenTrip(driverId);
  return trip?.id ?? null;
}
