import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { getAuth, invalidateAuthCache } from '../middlewares/auth';
import { parseCoords, toNumber } from '../utils/location';
import { DEFAULT_RADIUS_M, invalidateMarketsCache } from '../utils/markets';

const MARKETS_LIST_TTL_MS = 60 * 1000;

const queryAllMarkets = () =>
  prisma.market.findMany({
    orderBy: { createdAt: 'asc' },
    include: { _count: { select: { users: true, customers: true, deliveries: true } } },
  });

type CachedMarketRow = Awaited<ReturnType<typeof queryAllMarkets>>[number];
type MarketNameMap = Map<string, string>;

let marketsListCache: { data: CachedMarketRow[]; expiresAt: number } | null = null;

export function invalidateMarketListCache() {
  marketsListCache = null;
}

async function getAllMarketsCached(): Promise<CachedMarketRow[]> {
  const now = Date.now();
  if (marketsListCache && marketsListCache.expiresAt > now) {
    return marketsListCache.data;
  }

  const markets = await queryAllMarkets();

  marketsListCache = {
    data: markets,
    expiresAt: now + MARKETS_LIST_TTL_MS,
  };

  return markets;
}

export async function getCachedMarketNameMap(): Promise<MarketNameMap> {
  const markets = await getAllMarketsCached();
  const map: MarketNameMap = new Map();
  for (const market of markets) {
    map.set(market.id, market.name);
  }
  return map;
}

const cleanText = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text === '' ? null : text;
};

const parseRadius = (value: unknown): number | null => {
  const n = toNumber(value);
  if (n === null) return null;
  const r = Math.round(n);
  return r >= 10 && r <= 2000 ? r : null;
};

export class MarketController {
  async list(req: Request, res: Response) {
    try {
      const auth = getAuth(res);
      const allMarkets = await getAllMarketsCached();
      const markets =
        auth.role === 'ADMIN'
          ? allMarkets
          : allMarkets.filter((m) => m.id === (auth.marketId ?? '__none__'));
      return res.json(markets);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao listar mercados.' });
    }
  }

  async create(req: Request, res: Response) {
    try {
      const name = cleanText(req.body.name);
      const coords = parseCoords(req.body.latitude, req.body.longitude);
      if (!name) return res.status(400).json({ error: 'Informe o nome do mercado.' });
      if (!coords) {
        return res.status(400).json({ error: 'Informe a latitude e a longitude do mercado.' });
      }

      const radius =
        req.body.radiusMeters === undefined || req.body.radiusMeters === ''
          ? DEFAULT_RADIUS_M
          : parseRadius(req.body.radiusMeters);
      if (radius === null) {
        return res.status(400).json({ error: 'O raio deve ficar entre 10 e 2000 metros.' });
      }

      const market = await prisma.market.create({
        data: { name, address: cleanText(req.body.address), ...coords, radiusMeters: radius },
      });
      invalidateMarketsCache();
      invalidateMarketListCache();
      return res.status(201).json(market);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao cadastrar o mercado.' });
    }
  }

  async update(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const data: Record<string, unknown> = {};

      if (req.body.name !== undefined) {
        const name = cleanText(req.body.name);
        if (!name) return res.status(400).json({ error: 'Informe o nome do mercado.' });
        data.name = name;
      }
      if (req.body.address !== undefined) data.address = cleanText(req.body.address);

      if (req.body.latitude !== undefined || req.body.longitude !== undefined) {
        const coords = parseCoords(req.body.latitude, req.body.longitude);
        if (!coords) return res.status(400).json({ error: 'Latitude/longitude inválidas.' });
        Object.assign(data, coords);
      }
      if (req.body.radiusMeters !== undefined) {
        const radius = parseRadius(req.body.radiusMeters);
        if (radius === null) {
          return res.status(400).json({ error: 'O raio deve ficar entre 10 e 2000 metros.' });
        }
        data.radiusMeters = radius;
      }
      if (req.body.active !== undefined) {
        data.active = req.body.active === true || req.body.active === 'true';
      }

      const exists = await prisma.market.findUnique({ where: { id }, select: { id: true } });
      if (!exists) return res.status(404).json({ error: 'Mercado não encontrado.' });

      const market = await prisma.market.update({ where: { id }, data });
      invalidateMarketsCache();
      invalidateMarketListCache();
      invalidateAuthCache();
      return res.json(market);
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao atualizar o mercado.' });
    }
  }

  async delete(req: Request, res: Response) {
    try {
      const { id } = req.params;
      const [market, total] = await Promise.all([
        prisma.market.findUnique({
          where: { id },
          include: { _count: { select: { users: true, customers: true, deliveries: true } } },
        }),
        prisma.market.count(),
      ]);
      if (!market) return res.status(404).json({ error: 'Mercado não encontrado.' });

      if (total <= 1) {
        return res.status(409).json({ error: 'Não dá para excluir o único mercado do sistema.' });
      }
      if (market._count.users > 0) {
        return res.status(409).json({
          error: 'Este mercado ainda tem caixas vinculados. Mude ou exclua os caixas primeiro.',
        });
      }
      if (market._count.customers > 0 || market._count.deliveries > 0) {
        return res.status(409).json({
          error:
            'Este mercado já tem clientes/entregas no histórico e não pode ser excluído. Desative-o em vez disso.',
        });
      }

      await prisma.market.delete({ where: { id } });
      invalidateMarketsCache();
      invalidateMarketListCache();
      invalidateAuthCache();
      return res.status(204).send();
    } catch (error) {
      console.error(error);
      return res.status(500).json({ error: 'Erro ao excluir o mercado.' });
    }
  }
}
