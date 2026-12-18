import { Request, Response } from 'express';
import { OrderOrigin, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { Coords, parseCoords, parseEventDate, secondsBetween, toNumber } from '../utils/location';
import { buildPaymentData } from '../utils/paymentFields';
import { currentTripIdFor, processDriverPosition } from '../utils/baseTrips';
import { canAccessMarket, getAuth, marketFilter } from '../middlewares/auth';
import { uploadDeliveryProof } from '../utils/storage';
import {
  getCachedDeliveriesList,
  invalidateDashboardOnTrack,
  invalidateOperationalCache,
  setCachedDeliveriesList,
} from '../utils/operationalCache';

const ASSIGN_LOCATION_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MIN_POSTPONE_REASON_LENGTH = 5;
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

const marketSelect = { select: { id: true, name: true } };
const vehicleSelect = { select: { id: true, name: true, plate: true } };
const customerSelect = {
  select: {
    id: true,
    name: true,
    phone: true,
    street: true,
    number: true,
    neighborhood: true,
    reference: true,
    createdAt: true,
    isRural: true,
    latitude: true,
    longitude: true,
    locationUpdatedAt: true,
    marketId: true,
  },
};

const driverSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  lastLatitude: true,
  lastLongitude: true,
  lastLocationAt: true,
};

const deliveryInclude = {
  customer: customerSelect,
  market: marketSelect,
  driver: { select: driverSelect },
  vehicle: vehicleSelect,
  attempts: {
    orderBy: { createdAt: 'desc' as const },
    include: {
      driver: { select: { id: true, name: true } },
    },
  },
};

interface DriverAssignmentSource {
  name: string;
  lastLatitude: number | null;
  lastLongitude: number | null;
  lastLocationAt: Date | null;
}

function getStartOfDayBRT(): Date {
  const brtNow = new Date(Date.now() - BRT_OFFSET_MS);
  const year = brtNow.getUTCFullYear();
  const month = String(brtNow.getUTCMonth() + 1).padStart(2, '0');
  const day = String(brtNow.getUTCDate()).padStart(2, '0');
  return new Date(`${year}-${month}-${day}T00:00:00.000-03:00`);
}

function parseOrderOrigin(value: unknown): OrderOrigin {
  if (typeof value === 'string') {
    const normalized = value.trim().toUpperCase();
    if (normalized === 'DELIVERY') return OrderOrigin.DELIVERY;
    if (normalized === 'STORE' || normalized === 'LOJA') return OrderOrigin.STORE;
  }
  return OrderOrigin.STORE;
}

function parseOptionalOrderOrigin(value: unknown): OrderOrigin | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  if (normalized === 'DELIVERY') return OrderOrigin.DELIVERY;
  if (normalized === 'STORE' || normalized === 'LOJA') return OrderOrigin.STORE;
  return null;
}

function parseOptionalId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed !== '' ? trimmed : null;
}

function formatVehicleLabel(vehicle?: { name: string; plate: string } | null): string {
  if (!vehicle) return '';
  return ` (${vehicle.name} · ${vehicle.plate})`;
}

async function updateDriverLastLocationIfNewer(driverId: string, coords: Coords, at: Date) {
  await prisma.user.updateMany({
    where: {
      id: driverId,
      OR: [{ lastLocationAt: null }, { lastLocationAt: { lte: at } }],
    },
    data: {
      lastLatitude: coords.latitude,
      lastLongitude: coords.longitude,
      lastLocationAt: at,
    },
  });
}

function buildAssignmentFromDriver(driver: DriverAssignmentSource | null) {
  const isFresh =
    !!driver?.lastLocationAt &&
    Date.now() - driver.lastLocationAt.getTime() <= ASSIGN_LOCATION_MAX_AGE_MS;

  return {
    driverName: driver?.name ?? null,
    assignedAt: new Date(),
    assignedLatitude: isFresh ? (driver?.lastLatitude ?? null) : null,
    assignedLongitude: isFresh ? (driver?.lastLongitude ?? null) : null,
  };
}

