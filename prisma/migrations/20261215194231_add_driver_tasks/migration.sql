-- CreateTable
CREATE TABLE "DriverTask" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "marketId" TEXT,
    "driverId" TEXT,
    "vehicleId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "cancelReason" TEXT,

    CONSTRAINT "DriverTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DriverTask_marketId_createdAt_idx" ON "DriverTask"("marketId", "createdAt");

-- CreateIndex
CREATE INDEX "DriverTask_driverId_status_idx" ON "DriverTask"("driverId", "status");

-- CreateIndex
CREATE INDEX "DriverTask_status_createdAt_idx" ON "DriverTask"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "DriverTask" ADD CONSTRAINT "DriverTask_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverTask" ADD CONSTRAINT "DriverTask_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DriverTask" ADD CONSTRAINT "DriverTask_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
