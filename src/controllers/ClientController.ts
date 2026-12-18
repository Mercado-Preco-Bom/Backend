import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { parseCoords, parseEventDate } from '../utils/location';
import { canAccessMarket, getAuth, marketFilter } from '../middlewares/auth';
import { invalidateOperationalCache } from '../utils/operationalCache';

const CUSTOMERS_CACHE_TTL_MS = 60 * 1000;

const marketSelect = { select: { id: true, name: true } };

const customerSelect = {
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
  market: marketSelect,
};

const queryCustomers = (marketId?: string) =>
  prisma.customer.findMany({
    relationLoadStrategy: 'join',
    where: marketId ? { marketId } : {},
    select: customerSelect,
    orderBy: { name: 'asc' },
  });

type CachedCustomerRow = Awaited<ReturnType<typeof queryCustomers>>[number];

const customersCache = new Map<string, { data: CachedCustomerRow[]; expiresAt: number }>();

export function invalidateCustomersCache() {
  customersCache.clear();
}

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
  return { error: 'Escolha o mercado do cliente.' };
}

const clean = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
};

export class CustomerController {
  async create(req: Request, res: Response) {
    try {
      const { name, phone, street, number, neighborhood, reference } = req.body;
      const isRural = req.body.isRural === true || req.body.isRural === 'true';
      const coords = parseCoords(req.body.latitude, req.body.longitude);

      if (!name || !String(name).trim()) {
        return res.status(400).json({ error: 'Informe o nome do cliente.' });
      }
      if (!neighborhood || !String(neighborhood).trim()) {
        return res.status(400).json({ error: 'Informe o bairro / localidade.' });
      }
      if (!isRural && (!clean(street) || !clean(number))) {
        return res.status(400).json({ error: 'Informe a rua e o número (ou marque como sítio).' });
      }

      const market = await resolveCreateMarketId(res, req.body.marketId);
      if ('error' in market) return res.status(400).json({ error: market.error });

      const newCustomer = await prisma.customer.create({
        data: {
          marketId: market.marketId,
          name: String(name).trim(),
          phone: clean(phone),
          street: clean(street),
          number: clean(number),
          neighborhood: String(neighborhood).trim(),
          reference: clean(reference),
          isRural,
          ...(coords ? { ...coords, locationUpdatedAt: new Date() } : {}),
        },
        select: customerSelect,
      });

      invalidateCustomersCache();
      return res.status(201).json(newCustomer);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro interno do servidor ao criar um cliente.' });
    }
  }

  async list(req: Request, res: Response) {
    try {
      const { marketId } = marketFilter(req, res);
      const cacheKey = marketId ?? 'ALL';
      const now = Date.now();
      const cached = customersCache.get(cacheKey);

      if (cached && cached.expiresAt > now) {
        return res.json(cached.data);
      }

      const customers = await queryCustomers(marketId);
      customersCache.set(cacheKey, {
        data: customers,
        expiresAt: now + CUSTOMERS_CACHE_TTL_MS,
      });

      return res.json(customers);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao Listar Clientes.' });
    }
  }

  async getById(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const customer = await prisma.customer.findUnique({
        relationLoadStrategy: 'join',
        where: { id },
        select: customerSelect,
      });

      if (!customer || !canAccessMarket(res, customer.marketId)) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }
      return res.json(customer);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro buscar cliente por ID.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const { name, phone, street, number, neighborhood, reference } = req.body;
      const isRural =
        req.body.isRural === undefined
          ? undefined
          : req.body.isRural === true || req.body.isRural === 'true';

      const existing = await prisma.customer.findUnique({
        where: { id },
        select: {
          marketId: true,
          isRural: true,
          street: true,
          number: true,
        },
      });
      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }

      if (name !== undefined && !String(name).trim()) {
        return res.status(400).json({ error: 'Informe o nome do cliente.' });
      }
      if (neighborhood !== undefined && !String(neighborhood).trim()) {
        return res.status(400).json({ error: 'Informe o bairro / localidade.' });
      }

      const finalIsRural = isRural ?? existing.isRural;
      const finalStreet = street === undefined ? existing.street : clean(street);
      const finalNumber = number === undefined ? existing.number : clean(number);

      if (!finalIsRural && (!finalStreet || !finalNumber)) {
        return res.status(400).json({ error: 'Informe a rua e o número (ou marque como sítio).' });
      }

      const auth = getAuth(res);
      let nextMarketId: string | undefined;
      if (auth.role === 'ADMIN' && typeof req.body.marketId === 'string') {
        const requestedMarketId = req.body.marketId.trim();
        if (requestedMarketId) {
          const market = await prisma.market.findUnique({
            where: { id: requestedMarketId },
            select: { id: true },
          });
          if (!market) {
            return res.status(400).json({ error: 'Mercado não encontrado.' });
          }
          nextMarketId = market.id;
        }
      }

      const updatedCustomer = await prisma.customer.update({
        where: { id },
        data: {
          name: name === undefined ? undefined : String(name).trim(),
          phone: phone === undefined ? undefined : clean(phone),
          street: street === undefined ? undefined : clean(street),
          number: number === undefined ? undefined : clean(number),
          neighborhood: neighborhood === undefined ? undefined : String(neighborhood).trim(),
          reference: reference === undefined ? undefined : clean(reference),
          isRural,
          ...(nextMarketId ? { marketId: nextMarketId } : {}),
        },
        select: customerSelect,
      });

      invalidateCustomersCache();
      invalidateOperationalCache();
      return res.json(updatedCustomer);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro atualizar cliente.' });
    }
  }

  async setLocation(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const auth = getAuth(res);
      const coords = parseCoords(req.body.latitude, req.body.longitude);
      if (!coords) return res.status(400).json({ error: 'Latitude/longitude inválidas.' });

      const existing = await prisma.customer.findUnique({
        where: { id },
        select: { id: true, marketId: true },
      });
      if (!existing) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }

      if (auth.role === 'CASHIER' && !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }

      if (auth.role === 'DRIVER') {
        const relatedDelivery = await prisma.delivery.findFirst({
          where: {
            customerId: id,
            OR: [{ driverId: auth.id }, { attempts: { some: { driverId: auth.id } } }],
          },
          select: { id: true },
        });
        if (!relatedDelivery) {
          return res.status(403).json({
            error: 'Você não tem permissão para atualizar a localização deste cliente.',
          });
        }
      }

      const updated = await prisma.customer.update({
        where: { id },
        data: { ...coords, locationUpdatedAt: parseEventDate(req.body.recordedAt) },
        select: customerSelect,
      });

      invalidateCustomersCache();
      invalidateOperationalCache();
      return res.json(updated);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao salvar a localização do cliente.' });
    }
  }

  async delete(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const existing = await prisma.customer.findUnique({
        where: { id },
        select: { marketId: true },
      });
      if (!existing || !canAccessMarket(res, existing.marketId)) {
        return res.status(404).json({ error: 'Cliente não encontrado.' });
      }
      await prisma.customer.delete({ where: { id } });

      invalidateCustomersCache();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao deletar cliente.' });
    }
  }
}