function durationInfo(startedAt: Date | null, finishedAt: Date | null) {
  if (!startedAt || !finishedAt) return { durationSeconds: null, durationMinutes: null };
  const durationSeconds = secondsBetween(startedAt, finishedAt);
  return { durationSeconds, durationMinutes: Math.round(durationSeconds / 60) };
}

export class DeliveryController {
  async create(req: Request, res: Response) {
    try {
      const { boxCount, paymentMethod, changeFor, customerId, description, origin } = req.body;
      const driverId = parseOptionalId(req.body.driverId);
      const vehicleId = parseOptionalId(req.body.vehicleId);
      const payment = buildPaymentData(req.body);

      if (driverId && !vehicleId) {
        return res.status(400).json({ error: 'Selecione um veículo para atribuir a entrega.' });
      }

      const [customer, driver, vehicle] = await Promise.all([
        customerId
          ? prisma.customer.findUnique({
              where: { id: customerId },
              select: { id: true, marketId: true },
            })
          : Promise.resolve(null),
        driverId
          ? prisma.user.findUnique({
              where: { id: driverId },
              select: {
                role: true,
                name: true,
                lastLatitude: true,
                lastLongitude: true,
                lastLocationAt: true,
              },
            })
          : Promise.resolve(null),
        vehicleId
          ? prisma.vehicle.findUnique({
              where: { id: vehicleId },
              select: { id: true, name: true, plate: true, active: true },
            })
          : Promise.resolve(null),
      ]);

      if (!customer || !canAccessMarket(res, customer.marketId)) {
        return res.status(400).json({ error: 'Cliente não encontrado neste mercado.' });
      }

      if (driverId && (!driver || driver.role !== 'DRIVER')) {
        return res.status(400).json({ error: 'Motorista inválido.' });
      }

      if (vehicleId && (!vehicle || !vehicle.active)) {
        return res.status(400).json({ error: 'Veículo inválido ou desativado.' });
      }

      const assignment = driverId ? buildAssignmentFromDriver(driver) : null;
      const vehicleSuffix = formatVehicleLabel(vehicle);

      const newDelivery = await prisma.delivery.create({
        data: {
          marketId: customer.marketId,
          boxCount,
          paymentMethod,
          changeFor,
          customerId,
          driverId,
          vehicleId: driverId ? vehicleId : null,
          status: driverId ? 'IN_TRANSIT' : 'PENDING',
          description,
          origin: parseOrderOrigin(origin),
          isPaid: payment.isPaid ?? false,
          amount: payment.amount ?? null,
          ...(assignment
            ? {
                assignedAt: assignment.assignedAt,
                assignedLatitude: assignment.assignedLatitude,
                assignedLongitude: assignment.assignedLongitude,
                attempts: {
                  create: {
                    driverId,
                    action: 'ASSIGNED',
                    reason:
                      `Atribuída ao motorista ${assignment.driverName ?? ''}${vehicleSuffix}`.trim(),
                    latitude: assignment.assignedLatitude,
                    longitude: assignment.assignedLongitude,
                    createdAt: assignment.assignedAt,
                  },
                },
              }
            : {}),
        },
        include: deliveryInclude,
      });

      invalidateOperationalCache();
      return res.status(201).json(newDelivery);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno do servidor ao criar a entrega.' });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const auth = getAuth(res);
      const originFilter = parseOptionalOrderOrigin(req.query.origin);
      const scopedMarket = marketFilter(req, res);
      const baseWhere = auth.role === 'DRIVER' ? { driverId: auth.id } : scopedMarket;
      const includeAll = req.query.all === 'true';

      const cacheKey = JSON.stringify({
        role: auth.role,
        userId: auth.role === 'DRIVER' ? auth.id : '',
        marketId: scopedMarket.marketId ?? 'ALL',
        origin: originFilter ?? 'ALL',
        all: includeAll,
      });

      const cached = getCachedDeliveriesList<unknown[]>(cacheKey);
      if (cached) {
        return res.json(cached);
      }

      const startOfDay = getStartOfDayBRT();

      const where = {
        ...baseWhere,
        ...(originFilter ? { origin: originFilter } : {}),
        ...(includeAll
          ? {}
          : {
              OR: [
                { createdAt: { gte: startOfDay } },
                { finishedAt: { gte: startOfDay } },
                { status: { notIn: ['DELIVERED', 'CANCELED'] } },
              ],
            }),
      };

      const deliveries = await prisma.delivery.findMany({
        relationLoadStrategy: 'join',
        where,
        include: deliveryInclude,
        orderBy: { createdAt: 'desc' },
      });

      setCachedDeliveriesList(cacheKey, deliveries);
      return res.json(deliveries);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'ERRO AO BUSCAR AS ENTREGAS.' });
    }
  }

  async start(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const bodyDriverId = parseOptionalId(req.body?.driverId);
      const coords = parseCoords(req.body.latitude, req.body.longitude);
      const startedAt = parseEventDate(req.body.occurredAt);

      const delivery = await prisma.delivery.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        include: { driver: { select: { id: true, name: true } } },
      });
      if (!delivery) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'CASHIER' && !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'DRIVER' && delivery.driverId && delivery.driverId !== auth.id) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (
        auth.role !== 'DRIVER' &&
        delivery.driverId &&
        bodyDriverId &&
        delivery.driverId !== bodyDriverId
      ) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (delivery.status === 'DELIVERED') {
        return res.status(409).json({ error: 'Esta entrega já foi finalizada.' });
      }

      if (delivery.status === 'CANCELED') {
        return res.status(409).json({ error: 'Esta entrega foi cancelada.' });
      }

      if (delivery.status === 'IN_TRANSIT' && delivery.startedAt !== null) {
        return res.json({
          message: 'Entrega já estava em rota.',
          alreadyStarted: true,
          delivery,
        });
      }

      const actorDriverId = auth.role === 'DRIVER' ? auth.id : bodyDriverId;
      const effectiveDriverId = delivery.driverId ?? actorDriverId ?? null;
      const [driverRow, resolvedTripId] = await Promise.all([
        !delivery.driver?.name && effectiveDriverId
          ? prisma.user.findUnique({
              where: { id: effectiveDriverId },
              select: { name: true },
            })
          : Promise.resolve(null),
        delivery.status === 'POSTPONED' || !delivery.tripId
          ? currentTripIdFor(effectiveDriverId)
          : Promise.resolve(delivery.tripId),
      ]);

      const driverName = delivery.driver?.name ?? driverRow?.name ?? null;
      const assignmentFallback = delivery.assignedAt
        ? {}
        : {
            assignedAt: startedAt,
            assignedLatitude: coords?.latitude ?? null,
            assignedLongitude: coords?.longitude ?? null,
          };

      const attemptsToCreate: Prisma.DeliveryAttemptCreateWithoutDeliveryInput[] = [
        ...(!delivery.assignedAt && effectiveDriverId
          ? [
              {
                driver: { connect: { id: effectiveDriverId } },
                action: 'ASSIGNED',
                reason: `Atribuída ao motorista ${driverName ?? ''}`.trim(),
                latitude: coords?.latitude ?? null,
                longitude: coords?.longitude ?? null,
                createdAt: startedAt,
              },
            ]
          : []),
        {
          ...(effectiveDriverId ? { driver: { connect: { id: effectiveDriverId } } } : {}),
          action: 'STARTED',
          reason: driverName
            ? `Motorista ${driverName} iniciou a rota`
            : 'Motorista iniciou a rota',
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          createdAt: startedAt,
        },
      ];

      const updated = await prisma.delivery.update({
        where: { id },
        data: {
          status: 'IN_TRANSIT',
          driverId: effectiveDriverId,
          tripId: resolvedTripId ?? null,
          startedAt,
          startLatitude: coords?.latitude ?? null,
          startLongitude: coords?.longitude ?? null,
          ...assignmentFallback,
          attempts: {
            create: attemptsToCreate,
          },
        },
        include: deliveryInclude,
      });

      if (coords && effectiveDriverId) {
        await Promise.all([
          updateDriverLastLocationIfNewer(effectiveDriverId, coords, startedAt),
          processDriverPosition(effectiveDriverId, coords, startedAt),
        ]);
      }

      invalidateOperationalCache();
      return res.json({
        message: 'Entrega iniciada com sucesso! Rota em andamento.',
        locationSaved: !!coords,
        delivery: updated,
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno ao iniciar a entrega.' });
    }
  }

  async finish(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const bodyDriverId = parseOptionalId(req.body?.driverId);
      let coords = parseCoords(req.body.latitude, req.body.longitude);

      const delivery = await prisma.delivery.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        include: { driver: { select: { id: true, name: true } } },
      });
      if (!delivery) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'CASHIER' && !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'DRIVER' && delivery.driverId && delivery.driverId !== auth.id) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (
        auth.role !== 'DRIVER' &&
        delivery.driverId &&
        bodyDriverId &&
        delivery.driverId !== bodyDriverId
      ) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (delivery.status === 'DELIVERED') {
        return res.json({
          message: 'Entrega já estava finalizada.',
          alreadyFinished: true,
          ...durationInfo(delivery.startedAt, delivery.finishedAt),
          delivery,
        });
      }

      if (delivery.status === 'CANCELED') {
        return res.status(409).json({ error: 'Esta entrega foi cancelada.' });
      }

      if (!delivery.startedAt) {
        return res.status(409).json({ error: 'A entrega ainda não foi iniciada.' });
      }

      let finishedAt = parseEventDate(req.body.occurredAt);
      if (finishedAt.getTime() < delivery.startedAt.getTime()) {
        finishedAt = delivery.startedAt;
      }

      if (!coords) {
        const lastTrackPoint = await prisma.deliveryTrackPoint.findFirst({
          where: {
            deliveryId: id,
            recordedAt: { gte: delivery.startedAt },
          },
          orderBy: { recordedAt: 'desc' },
          select: { latitude: true, longitude: true },
        });
        if (lastTrackPoint) {
          coords = {
            latitude: lastTrackPoint.latitude,
            longitude: lastTrackPoint.longitude,
          };
        }
      }

      const updated = await prisma.delivery.update({
        where: { id },
        data: {
          status: 'DELIVERED',
          finishedAt,
          endLatitude: coords?.latitude ?? null,
          endLongitude: coords?.longitude ?? null,
          attempts: {
            create: {
              ...(delivery.driverId ? { driver: { connect: { id: delivery.driverId } } } : {}),
              action: 'DELIVERED',
              reason: delivery.driver?.name
                ? `Entrega concluída por ${delivery.driver.name}`
                : 'Entrega concluída',
              latitude: coords?.latitude ?? null,
              longitude: coords?.longitude ?? null,
              createdAt: finishedAt,
            },
          },
        },
        include: deliveryInclude,
      });

      if (coords && delivery.driverId) {
        await Promise.all([
          updateDriverLastLocationIfNewer(delivery.driverId, coords, finishedAt),
          processDriverPosition(delivery.driverId, coords, finishedAt),
        ]);
      }

      invalidateOperationalCache();
      return res.json({
        message: 'Entrega finalizada com sucesso!',
        locationSaved: !!coords,
        ...durationInfo(delivery.startedAt, finishedAt),
        delivery: updated,
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno ao finalizar a entrega.' });
    }
  }

  async postpone(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const bodyDriverId = parseOptionalId(req.body?.driverId);
      const rawReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

      if (rawReason.length < MIN_POSTPONE_REASON_LENGTH) {
        return res.status(400).json({
          error: 'Informe o motivo do adiamento (mínimo de 5 caracteres).',
        });
      }

      if (!req.file) {
        return res.status(400).json({
          error: 'É obrigatório enviar uma foto tirada no local para adiar a entrega.',
        });
      }

      const coords = parseCoords(req.body.latitude, req.body.longitude);
      if (!coords) {
        return res.status(400).json({
          error: 'É obrigatório enviar a localização GPS do local do adiamento.',
        });
      }

      const delivery = await prisma.delivery.findUnique({ where: { id } });
      if (!delivery) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'CASHIER' && !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'DRIVER' && delivery.driverId && delivery.driverId !== auth.id) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (
        auth.role !== 'DRIVER' &&
        delivery.driverId &&
        bodyDriverId &&
        delivery.driverId !== bodyDriverId
      ) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }

      if (delivery.status === 'DELIVERED') {
        return res.status(409).json({ error: 'Esta entrega já foi finalizada.' });
      }

      if (delivery.status === 'CANCELED') {
        return res.status(409).json({ error: 'Esta entrega foi cancelada.' });
      }

      const occurredAt = parseEventDate(req.body.occurredAt);
      const reason = rawReason.slice(0, 300);
      const actorDriverId = auth.role === 'DRIVER' ? auth.id : bodyDriverId;
      const effectiveDriverId = delivery.driverId ?? actorDriverId ?? null;
      const photoUrl = await uploadDeliveryProof(id, req.file);

      const updated = await prisma.delivery.update({
        where: { id },
        data: {
          status: 'POSTPONED',
          driverId: null,
          vehicleId: null,
          tripId: null,
          assignedAt: null,
          assignedLatitude: null,
          assignedLongitude: null,
          startedAt: null,
          startLatitude: null,
          startLongitude: null,
          attempts: {
            create: {
              ...(effectiveDriverId ? { driver: { connect: { id: effectiveDriverId } } } : {}),
              action: 'POSTPONED',
              reason,
              photoUrl,
              latitude: coords.latitude,
              longitude: coords.longitude,
              createdAt: occurredAt,
            },
          },
        },
        include: deliveryInclude,
      });

      if (effectiveDriverId) {
        await Promise.all([
          updateDriverLastLocationIfNewer(effectiveDriverId, coords, occurredAt),
          processDriverPosition(effectiveDriverId, coords, occurredAt),
        ]);
      }

      invalidateOperationalCache();
      return res.json({
        message: 'Entrega adiada e devolvida ao caixa para nova atribuição.',
        delivery: updated,
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno ao adiar a entrega.' });
    }
  }

  async track(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const { points } = req.body;
      const reportedDriverId =
        auth.role === 'DRIVER' ? auth.id : parseOptionalId(req.body?.driverId);

      if (!Array.isArray(points)) {
        return res.status(400).json({ error: 'Envie a lista "points".' });
      }

      const delivery = await prisma.delivery.findUnique({
        where: { id },
        select: { status: true, driverId: true, marketId: true },
      });
      if (!delivery) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (auth.role === 'CASHIER' && !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (delivery.status !== 'IN_TRANSIT') {
        return res.json({ saved: 0 });
      }

      if (reportedDriverId && delivery.driverId && reportedDriverId !== delivery.driverId) {
        return res.json({ saved: 0, reassigned: true });
      }

      const valid = points
        .slice(0, 200)
        .map(
          (p: {
            latitude?: number | string;
            longitude?: number | string;
            speed?: number;
            heading?: number;
            accuracy?: number;
            recordedAt?: string | Date;
          }) => {
            const coords = parseCoords(p?.latitude, p?.longitude);
            if (!coords) return null;
            return {
              deliveryId: id,
              latitude: coords.latitude,
              longitude: coords.longitude,
              speed: toNumber(p.speed),
              heading: toNumber(p.heading),
              accuracy: toNumber(p.accuracy),
              recordedAt: parseEventDate(p.recordedAt),
            };
          },
        )
        .filter((p): p is NonNullable<typeof p> => p !== null)
        .sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());

      if (valid.length === 0) {
        return res.json({ saved: 0 });
      }

      const last = valid[valid.length - 1];
      const lastCoords = { latitude: last.latitude, longitude: last.longitude };

      await Promise.all([
        prisma.deliveryTrackPoint.createMany({ data: valid }),
        ...(delivery.driverId
          ? [
              updateDriverLastLocationIfNewer(delivery.driverId, lastCoords, last.recordedAt),
              processDriverPosition(delivery.driverId, lastCoords, last.recordedAt, last.accuracy),
            ]
          : []),
      ]);

      invalidateDashboardOnTrack();
      return res.json({ saved: valid.length });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao salvar o trajeto.' });
    }
  }

  async tracking(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const delivery = await prisma.delivery.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        include: {
          ...deliveryInclude,
          trackPoints: { orderBy: { recordedAt: 'asc' } },
        },
      });

      if (!delivery) return res.status(404).json({ error: 'Entrega não encontrada.' });

      const point = (at: Date | null, latitude: number | null, longitude: number | null) => ({
        at,
        latitude,
        longitude,
      });

      return res.json({
        id: delivery.id,
        status: delivery.status,
        origin: delivery.origin,
        customer: delivery.customer,
        market: delivery.market,
        driver: delivery.driver,
        vehicle: delivery.vehicle,
        assigned: point(delivery.assignedAt, delivery.assignedLatitude, delivery.assignedLongitude),
        started: point(delivery.startedAt, delivery.startLatitude, delivery.startLongitude),
        finished: point(delivery.finishedAt, delivery.endLatitude, delivery.endLongitude),
        canceledAt: delivery.canceledAt,
        cancelReason: delivery.cancelReason,
        attempts: delivery.attempts,
        waitingSeconds:
          delivery.assignedAt && delivery.startedAt
            ? secondsBetween(delivery.assignedAt, delivery.startedAt)
            : null,
        ...durationInfo(delivery.startedAt, delivery.finishedAt),
        path: delivery.trackPoints
          .filter(
            (p) => !!delivery.startedAt && p.recordedAt.getTime() >= delivery.startedAt.getTime(),
          )
          .map((p) => ({
            latitude: p.latitude,
            longitude: p.longitude,
            speed: p.speed,
            heading: p.heading,
            accuracy: p.accuracy,
            recordedAt: p.recordedAt,
          })),
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao buscar o rastreamento da entrega.' });
    }
  }

  async getById(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const delivery = await prisma.delivery.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        include: deliveryInclude,
      });

      if (!delivery) return res.status(404).json({ error: 'Delivery não encontrada.' });
      if (auth.role === 'CASHIER' && !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Delivery não encontrada.' });
      }
      if (auth.role === 'DRIVER' && delivery.driverId !== auth.id) {
        return res.status(403).json({ error: 'Esta entrega pertence a outro motorista.' });
      }
      return res.json({
        ...delivery,
        ...durationInfo(delivery.startedAt, delivery.finishedAt),
      });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao buscar a entrega.' });
    }
  }

  async delete(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const existing = await prisma.delivery.findUnique({
        where: { id },
        select: { marketId: true },
      });
      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }
      await prisma.delivery.delete({ where: { id } });

      invalidateOperationalCache();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao excluir entrega.' });
    }
  }

  async cancel(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim() !== ''
          ? req.body.reason.trim().slice(0, 300)
          : null;

      const delivery = await prisma.delivery.findUnique({ where: { id } });
      if (!delivery || !canAccessMarket(res, delivery.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }

      if (delivery.status === 'DELIVERED') {
        return res
          .status(409)
          .json({ error: 'Esta entrega já foi finalizada e não pode ser cancelada.' });
      }
      if (delivery.status === 'CANCELED') {
        return res.json(delivery);
      }

      const canceledAt = new Date();
      const canceled = await prisma.delivery.update({
        where: { id },
        data: {
          status: 'CANCELED',
          canceledAt,
          cancelReason: reason,
          attempts: {
            create: {
              ...(delivery.driverId ? { driver: { connect: { id: delivery.driverId } } } : {}),
              action: 'CANCELED',
              reason: reason ?? 'Cancelada pelo caixa',
              createdAt: canceledAt,
            },
          },
        },
        include: deliveryInclude,
      });

      invalidateOperationalCache();
      return res.json(canceled);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao cancelar a entrega.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const { boxCount, paymentMethod, changeFor, customerId, description } = req.body;
      const payment = buildPaymentData(req.body);
      const hasDriverField = 'driverId' in req.body;
      const hasVehicleField = 'vehicleId' in req.body;
      const newDriverId = hasDriverField ? parseOptionalId(req.body.driverId) : null;
      const newVehicleId = hasVehicleField ? parseOptionalId(req.body.vehicleId) : null;

      const [existing, customer, newDriver, requestedVehicle] = await Promise.all([
        prisma.delivery.findUnique({
          relationLoadStrategy: 'join',
          where: { id },
          include: {
            driver: { select: { id: true, name: true } },
            vehicle: { select: { id: true, name: true, plate: true, active: true } },
          },
        }),
        customerId !== undefined
          ? prisma.customer.findUnique({
              where: { id: customerId },
              select: { id: true, marketId: true },
            })
          : Promise.resolve(null),
        hasDriverField && newDriverId
          ? prisma.user.findUnique({
              where: { id: newDriverId },
              select: {
                role: true,
                name: true,
                lastLatitude: true,
                lastLongitude: true,
                lastLocationAt: true,
              },
            })
          : Promise.resolve(null),
        hasVehicleField && newVehicleId
          ? prisma.vehicle.findUnique({
              where: { id: newVehicleId },
              select: { id: true, name: true, plate: true, active: true },
            })
          : Promise.resolve(null),
      ]);

      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Entrega não encontrada.' });
      }
      if (existing.status === 'CANCELED') {
        return res
          .status(409)
          .json({ error: 'Esta entrega foi cancelada e não pode ser editada.' });
      }

      if (customerId !== undefined) {
        if (!customer) return res.status(400).json({ error: 'Cliente não encontrado.' });
        if (customer.marketId !== existing.marketId) {
          return res.status(400).json({ error: 'Este cliente pertence a outro mercado.' });
        }
      }

      const originChange =
        'origin' in req.body ? { origin: parseOrderOrigin(req.body.origin) } : {};

      const driverChange: Record<string, unknown> = {};
      const vehicleChange: Record<string, unknown> = {};
      let attemptToCreate: Prisma.DeliveryAttemptCreateWithoutDeliveryInput | null = null;

      if (hasDriverField) {
        const changed = newDriverId !== existing.driverId;
        const reopenPostponed = existing.status === 'POSTPONED' && Boolean(newDriverId);

        if (changed && existing.status === 'DELIVERED') {
          return res
            .status(409)
            .json({ error: 'Entrega já finalizada: não dá para trocar o motorista.' });
        }

        if (newDriverId && (!newDriver || newDriver.role !== 'DRIVER')) {
          return res.status(400).json({ error: 'Motorista inválido.' });
        }

        if (changed || reopenPostponed) {
          driverChange.driverId = newDriverId;
          driverChange.startedAt = null;
          driverChange.startLatitude = null;
          driverChange.startLongitude = null;
          driverChange.tripId = null;

          if (newDriverId) {
            const resolvedVehicleId = reopenPostponed
              ? newVehicleId
              : hasVehicleField
                ? newVehicleId
                : existing.vehicleId;

            if (!resolvedVehicleId) {
              return res
                .status(400)
                .json({ error: 'Selecione um veículo para atribuir a entrega.' });
            }

            const resolvedVehicle = hasVehicleField ? requestedVehicle : existing.vehicle;
            if (!resolvedVehicle || !resolvedVehicle.active) {
              return res.status(400).json({ error: 'Veículo inválido ou desativado.' });
            }

            vehicleChange.vehicleId = resolvedVehicle.id;

            const assignment = buildAssignmentFromDriver(newDriver);
            const previousDriverEvent = existing.driverId
              ? null
              : await prisma.deliveryAttempt.findFirst({
                  relationLoadStrategy: 'join',
                  where: { deliveryId: id, driverId: { not: null } },
                  orderBy: { createdAt: 'desc' },
                  include: { driver: { select: { id: true, name: true } } },
                });

            Object.assign(driverChange, {
              assignedAt: assignment.assignedAt,
              assignedLatitude: assignment.assignedLatitude,
              assignedLongitude: assignment.assignedLongitude,
              status: 'IN_TRANSIT',
            });

            const previousDriverId = existing.driverId ?? previousDriverEvent?.driverId ?? null;
            const previousDriverName =
              existing.driver?.name ?? previousDriverEvent?.driver?.name ?? null;
            const newDriverName = assignment.driverName;
            const vehicleSuffix = formatVehicleLabel(resolvedVehicle);

            const wasReassigned = Boolean(previousDriverId);
            let reason = `Atribuída ao motorista ${newDriverName ?? ''}${vehicleSuffix}`.trim();
            if (wasReassigned) {
              reason =
                previousDriverId === newDriverId
                  ? `Reatribuída novamente ao motorista ${newDriverName ?? ''}${vehicleSuffix}`.trim()
                  : `Reatribuída de ${previousDriverName ?? 'motorista anterior'} para ${newDriverName ?? 'novo motorista'}${vehicleSuffix}`;
            }

            attemptToCreate = {
              driver: { connect: { id: newDriverId } },
              action: wasReassigned ? 'REASSIGNED' : 'ASSIGNED',
              reason,
              latitude: assignment.assignedLatitude,
              longitude: assignment.assignedLongitude,
              createdAt: assignment.assignedAt,
            };
          } else {
            vehicleChange.vehicleId = null;
            Object.assign(driverChange, {
              status: 'PENDING',
              assignedAt: null,
              assignedLatitude: null,
              assignedLongitude: null,
            });

            attemptToCreate = {
              ...(existing.driverId ? { driver: { connect: { id: existing.driverId } } } : {}),
              action: 'UNASSIGNED',
              reason: existing.driver?.name
                ? `Motorista ${existing.driver.name} removido da entrega`
                : 'Motorista removido da entrega',
              createdAt: new Date(),
            };
          }
        } else if (newDriverId && !existing.assignedAt) {
          const assignment = buildAssignmentFromDriver(newDriver);
          Object.assign(driverChange, {
            assignedAt: assignment.assignedAt,
            assignedLatitude: assignment.assignedLatitude,
            assignedLongitude: assignment.assignedLongitude,
          });
          attemptToCreate = {
            driver: { connect: { id: newDriverId } },
            action: 'ASSIGNED',
            reason: `Atribuída ao motorista ${assignment.driverName ?? ''}`.trim(),
            latitude: assignment.assignedLatitude,
            longitude: assignment.assignedLongitude,
            createdAt: assignment.assignedAt,
          };
        }
      }

      if (hasVehicleField && !('vehicleId' in vehicleChange)) {
        const effectiveDriverId = hasDriverField ? newDriverId : existing.driverId;
        if (newVehicleId !== existing.vehicleId) {
          if (existing.status === 'DELIVERED') {
            return res
              .status(409)
              .json({ error: 'Entrega já finalizada: não dá para trocar o veículo.' });
          }
          if (effectiveDriverId && !newVehicleId) {
            return res.status(400).json({ error: 'Selecione um veículo para a entrega.' });
          }
          if (newVehicleId && (!requestedVehicle || !requestedVehicle.active)) {
            return res.status(400).json({ error: 'Veículo inválido ou desativado.' });
          }
          vehicleChange.vehicleId = effectiveDriverId ? newVehicleId : null;
        }
      }

      const updatedDelivery = await prisma.delivery.update({
        where: { id },
        data: {
          boxCount,
          paymentMethod,
          changeFor,
          customerId,
          description,
          ...originChange,
          ...payment,
          ...driverChange,
          ...vehicleChange,
          ...(attemptToCreate ? { attempts: { create: attemptToCreate } } : {}),
        },
        include: deliveryInclude,
      });

      invalidateOperationalCache();
      return res.json(updatedDelivery);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar a entrega.' });
    }
  }
}
