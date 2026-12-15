import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { getAuth } from '../middlewares/auth';

const VEHICLES_CACHE_TTL_MS = 60 * 1000;

const vehicleSelect = {
  id: true,
  name: true,
  plate: true,
  active: true,
  createdAt: true,
  _count: { select: { deliveries: true } },
};

interface CachedVehicleRow {
  id: string;
  name: string;
  plate: string;
  active: boolean;
  createdAt: Date;
  _count: { deliveries: number };
}

let vehiclesCache: { data: CachedVehicleRow[]; expiresAt: number } | null = null;

export function invalidateVehiclesCache() {
  vehiclesCache = null;
}

async function getAllVehiclesCached(): Promise<CachedVehicleRow[]> {
  const now = Date.now();
  if (vehiclesCache && vehiclesCache.expiresAt > now) {
    return vehiclesCache.data;
  }

  const vehicles = await prisma.vehicle.findMany({
    select: vehicleSelect,
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
  });

  vehiclesCache = {
    data: vehicles,
    expiresAt: now + VEHICLES_CACHE_TTL_MS,
  };

  return vehicles;
}

const normalizePlate = (raw: unknown): string => {
  if (typeof raw !== 'string') return '';
  return raw.trim().toUpperCase().replace(/\s+/g, '');
};

export class VehicleController {
  async list(req: Request, res: Response) {
    try {
      const auth = getAuth(res);
      const onlyActive = req.query.active === 'true' || auth.role !== 'ADMIN';

      const allVehicles = await getAllVehiclesCached();
      const vehicles = onlyActive ? allVehicles.filter((v) => v.active) : allVehicles;

      return res.json(vehicles);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao buscar veículos.' });
    }
  }

  async create(req: Request, res: Response) {
    try {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      const plate = normalizePlate(req.body.plate);

      if (!name) {
        return res.status(400).json({ error: 'Informe o modelo/nome do veículo.' });
      }
      if (plate.length < 7) {
        return res.status(400).json({ error: 'Informe uma placa válida.' });
      }

      const existing = await prisma.vehicle.findUnique({ where: { plate } });
      if (existing) {
        return res.status(400).json({ error: 'Já existe um veículo cadastrado com esta placa.' });
      }

      const created = await prisma.vehicle.create({
        data: { name, plate },
        select: vehicleSelect,
      });

      invalidateVehiclesCache();
      return res.status(201).json(created);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao cadastrar veículo.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const current = await prisma.vehicle.findUnique({ where: { id } });
      if (!current) {
        return res.status(404).json({ error: 'Veículo não encontrado.' });
      }

      const dataToUpdate: {
        name?: string;
        plate?: string;
        active?: boolean;
      } = {};

      if (req.body.name !== undefined) {
        const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
        if (!name) {
          return res.status(400).json({ error: 'Informe o modelo/nome do veículo.' });
        }
        dataToUpdate.name = name;
      }

      if (req.body.plate !== undefined) {
        const plate = normalizePlate(req.body.plate);
        if (plate.length < 7) {
          return res.status(400).json({ error: 'Informe uma placa válida.' });
        }
        if (plate !== current.plate) {
          const exists = await prisma.vehicle.findUnique({ where: { plate } });
          if (exists) {
            return res
              .status(400)
              .json({ error: 'Já existe um veículo cadastrado com esta placa.' });
          }
        }
        dataToUpdate.plate = plate;
      }

      if (typeof req.body.active === 'boolean') {
        dataToUpdate.active = req.body.active;
      }

      const updated = await prisma.vehicle.update({
        where: { id },
        data: dataToUpdate,
        select: vehicleSelect,
      });

      invalidateVehiclesCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar veículo.' });
    }
  }

  async delete(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const linkedDeliveries = await prisma.delivery.count({ where: { vehicleId: id } });
      if (linkedDeliveries > 0) {
        return res.status(400).json({
          error: 'Este veículo já possui entregas vinculadas. Desative-o em vez de excluir.',
        });
      }

      await prisma.vehicle.delete({ where: { id } });
      invalidateVehiclesCache();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao excluir veículo.' });
    }
  }
}
