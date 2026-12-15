import { PrismaClient } from '@prisma/client';
import {
  DEFAULT_LATITUDE,
  DEFAULT_LONGITUDE,
  DEFAULT_MARKET_NAME,
  DEFAULT_RADIUS_M,
} from './markets';

const prisma = new PrismaClient();
export async function ensureDefaultMarket() {
  let firstRun = false;
  let market = await prisma.market.findFirst({ orderBy: { createdAt: 'asc' } });

  if (!market) {
    market = await prisma.market.create({
      data: {
        name: DEFAULT_MARKET_NAME,
        latitude: DEFAULT_LATITUDE,
        longitude: DEFAULT_LONGITUDE,
        radiusMeters: DEFAULT_RADIUS_M,
      },
    });
    firstRun = true;
    console.log(`🏪 Mercado padrão criado: ${market.name}`);
  }

  const [customers, deliveries] = await Promise.all([
    prisma.customer.updateMany({ where: { marketId: null }, data: { marketId: market.id } }),
    prisma.delivery.updateMany({ where: { marketId: null }, data: { marketId: market.id } }),
  ]);
  if (customers.count || deliveries.count) {
    console.log(
      `🏪 Dados antigos vinculados a "${market.name}": ${customers.count} clientes, ${deliveries.count} entregas.`,
    );
  }

  if (firstRun) {
    const cashiers = await prisma.user.updateMany({
      where: { role: 'CASHIER', marketId: null },
      data: { marketId: market.id },
    });
    if (cashiers.count)
      console.log(`🏪 ${cashiers.count} caixa(s) vinculado(s) a "${market.name}".`);
  }
}
