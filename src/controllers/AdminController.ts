import { Request, Response } from 'express';
import { OrderOrigin } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { marketFilter } from '../middlewares/auth';

const marketSelect = { select: { id: true, name: true } };

const SIGNAL_LOST_THRESHOLD_MS = 2 * 60 * 1000;
const DISCONNECTED_THRESHOLD_MS = 8 * 60 * 60 * 1000;
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

function getDayBoundaryBRT(daysOffset = 0, endOfDay = false): Date {
  const brtDate = new Date(Date.now() - BRT_OFFSET_MS + daysOffset * 24 * 60 * 60 * 1000);
  const year = brtDate.getUTCFullYear();
  const month = String(brtDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(brtDate.getUTCDate()).padStart(2, '0');
  return new Date(`${year}-${month}-${day}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-03:00`);
}

function parseRangeDate(value: unknown, endOfDay: boolean): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-03:00`);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const brtDate = new Date(parsed.getTime() - BRT_OFFSET_MS);
  const year = brtDate.getUTCFullYear();
  const month = String(brtDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(brtDate.getUTCDate()).padStart(2, '0');
  return new Date(`${year}-${month}-${day}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-03:00`);
}

function parseOptionalOrderOrigin(value: unknown): OrderOrigin | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === 'DELIVERY') return OrderOrigin.DELIVERY;
  if (normalized === 'STORE' || normalized === 'LOJA') return OrderOrigin.STORE;
  return null;
}

export class AdminController {
  async getDashboard(req: Request, res: Response) {
    try {
      const startOfDay = getDayBoundaryBRT(0, false);

      const parsedStart = parseRangeDate(req.query.startDate, false);
      const parsedEnd = parseRangeDate(req.query.endDate, true);
      const hasDateFilter = Boolean(parsedStart || parsedEnd);

      const driverParam = typeof req.query.driverId === 'string' ? req.query.driverId : 'ALL';
      const statusParam = typeof req.query.status === 'string' ? req.query.status : 'ALL';
      const originFilter = parseOptionalOrderOrigin(req.query.origin);
      const searchParam =
        typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      const isFiltered =
        hasDateFilter ||
        driverParam !== 'ALL' ||
        statusParam !== 'ALL' ||
        originFilter !== null ||
        searchParam !== '';

      const deliveryInclude = {
        customer: true,
        market: marketSelect,
        driver: { select: { id: true, name: true, email: true, role: true } },
        attempts: {
          orderBy: { createdAt: 'asc' as const },
          include: {
            driver: { select: { id: true, name: true } },
          },
        },
      };

      const baseWhere = hasDateFilter
        ? {
            createdAt: {
              ...(parsedStart ? { gte: parsedStart } : {}),
              ...(parsedEnd ? { lte: parsedEnd } : {}),
            },
          }
        : {
            OR: [
              { createdAt: { gte: startOfDay } },
              { finishedAt: { gte: startOfDay } },
              { status: { notIn: ['DELIVERED', 'CANCELED'] } },
            ],
          };

      const [allDeliveries, filteredLiveDeliveries, marketRows, drivers] = await Promise.all([
        prisma.delivery.findMany({
          where: baseWhere,
          include: deliveryInclude,
          orderBy: { createdAt: 'desc' },
        }),
        isFiltered
          ? prisma.delivery.findMany({
              where: { status: 'IN_TRANSIT' },
              include: deliveryInclude,
            })
          : Promise.resolve(null),
        prisma.market.findMany({ select: { id: true, name: true } }),
        prisma.user.findMany({
          where: { role: 'DRIVER' },
          select: {
            id: true,
            name: true,
            lastLatitude: true,
            lastLongitude: true,
            lastLocationAt: true,
            atBase: true,
            atMarketId: true,
          },
        }),
      ]);

      const liveDeliveries = filteredLiveDeliveries ?? allDeliveries;
      const { marketId: selectedMarketId } = marketFilter(req, res);

      const deliveries = allDeliveries.filter((d) => {
        if (selectedMarketId && d.marketId !== selectedMarketId) return false;
        if (driverParam === 'NONE' && d.driverId !== null) return false;
        if (driverParam !== 'ALL' && driverParam !== 'NONE' && d.driverId !== driverParam) {
          return false;
        }
        if (statusParam !== 'ALL' && d.status !== statusParam) return false;
        if (originFilter && d.origin !== originFilter) return false;
        if (searchParam) {
          const matchesSearch =
            d.customer.name.toLowerCase().includes(searchParam) ||
            (d.driver?.name.toLowerCase().includes(searchParam) ?? false) ||
            (d.customer.neighborhood?.toLowerCase().includes(searchParam) ?? false) ||
            (d.market?.name?.toLowerCase().includes(searchParam) ?? false);
          if (!matchesSearch) return false;
        }
        return true;
      });

      const marketNameById = new Map(marketRows.map((m) => [m.id, m.name]));
      const tripIds = [...new Set(deliveries.map((d) => d.tripId).filter((t): t is string => !!t))];

      const trips = await prisma.driverTrip.findMany({
        where: isFiltered
          ? {
              OR: [...(tripIds.length > 0 ? [{ id: { in: tripIds } }] : []), { returnedAt: null }],
            }
          : {
              OR: [{ leftAt: { gte: startOfDay } }, { returnedAt: null }, { id: { in: tripIds } }],
            },
        orderBy: { leftAt: 'asc' },
        select: {
          id: true,
          driverId: true,
          leftAt: true,
          returnedAt: true,
          estimated: true,
          marketId: true,
        },
      });

      const active = deliveries.filter((d) => d.status !== 'CANCELED');
      const canceled = deliveries.length - active.length;
      const totalToday = active.length;
      const completed = active.filter((d) => d.status === 'DELIVERED').length;
      const pending = totalToday - completed;
      const storeCount = active.filter((d) => d.origin === OrderOrigin.STORE).length;
      const deliveryCount = active.filter((d) => d.origin === OrderOrigin.DELIVERY).length;

      const avgMinutes = (values: number[]) =>
        values.length === 0
          ? 0
          : Math.round(values.reduce((sum, v) => sum + v, 0) / values.length / 60000);

      const idleDurations = active
        .filter((d) => d.assignedAt && d.startedAt)
        .map(
          (d) =>
            (d.startedAt ? d.startedAt.getTime() : 0) - (d.assignedAt ? d.assignedAt.getTime() : 0),
        )
        .filter((ms) => ms >= 0);

      const routeDurations = active
        .filter((d) => d.startedAt && d.finishedAt)
        .map(
          (d) =>
            (d.finishedAt ? d.finishedAt.getTime() : 0) - (d.startedAt ? d.startedAt.getTime() : 0),
        )
        .filter((ms) => ms >= 0);

      const now = Date.now();

      return res.json({
        metrics: {
          totalToday,
          completed,
          pending,
          canceled,
          storeCount,
          deliveryCount,
          avgIdleTime: avgMinutes(idleDurations),
          avgRouteTime: avgMinutes(routeDurations),
        },
        drivers: drivers.map((driver) => {
          const inTransit = liveDeliveries.find(
            (d) => d.driverId === driver.id && d.status === 'IN_TRANSIT' && d.startedAt !== null,
          );
          const queuedCount = liveDeliveries.filter(
            (d) => d.driverId === driver.id && d.status === 'IN_TRANSIT' && d.startedAt === null,
          ).length;
          const openTrip =
            trips.find((t) => t.driverId === driver.id && t.returnedAt === null) ?? null;

          let status: 'EM_ROTA' | 'VOLTANDO' | 'NO_MERCADO' | 'INDEFINIDO' = 'INDEFINIDO';
          if (inTransit) status = 'EM_ROTA';
          else if (openTrip) status = 'VOLTANDO';
          else if (driver.atBase === true) status = 'NO_MERCADO';

          let connectionStatus: 'ONLINE' | 'SINAL_PERDIDO' | 'DESCONECTADO' = 'DESCONECTADO';
          if (driver.lastLocationAt && driver.lastLocationAt.getTime() > 1000) {
            const ageMs = now - driver.lastLocationAt.getTime();
            if (ageMs <= SIGNAL_LOST_THRESHOLD_MS) {
              connectionStatus = 'ONLINE';
            } else if (ageMs <= DISCONNECTED_THRESHOLD_MS) {
              connectionStatus = 'SINAL_PERDIDO';
            }
          }

          return {
            id: driver.id,
            name: driver.name,
            status,
            queuedCount,
            openTripLeftAt: openTrip?.leftAt ?? null,
            currentMarket:
              status === 'NO_MERCADO' && driver.atMarketId
                ? {
                    id: driver.atMarketId,
                    name: marketNameById.get(driver.atMarketId) ?? null,
                  }
                : null,
            connectionStatus,
            currentDelivery: inTransit || null,
            lastLocation:
              driver.lastLatitude !== null && driver.lastLongitude !== null
                ? {
                    latitude: driver.lastLatitude,
                    longitude: driver.lastLongitude,
                    at:
                      driver.lastLocationAt && driver.lastLocationAt.getTime() > 1000
                        ? driver.lastLocationAt
                        : null,
                  }
                : null,
          };
        }),
        history: deliveries,
        trips,
      });
    } catch (error) {
      console.error('Erro no AdminController:', error);
      return res.status(500).json({ error: 'Erro ao carregar dados do dashboard.' });
    }
  }

  async getHistory(req: Request, res: Response) {
    try {
      const { startDate, endDate, status, origin } = req.query;

      const start = parseRangeDate(startDate, false) ?? getDayBoundaryBRT(-30, false);
      const end = parseRangeDate(endDate, true) ?? getDayBoundaryBRT(0, true);

      let statusWhere: { status?: string } = { status: 'DELIVERED' };
      if (status === 'ALL') {
        statusWhere = {};
      } else if (
        typeof status === 'string' &&
        ['PENDING', 'IN_TRANSIT', 'POSTPONED', 'DELIVERED', 'CANCELED'].includes(status)
      ) {
        statusWhere = { status };
      }

      const originFilter = parseOptionalOrderOrigin(origin);

      const history = await prisma.delivery.findMany({
        where: {
          createdAt: {
            gte: start,
            lte: end,
          },
          ...statusWhere,
          ...(originFilter ? { origin: originFilter } : {}),
          ...marketFilter(req, res),
        },
        include: {
          customer: true,
          market: marketSelect,
          driver: { select: { id: true, name: true, email: true, role: true } },
          attempts: {
            orderBy: { createdAt: 'asc' as const },
            include: {
              driver: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      return res.json(history);
    } catch (error) {
      console.error('Erro ao buscar histórico:', error);
      return res.status(500).json({ error: 'Erro ao carregar histórico.' });
    }
  }
}
