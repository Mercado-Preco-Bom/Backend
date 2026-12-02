-- Multi-mercado: cada mercado tem caixas, clientes e entregas próprios.
-- Motoristas continuam gerais (sem mercado). Idempotente: pode rodar mesmo se o
-- `prisma db push` já tiver criado as colunas.

CREATE TABLE IF NOT EXISTS "Market" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "radiusMeters" INTEGER NOT NULL DEFAULT 50,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Market_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "marketId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "atMarketId" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "marketId" TEXT;
ALTER TABLE "Delivery" ADD COLUMN IF NOT EXISTS "marketId" TEXT;
ALTER TABLE "DriverTrip" ADD COLUMN IF NOT EXISTS "marketId" TEXT;

CREATE INDEX IF NOT EXISTS "User_marketId_idx" ON "User"("marketId");
CREATE INDEX IF NOT EXISTS "Customer_marketId_idx" ON "Customer"("marketId");
CREATE INDEX IF NOT EXISTS "Delivery_marketId_createdAt_idx" ON "Delivery"("marketId", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_marketId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_marketId_fkey"
      FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Customer_marketId_fkey') THEN
    ALTER TABLE "Customer" ADD CONSTRAINT "Customer_marketId_fkey"
      FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Delivery_marketId_fkey') THEN
    ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_marketId_fkey"
      FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Os dados antigos (clientes, entregas e caixas) são vinculados ao "Mercado Principal"
-- automaticamente quando o servidor inicia (src/utils/bootstrap.ts).
