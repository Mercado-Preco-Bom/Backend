import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/prisma';

export const JWT_SECRET = process.env.JWT_SECRET || 'precobom_super_secret_key_2026';

export type AppRole = 'ADMIN' | 'CASHIER' | 'DRIVER';

export interface AuthUser {
  id: string;
  role: AppRole;
  marketId: string | null;
}

interface CachedAuthRecord {
  id: string;
  role: AppRole;
  marketId: string | null;
  marketActive: boolean | null;
  expiresAt: number;
}

const AUTH_CACHE_TTL_MS = 2 * 60 * 1000;
const authCache = new Map<string, CachedAuthRecord>();

export function invalidateAuthCache(userId?: string) {
  if (userId) {
    authCache.delete(userId);
    return;
  }
  authCache.clear();
}

export function getAuth(res: Response): AuthUser {
  return res.locals.auth as AuthUser;
}

export async function authenticate(req: Request, res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return res.status(401).json({ error: 'Sessão não encontrada. Faça login.' });

    let payload: { id?: string };
    try {
      payload = jwt.verify(token, JWT_SECRET) as { id?: string };
    } catch {
      return res.status(401).json({ error: 'Sessão expirada. Faça login novamente.' });
    }
    if (!payload?.id) return res.status(401).json({ error: 'Sessão inválida.' });

    const now = Date.now();
    let cached = authCache.get(payload.id);

    if (!cached || cached.expiresAt <= now) {
      const user = await prisma.user.findUnique({
        where: { id: payload.id },
        select: { id: true, role: true, marketId: true, market: { select: { active: true } } },
      });
      if (!user) {
        authCache.delete(payload.id);
        return res.status(401).json({ error: 'Usuário não existe mais.' });
      }

      cached = {
        id: user.id,
        role: user.role as AppRole,
        marketId: user.marketId,
        marketActive: (user.market as { active: boolean } | null)?.active ?? null,
        expiresAt: now + AUTH_CACHE_TTL_MS,
      };
      authCache.set(user.id, cached);
    }

    if (cached.role === 'CASHIER') {
      if (!cached.marketId) {
        return res.status(403).json({
          error: 'Este caixa não está vinculado a nenhum mercado. Fale com o administrador.',
        });
      }
      if (cached.marketActive === false) {
        return res.status(403).json({ error: 'O mercado deste caixa está desativado.' });
      }
    }

    res.locals.auth = { id: cached.id, role: cached.role, marketId: cached.marketId } as AuthUser;
    return next();
  } catch (error) {
    console.error('Erro na autenticação:', error);
    return res.status(500).json({ error: 'Erro ao validar a sessão.' });
  }
}

export function requireRole(...roles: AppRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    const auth = res.locals.auth as AuthUser | undefined;
    if (!auth || !roles.includes(auth.role)) {
      return res.status(403).json({ error: 'Você não tem permissão para esta ação.' });
    }
    return next();
  };
}

export function marketFilter(req: Request, res: Response): { marketId?: string } {
  const auth = getAuth(res);
  if (auth.role === 'CASHIER') return { marketId: auth.marketId as string };
  const raw = typeof req.query.marketId === 'string' ? req.query.marketId.trim() : '';
  if (raw && raw !== 'ALL') return { marketId: raw };
  return {};
}

export function canAccessMarket(res: Response, recordMarketId: string | null | undefined) {
  const auth = getAuth(res);
  if (auth.role === 'ADMIN') return true;
  if (auth.role === 'CASHIER') return !!auth.marketId && recordMarketId === auth.marketId;
  return false;
}
