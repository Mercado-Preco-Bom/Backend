-- CreateEnum
CREATE TYPE "OrderOrigin" AS ENUM ('STORE', 'DELIVERY');

-- AlterTable
ALTER TABLE "Delivery" ADD COLUMN     "origin" "OrderOrigin" NOT NULL DEFAULT 'STORE';
