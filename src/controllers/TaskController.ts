import { Request, Response } from 'express';
import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { canAccessMarket, getAuth, marketFilter } from '../middlewares/auth';

const TASKS_CACHE_TTL_MS = 30 * 1000;

const taskSelect = {
  id: true,
  title: true,
  description: true,
  location: true,
  priority: true,
  status: true,
  marketId: true,
  driverId: true,
  vehicleId: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
  canceledAt: true,
  cancelReason: true,
  market: { select: { id: true, name: true } },
  driver: { select: { id: true, name: true } },
  vehicle: { select: { id: true, name: true, plate: true } },
};

const queryTasks = (where: Prisma.DriverTaskWhereInput) =>
  prisma.driverTask.findMany({
    relationLoadStrategy: 'join',
    where,
    select: taskSelect,
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });

type CachedTaskRow = Awaited<ReturnType<typeof queryTasks>>[number];

const tasksCache = new Map<string, { data: CachedTaskRow[]; expiresAt: number }>();

export function invalidateTasksCache() {
  tasksCache.clear();
}

const clean = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
};

const parsePriority = (value: unknown): boolean => value === true || value === 'true';

async function resolveCreateMarketId(
  res: Response,
  bodyMarketId: unknown,
): Promise<{ marketId: string } | { error: string }> {
  const auth = getAuth(res);
  if (auth.role === 'CASHIER') return { marketId: auth.marketId as string };

  const requested = typeof bodyMarketId === 'string' ? bodyMarketId.trim() : '';
  if (requested) {
    const market = await prisma.market.findUnique({
      where: { id: requested },
      select: { id: true },
    });
    return market ? { marketId: market.id } : { error: 'Mercado não encontrado.' };
  }
  const active = await prisma.market.findMany({
    where: { active: true },
    select: { id: true },
    take: 2,
  });
  if (active.length === 1) return { marketId: active[0].id };
  return { error: 'Escolha o mercado da tarefa.' };
}

export class TaskController {
  async create(req: Request, res: Response) {
    try {
      const title = clean(req.body.title);
      const description = clean(req.body.description);
      const location = clean(req.body.location);
      const driverId = clean(req.body.driverId);
      const vehicleId = clean(req.body.vehicleId);
      const priority = parsePriority(req.body.priority);

      if (!title) {
        return res.status(400).json({ error: 'Informe o título da tarefa.' });
      }

      const market = await resolveCreateMarketId(res, req.body.marketId);
      if ('error' in market) return res.status(400).json({ error: market.error });

      if (driverId) {
        const driver = await prisma.user.findUnique({
          where: { id: driverId },
          select: { id: true, role: true },
        });
        if (!driver || driver.role !== Role.DRIVER) {
          return res.status(400).json({ error: 'Motorista não encontrado.' });
        }
      }

      if (vehicleId) {
        const vehicle = await prisma.vehicle.findUnique({
          where: { id: vehicleId },
          select: { id: true },
        });
        if (!vehicle) {
          return res.status(400).json({ error: 'Veículo não encontrado.' });
        }
      }

      const task = await prisma.driverTask.create({
        data: {
          title,
          description,
          location,
          priority,
          marketId: market.marketId,
          driverId,
          vehicleId,
          status: 'PENDING',
        },
        select: taskSelect,
      });

      invalidateTasksCache();
      return res.status(201).json(task);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao criar tarefa.' });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const auth = getAuth(res);
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);

      const where: Prisma.DriverTaskWhereInput = {
        OR: [
          { status: { in: ['PENDING', 'IN_PROGRESS'] } },
          { createdAt: { gte: startOfDay } },
          { finishedAt: { gte: startOfDay } },
        ],
      };

      let cacheKey = '';
      if (auth.role === 'DRIVER') {
        where.driverId = auth.id;
        cacheKey = `DRIVER_${auth.id}`;
      } else {
        const { marketId } = marketFilter(req, res);
        if (marketId) where.marketId = marketId;
        cacheKey = `${auth.role}_${marketId ?? 'ALL'}`;
      }

      const now = Date.now();
      const cached = tasksCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return res.json(cached.data);
      }

      const tasks = await queryTasks(where);
      tasksCache.set(cacheKey, {
        data: tasks,
        expiresAt: now + TASKS_CACHE_TTL_MS,
      });

