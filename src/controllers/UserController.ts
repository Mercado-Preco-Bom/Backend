import { Request, Response } from 'express';
import { Prisma, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma';
import { parseCoords, parseEventDate, toNumber } from '../utils/location';
import { processDriverPosition } from '../utils/baseTrips';
import { getAuth, invalidateAuthCache, JWT_SECRET } from '../middlewares/auth';
import { invalidateDashboardOnTrack, invalidateOperationalCache } from '../utils/operationalCache';

const USERS_CACHE_TTL_MS = 60 * 1000;

const userSelect = {
  id: true,
  name: true,
  email: true,
  role: true,
  createdAt: true,
  marketId: true,
  market: { select: { id: true, name: true, active: true } },
};

const queryUsers = (where: Prisma.UserWhereInput) =>
  prisma.user.findMany({
    relationLoadStrategy: 'join',
    where,
    select: userSelect,
    orderBy: { createdAt: 'asc' },
  });

type CachedUserRow = Awaited<ReturnType<typeof queryUsers>>[number];

const usersCache = new Map<string, { data: CachedUserRow[]; expiresAt: number }>();

export function invalidateUsersCache() {
  usersCache.clear();
}

async function resolveMarketForRole(
  role: Role,
  marketId: unknown,
): Promise<{ marketId: string | null } | { error: string }> {
  if (role !== Role.CASHIER) return { marketId: null };
  const id = typeof marketId === 'string' ? marketId.trim() : '';
  if (!id) return { error: 'Escolha o mercado do caixa.' };
  const market = await prisma.market.findUnique({
    where: { id },
    select: { id: true, active: true },
  });
  if (!market) return { error: 'Mercado não encontrado.' };
  if (!market.active) return { error: 'Este mercado está desativado.' };
  return { marketId: market.id };
}

const getPrismaRole = (roleString?: string): Role => {
  if (roleString === 'ADMIN') return Role.ADMIN;
  if (roleString === 'CAIXA' || roleString === 'CASHIER') return Role.CASHIER;
  return Role.DRIVER;
};

export class UserController {
  async create(req: Request, res: Response) {
    try {
      const { name, email, password, role } = req.body;

      if (!name || !email || !password) {
        return res.status(400).json({ error: 'Nome, e-mail e senha são obrigatórios.' });
      }

      const userExists = await prisma.user.findUnique({
        where: { email },
        select: { id: true },
      });
      if (userExists) {
        return res.status(400).json({ error: 'Este e-mail já está em uso.' });
      }

      const prismaRole = getPrismaRole(role);
      const market = await resolveMarketForRole(prismaRole, req.body.marketId);
      if ('error' in market) return res.status(400).json({ error: market.error });

      const hashedPassword = await bcrypt.hash(password, 10);

      const newUser = await prisma.user.create({
        data: {
          name,
          email,
          password: hashedPassword,
          role: prismaRole,
          marketId: market.marketId,
        },
        select: userSelect,
      });

      invalidateUsersCache();
      return res.status(201).json(newUser);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno do servidor ao criar novo usuario.' });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const auth = getAuth(res);
      const where: Prisma.UserWhereInput = {};
      let cacheKey = 'CASHIER_DRIVERS';

      if (auth.role === 'CASHIER') {
        where.role = Role.DRIVER;
      } else {
        const marketId = typeof req.query.marketId === 'string' ? req.query.marketId.trim() : '';
        if (marketId && marketId !== 'ALL') {
          where.OR = [{ marketId }, { marketId: null }];
          cacheKey = `ADMIN_${marketId}`;
        } else {
          cacheKey = 'ADMIN_ALL';
        }
      }

      const now = Date.now();
      const cached = usersCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return res.json(cached.data);
      }

      const users = await queryUsers(where);
      usersCache.set(cacheKey, {
        data: users,
        expiresAt: now + USERS_CACHE_TTL_MS,
      });

      return res.json(users);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao buscar usuarios.' });
    }
  }

  async getById(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      if (auth.role !== 'ADMIN' && auth.id !== id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
      }
      const user = await prisma.user.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        select: userSelect,
      });

      if (!user) return res.status(404).json({ error: 'Usuario não encontrado.' });
      return res.json(user);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao buscar usuario por ID.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const { name, email, password, role } = req.body;

      const dataToUpdate: {
        name?: string;
        email?: string;
        role?: Role;
        password?: string;
        marketId?: string | null;
      } = {
        name,
        email,
      };

      const current = await prisma.user.findUnique({
        where: { id },
        select: { role: true, marketId: true },
      });
      if (!current) return res.status(404).json({ error: 'Usuario não encontrado.' });

      const finalRole = role ? getPrismaRole(role) : current.role;
      if (role) dataToUpdate.role = finalRole;

      if (finalRole !== Role.CASHIER) {
        if (current.marketId !== null) dataToUpdate.marketId = null;
      } else if (req.body.marketId !== undefined || current.role !== Role.CASHIER) {
        const market = await resolveMarketForRole(finalRole, req.body.marketId ?? current.marketId);
        if ('error' in market) return res.status(400).json({ error: market.error });
        dataToUpdate.marketId = market.marketId;
      }

      if (password) {
        dataToUpdate.password = await bcrypt.hash(password, 10);
      }

      const updatedUser = await prisma.user.update({
        where: { id },
        data: dataToUpdate,
        select: userSelect,
      });

      invalidateUsersCache();
      invalidateAuthCache(id);
      return res.json(updatedUser);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar usuario.' });
    }
  }

  async delete(req: Request, res: Response) {
    try {
      const { id } = req.params;
      if (getAuth(res)?.id === id) {
        return res.status(400).json({ error: 'Você não pode excluir o seu próprio usuário.' });
      }
      await prisma.user.delete({ where: { id } });

      invalidateUsersCache();
      invalidateAuthCache(id);
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao deletar usuario.' });
    }
  }

  async updateLocation(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      if (auth.role !== 'ADMIN' && auth.id !== id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
      }

      const coords = parseCoords(req.body.latitude, req.body.longitude);

      if (!coords) {
        return res.status(400).json({ error: 'Latitude/longitude inválidas.' });
      }

      const lastLocationAt = parseEventDate(req.body.recordedAt);

      await Promise.all([
        prisma.user.updateMany({
          where: {
            id,
            OR: [{ lastLocationAt: null }, { lastLocationAt: { lte: lastLocationAt } }],
          },
          data: {
            lastLatitude: coords.latitude,
            lastLongitude: coords.longitude,
            lastLocationAt,
          },
        }),
        processDriverPosition(id, coords, lastLocationAt, toNumber(req.body.accuracy)),
      ]);

      invalidateDashboardOnTrack();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar a localização.' });
    }
  }

  async arrivedAtBase(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      if (auth.role !== 'ADMIN' && auth.id !== id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
      }

      const arrivedAt = parseEventDate(req.body.arrivedAt);
      const open = await prisma.driverTrip.findFirst({ where: { driverId: id, returnedAt: null } });
      if (open) {
        await prisma.driverTrip.update({
          where: { id: open.id },
          data: {
            returnedAt: arrivedAt.getTime() < open.leftAt.getTime() ? open.leftAt : arrivedAt,
          },
        });
      }
      await prisma.user.update({ where: { id }, data: { atBase: true, atBaseSince: arrivedAt } });
      invalidateOperationalCache();
      return res.status(201).json({ message: 'Retorno à base registrado com sucesso.' });
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao registrar chegada na base.' });
    }
  }

  async disconnectDriver(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      if (auth.role !== 'ADMIN' && auth.id !== id) {
        return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
      }

      await prisma.user.update({
        where: { id },
        data: {
          lastLocationAt: new Date(0),
        },
      });
      invalidateOperationalCache();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao desconectar motorista.' });
    }
  }

  async login(req: Request, res: Response) {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
      }

      const cleanEmail = email.trim().toLowerCase();

      const user = await prisma.user.findFirst({
        relationLoadStrategy: 'join',
        where: {
          email: {
            equals: cleanEmail,
            mode: 'insensitive',
          },
        },
        include: { market: { select: { id: true, name: true, active: true } } },
      });

      if (!user) {
        return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      }

      const isValidPassword = await bcrypt.compare(password, user.password);
      if (!isValidPassword) {
        return res.status(401).json({ error: 'E-mail ou senha incorretos.' });
      }

      if (user.role === Role.CASHIER) {
        if (!user.marketId) {
          return res.status(403).json({
            error: 'Este caixa não está vinculado a nenhum mercado. Fale com o administrador.',
          });
        }
        if (user.market && !user.market.active) {
          return res.status(403).json({ error: 'O mercado deste caixa está desativado.' });
        }
      }

      const token = jwt.sign(
        { id: user.id, role: user.role, marketId: user.marketId },
        JWT_SECRET,
        {
          expiresIn: '7d',
        },
      );

      const { password: _, ...userWithoutPassword } = user;

      return res.json({
        user: userWithoutPassword,
        token,
      });
    } catch (error) {
      console.error('Erro no login:', error);
      return res.status(500).json({ error: 'Erro interno no servidor ao fazer login.' });
    }
  }
}