      return res.json(tasks);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao listar tarefas.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const id = String(req.params.id);
      const existing = await prisma.driverTask.findUnique({
        where: { id },
        select: { id: true, marketId: true, driverId: true, status: true },
      });

      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }

      const data: Prisma.DriverTaskUncheckedUpdateInput = {};

      if (req.body.title !== undefined) {
        const nextTitle = clean(req.body.title);
        if (!nextTitle) {
          return res.status(400).json({ error: 'Informe o título da tarefa.' });
        }
        data.title = nextTitle;
      }

      if (req.body.description !== undefined) {
        data.description = clean(req.body.description);
      }

      if (req.body.location !== undefined) {
        data.location = clean(req.body.location);
      }

      if (req.body.priority !== undefined) {
        data.priority = parsePriority(req.body.priority);
      }

      if (req.body.driverId !== undefined) {
        const nextDriverId = clean(req.body.driverId);
        if (nextDriverId) {
          const driver = await prisma.user.findUnique({
            where: { id: nextDriverId },
            select: { id: true, role: true },
          });
          if (!driver || driver.role !== Role.DRIVER) {
            return res.status(400).json({ error: 'Motorista não encontrado.' });
          }
        }
        data.driverId = nextDriverId;
        if (existing.driverId !== nextDriverId && existing.status === 'IN_PROGRESS') {
          data.status = 'PENDING';
          data.startedAt = null;
        }
      }

      if (req.body.vehicleId !== undefined) {
        const nextVehicleId = clean(req.body.vehicleId);
        if (nextVehicleId) {
          const vehicle = await prisma.vehicle.findUnique({
            where: { id: nextVehicleId },
            select: { id: true },
          });
          if (!vehicle) {
            return res.status(400).json({ error: 'Veículo não encontrado.' });
          }
        }
        data.vehicleId = nextVehicleId;
      }

      const updated = await prisma.driverTask.update({
        where: { id },
        data,
        select: taskSelect,
      });

      invalidateTasksCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar tarefa.' });
    }
  }

  async start(req: Request, res: Response) {
    try {
      const id = String(req.params.id);
      const auth = getAuth(res);

      const existing = await prisma.driverTask.findUnique({
        where: { id },
        select: { id: true, driverId: true, marketId: true, status: true },
      });

      if (!existing) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      if (auth.role === 'DRIVER' && existing.driverId !== auth.id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta tarefa.' });
      }
      if (auth.role !== 'DRIVER' && !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      if (existing.status === 'CANCELED' || existing.status === 'COMPLETED') {
        return res.status(400).json({ error: 'Esta tarefa não pode ser iniciada.' });
      }

      const updated = await prisma.driverTask.update({
        where: { id },
        data: {
          status: 'IN_PROGRESS',
          startedAt: new Date(),
        },
        select: taskSelect,
      });

      invalidateTasksCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao iniciar tarefa.' });
    }
  }

  async finish(req: Request, res: Response) {
    try {
      const id = String(req.params.id);
      const auth = getAuth(res);

      const existing = await prisma.driverTask.findUnique({
        where: { id },
        select: { id: true, driverId: true, marketId: true, status: true, startedAt: true },
      });

      if (!existing) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      if (auth.role === 'DRIVER' && existing.driverId !== auth.id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta tarefa.' });
      }
      if (auth.role !== 'DRIVER' && !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }
      if (existing.status === 'CANCELED') {
        return res.status(400).json({ error: 'Esta tarefa foi cancelada.' });
      }

      const now = new Date();
      const updated = await prisma.driverTask.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          startedAt: existing.startedAt ?? now,
          finishedAt: now,
        },
        select: taskSelect,
      });

      invalidateTasksCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao concluir tarefa.' });
    }
  }

  async cancel(req: Request, res: Response) {
    try {
      const id = String(req.params.id);
      const existing = await prisma.driverTask.findUnique({
        where: { id },
        select: { id: true, marketId: true },
      });

      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Tarefa não encontrada.' });
      }

      const updated = await prisma.driverTask.update({
        where: { id },
        data: {
          status: 'CANCELED',
          canceledAt: new Date(),
          cancelReason: clean(req.body.reason),
        },
        select: taskSelect,
      });

      invalidateTasksCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao cancelar tarefa.' });
    }
  }
}
